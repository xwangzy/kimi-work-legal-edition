/**
 * 本所治理的界面接口（V55 G0⑥⑦⑧、G1a、G1c）：治理概况与风控、通知、本人名下新电脑的确认、目录里没有的电脑、
 * 删除与解除保全的第二人确认、审计导出。判断都在内核；界面只显示。
 */
import { auditLabel } from "./audit-labels.ts";
import { createHash } from "node:crypto";
import { DomainError, FaultCode, notFound, validation } from "@zr-legal/domain";
import { canonicalJson } from "@zr-legal/keys";
import { everOwners, firmSwitchOn, searchBlocked, type ConfirmAction, type GovernanceNotice, type MatterConfirmation, type RemovalEvent } from "@zr-legal/firm-trust";
import type { KernelDb } from "../db.ts";
import type { Identity } from "../identity.ts";
import { directoryConflicts, memberOfDevice, unlistedDevices } from "../device-directory.ts";
import { chainView, hasChain, type ChainDeps } from "../member-log.ts";
import { isolation, outsideMembers } from "./isolation.ts";
import { enqueueOutbox, governanceBody, isRisk, liveConfirmation, outboxState, riskMembers, type CpCall, type FirmGovernanceService } from "./firm-governance.ts";

type Handler = (p: any, id: Identity) => unknown;

export interface FirmGovernanceApiDeps {
  db: KernelDb;
  service: FirmGovernanceService | null;
  call: CpCall | null;
  requireMatterAccess: (matterId: string, id: Identity) => { matter_id: string; title: string; collab_scope: string };
  requireMatterOwner: (matterId: string, id: Identity, why: string) => void;
  requireMatterWriter: (matterId: string, id: Identity) => unknown;
  /** 匿名事项编号（租户盐 HMAC）；没连控制面为 null。 */
  anonIdOf: (matterId: string) => string | null;
  nameOf: (userId: string, tenantId: string) => string | null;
  chainDeps: (id: Identity) => ChainDeps;
  audit: (id: Identity, action: string, kind: string, objectId: string, detail?: string) => void;
  verifyLedger: () => Promise<unknown>;
  sign: (bytes: Buffer) => string;
  deviceId: string;
  saveTo: (path: string, bytes: Buffer) => { name: string };
}

const ACTION_TEXT: Record<ConfirmAction, string> = { delete: "删除", release_hold: "解除保全", release_isolation: "撤销隔离" };
const sha = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");

/** 链上的全部在册负责人；没有成员链（旧开发形态）时取成员表。 */
export function ownersOf(deps: ChainDeps, matterId: string): string[] {
  if (hasChain(deps.db, matterId)) {
    const v = chainView(deps, matterId);
    const o = [...v.members].filter(([, m]) => m.role === "owner").map(([u]) => u);
    if (o.length > 0) return o;
  }
  return deps.db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matterId]).map((r) => r.user_id);
}

/** 当过负责人的全部成员（链上任何时候）；撤销隔离按它核：申请提出之后移交了负责人，申请照样算数。 */
export function everOwnersOf(deps: ChainDeps, matterId: string): string[] {
  const now = ownersOf(deps, matterId);
  return hasChain(deps.db, matterId) ? [...new Set([...now, ...everOwners(chainView(deps, matterId))])] : now;
}

/**
 * 团队事项的删除、解除保全要不要第二人确认（G0⑥）：有控制面的团队都要；个人工作室、本机开发形态不要。
 * 有没有这项能力的旧云端一律按“要”——没有确认记录就做不了。
 */
export function secondPersonNeeded(db: KernelDb, o: { tenantId: string; collabScope: string; controlPlane: boolean; personal: boolean }): boolean {
  if (!o.controlPlane || o.collabScope !== "team") return false;
  const body = governanceBody(db, o.tenantId);
  return body ? body.team : !o.personal;
}

