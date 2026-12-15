/**
 * 第 74 批 FX10（V48 产品评分 M9、M2 控制台部分；QB-7 / 10a F-9）：运营控制台“要处理的事”。
 * - M9 no_admin（danger，计入待办）：团队 / 律所版、要求账号登录、律所根已登记，却没有任何启用的管理员账号——卡死律所的恢复入口（客户详情“开通”栏的“重置开通”）
 *   原先只在详情页；现在客户列表、总览、详情的“要处理的事”都列出，汇总 summary.needs.no_admin 按客户家数；
 * - M2 single_admin_device（info，只作提示）：第 74 批按“由律所根确认过的在用管理员电脑只有 1 台”判；第 75 批（S-4）改按律所根持有台数与离线备份判
 *   （两位管理员各一台时律所根仍只在一台上——旧口径漏报），细节见 b75-root-holding.test.ts；这里的期望随之改写；
 * - 控制台 apps/console/domain.js 的 needsFrom / factsOf 与控制面 ops-customers.ts 的 customerNeeds 逐条对照（纯函数用例 + 真实接口返回的每一行）；
 * - 旧云端没给 admins_active / admin_devices（旧调用）：两项都不判，不误报。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate } from "@zr-legal/keys";
import { enrollProofBytes, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { adminDeviceCount, customerNeeds, needsSummary, type CustomerFacts } from "../src/ops-customers.ts";
import { call, devStaffOf, staffClient } from "./staff-fixture.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const mod = async (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href);
const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b74-m9-no-admin-secret-0000000000", devStaff: devStaffOf({ op_7501: ["operator"], op_7502: ["finance"], op_7504: ["issuer"] }), opsAccessLog: () => {} });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const ok = <T extends { status: number; text: string }>(r: T, what: string) => (assert.equal(r.status, 200, `${what}：${r.text}`), r);
const rowOf = async (tid: string) => (ok(await ops("op_7501", "GET", "/v1/ops/customers"), "客户聚合").json.customers as any[]).find((c) => c.tid === tid);
const codes = (row: { needs: { code: string }[] }) => row.needs.map((n) => n.code);

const NOW = Date.parse("2026-12-01T00:00:00Z");
// 健康：有管理员、两台管理员电脑、持根电脑已上报且导出过 1 份带律所根的恢复包（第 75 批 S-4）
const F: CustomerFacts = { kind: "team", status: "active", created_via: "ops", paused: null, alerts_open: 0, subscription_until: "2027-12-01T00:00:00Z", seats: 5, seats_used: 1, member_count: 1, pending_joins: 0, locked_members: 0, founder_codes_open: 0, accounts_required: true, root_enrolled: true, admins_active: 1, admin_devices: 2, root_holders: 1, root_packages: 1 };

test("纯函数口径：已开通但没有管理员账号（danger）、律所根单点（info）；只看已开通的团队 / 律所版；没给计数不判；汇总按家数", () => {
  assert.deepEqual(customerNeeds(F, NOW), [], "健康：有管理员、律所根已导出恢复包");
  assert.deepEqual(customerNeeds({ ...F, admins_active: 0, member_count: 0, seats_used: 0 }, NOW), [{ code: "no_admin", level: "danger", count: null }]);
  assert.deepEqual(customerNeeds({ ...F, admin_devices: 1 }, NOW), [], "第 75 批：只有一台管理员电脑但律所根已有离线备份——不再提示");
  assert.deepEqual(customerNeeds({ ...F, root_packages: 0 }, NOW), [{ code: "single_admin_device", level: "info", count: 1 }], "第 75 批：两台管理员电脑、律所根没备份——提示（旧口径漏报）");
  assert.deepEqual(customerNeeds({ ...F, admins_active: 0, admin_devices: 1, root_packages: 0, member_count: 0, seats_used: 0 }, NOW).map((n) => n.code), ["no_admin", "single_admin_device"], "两条可同时出现");
  assert.deepEqual(customerNeeds({ ...F, admins_active: 0, root_enrolled: false, status: "pending", member_count: 0, seats_used: 0, founder_codes_open: 1 }, NOW).map((n) => n.code), ["activation_pending"], "还没开通（律所根未登记）：是“待开通”，不是没有管理员");
  assert.deepEqual(customerNeeds({ ...F, admins_active: 0, accounts_required: false, member_count: 0, seats_used: 0 }, NOW), [], "不要求账号登录的旧律所：管理员靠证书，不判");
  assert.deepEqual(customerNeeds({ ...F, kind: "personal", admins_active: 0, admin_devices: 1, member_count: 0, seats_used: 0 }, NOW), [], "个人版不判");
  assert.deepEqual(customerNeeds({ ...F, status: "terminated", admins_active: 0, admin_devices: 1 }, NOW), [], "已终止不判");
  const { admins_active: _a, admin_devices: _d, ...legacy } = F;
  assert.deepEqual(customerNeeds({ ...legacy, member_count: 0, seats_used: 0 }, NOW), [], "旧调用没给计数：不误报");
  assert.deepEqual(customerNeeds({ ...F, admin_devices: 0, root_holders: 0, root_packages: 0 }, NOW), [], "一台管理员电脑都没有、也没有持根上报：不提示（没有管理员账号另由 no_admin 报）");
  const s = needsSummary([{ needs: customerNeeds({ ...F, admins_active: 0, member_count: 0, seats_used: 0 }, NOW) }, { needs: customerNeeds({ ...F, root_packages: 0 }, NOW) }, { needs: [] }]);
  assert.deepEqual([s.no_admin, s.single_admin_device], [1, 1]);
  // 管理员电脑台数：没移除、律所根签发、账号是启用的管理员（没账号的按证书角色）
  const dev = (o: Partial<{ revoked: boolean; issuer: string; account: { role: string; status: string } | null; cert_role: string }>) => ({ revoked: false, issuer: "firm_root", account: { role: "admin", status: "active" }, cert_role: "admin", ...o });
  assert.equal(adminDeviceCount([dev({}), dev({ revoked: true }), dev({ issuer: "account_ca" }), dev({ account: { role: "lawyer", status: "active" } }), dev({ account: { role: "admin", status: "disabled" } }), dev({ account: null }), dev({ account: null, cert_role: "lawyer" }), dev({ account: null, cert_role: "node" })]), 2);
});

test("控制台与控制面同一口径：apps/console/domain.js 的 needsFrom 与 customerNeeds 逐条一致（含新两项与旧云端降级）", async () => {
  const { needsFrom, factsOf, NEED, NEED_GROUPS } = await mod("apps/console/domain.js");
  const cases: CustomerFacts[] = [
    F,
    { ...F, admins_active: 0, member_count: 0, seats_used: 0 },
    { ...F, admin_devices: 1 },
    { ...F, admins_active: 0, admin_devices: 1 },
    { ...F, root_packages: 0 },
    { ...F, root_holders: 0, root_packages: 0 },
    { ...F, root_holders: 2, root_packages: 0 },
    { ...F, admin_devices: 0, root_holders: 0, root_packages: 0 },
    { ...F, admins_active: 0, accounts_required: false },
    { ...F, admins_active: 0, root_enrolled: false, status: "pending" },
    { ...F, kind: "personal", admins_active: 0, admin_devices: 1 },
    { ...F, status: "expired", subscription_until: "2026-11-01T00:00:00Z", admins_active: 0 },
    { ...F, status: "terminated", admins_active: 0, admin_devices: 1 },
    { ...F, admin_devices: 0 },
    { ...F, paused: "allowance", admins_active: 0, pending_joins: 2 },
  ];
  for (const f of cases) assert.deepEqual(needsFrom(f, NOW), customerNeeds(f, NOW), JSON.stringify(f));
  // 旧云端：客户行没有 admins_active / admin_devices → factsOf 不带这两项 → 两项都不判
  const old = factsOf({ kind: "team", status: "active", created_via: "ops", subscription_until: F.subscription_until, seats: 5, seats_used: 0, member_count: 0, root_enrolled: true, accounts_required: true });
  assert.equal("admins_active" in old || "admin_devices" in old, false);
  assert.deepEqual(needsFrom(old, NOW), customerNeeds(old, NOW));
  assert.deepEqual(needsFrom(old, NOW), []);
  // 说法与入口：没有管理员直达“订阅与账单 → 开通”栏；只有一台管理员电脑写明后果与要客户做什么
  assert.deepEqual([NEED.no_admin.text(), NEED.no_admin.tab, NEED.no_admin.anchor, NEED.no_admin.group], ["已开通但没有管理员账号", "subscription", "activation", "noadmin"]);
  assert.ok(NEED_GROUPS.some(([g, , tone]: string[]) => g === "noadmin" && tone === "danger"), "客户页一排信号里有“没有管理员”");
  // 控制台评审 P2-2：后果的长说明只在“负责人”卡下写一次（SINGLE_ADMIN_DEVICE_TIP）；“要处理的事”里是短句；P2-11：归到“律所根未备份”信号（可筛）
  const { SINGLE_ADMIN_DEVICE_TIP } = await mod("apps/console/domain.js");
  assert.equal(SINGLE_ADMIN_DEVICE_TIP, "律所根只在一台电脑上：那台电脑丢失或损坏，全所将无法确认新电脑、可能续不了期。请提醒客户在持有律所根的电脑上导出整机恢复包、离线另存一份");
  assert.equal(NEED.single_admin_device.hint, "提醒客户在持有律所根的电脑上导出整机恢复包、离线另存一份（后果见“负责人”卡）");
  assert.equal(NEED.single_admin_device.group, "root");
  assert.ok(NEED_GROUPS.some(([g, label]: string[]) => g === "root" && label === "律所根未备份"), "客户页一排信号里有“律所根未备份”");
  assert.deepEqual([NEED.single_admin_device.label, NEED.single_admin_device.text(1), NEED.single_admin_device.text(null)], ["律所根未备份", "律所根只在一台电脑上，未导出恢复包", "律所根只在一台电脑上，备份情况未知"]);
});

/** 运营开通 → 开通专员发码 → 负责人凭码注册（创始管理员账号）→ 律所根登记 → 律所根签发的管理员电脑登记（与 b62 用例同一流程） */
async function opsFirm(tid: string, email: string) {
  ok(await ops("op_7501", "POST", "/v1/ops/tenants", { tid, name: `${tid} 律所`, edition: "firm", seats: 3 }), "开通");
  const code = ok(await ops("op_7504", "POST", `/v1/ops/tenants/${tid}/activation-codes`, { member_slug: "boss" }), "发码").json.code as string;
  const reg = await call(base, "POST", "/v1/auth/register", { email, password: PW, name: "王主任", code });
  assert.equal(reg.status, 200, reg.text);
  const fr = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, fr.publicKeyPem, ts), fr.privateKeyPem).toString("base64url");
  assert.equal((await call(base, "POST", "/v1/enroll", { tid, root_public_key_pem: fr.publicKeyPem, ts, proof, activation_id: reg.json.onboarding.claim.activation_id, claim_secret: reg.json.onboarding.claim.claim_secret })).status, 200);
  const memberId = `usr_${tid.slice(4)}_boss`;
  const certFor = (n: number) => {
    const k = generateDeviceKeys();
    const deviceId = accountDeviceId(tid.slice(4), "boss", n);
    const cert = issueDeviceCertificate(fr.privateKeyPem, { certId: `c_${tid}_${n}`, memberId, deviceId, role: "admin", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400_000 * 365).toISOString() });
    return { k, deviceId, cert };
  };
  const d1 = certFor(1);
  const raw = JSON.stringify({ tid, cert: d1.cert });
  const h = signDeviceRequest({ method: "POST", path: "/v1/devices/register", body: raw, tid, deviceId: d1.deviceId, signPrivateKeyPem: d1.k.signPrivateKeyPem });
  assert.equal((await fetch(`${base}/v1/devices/register`, { method: "POST", headers: { ...h, "content-type": "application/json", "x-kwl-session": reg.json.session_token }, body: raw })).status, 200);
  return { tid, aid: reg.json.account.aid as string, memberId, certFor, d1 };
}

