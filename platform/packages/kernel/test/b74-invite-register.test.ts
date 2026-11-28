/**
 * 第 74 批（V48）：凭团队邀请注册的人（真实控制面带账号设备签发钥，全程经内核方法）。
 *
 * 一、10a F-1：注册页填团队管理员发的 16 位团队邀请码 → account.register 带 team_invite_code → 注册即进入这个团队（不建个人工作室、不带律所名称）；
 *     位数不对的码就地拒绝并说清各种码的位数。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-invite-register-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel, type Kernel } from "../src/index.ts";

const PW = "Lawyer2026secure";
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});
async function boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_HANDOVER_REPORT_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv, ...(o.keySlot ? { keySlot: o.keySlot } : {}), ...(o.handoff ? { handoff: o.handoff } : {}) });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m)));
const call = (k: Kernel, m: string, p?: unknown) => k.invoke(m, p) as Promise<any>;

/** 注册（可带码）→ 等按新身份重启 → 重启后的内核。 */
async function registerOn(dir: string, body: Record<string, unknown>): Promise<Kernel> {
  let k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { password: PW, ...body });
  await ra;
  await close(k);
  k = await boot(dir);
  return k;
}

test("F-1：注册页填 16 位团队邀请码 → 注册即进入这个团队（不建个人工作室）；位数不对就地拒绝并说清各种码的位数", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b74regseed", accountCa: true });
  // 乙：个人工作室 → 升级为团队 → 发团队邀请
  const dirB = mkdtempSync(join(tmpdir(), "kwl-b74reg-b-"));
  let kb = await registerOn(dirB, { email: "b-b74reg@example.cn", name: "乙律师" });
  assert.equal((await call(kb, "control_plane.sync")).report.steps.seat, "accepted");
  assert.equal((await call(kb, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const tidB = (await call(kb, "kernel.status")).tenant_id as string;
  const inv = await call(kb, "team.invites.create", { name: "丙律师", role: "lawyer" });
  assert.match(inv.code, /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  await close(kb);

  // 位数不对：就地拒绝（不发到云端），说清各种码的位数
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b74reg-c-"));
  const k0 = await boot(dirC);
  await assert.rejects(k0.invoke("account.register", { email: "c-b74reg@example.cn", password: PW, name: "丙", code: "ABCD-EFGH-JKMN-PQ" }), (e: any) => e.code === "validation" && e.detail?.reason === "code_format" && /团队邀请码 16 位、注册邀请码 12 位、开通码 20 位、成员邀请码 36 位/.test(e.message));
  await close(k0);

  // 丙：用小写、不带连字符的团队邀请码注册（律所名称填了也不带去）→ 进入乙的团队
  const kc = await registerOn(dirC, { email: "c-b74reg@example.cn", name: "丙", org_name: "不该建的工作室", code: inv.code.replace(/-/g, "").toLowerCase() });
  assert.equal((await call(kc, "kernel.status")).tenant_id, tidB, "进的是乙的团队");
  const ws = await call(kc, "workspaces.list");
  assert.deepEqual(ws.workspaces.map((w: any) => [w.kind, w.name]), [["team", "乙律师事务所"]], "没有另建个人工作室");
  assert.equal((await call(kc, "kernel.status")).workspace_kind, "team");
  const acc = cloud.cp.ops.account("c-b74reg@example.cn")!;
  assert.deepEqual([acc.tid, acc.created_via, acc.person ?? null], [tidB, "team_invite", null], "主账号直接建在乙的团队");
  // 乙的团队成员里有丙（姓名用邀请上写的）
  kb = await boot(dirB);
  const tm = await call(kb, "team.members.list");
  const c = (tm.members as any[]).find((m) => m.name === "丙律师");
  assert.ok(c, JSON.stringify(tm.members.map((m: any) => m.name)));
  assert.deepEqual([c.created_via, c.status], ["team_invite", "active"]);
  await close(kb);
});
