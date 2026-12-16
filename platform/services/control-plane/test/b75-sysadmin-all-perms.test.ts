/**
 * 第 75 批（A2）：系统管理员 = 全部平台权限（并集自动推导，今后新增的管理权限自动包含）；其他角色不放大；
 * 职责分离兜底（系统管理员开通租户、发开通码一律要复核，访问审计标 sod）；老的系统管理员记录读回即生效（权限不落盘）；
 * 平台人员持全部平台权限也进不了律师端接口，律师账号进不了运营接口；控制台兜底角色表与权限中文名覆盖控制面全部权限。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { OPS_PERMISSIONS } from "@zr-legal/ops-auth";
import { createControlPlane, devControlPlaneKeys, type ControlPlane, type CpOpsAccessRecord } from "../src/index.ts";
import { ALL_PERMISSIONS, CP_EXTRA_PERMISSIONS, permsOf, ROLE_TABLE, rolesProblem, rolesView, sodOverride } from "../src/rbac.ts";
import { call, devStaffOf, STAFF_PW, staffEmail, staffToken } from "./staff-fixture.ts";
import { controlPlaneSource } from "./cp-source.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const serverSrc = controlPlaneSource();
/** 修复前系统管理员缺的 8 个控制面写权限。 */
const WAS_MISSING = ["tenant.manage", "tenant.terminate", "quota.manage", "quota.cap", "account.manage", "account.support", "device.revoke", "activation.issue"];

test("系统管理员 = OPS_PERMISSIONS ∪ CP_EXTRA_PERMISSIONS（并集，不手工列）；补上了此前缺的 8 项", () => {
  const union = [...new Set<string>([...OPS_PERMISSIONS, ...CP_EXTRA_PERMISSIONS])].sort();
  assert.deepEqual([...ALL_PERMISSIONS], union);
  assert.deepEqual(permsOf(["sysadmin"]), union);
  assert.equal(ROLE_TABLE.sysadmin.all, true);
  for (const p of WAS_MISSING) assert.ok(permsOf(["sysadmin"]).includes(p as never), `系统管理员应有 ${p}`);
  // 与别的角色叠加也还是全部（不重复）
  assert.deepEqual(permsOf(["sysadmin", "viewer"]), union);
  const view = rolesView().find((r) => r.id === "sysadmin")!;
  assert.deepEqual([view.all, view.perms.length], [true, union.length]);
  assert.deepEqual(rolesView().filter((r) => r.all).map((r) => r.id), ["sysadmin"], "只有系统管理员是全部权限");
});

test("今后新增的管理功能自动归系统管理员：控制面源码里每个路由所需权限、每处按权限裁剪的判断都在全部权限之内", () => {
  const found = new Set<string>();
  const PERM = /"((?:tenant|account|usage|billing|route|system|staff|settings|price|registration|quota|plan|device|activation|support|relay)\.[a-z_]+)"/;
  for (const m of serverSrc.matchAll(/perm:\s*([^,\n]{0,80})/g)) for (const x of m[1]!.matchAll(new RegExp(PERM, "g"))) found.add(x[1]!);
  for (const m of serverSrc.matchAll(/\},\s*"([a-z]+\.[a-z_]+)"\)/g)) if (PERM.test(`"${m[1]}"`)) found.add(m[1]!);
  for (const m of serverSrc.matchAll(/perms\.includes\("([a-z]+\.[a-z_]+)"\)/g)) found.add(m[1]!);
  for (const p of WAS_MISSING) assert.ok(found.has(p), `扫描应能找到 ${p}（扫描规则失效）`);
  const sys = new Set(permsOf(["sysadmin"]));
  for (const p of found) assert.ok(sys.has(p as never), `路由要 ${p}，系统管理员必须有`);
});