/** 链上每一次成立的移出（只取仍是“已移出”的人的那一次）：编号、时刻、移出后在册人数——不含事项名与姓名。 */
export function removalEventsOf(deps: ChainDeps, matterId: string, only?: string): RemovalEvent[] {
  if (!hasChain(deps.db, matterId)) return [];
  const v = chainView(deps, matterId);
  const remaining = [...v.members.values()].filter((m) => m.role !== null).length;
  const out: RemovalEvent[] = [];
  for (const [user, m] of v.members) {
    if (m.role !== null || (only && user !== only)) continue;
    if (m.decider.p.kind !== "member") continue;
    out.push({ event_id: m.decider.id, matter_id: matterId, removed: user, at: m.decider.p.at, lamport: m.decider.p.lamport, remaining });
  }
  return out;
}
/**
 * 经中继被移出的：移出那条事件本机读不到（中继不再给），只知道自己不是读者了——照样报，编号由事项、本人与得知的时刻算出（同一次只报一次）。
 * 负责人那边另报了真正的事件；云端按“不同成员”数人，同一人报两条不会误算成两个人。
 */
export function relayRemovalOf(deps: ChainDeps, matterId: string, self: string): RemovalEvent | null {
  const raw = deps.db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = ?`, [`removed:${matterId}`])?.v;
  if (!raw || !hasChain(deps.db, matterId)) return null;
  const at = String((JSON.parse(raw) as { at?: unknown }).at ?? "");
  if (!Number.isFinite(Date.parse(at))) return null;
  const v = chainView(deps, matterId);
  const remaining = [...v.members].filter(([u, m]) => m.role !== null && u !== self).length;
  const lamport = Math.max(0, ...[...v.events.values()].map((e) => e.p.lamport)) + 1;
  return { event_id: sha(`kwl-relay-removal/1\n${matterId}\n${self}\n${at}`), matter_id: matterId, removed: self, at, lamport, remaining };
}
export function enqueueRemovals(db: KernelDb, tenantId: string, events: readonly RemovalEvent[]): void {
  for (const e of events) enqueueOutbox(db, tenantId, { kind: "member_removal", ref: e.event_id, path: "/v1/member-removals", body: { events: [e] } });
}

/** 最近一次从中继取到的“该换密钥”清单（services/share-relay.ts noteRekeyNeeded）。 */
function rekeyPending(db: KernelDb): { matter_id: string; members: string[]; devices: string[] }[] {
  const v = db.get<{ v: string }>(`SELECT v FROM relay_kv WHERE k = 'rekey_needed'`)?.v;
  return v ? (JSON.parse(v) as { matters: { matter_id: string; members: string[]; devices: string[] }[] }).matters : [];
}

/** 此刻的确认情况（动手之前与界面显示共用同一判断）。 */
export function gateOf(deps: ChainDeps, o: { tenantId: string; matterId: string; action: ConfirmAction; actor: string }): ReturnType<typeof liveConfirmation> {
  return liveConfirmation(deps.db, o.tenantId, { matterId: o.matterId, action: o.action, chainOwners: ownersOf(deps, o.matterId), actor: o.actor });
}

export function createFirmGovernanceApi(d: FirmGovernanceApiDeps): Record<string, Handler> {
  const { db } = d;
  const name = (u: string, id: Identity): string => d.nameOf(u, id.tenantId) ?? "同事";
  const need = (): { service: FirmGovernanceService; call: CpCall } => {
    if (!d.service || !d.call) throw new DomainError("provider_unavailable", "这台电脑没有连接中软服务，做不了这件事", 503);
    return { service: d.service, call: d.call };
  };
  const fail = (r: { error: string; status?: number; detail?: Record<string, unknown> }): never => {
    const map: Record<string, [string, string, number]> = {
      risk_role_missing: ["conflict", "本所还没有能确认的风控：请先在控制台任命（一位管理员或合伙人提名，另一位确认）；风控不能是这次的发起人，也不能是这个事项的负责人。已提醒合伙人", 409],
      not_team: ["conflict", "个人工作室不需要这项确认", 409],
      owner_unknown: ["conflict", "这个事项的负责人里有人不在本所名单里：请先同步，再试一次", 409],
      risk_role_required: ["forbidden", "只有本所风控可以确认", 403],
      confirm_self: ["forbidden", "不能确认自己发起的申请：须由风控确认", 403],
      confirm_owner: ["forbidden", "你是这个事项的负责人，不能确认：请另一位风控确认", 403],
      confirmation_unknown: ["not_found", "没有这份申请，可能已过期", 404],
      confirmation_closed: ["conflict", "这份申请已经处理过或已过期，请刷新", 409],
      confirmation_not_yours: ["forbidden", "只有发起人可以撤回", 403],
      confirmation_unchecked: ["validation", "请先勾选“我已核对是哪个事项、为什么这样做”", 400],
      receipt_final: ["conflict", "你已经说过这不是你的电脑，它已被移除", 409],
      receipt_older_device: ["conflict", "这台电脑登记得比那一台晚，不能由它来否认：请在你更早登记的电脑上点，或在网页控制台里操作", 409],
      receipt_same_device: ["conflict", "这就是你正在用的电脑", 409],
      device_unknown: ["not_found", "本所名单里没有这台电脑，可能已被移除", 404],
    };
    const m = map[r.error];
    if (m) throw new DomainError(m[0] as never, m[1], m[2], { reason: r.error });
    if (r.status === 404) throw new DomainError("provider_unavailable", "中软服务还不支持这项操作，请等升级后再试", 503, { reason: "unsupported" });
    throw new DomainError("provider_unavailable", "没有连上中软服务，请稍后重试", 503, { reason: r.error });
  };
  const requireFirmRole = (id: Identity, why: string): void => {
    const role = db.get<{ role: string }>(`SELECT role FROM memberships WHERE tenant_id = ? AND user_id = ?`, [id.tenantId, id.userId])?.role ?? "";
    if (!["firm_admin", "partner", "risk"].includes(role) && !isRisk(db, id.tenantId, id.userId)) throw new DomainError("forbidden", why, 403);
  };
  /** 事项名只给本机能看这个事项的人；风控没被加入时只有编号——确认人的身份不带来看内容的权力。 */
  const titleFor = (matterId: string, id: Identity): string | null => {
    try {
      return d.requireMatterAccess(matterId, id).title;
    } catch {
      return null;
    }
  };
  const confirmationOut = (c: MatterConfirmation, id: Identity) => {
    const me = id.userId;
    const risk = isRisk(db, id.tenantId, me);
    const decidable = c.status === "pending" && risk && c.requested_by !== me && !c.owners.includes(me);
    return {
      id: c.id,
      action: c.action,
      action_text: ACTION_TEXT[c.action],
      matter_id: c.matter_id,
      title: titleFor(c.matter_id, id),
      reason: c.reason,
      status: c.status,
      requested_by: c.requested_by,
      requested_by_name: name(c.requested_by, id),
      requested_at: c.requested_at,
      owners: c.owners.map((u) => ({ user_id: u, name: name(u, id) })),
      decided_by_name: c.decided_by ? name(c.decided_by, id) : null,
      decided_at: c.decided_at,
      expires_at: c.expires_at,
      can_decide: decidable,
      can_withdraw: c.requested_by === me && (c.status === "pending" || c.status === "confirmed"),
      why_not: c.status !== "pending" || decidable ? null : c.requested_by === me ? "这是你自己发起的，须由风控确认" : c.owners.includes(me) ? "你是这个事项的负责人，须由另一位风控确认" : risk ? null : "只有本所风控可以确认",
    };
  };

  return {
    "governance.overview": (_p, id) => {
      const b = governanceBody(db, id.tenantId);
      const pending = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM cp_outbox WHERE tenant_id = ? AND sent_at IS NULL`, [id.tenantId])?.n ?? 0;
      if (!b) return { available: false, supported: d.service?.supported ?? null, last_error: d.service?.lastError ?? null, pending_reports: pending };
      const risk = riskMembers(db, id.tenantId, b);
      return {
        available: true,
        supported: true,
        team: b.team,
        version: b.version,
        expires_at: b.expires_at,
        stale: Date.parse(b.expires_at) <= Date.now(),
        risk: risk.map((r) => ({ user_id: r.uid, name: name(r.uid, id), me: r.uid === id.userId, appointed_by_name: name(r.appointed_by, id), confirmed_by_name: name(r.confirmed_by, id), at: r.at })),
        me_risk: risk.some((r) => r.uid === id.userId),
        recipients: b.governance_recipients.map((u) => ({ user_id: u, name: name(u, id) })),
        usage_stats: b.usage_stats,
        team_matters_only: firmSwitchOn(b, "team_matters_only"),
        retention_default_days: b.retention_default_days,
        member_chain: b.member_chain,
        // 已离职停用、但还没能从你负责的团队事项里移出的人（原因：他还管着同步、没有别的在用负责人……；下次同步自动再试）
        offboard_pending: db
          .all<{ k: string; v: string }>(`SELECT k, v FROM relay_kv WHERE k LIKE 'offboard:%'`)
          .map((r) => {
            const [, mid = "", uid = ""] = r.k.split(":");
            const v = JSON.parse(r.v) as { at: string; reason: string; text: string };
            return { matter_id: mid, title: titleFor(mid, id), user_id: uid, name: name(uid, id), ...v };
          }),
        // 中软按读者名单与成员链看出来、还没换新密钥的（读者里有已停用的电脑，或写过内容的人已离开）：只列我负责的，同步时自动处理，长时间还在的要看一眼
        rekey_pending: rekeyPending(db)
          .filter((x) => !!db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [x.matter_id, id.userId]))
          .map((x) => ({ matter_id: x.matter_id, title: titleFor(x.matter_id, id), people: x.members.map((u) => name(u, id)), devices: x.devices.length })),
        last_error: d.service?.lastError ?? null,
        pending_reports: pending,
      };
    },

    "governance.notices": async (_p, id) => {
      const { call } = need();
      const r = await call("GET", "/v1/notices");
      if (!r.ok) return r.status === 404 ? { supported: false, notices: [], unread: 0 } : fail(r);
      const list = Array.isArray(r.json.notices) ? (r.json.notices as GovernanceNotice[]) : [];
      return { supported: true, unread: Number(r.json.unread) || 0, notices: list.map((n) => ({ ...n, matter_title: n.refs?.matter_id ? titleFor(n.refs.matter_id, id) : null })) };
    },
    "governance.notice_read": async (p) => {
      const nid = String(p?.notice_id ?? "");
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(nid)) throw notFound("通知");
      const r = await need().call("POST", `/v1/notices/${nid}/read`, {});
      return r.ok ? { ok: true } : fail(r);
    },

    // ─── 本人名下的其他电脑（G0⑧ e）：不点不消失 ───
    "devices.own_pending": (_p, id) => ({
      items: db
        .all<{ device_id: string; key_digest: string; kind: string; trust: string; seen_at: string }>(
          `SELECT n.device_id, n.key_digest, n.kind, n.trust, n.seen_at FROM own_device_notices n
             JOIN device_directory g ON g.tenant_id = n.tenant_id AND g.device_id = n.device_id AND g.key_digest = n.key_digest
            WHERE n.tenant_id = ? AND n.answer IS NULL AND n.device_id <> ? AND g.member_id = ? AND g.is_current = 1 AND g.status = 'active' ORDER BY n.seen_at`,
          [id.tenantId, d.deviceId, id.userId],
        )
        .map((r) => ({
          device_id: r.device_id,
          key: r.key_digest,
          kind: r.kind,
          seen_at: r.seen_at,
          receives_team_matters: r.trust === "firm_root",
          text: r.kind === "new" ? "你的名下新登记了一台电脑。" : "你的名下还有这台电脑。",
        })),
    }),
    "devices.own_answer": async (p, id) => {
      const dev = String(p?.device_id ?? "");
      const answer = p?.answer;
      if (answer !== "mine" && answer !== "not_mine") throw validation("请选择“是我的”或“这不是我的电脑”");
      const rows = db.all<{ key_digest: string; answer: string | null }>(
        `SELECT n.key_digest, n.answer FROM own_device_notices n JOIN device_directory g ON g.tenant_id = n.tenant_id AND g.device_id = n.device_id AND g.key_digest = n.key_digest
          WHERE n.tenant_id = ? AND n.device_id = ? AND g.member_id = ?`,
        [id.tenantId, dev, id.userId],
      );
      if (rows.length === 0 || dev === d.deviceId) throw notFound("这台电脑的登记");
      if (rows.some((r) => r.answer === "not_mine") && answer === "mine") throw new DomainError("conflict", "你已经说过这不是你的电脑，它已被移除", 409, { reason: "receipt_final" });
      const { service } = need();
      const ref = `${dev}:${answer}`;
      db.tx(() => {
        db.run(`UPDATE own_device_notices SET answer = ?, answered_at = ? WHERE tenant_id = ? AND device_id = ?`, [answer, new Date().toISOString(), id.tenantId, dev]);
        enqueueOutbox(db, id.tenantId, { kind: "device_receipt", ref, path: `/v1/devices/${dev}/receipt`, body: { answer } });
        d.audit(id, answer === "mine" ? "device.own_confirmed" : "device.own_denied", "device", dev);
      });
      // 先落库再送：送不出去也不丢，联网后自动补送；界面如实显示送到了没有
      db.run(`UPDATE cp_outbox SET next_at = NULL WHERE tenant_id = ? AND kind = 'device_receipt' AND dedupe_key = ?`, [id.tenantId, ref]);
      await service.flush("device_receipt").catch(() => undefined);
      const st = outboxState(db, id.tenantId, "device_receipt", ref);
      // 云端明确不收（例如这台电脑登记得更晚）：回答已撤回、提醒照旧挂着，把原因说清楚
      if (st?.sent_at && st.last_error) fail({ error: st.last_error, status: 409 });
      const sent = !!st?.sent_at;
      if (sent) db.run(`UPDATE own_device_notices SET reported_at = ? WHERE tenant_id = ? AND device_id = ?`, [new Date().toISOString(), id.tenantId, dev]);
      if (answer === "mine") return { ok: true, sent, text: null };
      const b = governanceBody(db, id.tenantId);
      const risk = riskMembers(db, id.tenantId, b);
      const confirmers = [...new Set(risk.map((r) => r.confirmed_by))].map((u) => name(u, id));
      const told = [...new Set([...risk.map((r) => name(r.uid, id)), ...confirmers])];
      const who = told.length ? told.join("、") : "本所管理员与合伙人";
      const phone = confirmers[0] ?? "本所合伙人";
      return {
        ok: true,
        sent,
        text: sent ? `已通知${who}，那台电脑已被移除，收不到新内容了。请再打电话告诉${phone}，一起核实它是谁登记的。` : `还没有通知到：现在连不上中软服务，联网后会自动补送。请立即打电话告诉${phone}，由他在控制台移除；移除之前那台电脑仍能收到新内容。`,
      };
    },
    "devices.unlisted": (_p, id) => ({
      items: unlistedDevices(db, id.tenantId).map((x) => ({ ...x, member_name: name(x.member_id, id), text: `出现一台本所设备目录里没有的电脑（登记在${name(x.member_id, id)}名下）：它写的内容暂不采用，也收不到事项密钥。请向${name(x.member_id, id)}核实。` })),
      // 同一版目录、内容却不同：不说是谁错了——可能是中软那边出错，也可能是某台电脑收到了假的一份
      conflicts: directoryConflicts(db, id.tenantId).map((c) => {
        const m = memberOfDevice(db, id.tenantId, c.peer_device);
        return {
          key: `${c.version}:${c.theirs}`,
          text: `${m ? `${name(m, id)}的电脑` : "同事的一台电脑"}（尾号 ${c.peer_device.slice(-6)}）收到的本所设备目录，和这台电脑的不一样（第 ${c.version} 版）。已通知风控负责人；弄清之前，请先不要给团队事项加人或换密钥。`,
        };
      }),
    }),

    // ─── 删除、解除保全的第二人确认（G0⑥） ───
    "matters.confirmation_request": async (p, id) => {
      const action = p?.action as ConfirmAction;
      if (!(action in ACTION_TEXT)) throw validation("请选择要确认的是删除、解除保全还是撤销隔离");
      const m = d.requireMatterAccess(String(p?.matter_id ?? ""), id);
      if (action === "release_isolation" && !isolation(db, m.matter_id)) throw new DomainError("conflict", "这个事项没有设隔离", 409, { reason: "not_isolated" });
      d.requireMatterOwner(m.matter_id, id, `${ACTION_TEXT[action]}需要事项负责人提出`);
      const { call, service } = need();
      const reason = ["early", "due", "other"].includes(p?.reason) ? p.reason : "other";
      const ask = () => call("POST", "/v1/matter-confirmations", { action, matter_id: m.matter_id, owners: ownersOf(d.chainDeps(id), m.matter_id), reason });
      let r = await ask();
      if (!r.ok) return fail(r);
      // 中软回的是一份已确认、但在这台电脑上用过的（解除保全只用一次）：先把它撤回再重新申请
      const old = r.json.confirmation as MatterConfirmation;
      if (old.status === "confirmed" && db.get(`SELECT 1 AS x FROM matter_confirmation_uses WHERE confirmation_id = ?`, [old.id])) {
        const w = await call("POST", `/v1/matter-confirmations/${old.id}/withdraw`, {});
        if (!w.ok) throw new DomainError("conflict", `上一份确认已经用过，${old.requested_by === id.userId ? "但没能撤回，请稍后再试" : `要由当时的申请人${name(old.requested_by, id)}再申请，或等它到期`}`, 409, { reason: "confirmation_used" });
        r = await ask();
        if (!r.ok) return fail(r);
      }
      d.audit(id, `matter.confirm_requested_${action}`, "matter", m.matter_id);
      await service.sync().catch(() => undefined);
      return { ok: true, duplicate: r.json.duplicate === true, confirmation: confirmationOut(r.json.confirmation as MatterConfirmation, id) };
    },
    /** 这个事项的隔离（04 §6.5）：名单、还没移出的名单外成员。没有隔离的返回 null。 */
    "matters.isolation": (p, id) => {
      const m = d.requireMatterAccess(String(p?.matter_id ?? ""), id);
      const i = isolation(db, m.matter_id);
      if (!i) return { isolation: null };
      const who = (u: string) => ({ user_id: u, name: name(u, id) });
      return { isolation: { at: i.at, set_by: name(i.set_by, id), allowed: i.allowed.map(who), outside: outsideMembers(db, m.matter_id).map(who), bad_release: i.bad_release ? name(i.bad_release.requested_by, id) : null, is_owner: ownersOf(d.chainDeps(id), m.matter_id).includes(id.userId) } };
    },
    /**
     * 按事项关闭外部检索（恢复第 8 项）：关，谁都可以，立即生效（治理文件取回后本机闸门就拦）；开，须另一位合伙人或风控同意。
     * 要联网才关得了：只记在本机的话，同事的电脑照样会检索。
     */
    "matters.search_block": async (p, id) => {
      const mid = String(p?.matter_id ?? "");
      d.requireMatterWriter(mid, id);
      if (typeof p?.blocked !== "boolean") throw validation("请选择关闭还是恢复");
      const anon = d.anonIdOf(mid);
      const { service, call } = need();
      if (!anon) throw new DomainError("provider_unavailable", "这台电脑没有连接中软服务，做不了这件事", 503);
      const r = await call("PUT", `/v1/anon-matters/${anon}/search-block`, { blocked: p.blocked });
      if (!r.ok) return fail(r);
      await service.sync();
      const blocked = searchBlocked(governanceBody(db, id.tenantId), anon);
      // 云端已关、治理文件却没取回来：本机还拦不住，如实说，不当作已经关好
      if (p.blocked && !blocked) throw new DomainError("provider_unavailable", "云端已经记下，但这台电脑还没收到：请稍后再看，收到之前这个事项仍会检索", 503, { reason: "search_block_not_synced" });
      const pending = !!r.json.pending;
      d.audit(id, p.blocked ? "matter.search_closed" : pending ? "matter.search_reopen_requested" : "matter.search_reopened", "matter", mid);
      return { blocked, pending };
    },
    "matters.confirmations": async (_p, id) => {
      const r = await need().call("GET", "/v1/matter-confirmations");
      if (!r.ok) return r.status === 404 ? { supported: false, items: [] } : fail(r);
      return { supported: true, items: ((r.json.confirmations as MatterConfirmation[]) ?? []).map((c) => confirmationOut(c, id)) };
    },
    "matters.confirmation_decide": async (p, id) => {
      const cid = String(p?.confirmation_id ?? "");
      const what = String(p?.decision ?? "");
      if (!/^mcf_[A-Za-z0-9_-]{8,40}$/.test(cid)) throw notFound("这份申请");
      if (!["confirm", "reject", "withdraw"].includes(what)) throw validation("请选择确认、不同意或撤回");
      if (what === "confirm" && p?.checked !== true) throw validation("请先勾选“我已核对是哪个事项、为什么这样做”");
      const { call, service } = need();
      const r = await call("POST", `/v1/matter-confirmations/${cid}/${what}`, what === "confirm" ? { checked: true } : {});
      if (!r.ok) return fail(r);
      const c = r.json.confirmation as MatterConfirmation;
      d.audit(id, `matter.confirm_${what}`, "matter", c.matter_id, sha(cid));
      await service.sync().catch(() => undefined);
      return { ok: true, confirmation: confirmationOut(c, id) };
    },

    // ─── 审计导出（G1a，本机部分） ───
    "governance.audit_export": async (p, id) => {
      requireFirmRole(id, "只有管理员、合伙人和风控可以导出审计记录");
      const day = (v: unknown, end: boolean): string | null => {
        if (v === undefined || v === null || v === "") return null;
        if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00+08:00`))) throw validation("日期须为 年-月-日");
        return new Date(Date.parse(`${v}T00:00:00+08:00`) + (end ? 86_400_000 : 0)).toISOString();
      };
      const from = day(p?.from, false) ?? "0000";
      const to = day(p?.to, true) ?? "9999";
      const local = db.all<Record<string, unknown>>(
        `SELECT a.audit_event_id, a.created_at, a.actor_id, a.action, a.object_kind, a.object_id, a.detail_hash, s.seq, s.event_hash, s.prev_hash, s.signature, s.signer_device_id, s.payload_hash
           FROM audit_events a LEFT JOIN signed_events s ON s.kind = 'audit_event' AND s.ref_id = CAST(a.audit_event_id AS text)
          WHERE a.tenant_id = ? AND a.created_at >= ? AND a.created_at < ? ORDER BY a.audit_event_id`,
        [id.tenantId, from, to],
      );
      const cloud = db.all<Record<string, unknown>>(`SELECT seq, at, actor_kind, actor_id, action, target, result, prev, hash FROM cp_audit_records WHERE tenant_id = ? AND at >= ? AND at < ? ORDER BY seq`, [id.tenantId, from, to]);
      const at = new Date().toISOString();
      let bytes: Buffer;
      if (p?.format === "csv") {
        // 表格软件会把 = + - @ 开头的单元格当公式：前面加一个单引号
        const cell = (v: unknown) => `"${String(v ?? "").replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"`;
        const rows = [["来源", "时刻（UTC）", "操作人编号", "操作人", "动作", "对象类别", "对象编号", "结果", "序号", "摘要", "动作代号"], ...local.map((r) => ["本机", r.created_at, r.actor_id, r.actor_id === "control_plane" ? "中软服务" : name(String(r.actor_id), id), auditLabel(String(r.action)), r.object_kind, r.object_id, "", r.seq, r.event_hash, r.action]), ...cloud.map((r) => ["中软服务", r.at, r.actor_id, String(r.actor_id).startsWith("usr_") ? name(String(r.actor_id), id) : "", auditLabel(String(r.action)), "", r.target, r.result, r.seq, r.hash, r.action])];
        bytes = Buffer.from(`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`, "utf8");
      } else {
        const body = {
          v: "kwl-audit-export/1",
          tenant_id: id.tenantId,
          device_id: d.deviceId,
          exported_by: id.userId,
          exported_at: at,
          from: from === "0000" ? null : from,
          to: to === "9999" ? null : to,
          scope: "本文件含这台电脑上的操作记录、已取回的中软操作记录与每日链头。别的同事电脑上的本机记录不在内，请在他们的电脑上各自导出。",
          local_chain_check: await d.verifyLedger(),
          cloud_heads_check: d.service?.checkHeadsAgainstStored() ?? null,
          local,
          cloud,
          cloud_heads: d.service?.storedHeads() ?? [],
        };
        const digest = sha(canonicalJson(body));
        bytes = Buffer.from(JSON.stringify({ body, sha256: digest, signature: d.sign(Buffer.from(`kwl-audit-export/1\n${digest}`, "utf8")) }, null, 2), "utf8");
      }
      const digest = sha(bytes);
      const saved = p?.save_path ? d.saveTo(String(p.save_path), bytes) : null;
      d.audit(id, "governance.audit_exported", "tenant", id.tenantId, digest);
      return { filename: saved?.name ?? `审计记录-${at.slice(0, 10)}.${p?.format === "csv" ? "csv" : "json"}`, ...(saved ? { saved: true } : { data_base64: bytes.toString("base64") }), sha256: digest, counts: { local: local.length, cloud: cloud.length } };
    },
  };
}

/** 没有确认时拒绝的错误（matters.purge、matters.hold 共用）。 */
export function confirmationError(action: ConfirmAction, reason: "governance_missing" | "governance_stale" | "no_confirmation"): DomainError {
  const t = ACTION_TEXT[action];
  const text = {
    governance_missing: `团队事项的${t}要本所风控确认；这台电脑还没取到本所的设置，请联网同步后再试`,
    governance_stale: `本所的设置已超过 7 天没有更新，不能据此${t}：请联网同步后再试`,
    no_confirmation: `团队事项的${t}要本所风控确认：请先点“请风控确认”，确认后 14 天内可以${t}`,
  }[reason];
  return new DomainError(FaultCode.riskConfirmRequired, text, 409, { reason, action });
}
