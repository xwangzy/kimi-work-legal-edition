/**
 * 第 74 批（V48）安全审查（09，SR-P1-1 / SR-P2-1 / SR-P2-5）的回归：“负责人已删除”只认负责人设备签名的删除声明（D-330 第 2 条）。
 * 真实控制面 + 真实中继，两台电脑：甲（负责人、同步管理）与乙（一起办）。正常路径（甲经内核删除、乙核验通过转只读）见 b74-relay-delete；这里是攻击与异常：
 *
 * S1 改过的客户端（或被攻破的中继）用一份无效的声明删掉中软上的副本：乙核验不过 → “中软上的副本被异常删除（原因未确认）”——
 *    不转只读、不给删本机副本、照常可写，发件按可恢复退避；运营 7 天内撤销删除后，乙“立即同步”即恢复、告警消失。
 *    FX3（SR2-P3-1）起中继核对声明的作者设备 = 请求凭据的设备：**非负责人**（乙）签的声明拿甲的凭据删，中继直接 400 statement_mismatch；
 *    这里改用“甲签的、被改动过的声明”（过得了中继的绑定、签名不再可验）走同事一侧的流程；非负责人声明的核验结果（author_not_owner）照旧用纯函数核；
 * S2 负责人签的、但是**另一个事项**的声明 → 中继拒收（FX3，事项编号不符）；同事电脑核验同样不过（wrong_matter）；
 * S3 别的律所的设备签的声明（证书不是本所律所根签发）→ 核验不过（signature）；
 * S4 中软上没有登记过的事项删除也留墓碑：乙之后的待发段 410，事项不会在中软上被乙重新建起来（SR-P2-1）；
 * S5 残余（如实）：负责人删除前刚改过成员、乙还没收到那条成员事件——声明的链头乙不认识，按“原因未确认”处理（安全方向）；
 * S6 0.12.0 内核遇到 deleted 种类的成员事件：核验不通过、计入“核验不通过”的条数，不抛错、不影响同一批的其他事件（e885a24f 原样代码实测；浅克隆时跳过）；
 * S7 纯函数：verifyDeleteStatement 对缺失、过大、坏格式、种类不对一律不通过。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr-delete-secret-0123456789";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, signSyncWith } from "@zr-legal/keys";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { grantConfirmation } from "./confirm-helper.ts";
import { TEAM_BASIS, exportRootBackup, importText, makeKernel, type TestKernel } from "./helpers.ts";
import type { Kernel } from "../src/index.ts";
import { getDeviceKeys } from "../src/devices.ts";
import { chainView, deleteStatementOf, verifyDeleteStatement, type ChainDeps } from "../src/member-log.ts";

const FIRM = "b74sr-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
let cloud: CloudCp;
let kA: TestKernel;
let kB: { kernel: Kernel; inv: TestKernel["inv"]; keysDir: string };
const others: Kernel[] = [];
const JARGON = /中继|控制成员|纪元|包裹|证书|声明核验/;

before(async () => {
  cloud = await startCloudCp({ tenant: TID });
  kA = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off" }, FIRM);
  assert.equal((await kA.inv("control_plane.sync")).report.ok, true);
  const ws = mkdtempSync(join(tmpdir(), "kwl-b74sr-bob-"));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(kA.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: "bob", env: { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" } });
  others.push(kernel);
  kB = { kernel, inv: (m: string, p?: any) => kernel.invoke(m, p) as Promise<any>, keysDir: join(ws, FIRM, "keys") };
  assert.equal((await kB.inv("control_plane.sync")).report.ok, true);
  assert.equal((await kA.inv("control_plane.sync")).report.ok, true);
  await exportRootBackup(kA);
  assert.equal((await kA.inv("firm_policy.share_relay_enable")).published, true);
  await cloud.feed.refresh();
  assert.equal((await kB.inv("control_plane.sync")).report.ok, true);
});
after(async () => {
  for (const k of others) await k.close().catch(() => {});
  await kA?.kernel.close().catch(() => {});
  await cloud?.close();
});

/** 成员链用的依赖（用例里直接签声明：模拟改过的客户端）。 */
function chainDepsOf(k: Kernel, keysDir: string): ChainDeps {
  const row = k.db.get<{ device_id: string; cert_json: string }>(`SELECT device_id, cert_json FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC LIMIT 1`, [k.identity.userId])!;
  const root = k.db.get<{ root_public_key_pem: string }>(`SELECT root_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [k.identity.tenantId])!;
  return {
    db: k.db,
    tenantId: k.identity.tenantId,
    keyctx: { device: { deviceId: row.device_id, memberId: k.identity.userId, cert: JSON.parse(row.cert_json), signer: getDeviceKeys(keysDir).signPrivateKeyPem }, firm: { rootPublicKeyPem: root.root_public_key_pem } },
  } as unknown as ChainDeps;
}
const depsA = () => chainDepsOf(kA.kernel, join(kA.dir, FIRM, "keys"));
const depsB = () => chainDepsOf(kB.kernel, kB.keysDir);
const devOf = (k: Kernel) => k.db.get<{ device_id: string }>(`SELECT device_id FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC LIMIT 1`, [k.identity.userId])!.device_id;
/** 甲的电脑的中继凭据（直接调中继：模拟改过的客户端绕过内核与出站闸门）。 */
const relayCredA = () => cloud.seatFor({ tid: TID, uid: kA.kernel.identity.userId, sid: `s-sr-${randomBytes(3).toString("hex")}`, dev: devOf(kA.kernel), aud: ["relay"] });
const rawDelete = async (mid: string, statement: string) => {
  const r = await fetch(`${cloud.relay.base}/v1/relay/matters/${mid}`, { method: "DELETE", headers: { authorization: `Bearer ${relayCredA()}`, "content-type": "application/json" }, body: JSON.stringify({ statement }) });
  return { status: r.status, json: (await r.json()) as any };
};
/**
 * V55：真的中继删团队事项还要本所风控确认、并按成员链核对声明（见 relay-api 的用例）。这里要验的是**同事电脑这一侧**不信中继——
 * 所以模拟“中继被攻破、跳过了这两道核对”：让订阅说这家不是团队，中继就只做声明绑定。
 */
const compromisedDelete = async (mid: string, statement: string) => {
  const feed = cloud.feed as unknown as { teamTenant: (tid: string) => boolean };
  const real = feed.teamTenant;
  feed.teamTenant = () => false;
  try {
    return await rawDelete(mid, statement);
  } finally {
    feed.teamTenant = real;
  }
};
const opsRestore = async (mid: string) => {
  const path = `/v1/relay/ops/tenants/${TID}/matters/${mid}`;
  const r = await fetch(`${cloud.relay.base}${path}`, { method: "DELETE", headers: cloud.relay.opsHeaders("DELETE", path) as unknown as Record<string, string> });
  return { status: r.status, json: (await r.json()) as any };
};
const warnOf = (mid: string) => JSON.parse(kB.kernel.db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = ?`, [`delwarn:${mid}`])?.v ?? "null");