test("真实接口：律所根已登记、一位管理员一台电脑（旧客户端不上报持根）→ 律所根备份情况未知（提示）；加第二台管理员电脑仍提示（第 75 批）；管理员账号都停用 → 没有管理员（列表、汇总、详情一致）", async () => {
  const { needsFrom, factsOf } = await mod("apps/console/domain.js");
  const f = await opsFirm("ten_b74m9a", "boss@b74m9a.example");
  let row = await rowOf(f.tid);
  assert.deepEqual([row.root_enrolled, row.accounts_required, row.admins_active, row.admin_devices], [true, true, 1, 1]);
  assert.deepEqual([row.root_holders, row.root_packages], [0, 0], "这里的登记不带持根上报（相当于旧客户端）");
  assert.deepEqual(row.needs.filter((n: { code: string }) => n.code === "single_admin_device" || n.code === "no_admin"), [{ code: "single_admin_device", level: "info", count: null }]);
  // 第二台律所根签发的管理员电脑（同一负责人的另一台）：律所根仍只在一台上——第 75 批起仍提示（旧口径在这里消失，是漏报）
  const d2 = f.certFor(2);
  cp.ops.tenant(f.tid)!.devices.set(d2.deviceId, { cert: d2.cert, registered_at: new Date().toISOString(), revoked_at: null });
  row = await rowOf(f.tid);
  assert.equal(row.admin_devices, 2);
  assert.ok(codes(row).includes("single_admin_device"));
  cp.ops.revokeDevice(f.tid, d2.deviceId);
  row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, codes(row).includes("single_admin_device")], [1, true]);
  // 详情：同一组计数；控制台按详情推的“要处理的事”与列表一致
  let d = ok(await ops("op_7501", "GET", `/v1/ops/tenants/${f.tid}`), "详情").json;
  assert.deepEqual([d.tenant.admins_active, d.tenant.admin_devices, d.tenant.root_enrolled], [1, 1, true]);
  assert.deepEqual(needsFrom(factsOf(d.tenant, { pending_joins: d.join_requests.length, founder_codes_open: 0 }), Date.now()), row.needs);
  assert.equal(d.activation_reset.allowed, false, "有管理员：不能重置开通");

  // 唯一的管理员账号被停用（直接改状态，模拟最后管理员保护之前就停用的存量）：没有启用的管理员 → 没有管理员（danger）；他的电脑不再算管理员电脑
  const acc = cp.ops.account("boss@b74m9a.example")!;
  acc.status = "disabled";
  row = await rowOf(f.tid);
  assert.deepEqual([row.admins_active, row.admin_devices], [0, 0]);
  assert.deepEqual(row.needs.filter((n: { code: string }) => n.code === "no_admin"), [{ code: "no_admin", level: "danger", count: null }]);
  d = ok(await ops("op_7501", "GET", `/v1/ops/tenants/${f.tid}`), "详情").json;
  assert.deepEqual(needsFrom(factsOf(d.tenant, { pending_joins: d.join_requests.length, founder_codes_open: 0 }), Date.now()), row.needs, "详情与列表同一判定");
  assert.deepEqual([d.activation_reset.allowed, d.activation_reset.reason], [false, "has_admin"], "有停用的管理员：重置开通不适用（控制台按原因写下一步：启用停用的管理员）");
  acc.status = "active";
  assert.ok(!codes(await rowOf(f.tid)).includes("no_admin"), "启用后消失");
});