test("其他角色不放大：与修复前逐项一致；职责分离（客户运营 ⟂ 开通专员）照旧", () => {
  const READS = ["tenant.read", "account.read", "usage.read", "billing.read", "route.read", "system.read", "registration.read"];
  const was: Record<string, string[]> = {
    operator: ["tenant.manage", "tenant.terminate", "quota.manage", "quota.cap", "plan.manage", "price.manage", "registration.manage", "account.manage", "account.support", "device.revoke", "tenant.read", "account.read", "usage.read", "billing.read", "route.read", "registration.read", "billing.manage"],
    issuer: ["activation.issue", "tenant.read", "account.read"],
    // V55 D5：财务新增一项“管理合同与结算单”（录合同、出结算单、登记开票与收款）；其余不变
    finance: ["tenant.read", "usage.read", "billing.read", "billing.manage"],
    support: ["account.support", "tenant.read", "account.read", "usage.read", "registration.read"],
    viewer: READS,
  };
  for (const [r, perms] of Object.entries(was)) assert.deepEqual(permsOf([r]), [...perms].sort(), r);
  assert.match(rolesProblem(["operator", "issuer"])!, /职责分离/);
  assert.equal(rolesProblem(["sysadmin"]), null);
  // 兜底只在同时持有两端时生效：系统管理员是；客户运营、开通专员都不是
  assert.deepEqual([sodOverride(permsOf(["sysadmin"]), "tenant.manage"), sodOverride(permsOf(["sysadmin"]), "activation.issue"), sodOverride(permsOf(["sysadmin"]), "quota.manage")], [true, true, false]);
  assert.deepEqual([sodOverride(permsOf(["operator"]), "tenant.manage"), sodOverride(permsOf(["issuer"]), "activation.issue"), sodOverride(permsOf(["sysadmin"]), null)], [false, false, false]);
});

test("控制台：兜底角色表里系统管理员覆盖控制面全部权限，每个权限都有中文名；其余角色与控制面同表", async () => {
  const d = await import(pathToFileURL(join(root, "apps/console/domain.js")).href);
  for (const p of ALL_PERMISSIONS) assert.ok(typeof d.PERM_LABEL[p] === "string", `控制台缺权限中文名：${p}`);
  const sys = d.PLATFORM_ROLES.find((r: { id: string }) => r.id === "sysadmin");
  assert.equal(sys.all, true);
  assert.deepEqual([...sys.perms].sort(), [...ALL_PERMISSIONS]);
  for (const r of d.PLATFORM_ROLES.filter((x: { id: string }) => x.id !== "sysadmin")) assert.deepEqual([...r.perms].sort(), permsOf([r.id]), r.id);
  // 控制台评审 P2-6：只读员没有“人员与权限”（staff.manage），说明不写“看全部 / 全部只读”；控制面与控制台同一句
  const viewer = d.PLATFORM_ROLES.find((r: { id: string }) => r.id === "viewer");
  assert.equal(permsOf(["viewer"]).includes("staff.manage" as never), false);
  assert.equal(ROLE_TABLE.viewer.note, "看客户、用户、用量、计费、路由、系统与注册记录，不能改；不含人员与权限");
  assert.equal(viewer.description, ROLE_TABLE.viewer.note);
});

// ─── 真实 HTTP（进程内控制面） ───
let cp: ControlPlane;
let base = "";
const access: CpOpsAccessRecord[] = [];
const saved: string[] = [];
before(async () => {
  cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys(),
    serviceSecret: "b75-sysadmin-all-perms-secret-0001",
    stateStore: { load: () => null, save: (j) => void saved.push(j) },
    opsAccessLog: (r) => void access.push(r),
    devStaff: devStaffOf({ op_7501: ["sysadmin"], op_7502: ["viewer"], op_7503: ["finance"], op_7504: ["operator"], op_7505: ["issuer"], op_7506: ["support"] }),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
});
after(async () => {
  cp.server.closeAllConnections();
  await new Promise<void>((r) => cp.server.close(() => r()));
});
const as = (token: string) => ({ authorization: `Bearer ${token}` });

