/**
 * 第 75 批（V49，S-4，连带 S-3 方案 A 的云端可见性）：运营控制台按“律所根持有台数”判律所根单点风险，不再按“管理员电脑台数”。
 *
 * 云端原先不知道律所根在哪台电脑上（律所根私钥从不上传；第 74 批 FX9 的“已导出恢复包”只记在本机）。现在持根电脑随设备登记上报：
 * firm_root = { packaged, sig }——律所根私钥对 firmRootHeldBytes(tid, device_id, packaged) 的签名（控制面用已登记的根公钥核对），packaged = 导出过几份带律所根的恢复包。
 * 只有计数，不含内容。控制面据此给出 root_holders（在用、证明有效的持根电脑台数）与 root_packages（其中最多的导出份数）。
 *
 * - 证明对：记下（份数变了或换一天才改写）；证明不对、别的电脑重放、没报（不持有或客户端较旧）：当没报，清掉旧记录；移除的电脑不算；
 * - 判定：持根已上报且只在 1 台、没导出过 → 提示（count 1）；导出过或 2 台以上 → 不提示；还没有持根上报但有管理员电脑 → 备份情况未知（count null）；
 * - 两位管理员各一台电脑、律所根没备份：提示（第 74 批的“管理员电脑 = 1 台才报”在这里漏报）；
 * - 控制台 needsFrom / factsOf 与控制面逐行一致；客户详情给出同一组计数。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sign } from "node:crypto";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, SoftwareSigner } from "@zr-legal/keys";
import { enrollProofBytes, firmRootHeldBytes, signDeviceRequest } from "@zr-legal/firm-trust";
import { accountDeviceId, createControlPlane, devControlPlaneKeys, type ControlPlane } from "../src/index.ts";
import { rootHolding } from "../src/ops-customers.ts";
import { call, devStaffOf, staffClient } from "./staff-fixture.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const mod = async (rel: string): Promise<any> => import(pathToFileURL(join(root, rel)).href);
const PW = "Lawyer2026secure";
let cp: ControlPlane;
let base = "";
const ops = staffClient(() => base);
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b75-root-holding-secret-000000000000", devStaff: devStaffOf({ op_7511: ["operator"], op_7514: ["issuer"] }), opsAccessLog: () => {} });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const ok = <T extends { status: number; text: string }>(r: T, what: string) => (assert.equal(r.status, 200, `${what}：${r.text}`), r);
const rowOf = async (tid: string) => (ok(await ops("op_7511", "GET", "/v1/ops/customers"), "客户聚合").json.customers as any[]).find((c) => c.tid === tid);
const rootNeed = (row: { needs: { code: string; level?: string; count?: number | null }[] }) => row.needs.filter((n) => n.code === "single_admin_device");

/** 运营开通的律所版：负责人凭码注册 → 律所根登记；律所根签发的管理员电脑由 dev(n, member) 造，register(d, body) 登记。 */
async function firm(tid: string) {
  ok(await ops("op_7511", "POST", "/v1/ops/tenants", { tid, name: `${tid} 律所`, edition: "firm", seats: 3 }), "开通");
  const code = ok(await ops("op_7514", "POST", `/v1/ops/tenants/${tid}/activation-codes`, { member_slug: "boss" }), "发码").json.code as string;
  const reg = await call(base, "POST", "/v1/auth/register", { email: `boss@${tid.replace(/_/g, "")}.example`, password: PW, name: "王主任", code });
  assert.equal(reg.status, 200, reg.text);
  const fr = generateFirmRoot();
  const ts = Date.now();
  const proof = sign(null, enrollProofBytes(tid, fr.publicKeyPem, ts), fr.privateKeyPem).toString("base64url");
  assert.equal((await call(base, "POST", "/v1/enroll", { tid, root_public_key_pem: fr.publicKeyPem, ts, proof, activation_id: reg.json.onboarding.claim.activation_id, claim_secret: reg.json.onboarding.claim.claim_secret })).status, 200);
  const dev = (n: number, slug = "boss") => {
    const k = generateDeviceKeys();
    const deviceId = accountDeviceId(tid.slice(4), slug, n);
    const cert = issueDeviceCertificate(fr.privateKeyPem, { certId: `c_${tid}_${slug}_${n}`, memberId: `usr_${tid.slice(4)}_${slug}`, deviceId, role: "admin", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 1000).toISOString(), expiresAt: new Date(Date.now() + 86400_000 * 365).toISOString() });
    return { k, deviceId, cert };
  };
  /** 持根上报（用律所根私钥签；key 可换成别的私钥造假证明）。 */
  const report = (deviceId: string, packaged: number, key = fr.privateKeyPem) => ({ packaged, sig: new SoftwareSigner(key).signSync(firmRootHeldBytes(tid, deviceId, packaged)) });
  const register = async (d: ReturnType<typeof dev>, extra: Record<string, unknown> = {}, session?: string) => {
    const raw = JSON.stringify({ tid, cert: d.cert, client: { version: "0.14.0" }, ...extra });
    const h = signDeviceRequest({ method: "POST", path: "/v1/devices/register", body: raw, tid, deviceId: d.deviceId, signPrivateKeyPem: d.k.signPrivateKeyPem });
    const r = await fetch(`${base}/v1/devices/register`, { method: "POST", headers: { ...h, "content-type": "application/json", ...(session ? { "x-kwl-session": session } : {}) }, body: raw });
    assert.equal(r.status, 200, await r.text());
  };
  return { tid, fr, dev, report, register, session: reg.json.session_token as string };
}