async function teamMatter(title: string): Promise<string> {
  const made = await kA.inv("matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS, members: [{ user_id: usr("bob"), matter_role: "editor" }] });
  const mid = made.matter.matter_id as string;
  await importText(kA.inv, mid, "起诉状.txt", `${title} 的材料`);
  assert.deepEqual((await kA.inv("relay.sync")).push.errors, []);
  assert.ok((await kB.inv("relay.sync")).pull.applied >= 1);
  return mid;
}

test("S1：非负责人签的删除声明删掉中软上的副本——乙只告警“异常删除（原因未确认）”：不转只读、不给删本机副本、照常可写；运营撤销后乙同步即恢复", { timeout: 300_000 }, async () => {
  const title = "被异常删除的事项";
  const mid = await teamMatter(title);
  // 乙（一起办）自己签一份 deleted 事件（证书是本所律所根签的、签名可验，但他在因果过去里不是负责人）
  const forged = deleteStatementOf(depsB(), mid);
  assert.equal(JSON.parse(forged).p.kind, "deleted");
  assert.deepEqual(verifyDeleteStatement(depsB(), mid, forged), { ok: false, why: "author_not_owner" });
  // 改过的客户端拿控制成员（甲）的凭据、配乙签的声明直接删：FX3（SR2-P3-1）起中继拒收（声明的作者设备不是请求的设备）
  const n0 = await rawDelete(mid, forged);
  assert.deepEqual([n0.status, n0.json.error], [409, "delete_confirmation_required"], "V55：没有本所风控确认，中继先就不收");
  const r0 = await compromisedDelete(mid, forged);
  assert.deepEqual([r0.status, r0.json.error], [400, "statement_mismatch"], JSON.stringify(r0.json));
  // 改动甲签的声明（作者设备照旧是甲的电脑，过得了中继的绑定；签名不再可验）：中继照删
  const x = JSON.parse(deleteStatementOf(depsA(), mid));
  x.p.body = { note: "改过" };
  const d = await compromisedDelete(mid, JSON.stringify(x));
  assert.equal(d.status, 200, JSON.stringify(d.json));
  // 乙这一侧：收到 410（带那份声明）→ 核验不过
  await importText(kB.inv, mid, "乙的补充.txt", "乙删除前写的");
  const s = await kB.inv("relay.sync");
  assert.ok(s.push.errors.includes("relay_copy_missing") || s.pull.errors.includes("relay_copy_missing"), JSON.stringify(s));
  assert.equal(warnOf(mid)?.why, "signature");
  const l = await kB.inv("matters.members.list", { matter_id: mid });
  assert.deepEqual([l.sync, l.deleted_by_owner, l.relay_copy_missing], ["copy_missing", false, true], JSON.stringify(l));
  const g = (await kB.inv("matters.get", { matter_id: mid })).matter;
  assert.deepEqual([g.deleted_by_owner, g.relay_copy_missing, g.can_write], [false, true, true], "不转只读");
  assert.equal((await kB.inv("matters.list")).matters.find((m: any) => m.matter_id === mid)?.relay_copy_missing, true);
  await importText(kB.inv, mid, "之后再写.txt", "照常可写");
  await assert.rejects(kB.inv("matters.remove_local_copy", { matter_id: mid, confirm_title: title }), (e: any) => e.detail?.reason === "not_removed", "不引导删本机副本");
  const st = await kB.inv("relay.status");
  assert.deepEqual([st.relay_copy_missing, st.deleted_by_owner], [1, 0]);
  const held = kB.kernel.db.all<{ state: string; last_error: string }>(`SELECT state, last_error FROM relay_outbox WHERE matter_id = ?`, [mid]);
  assert.ok(held.length >= 1 && held.every((r) => r.state === "retry" && r.last_error === "relay_copy_missing"), `改动留着按可恢复退避：${JSON.stringify(held)}`);
  // 运营 7 天内撤销删除（按事项重置 = 撤销）→ 乙立即同步：改动发出、告警消失
  const r = await opsRestore(mid);
  assert.deepEqual([r.status, r.json.restored], [200, true], JSON.stringify(r.json));
  const s2 = await kB.inv("relay.sync");
  assert.ok(s2.push.uploaded >= 1, JSON.stringify(s2.push));
  assert.equal(warnOf(mid), null, "收发成功即清掉告警");
  assert.equal((await kB.inv("matters.members.list", { matter_id: mid })).sync, "ok");
  // 负责人甲那边照常
  assert.ok((await kA.inv("relay.sync")).pull.applied >= 1, "甲收到乙的改动");
});

test("S2 + S3：负责人签的另一个事项的声明、别的律所设备签的声明——核验不过，按“原因未确认”处理", { timeout: 300_000 }, async () => {
  const x = await teamMatter("声明属于这个事项");
  const y = await teamMatter("却拿来删这个事项");
  const genuineX = deleteStatementOf(depsA(), x);
  assert.equal(verifyDeleteStatement(depsB(), x, genuineX).ok, true, "这份声明对事项 x 是有效的");
  // FX3（SR2-P3-1）：中继核对声明的事项编号——别的事项的声明直接拒收，中软上的副本不动
  const ry = await compromisedDelete(y, genuineX);
  assert.deepEqual([ry.status, ry.json.error], [400, "statement_mismatch"], JSON.stringify(ry.json));
  // 同事电脑这一侧照旧不认（被攻破的中继硬塞过来也一样）
  assert.deepEqual(verifyDeleteStatement(depsB(), y, genuineX), { ok: false, why: "wrong_matter" });
  await kB.inv("matters.members.list", { matter_id: y });
  assert.equal(warnOf(y), null, "中软上的副本没被删：没有告警");
  assert.equal((await kB.inv("matters.get", { matter_id: y })).matter.deleted_by_owner, false);
  // 别的律所：自己的律所根签的证书、自己的设备密钥，引用乙认识的链头
  const z = await teamMatter("被外所声明删除的事项");
  const root = generateFirmRoot();
  const keys = generateDeviceKeys();
  const v = chainView(depsB(), z);
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: "crt_foreign_0001", memberId: kA.kernel.identity.userId, deviceId: devOf(kA.kernel), role: "lawyer", signPublicKeyPem: keys.signPublicKeyPem, encPublicKeyPem: keys.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  const prev = [...v.heads].sort();
  const p = { v: "kwl-member-event/1", tenant: TID, matter_id: z, kind: "deleted", prev, lamport: Math.max(...prev.map((h) => v.events.get(h)!.p.lamport)) + 1, author_device: devOf(kA.kernel), at: new Date().toISOString(), body: {} };
  const id = createHash("sha256").update(canonicalJson(p)).digest("hex");
  const foreign = JSON.stringify({ p, sig: signSyncWith(keys.signPrivateKeyPem, new TextEncoder().encode(`kwl-member-event/1\n${id}`)), cert });
  assert.equal((await compromisedDelete(z, foreign)).status, 200);
  await kB.inv("matters.members.list", { matter_id: z });
  assert.equal(warnOf(z)?.why, "signature");
  assert.equal((await kB.inv("matters.members.list", { matter_id: z })).sync, "copy_missing");
});

test("S4（SR-P2-1）：中软上没有登记过的事项删除也留墓碑——乙之后的待发段 410，不会在中软上把事项重新建起来；内核回执写“没有登记过、已留下删除记录”", { timeout: 300_000 }, async () => {
  // 中软上从没登记过的事项（随机编号；内核只对“经中软同步过”的事项删中软的副本，这里直接走中继，看中继的行为）
  const mid = `mat_${randomUUID()}`;
  const stmt = deleteStatementOf(depsA(), mid);
  const d = await compromisedDelete(mid, stmt);
  assert.deepEqual([d.status, d.json.deleted, d.json.registered], [200, true, false]);
  assert.deepEqual(cloud.relay.server.tenant(TID)?.deleted.includes(mid), true);
  // 之后任何人的写入一律 410（带声明）
  const seg = randomBytes(64);
  const sha = createHash("sha256").update(seg).digest("hex");
  const put = await fetch(`${cloud.relay.base}/v1/relay/matters/${mid}/chunks/${sha}`, { method: "PUT", headers: { authorization: `Bearer ${relayCredA()}`, "content-type": "application/octet-stream" }, body: seg });
  assert.equal(put.status, 410);
  assert.equal(((await put.json()) as any).statement, stmt);
  assert.equal(cloud.relay.server.tenant(TID)?.controller(mid), null, "没有人借此成为控制成员");
});

test("S5（残余，如实）：负责人删除前刚改过成员、乙还没收到那条成员事件——声明的链头乙不认识，按“原因未确认”处理（安全方向）", { timeout: 300_000 }, async () => {
  const title = "删除前刚改过成员的事项";
  const mid = await teamMatter(title);
  // 甲把乙改成“只看”（一条新的成员事件），没同步就删除
  await kA.inv("matters.members.add", { matter_id: mid, user_id: usr("bob"), matter_role: "viewer" });
  await kA.inv("matters.close", { matter_id: mid });
  for (const k of [kA, kB]) grantConfirmation(k, mid, "delete", { by: kA.kernel.identity.userId, cloud });
  const out = await kA.inv("matters.purge", { matter_id: mid, confirm_title: title, early: true, reason: "客户书面要求删除" });
  assert.equal(out.lifecycle.lifecycle, "purged");
  await kB.inv("matters.members.list", { matter_id: mid });
  assert.equal(warnOf(mid)?.why, "parents_unknown");
  assert.equal((await kB.inv("matters.get", { matter_id: mid })).matter.deleted_by_owner, false);
});

/** 0.12.0（e885a24f）原样的成员链代码：放在 src 旁的隐藏文件里（相对引用照常解析，类型检查与用例收集都不碰）；浅克隆时跳过。 */
function memberLog180(): string | null {
  const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
  try {
    const code = execFileSync("git", ["show", "e885a24f:platform/packages/kernel/src/member-log.ts"], { cwd: src, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const p = join(src, `.member-log-180-${randomBytes(4).toString("hex")}.ts`);
    writeFileSync(p, code);
    return p;
  } catch {
    return null;
  }
}

test("S6：0.12.0 内核遇到 deleted 种类的成员事件——核验不通过、计入“核验不通过”的条数，不抛错，同一批的其他事件照收（e885a24f 原样代码实测）", { timeout: 120_000 }, async (t) => {
  const p180 = memberLog180();
  if (!p180) return t.skip("仓库里没有 e885a24f（浅克隆）：跳过 0.12.0 实测");
  try {
    const Old = (await import(p180)) as { verifyEventRow: (d: ChainDeps, m: string, r: unknown) => unknown; storeIncomingEvents: (d: ChainDeps, m: string, rows: unknown[], via: string) => { stored: number; bad: number } };
    const mid = await teamMatter("0.12.0 兼容");
    const stmt = JSON.parse(deleteStatementOf(depsA(), mid));
    const id = createHash("sha256").update(canonicalJson(stmt.p)).digest("hex");
    const row = { event_id: id, payload: canonicalJson(stmt.p), sig: stmt.sig, author_cert: JSON.stringify(stmt.cert) };
    // 新内核：认得这一种类（作者是负责人、签名可验）
    const { verifyEventRow } = await import("../src/member-log.ts");
    assert.ok(verifyEventRow(depsB(), mid, row), "新内核认这一种类");
    // 0.12.0：核验不通过（种类不认识），不抛错；同一批里的一条无效行与它一样只计数
    assert.equal(Old.verifyEventRow(depsB(), mid, row), null);
    const before = kB.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM member_events WHERE matter_id = ?`, [mid])!.n;
    const r = Old.storeIncomingEvents(depsB(), mid, [row, { event_id: "x" }], usr("test-lawyer"));
    assert.deepEqual(r, { stored: 0, bad: 2 });
    assert.equal(kB.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM member_events WHERE matter_id = ?`, [mid])!.n, before, "没存下");
  } finally {
    rmSync(p180, { force: true });
  }
});

test("S7 纯函数：缺失、过大、坏格式、种类不对、多字段一律不通过", async () => {
  const { RELAY_COPY_MISSING } = await import("../src/services/share-relay.ts");
  assert.equal(RELAY_COPY_MISSING, "relay_copy_missing");
  const d = depsB();
  const mid = `mat_${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}`;
  for (const [x, why] of [
    [null, "missing"],
    ["", "missing"],
    ["x".repeat(4097), "too_large"],
    ["{", "malformed"],
    [JSON.stringify({ p: {}, sig: "a" }), "malformed"],
    [JSON.stringify({ p: { kind: "member", matter_id: mid }, sig: "a", cert: {} }), "wrong_kind"],
    [JSON.stringify({ p: { kind: "deleted", matter_id: mid }, sig: "a", cert: {}, note: "x" }), "malformed"],
    [JSON.stringify({ p: { kind: "deleted", matter_id: mid }, sig: "a", cert: {} }), "signature"],
  ] as const) assert.deepEqual(verifyDeleteStatement(d, mid, x), { ok: false, why }, String(x).slice(0, 40));
});