test("只有系统管理员角色的人员：此前被拒的 26 个运营写接口全部过鉴权；开通与发码要复核且审计标 sod；危险操作照旧要复核", { timeout: 60_000 }, async () => {
  const raw = await staffToken(base, staffEmail("op_7501"), { reauth: false });
  const me = (await call(base, "GET", "/v1/auth/me", undefined, as(raw))).json.account;
  assert.deepEqual([me.roles, me.perms], [["sysadmin"], [...ALL_PERMISSIONS]]);
  // 未复核：开通（职责分离兜底）、终止（危险权限）要复核；加量不要
  const tid = "ten_b75sys";
  const noRe = await call(base, "POST", "/v1/ops/tenants", { tid, edition: "team", seats: 3, name: "系统管理员开通" }, as(raw));
  assert.deepEqual([noRe.status, noRe.json.error.code], [401, "reauth_required"]);
  assert.ok(access.some((r) => r.action === "tenant.create" && r.result === "rejected:reauth_required" && r.sod === "admin_override"));

  const S = await staffToken(base, staffEmail("op_7501"));
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await call(base, method, path, body, as(S));
    assert.equal(r.status, 200, `${method} ${path} → ${r.status} ${r.text}`);
    return r.json;
  };
  const passes = async (method: string, path: string, body?: unknown) => {
    const r = await call(base, method, path, body ?? {}, as(S));
    assert.ok(!(r.status === 403 && r.json?.error?.code === "perm_denied") && r.status !== 401, `${method} ${path} 应过鉴权：${r.status} ${r.text}`);
    return r;
  };
  await ok("POST", "/v1/ops/tenants", { tid, edition: "team", seats: 3, name: "系统管理员开通" });
  const code = await ok("POST", `/v1/ops/tenants/${tid}/activation-codes`, {});
  const acc = await ok("POST", "/v1/ops/accounts", { tid, email: "founder@b75sys.example", name: "创始管理员", role: "admin" });
  const aid = acc.account.aid as string;
  await ok("POST", `/v1/ops/tenants/${tid}/renew`, { days: 30 });
  await ok("POST", `/v1/ops/tenants/${tid}/plan`, { seats: 4 });
  await ok("POST", `/v1/ops/tenants/${tid}/accounts-required`, { required: true });
  await ok("POST", `/v1/ops/tenants/${tid}/boost`, { pct: 10 });
  await ok("POST", `/v1/ops/tenants/${tid}/cap`, { cap_pct: 80 });
  await ok("POST", `/v1/ops/tenants/${tid}/cap/clear`, {});
  await ok("POST", `/v1/ops/accounts/${aid}/limits`, { device_limit: 2 });
  await ok("POST", `/v1/ops/accounts/${aid}/reset-code`, {});
  await ok("POST", `/v1/ops/accounts/${aid}/sessions/revoke`, {});
  await ok("POST", `/v1/ops/accounts/${aid}/disable`, { reason: "验证" });
  await ok("POST", `/v1/ops/accounts/${aid}/enable`, {});
  // 以下几个业务上不成立（没有这台电脑 / 不是个人工作室 / 还没完成开通），但都已过了权限与复核
  for (const [m, p, b] of [
    ["POST", `/v1/ops/accounts/${aid}/devices/dev_none/signout`],
    ["POST", `/v1/ops/tenants/${tid}/devices/dev_none/revoke`],
    ["POST", `/v1/ops/tenants/${tid}/seats/${aid}/assign`],
    ["POST", `/v1/ops/tenants/${tid}/seats/sea_none/revoke`],
    ["POST", `/v1/ops/tenants/${tid}/invites`, { role: "lawyer" }],
    ["POST", `/v1/ops/tenants/${tid}/members/${aid}/role`, { role: "partner" }],
    ["POST", `/v1/ops/tenants/${tid}/upgrade-team`],
    ["POST", `/v1/ops/tenants/${tid}/invites/tiv_AAAAAAAAAAAAAAAA/revoke`],
    ["POST", `/v1/ops/tenants/${tid}/members/${aid}/remove`],
    ["POST", `/v1/ops/tenants/${tid}/points`, { points: 1 }],
  ] as [string, string, unknown?][])
    await passes(m, p, b);
  await ok("POST", `/v1/ops/tenants/${tid}/activation-codes/${code.activation_id}/revoke`, {});
  await passes("POST", `/v1/ops/tenants/${tid}/activation-reset`);
  await ok("POST", `/v1/ops/tenants/${tid}/terminate`, {});
  // 访问审计：先 requested 后 ok；开通与发码 / 作废码标 sod，其他不标
  const mine = access.filter((r) => r.operator === me.aid && r.tid === tid);
  const sodActs = new Set(mine.filter((r) => r.sod === "admin_override").map((r) => r.action));
  assert.deepEqual([...sodActs].sort(), ["activation.issue", "activation.revoke", "license.renew", "accounts.policy", "plan.change", "tenant.activation_reset", "tenant.create", "workspace.upgrade_team"].sort());
  for (const a of ["tenant.create", "activation.issue", "quota.boost", "account.disable", "license.terminate"]) {
    assert.ok(mine.some((r) => r.action === a && r.result === "requested"), `${a} 先记 requested`);
    assert.ok(mine.some((r) => r.action === a && r.result === "ok"), `${a} 记 ok`);
  }
  assert.ok(!mine.some((r) => r.action === "quota.boost" && r.sod), "与职责分离无关的操作不标 sod");
  // 律所可见的流水：执行者是人员编号（不记邮箱）
  const audit = (await call(base, "GET", `/v1/ops/tenants/${tid}/audit`, undefined, as(S))).json;
  assert.ok(audit.records.some((r: { action: string; actor: { kind: string; id: string } }) => r.action === "account.disable" && r.actor.kind === "ops" && r.actor.id === me.aid));
});