test("纯函数 rootHolding：只数没移除、上报过的；份数取最多的那台", () => {
  assert.deepEqual(rootHolding([]), { root_holders: 0, root_packages: 0 });
  assert.deepEqual(
    rootHolding([
      { revoked_at: null, root_held: { packaged: 0 } },
      { revoked_at: null },
      { revoked_at: "2026-12-01T00:00:00Z", root_held: { packaged: 5 } },
      { revoked_at: null, root_held: { packaged: 2 } },
    ]),
    { root_holders: 2, root_packages: 2 },
  );
});

test("真实接口：持根电脑上报（律所根签名证明）→ 计数与判定；导出后消失；假证明、重放、不报都当没报；移除的不算", async () => {
  const { needsFrom, factsOf } = await mod("apps/console/domain.js");
  const f = await firm("ten_b75root1");
  const d1 = f.dev(1);
  // 旧客户端：不带持根上报 → 云端不知道 → 备份情况未知
  await f.register(d1, {}, f.session);
  let row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, row.root_holders, row.root_packages], [1, 0, 0]);
  assert.deepEqual(rootNeed(row), [{ code: "single_admin_device", level: "info", count: null }]);
  // 新客户端：持根、没导出过 → 律所根只在一台电脑上、未备份（count 1）
  await f.register(d1, { firm_root: f.report(d1.deviceId, 0) });
  row = await rowOf(f.tid);
  assert.deepEqual([row.root_holders, row.root_packages], [1, 0]);
  assert.deepEqual(rootNeed(row), [{ code: "single_admin_device", level: "info", count: 1 }]);
  const rec = cp.ops.tenant(f.tid)!.devices.get(d1.deviceId)!;
  assert.deepEqual(Object.keys(rec.root_held ?? {}).sort(), ["packaged", "seen_on"], "设备记录只多两项计数元数据");
  // 导出了一份带律所根的恢复包 → 离线另有一份 → 不再提示
  await f.register(d1, { firm_root: f.report(d1.deviceId, 1) });
  row = await rowOf(f.tid);
  assert.deepEqual([row.root_holders, row.root_packages, rootNeed(row).length], [1, 1, 0]);
  // 证明不对（别的私钥签的）→ 当没报、清掉旧记录 → 回到“备份情况未知”
  await f.register(d1, { firm_root: f.report(d1.deviceId, 3, generateFirmRoot().privateKeyPem) });
  row = await rowOf(f.tid);
  assert.deepEqual([row.root_holders, rootNeed(row)[0]?.count], [0, null]);
  assert.equal(cp.ops.tenant(f.tid)!.devices.get(d1.deviceId)!.root_held, undefined);
  // 份数被改（证明签的是 1，报的是 9）→ 当没报
  await f.register(d1, { firm_root: { ...f.report(d1.deviceId, 1), packaged: 9 } });
  assert.equal((await rowOf(f.tid)).root_holders, 0);
  // 第二台管理员电脑重放第一台的证明（绑定设备编号）→ 不算持有
  await f.register(d1, { firm_root: f.report(d1.deviceId, 1) });
  const d2 = f.dev(2);
  await f.register(d2, { firm_root: f.report(d1.deviceId, 1) });
  row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, row.root_holders, row.root_packages], [2, 1, 1]);
  assert.equal(cp.ops.tenant(f.tid)!.devices.get(d2.deviceId)!.root_held, undefined);
  // 持根电脑这次没报（不持有了 / 降级到旧客户端）→ 清掉
  await f.register(d1, {});
  assert.equal((await rowOf(f.tid)).root_holders, 0);
  // 移除的持根电脑不算
  await f.register(d1, { firm_root: f.report(d1.deviceId, 0) });
  assert.equal((await rowOf(f.tid)).root_holders, 1);
  cp.ops.revokeDevice(f.tid, d1.deviceId);
  row = await rowOf(f.tid);
  assert.deepEqual([row.root_holders, row.admin_devices], [0, 1]);
  // 控制台逐行同口径
  for (const c of (await ops("op_7511", "GET", "/v1/ops/customers")).json.customers) assert.deepEqual(needsFrom(factsOf(c), Date.now()), c.needs, c.tid);
});

