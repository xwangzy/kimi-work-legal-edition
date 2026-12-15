/**
 * 事项隔离（V55 04 §6.5 隔离最小版）。名单由本所风控在管理端设，随治理文件到每台电脑；本机做四件事：
 * 1. 不在名单里的人看不到这个事项（视图 open_matter_members，所有给人看的查询都走它）；
 * 2. 不能把名单外的人加进来；
 * 3. 由它产生的要点、方法不能提交到团队或本所，也不会用到名单外的人的任务里；
 * 4. 已经在事项里、但不在名单上的人，列给负责人移出（移出会换密钥；同步服务在这之前已经不再给他发新内容）。
 */
import { isolationOf, type FirmGovernanceBody } from "@zr-legal/firm-trust";
import { DomainError } from "@zr-legal/domain";
import type { KernelDb } from "../db.ts";

export interface IsolationRow {
  matter_id: string;
  allowed: string[];
  set_by: string;
  at: string;
  /** 有人申请撤销并确认过，但提出人不是本事项负责人：不算数 */
  bad_release: { requested_by: string; confirmed_by: string; at: string } | null;
}

/** 治理文件 → 本机投影，整表重写。owners：本机成员链上当过负责人的人（撤销申请提出之后负责人换了人，申请照样算数）；没有这个事项的返回空，按管理端说的算。 */
export function projectIsolations(db: KernelDb, tenantId: string, body: FirmGovernanceBody | null, owners: (matterId: string) => readonly string[]): void {
  db.tx(() => {
    const read = () => new Map(db.all<{ m: string; v: string }>(`SELECT matter_id AS m, active || allowed_json AS v FROM matter_isolations WHERE tenant_id = ?`, [tenantId]).map((r) => [r.m, r.v]));
    const before = read();
    db.run(`DELETE FROM matter_isolations WHERE tenant_id = ?`, [tenantId]);
    for (const i of body?.isolations ?? []) {
      const own = owners(i.matter_id);
      const on = isolationOf(body, i.matter_id, own.length > 0 ? (u) => own.includes(u) : undefined) !== null;
      db.run(`INSERT INTO matter_isolations (tenant_id, matter_id, allowed_json, set_by, at, release_json, active) VALUES (?,?,?,?,?,?,?)`, [tenantId, i.matter_id, JSON.stringify(i.allowed), i.by, i.at, i.release ? JSON.stringify(i.release) : null, on ? 1 : 0]);
    }
    // 名单变了的事项（撤销、加人）重取一遍历史：隔离期间同步服务没有把新内容发给名单外的电脑，收件游标却已经走过去了
    const after = read();
    for (const m of new Set([...before.keys(), ...after.keys()]))
      if (before.get(m) !== after.get(m)) db.run(`UPDATE relay_matters SET history_state = 'pending', history_attempts = 0, history_next_at = NULL WHERE matter_id = ?`, [m]);
  });
}

export function isolation(db: KernelDb, matterId: string): IsolationRow | null {
  const r = db.get<{ matter_id: string; allowed_json: string; set_by: string; at: string; release_json: string | null }>(`SELECT * FROM matter_isolations WHERE matter_id = ? AND active = 1`, [matterId]);
  return r ? { matter_id: r.matter_id, allowed: JSON.parse(r.allowed_json) as string[], set_by: r.set_by, at: r.at, bad_release: r.release_json ? JSON.parse(r.release_json) : null } : null;
}

/** 在册、但不在名单上的成员。 */
export function outsideMembers(db: KernelDb, matterId: string): string[] {
  const i = isolation(db, matterId);
  return i ? db.all<{ u: string }>(`SELECT user_id AS u FROM matter_members WHERE matter_id = ? AND removed_at IS NULL ORDER BY user_id`, [matterId]).map((r) => r.u).filter((u) => !i.allowed.includes(u)) : [];
}

export function assertMayJoin(db: KernelDb, matterId: string, userId: string): void {
  const i = isolation(db, matterId);
  if (i && !i.allowed.includes(userId)) throw new DomainError("forbidden", "这个事项设了隔离，只有名单里的人可以加入。要加人请先让本所风控改名单", 403, { reason: "matter_isolated" });
}

/** 本人是负责人的隔离事项里，还有几位名单外的成员没移出（首页“待我决定”）。 */
export function isolationTodos(db: KernelDb, userId: string): { matter_id: string; matter_title: string; members: string[]; at: string }[] {
  return db
    .all<{ matter_id: string; title: string; at: string }>(
      `SELECT i.matter_id, m.title, i.at FROM matter_isolations i JOIN matters m ON m.matter_id = i.matter_id AND m.lifecycle = 'active'
         JOIN open_matter_members mm ON mm.matter_id = i.matter_id AND mm.user_id = ? AND mm.matter_role = 'owner' WHERE i.active = 1`,
      [userId],
    )
    .map((r) => ({ matter_id: r.matter_id, matter_title: r.title, members: outsideMembers(db, r.matter_id), at: r.at }))
    .filter((r) => r.members.length > 0);
}