test("复核过期：系统管理员的危险操作与开通照旧被拦（401 reauth_required），非危险写操作不拦", async () => {
  const raw = await staffToken(base, staffEmail("op_7501"), { reauth: false });
  await call(base, "POST", "/v1/ops/tenants", { tid: "ten_b75re", edition: "team", seats: 1 }, as(await staffToken(base, staffEmail("op_7504"))));
  for (const [p, b] of [["/v1/ops/tenants/ten_b75re/terminate", {}], ["/v1/ops/tenants/ten_b75re/activation-codes", {}], ["/v1/ops/staff", { email: "x75@csi.example.cn", name: "x", roles: ["viewer"] }], ["/v1/ops/tenants/ten_b75re/cap/clear", {}]] as const) {
    const r = await call(base, "POST", p, b, as(raw));
    assert.deepEqual([r.status, r.json.error.code], [401, "reauth_required"], p);
  }
  assert.equal((await call(base, "POST", "/v1/ops/tenants/ten_b75re/boost", { pct: 10 }, as(raw))).status, 200);
});

test("其他角色经真实接口不放大：只读、财务、客服、开通专员被拒；客户运营开通不需复核（不涉兜底）", async () => {
  const tok = async (who: string) => staffToken(base, staffEmail(who));
  const V = await tok("op_7502");
  const F = await tok("op_7503");
  const O = await tok("op_7504");
  const I = await tok("op_7505");
  const U = await tok("op_7506");
  const deny = async (t: string, m: string, p: string, need: string, b: unknown = {}) => {
    const r = await call(base, m, p, m === "GET" ? undefined : b, as(t));
    assert.deepEqual([r.status, r.json?.error?.code, r.json?.error?.need], [403, "perm_denied", need], `${m} ${p}`);
  };
  for (const t of [V, F, U, I]) {
    await deny(t, "POST", "/v1/ops/tenants", "tenant.manage", { tid: "ten_b75no", edition: "team", seats: 1 });
    await deny(t, "POST", "/v1/ops/tenants/ten_b75re/boost", "quota.manage", { pct: 10 });
    await deny(t, "GET", "/v1/ops/staff", "staff.manage");
    await deny(t, "PUT", "/v1/ops/settings", "settings.manage");
  }
  for (const t of [V, F, U]) await deny(t, "POST", "/v1/ops/tenants/ten_b75re/activation-codes", "activation.issue");
  await deny(O, "POST", "/v1/ops/tenants/ten_b75re/activation-codes", "activation.issue");
  await deny(I, "POST", "/v1/ops/tenants/ten_b75re/renew", "tenant.manage", { days: 30 });
  const meV = (await call(base, "GET", "/v1/auth/me", undefined, as(V))).json.account;
  assert.deepEqual(meV.perms, permsOf(["viewer"]));
  // 客户运营没有发码权限，开通不是兜底情形：不复核也能开通（行为与修复前相同）
  const rawO = await staffToken(base, staffEmail("op_7504"), { reauth: false });
  assert.equal((await call(base, "POST", "/v1/ops/tenants", { tid: "ten_b75op", edition: "team", seats: 1 }, as(rawO))).status, 200);
  assert.ok(!access.some((r) => r.action === "tenant.create" && r.tid === "ten_b75op" && r.sod));
});