test("真实接口：两位管理员各一台电脑、律所根只在负责人那台上且没备份——提示（第 74 批口径漏报）；客户详情同一组计数", async () => {
  const { needsFrom, factsOf, rootRiskOf } = await mod("apps/console/domain.js");
  const f = await firm("ten_b75root2");
  const boss = f.dev(1);
  await f.register(boss, { firm_root: f.report(boss.deviceId, 0) }, f.session);
  // 第二位管理员（律所根签发的管理员电脑，按证书角色算管理员电脑）：不持有律所根、不报
  const second = f.dev(1, "zhang");
  await f.register(second);
  const row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, row.root_holders, row.root_packages], [2, 1, 0]);
  assert.deepEqual(rootNeed(row), [{ code: "single_admin_device", level: "info", count: 1 }], "旧口径 admin_devices === 1 才报，这里会漏");
  const d = ok(await ops("op_7511", "GET", `/v1/ops/tenants/${f.tid}`), "详情").json;
  assert.deepEqual([d.tenant.admin_devices, d.tenant.root_holders, d.tenant.root_packages], [2, 1, 0]);
  assert.equal(rootRiskOf(d.tenant), "none");
  assert.deepEqual(needsFrom(factsOf(d.tenant, { pending_joins: d.join_requests.length, founder_codes_open: 0 }), Date.now()), row.needs);
  // 负责人导出恢复包后：两位管理员各一台、律所根有离线备份 → 不提示
  await f.register(boss, { firm_root: f.report(boss.deviceId, 1) });
  assert.equal(rootNeed(await rowOf(f.tid)).length, 0);
});

test("真实接口（第 76 批补证 S-4）：两台电脑各持律所根（两位管理员各一台、都没导出）——持根 2 台、不提示；移除其中一台后回到 1 台、提示；控制台逐行同口径", async () => {
  const { needsFrom, factsOf, rootRiskOf } = await mod("apps/console/domain.js");
  const f = await firm("ten_b76root3");
  const boss = f.dev(1);
  await f.register(boss, { firm_root: f.report(boss.deviceId, 0) }, f.session);
  const second = f.dev(1, "li");
  await f.register(second, { firm_root: f.report(second.deviceId, 0) });
  let row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, row.root_holders, row.root_packages], [2, 2, 0]);
  assert.equal(rootNeed(row).length, 0, "律所根在两台电脑上：不是单点");
  const d = ok(await ops("op_7511", "GET", `/v1/ops/tenants/${f.tid}`), "详情").json;
  assert.deepEqual([d.tenant.root_holders, d.tenant.root_packages], [2, 0]);
  assert.equal(rootRiskOf(d.tenant), null, "客户详情律所根一行：两台持有、无单点（\"none\" = 只在一台、没有备份）");
  // 第二台的证明换成第一台的（重放）→ 第二台当没报，回到 1 台、提示
  await f.register(second, { firm_root: f.report(boss.deviceId, 0) });
  row = await rowOf(f.tid);
  assert.deepEqual([row.root_holders, rootNeed(row)[0]?.count], [1, 1]);
  await f.register(second, { firm_root: f.report(second.deviceId, 0) });
  assert.equal((await rowOf(f.tid)).root_holders, 2);
  // 移除负责人那台 → 只剩一台持根、没导出 → 提示
  cp.ops.revokeDevice(f.tid, boss.deviceId);
  row = await rowOf(f.tid);
  assert.deepEqual([row.admin_devices, row.root_holders, row.root_packages], [1, 1, 0]);
  assert.deepEqual(rootNeed(row), [{ code: "single_admin_device", level: "info", count: 1 }]);
  for (const c of (await ops("op_7511", "GET", "/v1/ops/customers")).json.customers) assert.deepEqual(needsFrom(factsOf(c), Date.now()), c.needs, c.tid);
});

// 读律师端 / 内核源码：云端独立仓库（cloud-repo 导出）里没有这些文件，此条只在 monorepo 跑
test("源码：内核随登记上报持根（律所根签名、只有份数）；开通同事之间同步前持根电脑须先导出恢复包；控制台客户详情写律所根一行", { skip: existsSync(join(root, "packages", "kernel", "src", "index.ts")) ? false : "云端独立仓库没有客户端源码（只在 monorepo 跑）" }, async () => {
  const { readFileSync } = await import("node:fs");
  const read = (p: string) => readFileSync(join(root, p), "utf8");
  const k = read("packages/kernel/src/index.ts");
  assert.match(k, /firmRootReportRef = \(\) => \{/);
  assert.match(k, /firmRootHeldBytes\(identity\.tenantId, device\.deviceId, packaged\)/);
  assert.match(k, /reason: "firm_root_backup_required"/);
  const c = read("packages/kernel/src/control-plane/client.ts");
  assert.equal((c.match(/\.\.\.\(fr \? \{ firm_root: fr \} : \{\}\)/g) ?? []).length, 2, "例行登记与重新验证两处");
  const t = read("apps/console/pages/tenants.js");
  assert.match(t, /\["律所根", h\("span"/);
  assert.match(t, /rootRiskOf\(t\) \? h\("div", \{ class: \["banner", "info"\]/);
});
