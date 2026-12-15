/**
 * 测试用（V55 G0⑥）：给一台内核放进“本所风控已确认”的记录——只用在不检验确认本身的旧用例里
 * （没有账号的旧律所体系里，控制面出不了确认记录）。确认规则与放行判断的用例见 v55-second-person.test.ts，走真实控制面。
 */
import type { Kernel } from "../src/index.ts";
import type { CloudCp } from "./cloud-cp.ts";

let seq = 0;
/** cloud 给了就同时让中继的订阅也看到这份确认（无账号的旧律所，控制面发不出来）。 */
export function grantConfirmation(k: { kernel: Kernel }, matterId: string, action: "delete" | "release_hold", o: { by: string; owners?: string[]; risk?: string; cloud?: CloudCp }): void {
  const { db, identity } = k.kernel;
  const tid = identity.tenantId;
  const slug = tid.replace(/^ten_/, "");
  const risk = o.risk ?? `usr_${slug}_fengkong`;
  const at = new Date(Date.now() - 1000).toISOString();
  const until = new Date(Date.now() + 14 * 86400_000).toISOString();
  const row = db.get<{ body_json: string }>(`SELECT body_json FROM firm_governance WHERE tenant_id = ?`, [tid]);
  const cur = row ? JSON.parse(row.body_json) : { v: 1, tid, team: true, usage_stats: "on", retention_default_days: null, member_chain: "transition", governance_recipients: [], office: { enabled: false, members: null }, confirmations: [], offboarded: [], risk: [] };
  const entry = cur.risk.find((r: { uid: string }) => r.uid === risk) ?? { uid: risk, appointed_by: `usr_${slug}_timing`, confirmed_by: `usr_${slug}_queren`, at };
  const c = { id: `mcf_test${String(++seq).padStart(12, "0")}`, action, matter_id: matterId, requested_by: o.by, owners: o.owners ?? [o.by], confirmed_by: risk, confirmed_at: new Date().toISOString(), expires_at: until };
  if (o.cloud) {
    const feed = o.cloud.feed as unknown as { deleteConfirmation: (tid: string, mid: string, now: number) => unknown };
    const real = feed.deleteConfirmation.bind(feed);
    feed.deleteConfirmation = (t, m, now) => (t === tid && m === matterId ? c : real(t, m, now));
  }
  const body = { ...cur, version: 1_000_000 + seq, issued_at: at, expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(), risk: [entry], confirmations: [...cur.confirmations, c] };
  db.run(`INSERT INTO firm_governance (tenant_id, version, body_json, accepted_at) VALUES (?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET version = excluded.version, body_json = excluded.body_json`, [tid, body.version, JSON.stringify(body), at]);
  db.run(`INSERT OR IGNORE INTO risk_appointments (tenant_id, user_id, appointed_by, confirmed_by, at) VALUES (?,?,?,?,?)`, [tid, risk, entry.appointed_by, entry.confirmed_by, entry.at]);
  db.run(`INSERT INTO matter_confirmation_records (confirmation_id, tenant_id, matter_id, action, requested_by, owners_json, confirmed_by, confirmed_at, expires_at, seen_at) VALUES (?,?,?,?,?,?,?,?,?,?)`, [c.id, tid, matterId, action, c.requested_by, JSON.stringify(c.owners), risk, c.confirmed_at, c.expires_at, at]);
}