test("边界：平台人员（全部平台权限）进不了律师端与律所策略接口；律师账号进不了运营接口", async () => {
  const S = await staffToken(base, staffEmail("op_7501"));
  for (const p of ["/v1/firm/members", "/v1/firm/overview", "/v1/firm/devices", "/v1/firm/usage/records", "/v1/me/usage"]) {
    const r = await call(base, "GET", p, undefined, as(S));
    assert.deepEqual([r.status, r.json.error.code], [403, "member_only"], p);
  }
  for (const [m, p] of [["GET", "/v1/drafts"], ["PUT", "/v1/anon-matters/m1"]] as const) {
    const r = await call(base, m, p, m === "GET" ? undefined : { anon: "m1" }, as(S));
    assert.equal(r.status, 401, `${m} ${p} 要律所设备签名`);
  }
  // 律师账号（由系统管理员代建的创始管理员）设好密码后登录网页：运营接口一律 staff_required
  const acc = (await call(base, "POST", "/v1/ops/accounts", { tid: "ten_b75op", email: "boss@b75op.example", name: "负责人", role: "admin" }, as(S))).json;
  assert.equal((await call(base, "POST", "/v1/auth/password-reset/confirm", { email: "boss@b75op.example", code: acc.setup_code, password: "Member-Probe-2026x" })).status, 200);
  const ml = await call(base, "POST", "/v1/auth/login", { email: "boss@b75op.example", password: "Member-Probe-2026x", client: { platform: "web" } });
  assert.equal(ml.status, 200, ml.text);
  for (const [m, p] of [["GET", "/v1/ops/tenants"], ["GET", "/v1/ops/roles"], ["POST", "/v1/ops/tenants"]] as const) {
    const r = await call(base, m, p, m === "GET" ? undefined : { tid: "ten_b75m", edition: "team", seats: 1 }, as(ml.json.session_token));
    assert.deepEqual([r.status, r.json.error.code], [403, "staff_required"], `${m} ${p}`);
  }
});

test("老的系统管理员记录平滑生效：权限不落盘（只存角色），读回状态即按新表算全部权限，不需迁移", async () => {
  assert.ok(saved.length > 0);
  const last = JSON.parse(saved.at(-1)!);
  const staff = (last.staff ?? []) as Record<string, unknown>[];
  const sys = staff.find((x) => x.email === staffEmail("op_7501"))!;
  assert.deepEqual([sys.roles, "perms" in sys], [["sysadmin"], false]);
  // 模拟“升级前建的系统管理员”：把落盘记录改回只有引导时的样子（角色 sysadmin，别的字段照旧），另起一个实例读回
  const cp2 = createControlPlane({ consoleMfa: "off", upstreamReview: "off", keys: devControlPlaneKeys(), serviceSecret: "b75-sysadmin-all-perms-secret-0001", stateStore: { load: () => saved.at(-1)!, save: () => {} } });
  await new Promise<void>((r) => cp2.server.listen(0, "127.0.0.1", () => r()));
  try {
    const b2 = `http://127.0.0.1:${(cp2.server.address() as AddressInfo).port}`;
    const login = await call(b2, "POST", "/v1/auth/login", { email: staffEmail("op_7501"), password: STAFF_PW, client: { platform: "web" } });
    assert.equal(login.status, 200, login.text);
    const me = (await call(b2, "GET", "/v1/auth/me", undefined, as(login.json.session_token))).json.account;
    assert.deepEqual(me.perms, [...ALL_PERMISSIONS]);
  } finally {
    cp2.server.closeAllConnections();
    await new Promise<void>((r) => cp2.server.close(() => r()));
  }
});

test("控制面源码：运营路由不按角色名放行（角色名只出现在人员管理的约束与引导里）", () => {
  const lines = serverSrc.split("\n").filter((l) => /roles\.includes\("(?:operator|issuer|finance|support|viewer)"\)/.test(l));
  assert.deepEqual(lines, [], "功能显隐与放行只按权限");
});

test("控制台评审 P2-10：访问审计里被拒的记录带上路径里的租户编号（以前 tid: null，查不出冲哪家客户来的）；请求体里的拿不到就是 null", async () => {
  const V = await staffToken(base, staffEmail("op_7502")); // 只读员：没有 tenant.manage
  const n0 = access.length;
  const r = await call(base, "PUT", "/v1/ops/tenants/ten_b75deny/internal", { internal: true }, as(V));
  assert.deepEqual([r.status, r.json.error.code], [403, "perm_denied"]);
  const rec = access.slice(n0).find((x) => x.action === "tenant.internal_set");
  assert.ok(rec, "拒绝也记一条");
  // 控制台评分第二轮 P3-D：路径里能定的对象也写上（与放行时同一个对象）
  assert.deepEqual([rec!.tid, rec!.target, rec!.result], ["ten_b75deny", "ten_b75deny", "rejected:perm_denied"]);
  // 开通（租户编号在请求体里）：鉴权前不解析请求体——拒绝记录的 tid 是 null
  const n1 = access.length;
  const c = await call(base, "POST", "/v1/ops/tenants", { tid: "ten_b75deny2", edition: "team", seats: 1, name: "只读员开通" }, as(V));
  assert.equal(c.status, 403);
  const rc = access.slice(n1).find((x) => x.action === "tenant.create");
  assert.deepEqual([rc?.tid, rc?.result], [null, "rejected:perm_denied"]);
});