test("真实接口：卡死律所（律所根已登记、从没有管理员账号）→ 没有管理员（danger）；汇总计数；控制台逐行同口径；重置开通后回到待开通、不再报", async () => {
  const { needsFrom, factsOf } = await mod("apps/console/domain.js");
  ok(await ops("op_7501", "POST", "/v1/ops/tenants", { tid: "ten_b74m9b", name: "卡住律所", edition: "firm", seats: 2 }), "开通");
  // 造出卡死：律所根已登记（负责人在登录页“使用开通码”开通、没注册账号——见 FX7 QB-7）
  cp.ops.tenant("ten_b74m9b")!.root_public_key_pem = generateFirmRoot().publicKeyPem;
  const list = ok(await ops("op_7501", "GET", "/v1/ops/customers"), "客户聚合").json;
  const row = list.customers.find((c: { tid: string }) => c.tid === "ten_b74m9b");
  assert.deepEqual([row.status, row.admins_active, row.admin_devices, row.root_holders], ["active", 0, 0, 0]);
  assert.deepEqual(row.needs, [{ code: "no_admin", level: "danger", count: null }]);
  assert.ok(list.summary.needs.no_admin >= 1, "汇总按客户家数");
  assert.equal(list.summary.needs.no_admin, list.customers.filter((c: { needs: { code: string }[] }) => codes(c).includes("no_admin")).length);
  // 每一行：控制台由客户行推的与控制面给的逐条一致（新云端客户行就带 admins_active / admin_devices）
  for (const c of list.customers) assert.deepEqual(needsFrom(factsOf(c), Date.now()), c.needs, c.tid);
  // 没有 account.read 的财务也看得到这一项（只是计数，不含姓名）
  const fin = ok(await ops("op_7502", "GET", "/v1/ops/customers"), "财务").json.customers.find((c: { tid: string }) => c.tid === "ten_b74m9b");
  assert.ok(codes(fin).includes("no_admin"));
  // 详情：可重置（FX7 的入口）
  const d = ok(await ops("op_7501", "GET", "/v1/ops/tenants/ten_b74m9b"), "详情").json;
  assert.deepEqual([d.activation_reset.allowed, d.tenant.admins_active], [true, 0]);
  // 重置开通（客户运营、要复核）：回到待开通，不再报“没有管理员”
  ok(await ops("op_7501", "POST", "/v1/ops/tenants/ten_b74m9b/activation-reset", { confirm: "ten_b74m9b" }), "重置开通");
  const after1 = await rowOf("ten_b74m9b");
  assert.deepEqual([after1.status, codes(after1)], ["pending", ["activation_code_missing"]]);
});
