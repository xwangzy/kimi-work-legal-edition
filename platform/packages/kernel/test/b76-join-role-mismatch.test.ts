/**
 * 第 76 批第二轮评分 N1：“电脑待确认”把合法申请误报为“在传送中被改动过”。
 * 根因：团队的角色只在云端改（团队页改角色、以新角色重新邀请），管理员电脑的本机成员表不跟；成员换电脑时，内核按“申请里的角色 = 本机记录”
 * 核对（控制面不能借此提权），对不上就整条标成篡改、只剩“拒绝”。
 * 现在：
 * - 其余核对都通过、只是角色不一致 → 如实报 role_mismatch（申请的角色 / 本机记录的角色），不当作核对通过；
 *   批准须带 accept_role 且与申请一致（管理员核对后明确按申请的角色确认），否则 409；侧栏提醒照样计入。
 * - 在本机改角色（team.members.role，云端已接受）→ 同步到本机已有的这位成员的成员行；不新建，也不动本机自己的那一行。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b76-join-role-secret-0123456789abcdef";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

const PW = "Lawyer2026secure";
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});
async function boot(dir: string): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_HANDOVER_REPORT_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const nextRestart = (k: Kernel) => new Promise<void>((resolve) => k.onBroadcast((m) => m.type === "kernel.restart_for_identity" && resolve()));
const call = (k: Kernel, m: string, p?: unknown) => k.invoke(m, p) as Promise<any>;
async function registerOn(dir: string, body: Record<string, unknown>): Promise<Kernel> {
  let k = await boot(dir);
  const r = nextRestart(k);
  await k.invoke("account.register", { password: PW, ...body });
  await r;
  await close(k);
  k = await boot(dir);
  return k;
}

test("一、在本机改团队成员的角色（云端已接受）→ 本机已有的这位成员的成员行同步、没有的不新建；二、角色在别处改过的成员换电脑：如实报 role_mismatch（不报篡改），须按申请的角色明确确认，确认后本机记录更正", { timeout: 300_000 }, async () => {
  // 团队邀请走带账号设备签发钥的控制面（同第 74 批 invite-register）
  cloud = await startCloudCp({ tenant: "b76rmseed", accountCa: true });
  // 乙：个人工作室 → 升级为团队 → 邀请丙（律师）→ 丙凭团队邀请码注册
  const dirB = mkdtempSync(join(tmpdir(), "kwl-b76rm-tb-"));
  const kb = await registerOn(dirB, { email: "b-b76rm@example.cn", name: "乙律师" });
  assert.equal((await call(kb, "control_plane.sync")).report.steps.seat, "accepted");
  assert.equal((await call(kb, "workspace.upgrade", { name: "乙律师事务所" })).ok, true);
  const inv = await call(kb, "team.invites.create", { name: "丙律师", role: "lawyer" });
  const dirC = mkdtempSync(join(tmpdir(), "kwl-b76rm-tc-"));
  const kc = await registerOn(dirC, { email: "c-b76rm@example.cn", name: "丙律师", code: inv.code });
  const firm = (await call(kb, "kernel.status")).firm as string;
  const cAcc = cloud!.cp.ops.account("c-b76rm@example.cn")!;
  const cUid = `usr_${firm}_${cAcc.member_slug}`;
  const tidB = (await call(kb, "kernel.status")).tenant_id as string;
  const rowOf = (uid: string) => kb.db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [tidB, uid])?.role;

  // 本机还没有丙的成员行：改角色不新建
  assert.equal(rowOf(cUid), undefined);
  assert.equal((await call(kb, "team.members.role", { aid: cAcc.aid, role: "partner" })).ok, true);
  assert.equal(rowOf(cUid), undefined, "本机没有的成员不新建成员行");
  // 本机有丙的成员行（此前在这台电脑上确认过他的电脑，记为律师）：改成管理员后同步
  kb.db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?, ?, ?)`, [cUid, tidB, "丙律师"]);
  kb.db.run(`INSERT INTO memberships (membership_id, tenant_id, user_id, role) VALUES (?, ?, ?, 'lawyer')`, [`membership_${cAcc.member_slug}`, tidB, cUid]);
  assert.equal((await call(kb, "team.members.role", { aid: cAcc.aid, role: "admin" })).ok, true);
  assert.equal(cAcc.role, "admin", "云端已改");
  assert.equal(rowOf(cUid), "firm_admin", "本机成员行随之同步（之后他换电脑，确认时角色一致）");
  assert.equal((await call(kb, "team.members.role", { aid: cAcc.aid, role: "assistant" })).ok, true);
  assert.equal(rowOf(cUid), "paralegal");
  await close(kc);

  // 二、N1 原样：丙的角色在别处改了（云端直接改成管理员，本机仍记“律师”）→ 丙在第二台电脑上登录、等批准
  kb.db.run(`UPDATE memberships SET role = 'lawyer' WHERE tenant_id = ? AND user_id = ?`, [tidB, cUid]);
  cAcc.role = "admin";
  cAcc.device_limit = 2;
  assert.equal((await call(kb, "team.policy.memberDevice", { policy: "approve" })).ok ?? true, true);
  const dirC2 = mkdtempSync(join(tmpdir(), "kwl-b76rm-tc2-"));
  const kc2 = await boot(dirC2);
  const jb = await call(kc2, "account.login", { email: "c-b76rm@example.cn", password: PW });
  assert.deepEqual([jb.next, jb.via_account], ["wait", true], JSON.stringify(jb));
  const list = await call(kb, "members.list");
  const jr = list.join_requests.find((x: any) => x.via === "account");
  assert.ok(jr, JSON.stringify(list.join_requests));
  assert.equal(jr.verified, false, "角色不一致仍不算核对通过（控制面不能悄悄改角色）");
  assert.deepEqual(jr.role_mismatch, { requested: "admin", local: "lawyer" }, "如实报两边的角色，界面据此不写“被改动过”");
  // V55 G0⑧：核对码不再给管理员界面，只能输入对方屏幕上的；核对方式必选
  assert.equal(jr.check_code, null);
  assert.equal((await call(kb, "members.attention")).pending_joins, 1, "侧栏提醒照样计入（要管理员处理）");
  await assert.rejects(kb.invoke("members.approve", { join_request_id: jr.id }), (e: any) => e.code === "conflict" && /申请里的角色（管理员）与这台电脑记录的（律师）不一致/.test(e.message), "不带 accept_role 不批");
  await assert.rejects(kb.invoke("members.approve", { join_request_id: jr.id, accept_role: "lawyer" }), (e: any) => e.code === "conflict", "accept_role 与申请不一致不批");
  assert.equal(rowOf(cUid), "lawyer", "没批准前本机记录不动");
  const ok = await call(kb, "members.approve", { join_request_id: jr.id, accept_role: "admin", check_code: jb.check_code, verified_how: "phone" });
  assert.equal(ok.ok, true);
  assert.equal(rowOf(cUid), "firm_admin", "按申请的角色确认后，本机记录随之更正（他下一台电脑不再报不一致）");
  assert.ok(kb.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'member.device_approve_role_accepted'`), "按申请的角色确认记操作记录");
  assert.equal(cloud!.cp.ops.tenant(tidB)!.joinRequests.get(jr.id)!.status, "approved");
  const rc = nextRestart(kc2);
  assert.equal((await call(kc2, "onboarding.check")).last_check, "approved");
  await rc;

  // 三、第三轮评分环境准备发现：管理员列出申请后，这位成员的角色在云端被改（升级前的旧申请不会被作废）——
  // 批准时云端拒绝 role_changed，内核如实说“申请已失效”（原来落到“没有完成，请稍后重试”，管理员会一直重试）；刷新后不再列出
  cAcc.device_limit = 3;
  const dirC3 = mkdtempSync(join(tmpdir(), "kwl-b76rm-tc3-"));
  const kc3 = await boot(dirC3);
  const j3 = await call(kc3, "account.login", { email: "c-b76rm@example.cn", password: PW });
  assert.deepEqual([j3.next, j3.via_account], ["wait", true], JSON.stringify(j3));
  const jr3 = (await call(kb, "members.list")).join_requests.find((x: any) => x.via === "account");
  assert.ok(jr3 && jr3.verified === true && !jr3.role_mismatch, JSON.stringify(jr3));
  cAcc.role = "assistant";
  await assert.rejects(kb.invoke("members.approve", { join_request_id: jr3.id, check_code: j3.check_code, verified_how: "phone" }), (e: any) => e.code === "conflict" && /角色在提交申请后改过：这份申请已失效/.test(e.message), "如实说明，不叫人重试");
  assert.ok(!(await call(kb, "members.list")).join_requests.some((x: any) => x.id === jr3.id), "刷新后不再列出");
  const r3 = await call(kc3, "onboarding.check");
  assert.equal(r3.last_check, "rejected", "那台电脑不再等");
  assert.match(r3.message, /请点“重新登录”/);
});
