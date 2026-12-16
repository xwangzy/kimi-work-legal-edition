/**
 * 本所治理接口：风控任免、删除确认、隔离与中继操作（设备与网页两条路）。
 */
import { AUDIT_ACTION_TEXT } from "../audit-labels.ts";
import { AUDIT_GENESIS, type CpAuditRecord, FIRM_SWITCHES, GOV_MATTER_ID_RE, certIssuerOf, custodyBytes, isDeviceCounts } from "@zr-legal/firm-trust";
import { type AccountRecord, type SessionRecord } from "../accounts.ts";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { RecordsBook, parseRecords } from "../records.ts";
import { dayOf } from "../usage-ledger.ts";
import { dayStr, todayNum } from "../activity.ts";
import { forecastExhaust, memberLimitOf, pausedOf, ratio, revokeTransfer, seatUnits, totalsOf, transferNet, transferQuota, usedOf } from "../quota.ts";
import { periodBounds } from "../billing.ts";
import { verifyBytes } from "@zr-legal/keys";
import { writeXlsx } from "../xlsx.ts";
import { CHAIN_CLIENT_VERSION, CpError, DAY_MS, type DeviceRecord, OFFICE_MODE_TEXT, type TenantRecord, XLSX_TYPE } from "../model.ts";
import type { CpContext } from "./context.ts";

export function createGovernanceRoutes(cp: CpContext) {
  /** V55：设备签名的治理接口（契约 §2～§10）。返回 true = 已应答。 */
  const governanceDeviceRoute = async (_req: IncomingMessage, res: ServerResponse, method: string, p: string, _url: URL, raw: string, t: TenantRecord, dev: DeviceRecord, mark: (action: string, target?: string | null) => void): Promise<boolean> => {
    const uid = dev.cert.memberId;
    const detail = (d: Record<string, number>): void => {
      const c = cp.auditCtx.get(res);
      if (c) c.entry.detail = d;
    };
    if (method === "GET" && p === "/v1/firm-governance") {
      cp.requireDeviceMemberActive(t, dev);
      cp.send(res, 200, await cp.seal("kwl-firm-governance", cp.gov.body(t)));
      return true;
    }
    if (method === "GET" && p === "/v1/notices") {
      cp.requireDeviceMemberActive(t, dev);
      cp.gov.sweep(t);
      cp.send(res, 200, { ok: true, ...cp.gov.noticesFor(t, uid) });
      return true;
    }
    const nr = /^\/v1\/notices\/(ntc_[A-Za-z0-9_-]{16})\/read$/.exec(p);
    if (method === "POST" && nr) {
      cp.requireDeviceMemberActive(t, dev);
      cp.gov.readNotice(t, uid, nr[1]!);
      cp.send(res, 200, { ok: true });
      return true;
    }
    if (p === "/v1/matter-confirmations" && (method === "GET" || method === "POST")) {
      cp.requireDeviceMemberActive(t, dev);
      if (method === "GET") {
        cp.send(res, 200, { ok: true, confirmations: [...cp.gov.confirmationsFor(t, uid), ...cp.gov.releasesFor(t, uid)].sort((x, y) => (x.requested_at < y.requested_at ? 1 : -1)).slice(0, 200) });
        return true;
      }
      const ask = cp.parseJson(raw);
      if (ask.action === "release_isolation") {
        mark("isolation.release_request");
        const r0 = cp.gov.requestRelease(t, { uid, device: dev.cert.deviceId }, ask);
        const c0 = cp.auditCtx.get(res);
        if (c0) c0.entry.target = r0.release.matter_id;
        detail({ duplicate: r0.duplicate ? 1 : 0 });
        cp.send(res, 200, { ok: true, confirmation: r0.release, ...(r0.duplicate ? { duplicate: true } : {}) });
        return true;
      }
      mark("matter.confirm_request");
      const r = cp.gov.requestConfirmation(t, { uid, device: dev.cert.deviceId }, ask);
      const c = cp.auditCtx.get(res);
      if (c) c.entry.target = r.confirmation.matter_id;
      detail({ delete: r.confirmation.action === "delete" ? 1 : 0, duplicate: r.duplicate ? 1 : 0 });
      cp.send(res, 200, { ok: true, confirmation: r.confirmation, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    const mc = /^\/v1\/matter-confirmations\/(mcf_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && mc) {
      cp.requireDeviceMemberActive(t, dev);
      const release = cp.gov.isReleaseId(t, mc[1]!);
      mark(`${release ? "isolation.release" : "matter.confirm"}_${mc[2] === "confirm" ? "approve" : mc[2]}`, mc[1]!);
      // 风控在电脑上确认：须是律所根签的证书（账号签发钥签的电脑，控制面自己就能造一台）
      if (mc[2] === "confirm" && certIssuerOf(dev.cert) !== "firm_root") throw new CpError(403, "firm_root_device_required", "这台电脑还没有被本所确认：请先让管理员确认这台电脑，或在网页控制台确认");
      if (release) {
        const y = cp.gov.decideRelease(t, uid, mc[1]!, mc[2] as "confirm" | "reject" | "withdraw", raw ? cp.parseJson(raw) : {});
        const c0 = cp.auditCtx.get(res);
        if (c0) c0.entry.target = y.matter_id;
        cp.send(res, 200, { ok: true, confirmation: y });
        return true;
      }
      const c = cp.gov.decideConfirmation(t, uid, mc[1]!, mc[2] as "confirm" | "reject" | "withdraw", raw ? cp.parseJson(raw) : {});
      const x = cp.auditCtx.get(res);
      if (x) x.entry.target = c.matter_id;
      detail({ delete: c.action === "delete" ? 1 : 0 });
      cp.send(res, 200, { ok: true, confirmation: c });
      return true;
    }
    // 核对码比对的结果（管理员电脑上每比一次报一次）：同一申请三次对不上即自动拒绝
    const jc = /^\/v1\/join-requests\/([A-Za-z0-9_-]{1,64})\/check$/.exec(p);
    if (method === "POST" && jc) {
      mark("join.check", jc[1]!);
      cp.requireAdmin(t, dev);
      const b = cp.parseJson(raw);
      if (typeof b.match !== "boolean") throw new CpError(400, "check_invalid", "match 须为 true 或 false");
      const jr = t.joinRequests.get(jc[1]!);
      if (jr?.decided_by === "check_code") {
        cp.auditCtx.delete(res);
        cp.send(res, 200, { ok: true, mismatches: jr.check_mismatches ?? 3, locked: true });
        return true;
      }
      if (!jr || jr.status !== "pending" || Date.parse(jr.created_at) + 7 * DAY_MS <= cp.now()) throw new CpError(404, "join_unknown", "没有这个待批准的申请");
      if (!b.match) jr.check_mismatches = (jr.check_mismatches ?? 0) + 1;
      const n = jr.check_mismatches ?? 0;
      const lockedNow = n >= 3;
      if (lockedNow) {
        Object.assign(jr, { status: "rejected", decided_at: cp.iso(), decided_by: "check_code" });
        cp.gov.checkCodeLocked(t, { uid: `usr_${cp.firmSlugOf(t.tid)}_${jr.member_slug}`, deviceId: jr.device_id });
      }
      detail({ match: b.match ? 1 : 0, mismatches: n, locked: lockedNow ? 1 : 0 });
      cp.send(res, 200, { ok: true, mismatches: n, locked: lockedNow });
      return true;
    }
    const dr = /^\/v1\/devices\/([A-Za-z0-9_-]{1,128})\/receipt$/.exec(p);
    if (method === "POST" && dr) {
      mark("device.receipt", dr[1]!);
      cp.requireDeviceMemberActive(t, dev);
      const target = t.devices.get(dr[1]!);
      if (!target || target.cert.memberId !== uid) throw new CpError(404, "device_unknown", "你名下没有这台电脑");
      if (dr[1] === dev.cert.deviceId) throw new CpError(409, "receipt_same_device", "不能在这台电脑上否认它自己：请在你的另一台电脑或网页上操作");
      const answer = cp.parseJson(raw).answer;
      // 后来的电脑不能否认先来的：否则冒名加进来的那台反过来把本人原来的电脑挤掉
      if (answer === "not_mine" && !target.revoked_at && dev.registered_at > target.registered_at) throw new CpError(403, "receipt_older_device", "这台电脑登记得比它晚，不能在这里否认它：请在你原来的电脑上操作，或联系管理员移除");
      const r = cp.gov.receipt(t, uid, dev.cert.deviceId, dr[1]!, answer);
      if (r.answer === "not_mine" && r.first && !target.revoked_at) cp.revokeDeviceFully(t, dr[1]!, dev.cert.deviceId);
      if (!r.first) cp.auditCtx.delete(res);
      else detail({ not_mine: r.answer === "not_mine" ? 1 : 0 });
      cp.send(res, 200, { ok: true, device_id: dr[1], answer: r.answer, revoked: !!t.devices.get(dr[1]!)?.revoked_at });
      return true;
    }
    if (method === "POST" && (p === "/v1/firm-records/office" || p === "/v1/firm-records/labels")) {
      cp.requireDeviceMemberActive(t, dev);
      const kind = p.endsWith("office") ? ("office" as const) : ("labels" as const);
      const rows = parseRecords(kind, cp.parseJson(raw), cp.now());
      if (!rows) throw new CpError(400, "record_invalid", "记录不合法：每批 1–100 条，只收约定的字段（不收文件内容、事项名称；标识日志也不收文件名）");
      let r: ReturnType<RecordsBook["append"]>;
      try {
        r = cp.records.append(t.tid, kind, rows, { uid, dev: dev.cert.deviceId }, cp.now());
      } catch {
        throw new CpError(500, "records_unavailable", "记录暂时写不进去：稍后会自动重发");
      }
      cp.send(res, 200, { ok: true, ...r });
      return true;
    }
    if (method === "GET" && p === "/v1/audit/heads") {
      cp.requireDeviceMemberActive(t, dev);
      cp.send(res, 200, await cp.seal("kwl-audit-heads", cp.auditHeadsBody(t)));
      return true;
    }
    if (method === "POST" && p === "/v1/member-removals") {
      // 被移出的人自己的电脑也要能报（他仍是本所成员）；已停用的账号不收
      cp.requireDeviceMemberActive(t, dev);
      cp.send(res, 200, { ok: true, ...cp.gov.reportRemovals(t, dev.cert.deviceId, cp.parseJson(raw)) });
      return true;
    }
    if (method === "POST" && p === "/v1/late-events") {
      cp.requireDeviceMemberActive(t, dev);
      const { devices, ...r } = cp.gov.reportLate(t, cp.parseJson(raw));
      for (const id of devices) cp.audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: "matter.late_events", target: id, result: "ok" });
      cp.send(res, 200, { ok: true, ...r });
      return true;
    }
    if (method === "POST" && p === "/v1/directory-conflicts") {
      cp.requireDeviceMemberActive(t, dev);
      const { fresh, ...r } = cp.gov.reportDirectoryConflicts(t, dev.cert.deviceId, cp.parseJson(raw));
      for (const c of fresh) cp.audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: "device.directory_conflict", target: c.peer_device, result: "ok", detail: { version: c.version, cloud_differs: c.cloud === "theirs" || c.cloud === "neither" ? 1 : 0 } });
      // 也可能是云端自己出了问题：平台侧同时告警
      if (fresh.length) cp.addAlert({ kind: "directory_conflict", level: "critical", tid: t.tid, aid: null, provider: null, pct: null, message: `${t.name ?? t.tid} 有 ${fresh.length} 处设备目录对不上（版本 ${[...new Set(fresh.map((c) => c.version))].join("、")}）：${((bad, old) => [bad ? `${bad} 处与云端现在的目录也不同` : "", old ? `${old} 处的版本已经更新、没法核对` : ""].filter(Boolean).join("，") || "报告的电脑与云端现在的目录一致")(fresh.filter((c) => c.cloud === "theirs" || c.cloud === "neither").length, fresh.filter((c) => c.cloud === "unknown").length)}。累计 ${cp.gov.state(t).directory_conflicts.length} 处` });
      cp.send(res, 200, { ok: true, ...r });
      return true;
    }
    // 用恢复份额打开过一个事项：先在律所电脑上记下，联网后报来（内核发件箱重发，按 use_id 幂等）
    if (method === "POST" && p === "/v1/escrow-uses") {
      mark("matter.escrow_used");
      cp.requireDeviceMemberActive(t, dev);
      const u = cp.gov.escrowUsed(t, { uid, device: dev.cert.deviceId }, cp.parseJson(raw));
      if (u.duplicate) cp.auditCtx.delete(res);
      else {
        const c = cp.auditCtx.get(res);
        if (c) c.entry.target = u.use.matter_id;
        detail({ shares: u.use.shares.length });
      }
      cp.send(res, 200, { ok: true, ...(u.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    // 恢复份额交给保管人没有：开通律所的电脑报来，没交好之前本所的电脑都不建团队事项
    if (method === "POST" && p === "/v1/escrow-custody") {
      cp.requireDeviceMemberActive(t, dev);
      cp.requireRevoker(t, dev);
      const b = cp.parseJson(raw);
      const state = b?.state;
      const at = typeof b?.at === "string" ? Date.parse(b.at) : NaN;
      if ((state !== "pending" && state !== "settled") || typeof b.proof !== "string" || !(at <= cp.now() + 10 * 60_000) || new Date(at).toISOString() !== b.at) throw new CpError(400, "record_invalid", "上报内容不合法");
      // 只认持有律所根的那台电脑（开通律所的电脑，或用恢复包接替它的）签出来的
      if (!t.root_public_key_pem || !verifyBytes(t.root_public_key_pem, custodyBytes(state, b.at), b.proof)) throw new CpError(403, "firm_root_required", "只有开通律所的那台电脑能报这一项");
      const g = cp.gov.edit(t);
      // 乱序到达的旧状态不收
      if (g.escrow_custody && at <= Date.parse(g.escrow_custody.at)) return cp.send(res, 200, { ok: true, stale: true }), true;
      if (g.escrow_custody?.state === state) g.escrow_custody.at = b.at;
      else {
        g.escrow_custody = { state, at: b.at, device_id: dev.cert.deviceId };
        cp.audit({ tid: t.tid, actor: { kind: "device", id: dev.cert.deviceId }, action: state === "settled" ? "firm.escrow_settled" : "firm.escrow_pending", target: t.tid, result: "ok" });
      }
      cp.send(res, 200, { ok: true });
      return true;
    }
    // 本机计数（每台电脑每天一次）：只有三个数，不含事项编号与名称
    if (method === "POST" && p === "/v1/firm-records/device-counts") {
      cp.requireDeviceMemberActive(t, dev);
      const c = cp.parseJson(raw);
      if (!isDeviceCounts(c)) throw new CpError(400, "record_invalid", "计数不合法：只收约定的三个字段");
      cp.gov.noteCounts(t, { uid, device: dev.cert.deviceId }, c);
      cp.send(res, 200, { ok: true });
      return true;
    }
    // 停用、移出成员的电脑来取“删除本机密钥包裹”的指令（这里故意不要求成员在用）
    if (method === "GET" && p === "/v1/device/key-wipe") {
      cp.send(res, 200, await cp.seal("kwl-key-wipe", { tid: t.tid, device_id: dev.cert.deviceId, uid, issued_at: cp.iso(), wipe: cp.gov.keyWipeFor(t, uid, dev.cert.deviceId) }));
      return true;
    }
    if (method === "POST" && p === "/v1/device/key-wipe/done") {
      mark("device.key_wipe_done", dev.cert.deviceId);
      const r = cp.gov.keyWipeDone(t, uid, dev.cert.deviceId, cp.parseJson(raw));
      if (r.duplicate) cp.auditCtx.delete(res);
      else detail({ removed: r.removed });
      cp.send(res, 200, { ok: true, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    // 系统失败的用量返还（R-40）
    if (p === "/v1/usage/refunds" && (method === "GET" || method === "POST")) {
      cp.requireDeviceMemberActive(t, dev);
      if (method === "GET") {
        cp.send(res, 200, { ok: true, refunds: cp.firmBilling.refundsFor(t, uid) });
        return true;
      }
      mark("quota.refund_request");
      const r = cp.firmBilling.requestRefund(t, { uid, device: dev.cert.deviceId }, cp.parseJson(raw));
      if (r.duplicate) cp.auditCtx.delete(res);
      else {
        const c = cp.auditCtx.get(res);
        if (c) c.entry.target = r.refund.id;
        detail({ requests: r.refund.request_ids.length, done: r.refund.status === "done" ? 1 : 0 });
        if (r.refund.status === "pending") cp.addAlert({ kind: "refund_pending", level: "info", tid: t.tid, aid: cp.accountOfMember(t.tid, uid)?.aid ?? null, provider: null, pct: null, message: `${t.name ?? t.tid} 有一笔用量返还等核对` });
      }
      cp.send(res, 200, { ok: true, refund: cp.firmBilling.refundsFor(t, uid).find((x) => x.id === r.refund.id) ?? null, ...(r.duplicate ? { duplicate: true } : {}) });
      return true;
    }
    const sb = /^\/v1\/anon-matters\/([A-Za-z0-9_-]{16,64})\/search-block$/.exec(p);
    if (method === "PUT" && sb) {
      mark("matter.search_block", sb[1]!);
      cp.requireDeviceMemberActive(t, dev);
      const blocked = cp.parseJson(raw).blocked;
      if (typeof blocked !== "boolean") throw new CpError(400, "search_block_invalid", "blocked 须为 true 或 false");
      const r = cp.gov.setSearchBlock(t, uid, sb[1]!, blocked);
      if (!r.changed) cp.auditCtx.delete(res);
      else detail({ blocked: blocked ? 1 : 0, pending: r.change ? 1 : 0 });
      cp.send(res, 200, { ok: true, blocked: r.blocked, ...(r.change ? { pending: { id: r.change.id, expires_at: r.change.expires_at } } : {}) });
      return true;
    }
    const ab = /^\/v1\/anon-matters\/([A-Za-z0-9_-]{16,64})\/ai-block$/.exec(p);
    if (method === "PUT" && ab) {
      mark("matter.ai_block", ab[1]!);
      cp.requireDeviceMemberActive(t, dev);
      const blocked = cp.parseJson(raw).blocked;
      if (typeof blocked !== "boolean") throw new CpError(400, "ai_block_invalid", "blocked 须为 true 或 false");
      const g = cp.gov.edit(t);
      const cur = g.ai_block[ab[1]!];
      if (blocked === !!cur) {
        cp.auditCtx.delete(res);
        cp.send(res, 200, { ok: true, blocked });
        return true;
      }
      if (blocked) {
        if (Object.keys(g.ai_block).length >= 20_000) throw new CpError(429, "ai_block_full", "本所标记“不使用 AI”的事项太多");
        g.ai_block[ab[1]!] = { by: uid, at: cp.iso() };
      } else {
        // 放宽：当初标的人，或管理员、合伙人、风控
        const r = cp.effectiveRoleOf(t, dev);
        if (cur!.by !== uid && r !== "admin" && r !== "partner" && !cp.gov.isRisk(t, uid)) throw new CpError(403, "ai_block_not_yours", "只有当初标记的人、管理员、合伙人或风控可以取消");
        delete g.ai_block[ab[1]!];
      }
      cp.feedVersion += 1;
      detail({ blocked: blocked ? 1 : 0 });
      cp.send(res, 200, { ok: true, blocked });
      return true;
    }
    return false;
  };
  /** V55：控制台的本所治理接口（契约 §12）。返回 true = 已应答。 */
  const governanceFirmRoute = async (_req: IncomingMessage, res: ServerResponse, method: string, p: string, url: URL, raw: string, t: TenantRecord, s: SessionRecord, a: AccountRecord): Promise<boolean> => {
    const uid = cp.uidOfAccount(a);
    const mark = (action: string, target: string | null, detail?: Record<string, number>) => cp.auditCtx.set(res, { entry: { tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, ...(detail ? { detail } : {}) }, written: false });
    const risky = cp.gov.isRisk(t, uid);
    const viewer = a.role === "admin" || a.role === "partner" || risky;
    const needViewer = (): void => {
      if (!viewer) throw new CpError(403, "firm_role_required", "只有本所管理员、合伙人和风控可以查看");
    };
    const needTeam = (): void => {
      if (cp.kindOf(t) !== "team") throw new CpError(403, "team_only", "个人工作室没有团队管理功能：升级为团队后可用");
    };
    const needAdmin = (): void => {
      if (a.role !== "admin") throw new CpError(403, "firm_role_required", "只有本所管理员可以做这项操作");
      needTeam();
    };
    const done = (body: unknown): true => {
      cp.send(res, 200, body);
      return true;
    };
    if (method === "GET" && p === "/v1/firm/governance") {
      needViewer();
      cp.gov.sweep(t);
      const g = cp.gov.state(t);
      const old = [...t.devices.values()].filter((d) => !d.revoked_at && certIssuerOf(d.cert) === "firm_root" && !cp.chainCapable(d));
      return done({
        ok: true,
        team: cp.kindOf(t) === "team",
        me: { uid, role: a.role, risk: risky },
        ...cp.riskView(t),
        usage_stats: { enabled: !g.usage_stats_off, changed_at: g.usage_stats_off?.at ?? null },
        retention_default_days: g.retention_days,
        member_chain: { mode: g.member_chain, client_version: CHAIN_CLIENT_VERSION, old_devices: old.slice(0, 50).map((d) => ({ device_id: d.cert.deviceId, name: d.name ?? null, member: cp.memberLabel(t, d.cert.memberId), version: d.client_version ?? null })), old_count: old.length },
        office: { enabled: cp.officeOf(t).enabled, members: g.office_members },
        members: [...cp.accounts.values()].filter((x) => x.tid === t.tid && cp.memberActive(x)).map((x) => ({ aid: x.aid, uid: cp.uidOfAccount(x), name: x.name, role: x.role })),
        relay_ops: (a.role === "admin" || risky ? g.relay_ops : []).slice(0, 50).map((x) => cp.relayOpView(t, x)),
        confirmations: (a.role === "admin" || a.role === "partner" || risky ? [...g.confirmations.slice(0, 100), ...g.isolation_releases.slice(0, 100)] : []).map((c) => cp.confirmationView(t, c)),
        isolations: [...g.isolations].sort((x, y) => (x.at < y.at ? 1 : -1)).slice(0, 2000).map((x) => ({ matter_id: x.matter_id, allowed: x.allowed, allowed_names: x.allowed.map((u) => cp.nameOfUid(t, u)), at: x.at, by_name: cp.nameOfUid(t, x.by), release: x.release ? { at: x.release.at, requested_by_name: cp.nameOfUid(t, x.release.requested_by), confirmed_by_name: cp.nameOfUid(t, x.release.confirmed_by) } : null })),
        single_confirm: g.single_confirm.map((x) => ({ type: x.type, at: x.at, by_name: cp.nameOfUid(t, x.by) })),
        removals: cp.gov.removalsOf(t).slice(0, 200).map((x) => ({ matter_id: x.matter_id, uid: x.uid, name: cp.nameOfUid(t, x.uid), at: x.at, remaining: x.remaining, erase: x.permit ? { at: x.permit.at, by_name: cp.nameOfUid(t, x.permit.by) } : null })),
        offboarded: g.offboarded.slice(-50).reverse().map((x) => ({ ...x, name: cp.nameOfUid(t, x.uid) })),
        switches: Object.fromEntries(FIRM_SWITCHES.map((k) => [k, ((x) => ({ on: x?.on === true, at: x?.at ?? null, by_name: x ? cp.nameOfUid(t, x.by) : null, confirmed_by_name: x?.confirmed_by ? cp.nameOfUid(t, x.confirmed_by) : null }))(g.switches[k])])),
        search_blocked: Object.entries(g.search_block).sort((x, y) => (x[1].at < y[1].at ? 1 : -1)).slice(0, 200).map(([anon, x]) => ({ anon, at: x.at, by_name: cp.nameOfUid(t, x.by) })),
        changes: g.changes.slice(0, 50).map((x) => cp.changeView(t, x, uid)),
        knowledge: { approvers: g.knowledge_approvers.map((x) => ({ uid: x.uid, name: cp.nameOfUid(t, x.uid), must: x.must, at: x.at, ended_at: x.ended_at, ended_why: x.ended_why ?? null, proposed_by_name: cp.nameOfUid(t, x.proposed_by), confirmed_by_name: cp.nameOfUid(t, x.confirmed_by), licensed_by_name: cp.nameOfUid(t, x.licensed.by), licensed_at: x.licensed.at })).reverse() },
        counts: cp.gov.countsOf(t),
        key_wipes: cp.gov.keyWipesOf(t).map((x) => ({ device_id: x.device_id, name: t.devices.get(x.device_id)?.name ?? null, member: cp.memberLabel(t, x.uid), since: x.since, at: x.done_at, removed: x.removed })),
        audit_head: t.audit_heads?.at(-1) ?? null,
      });
    }
    if (method === "POST" && p === "/v1/firm/risk/proposals") {
      mark("risk.propose", null);
      needTeam();
      cp.requireFreshReauth(s);
      const x = cp.gov.proposeRisk(t, a, cp.parseJson(raw));
      mark("risk.propose", x.uid, { appoint: x.action === "appoint" ? 1 : 0 });
      return done({ ok: true, proposal: x, ...cp.riskView(t) });
    }
    const rp = /^\/v1\/firm\/risk\/proposals\/(rsk_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && rp) {
      mark(`risk.${rp[2]}`, rp[1]!);
      needTeam();
      if (rp[2] === "confirm") cp.requireFreshReauth(s);
      const x = cp.gov.decideRisk(t, a, rp[1]!, rp[2] as "confirm" | "reject" | "withdraw");
      mark(`risk.${rp[2]}`, x.uid, { appoint: x.action === "appoint" ? 1 : 0 });
      return done({ ok: true, proposal: x, ...cp.riskView(t) });
    }
    if (method === "GET" && p === "/v1/firm/matter-confirmations") {
      needViewer();
      cp.gov.sweep(t);
      return done({ ok: true, confirmations: cp.gov.state(t).confirmations.slice(0, 200).map((c) => cp.confirmationView(t, c)) });
    }
    const mc = /^\/v1\/firm\/matter-confirmations\/(mcf_[A-Za-z0-9_-]{16})\/(confirm|reject)$/.exec(p);
    if (method === "POST" && mc) {
      const release = cp.gov.isReleaseId(t, mc[1]!);
      const act = `${release ? "isolation.release" : "matter.confirm"}_${mc[2] === "confirm" ? "approve" : "reject"}`;
      mark(act, mc[1]!);
      cp.requireFreshReauth(s);
      if (release) {
        const y = cp.gov.decideRelease(t, uid, mc[1]!, mc[2] as "confirm" | "reject", cp.parseJson(raw));
        mark(act, y.matter_id);
        return done({ ok: true, confirmation: cp.confirmationView(t, y) });
      }
      const c = cp.gov.decideConfirmation(t, uid, mc[1]!, mc[2] as "confirm" | "reject", cp.parseJson(raw));
      mark(`matter.confirm_${mc[2] === "confirm" ? "approve" : "reject"}`, c.matter_id, { delete: c.action === "delete" ? 1 : 0 });
      return done({ ok: true, confirmation: cp.confirmationView(t, c) });
    }
    // 请中软运营在中继上重置一个事项的副本、或撤销误删：管理员提出，风控确认，运营才能动手
    if (method === "POST" && p === "/v1/firm/relay-ops") {
      mark("firm.relay_op_request", null);
      needAdmin();
      cp.requireFreshReauth(s);
      const x = cp.gov.requestRelayOp(t, a, cp.parseJson(raw));
      mark("firm.relay_op_request", x.request.matter_id, { restore: x.request.what === "restore" ? 1 : 0, duplicate: x.duplicate ? 1 : 0 });
      return done({ ok: true, request: cp.relayOpView(t, x.request), ...(x.duplicate ? { duplicate: true } : {}) });
    }
    const ro = /^\/v1\/firm\/relay-ops\/(rop_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && ro) {
      const act = `firm.relay_op_${ro[2] === "confirm" ? "approve" : ro[2]}`;
      mark(act, ro[1]!);
      needTeam();
      if (ro[2] === "confirm") cp.requireFreshReauth(s);
      const x = cp.gov.decideRelayOp(t, uid, ro[1]!, ro[2] as "confirm" | "reject" | "withdraw", raw ? cp.parseJson(raw) : {});
      mark(act, x.matter_id, { restore: x.what === "restore" ? 1 : 0 });
      return done({ ok: true, request: cp.relayOpView(t, x) });
    }
    // ─── V55 第 8 项：律所开关、按事项关闭外部检索、本所知识库的批准人。收紧即时，放宽由另一个人确认 ───
    const sw = /^\/v1\/firm\/switches\/([a-z_]{1,40})$/.exec(p);
    if (method === "PUT" && sw) {
      mark("firm.switch", sw[1]!);
      needAdmin();
      const on = cp.parseJson(raw).on;
      if (on === false) cp.requireFreshReauth(s);
      const x = cp.gov.setSwitch(t, uid, sw[1]!, on);
      mark("firm.switch", sw[1]!, { on: on ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, applied: x.applied, change: x.change ? cp.changeView(t, x.change, uid) : null });
    }
    if (method === "PUT" && p === "/v1/firm/search-block") {
      mark("matter.search_block", null);
      needAdmin();
      const b = cp.parseJson(raw);
      // 给事项编号（在律所电脑的事项页能复制）或匿名编号；编号在云端只算成匿名编号，不留原文
      const anon = typeof b.matter_id === "string" && GOV_MATTER_ID_RE.test(b.matter_id) ? cp.anonMatterOf(t, b.matter_id) : typeof b.anon === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(b.anon) ? b.anon : null;
      if (!anon || typeof b.blocked !== "boolean") throw new CpError(400, "search_block_invalid", "请填完整的事项编号（mat_ 开头）");
      if (!b.blocked) cp.requireFreshReauth(s);
      const x = cp.gov.setSearchBlock(t, uid, anon, b.blocked);
      mark("matter.search_block", anon, { blocked: b.blocked ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, anon, blocked: x.blocked, change: x.change ? cp.changeView(t, x.change, uid) : null });
    }
    if (method === "POST" && p === "/v1/firm/knowledge-approvers") {
      mark("knowledge.approver_propose", null);
      needAdmin();
      cp.requireFreshReauth(s);
      const x = cp.gov.proposeApprover(t, a, cp.parseJson(raw));
      mark("knowledge.approver_propose", x.change.uid!, { must: x.change.must ? 1 : 0, licensed_declared: 1, duplicate: x.duplicate ? 1 : 0 });
      return done({ ok: true, change: cp.changeView(t, x.change, uid), ...(x.duplicate ? { duplicate: true } : {}) });
    }
    const ka = /^\/v1\/firm\/knowledge-approvers\/(usr_[A-Za-z0-9_-]{1,200})\/(must|end)$/.exec(p);
    if (method === "POST" && ka) {
      const act = ka[2] === "end" ? "knowledge.approver_end" : "knowledge.approver_must";
      mark(act, ka[1]!);
      needAdmin();
      if (ka[2] === "end") {
        cp.gov.endApprover(t, a, ka[1]!);
        return done({ ok: true });
      }
      const must = cp.parseJson(raw).must;
      if (must === true) cp.requireFreshReauth(s);
      const x = cp.gov.setApproverMust(t, a, ka[1]!, must);
      mark(act, ka[1]!, { must: must ? 1 : 0, pending: x.change ? 1 : 0 });
      return done({ ok: true, applied: x.applied, change: x.change ? cp.changeView(t, x.change, uid) : null });
    }
    // ─── V55 04 §6.5 隔离、§13 第 11b 项期限单人确认：只有风控能设 ───
    if (method === "PUT" && p === "/v1/firm/isolations") {
      mark("isolation.set", null);
      needTeam();
      const b = cp.parseJson(raw);
      // 批量导入时可以写登录邮箱：只在本所在用成员里对，对不上的由规则指明是第几条
      if (risky && Array.isArray(b.items)) {
        const byEmail = new Map([...cp.accounts.values()].filter((y) => y.tid === t.tid && cp.memberActive(y)).flatMap((y) => ((e) => (e ? [[e.toLowerCase(), cp.uidOfAccount(y)] as const] : []))(cp.emailOf(y))));
        for (const y of b.items as { allowed?: unknown }[]) if (y && typeof y === "object" && Array.isArray(y.allowed)) y.allowed = y.allowed.map((v) => (typeof v === "string" && v.includes("@") ? (byEmail.get(v.trim().toLowerCase()) ?? v) : v));
      }
      const x = cp.gov.setIsolations(t, uid, b);
      // 改名单可能放人进来：要复核；第一次设是纯收紧，不用
      if (x.changes.some((c) => !c.created)) cp.requireFreshReauth(s);
      for (const c of x.changes) {
        const row = (action: string, target: string, detail?: Record<string, number>) => cp.audit({ tid: t.tid, actor: { kind: "account", id: a.aid }, action, target, result: "ok", ...(detail ? { detail } : {}) });
        row(c.created ? "isolation.set" : "isolation.change", c.matter_id, { added: c.added.length, removed: c.removed.length });
        for (const u of c.added) row("isolation.allow", `${c.matter_id}:${u}`);
        for (const u of c.removed) row("isolation.disallow", `${c.matter_id}:${u}`);
      }
      // 已逐个事项、逐人记过：不再重复记一行总的
      cp.auditCtx.delete(res);
      return done({ ok: true, changed: x.changes.length, unchanged: x.unchanged });
    }
    // 04 §9.3：移出后他电脑上的 AI 工作文件只封存；清除不能恢复，只有风控能允许
    if (method === "PUT" && p === "/v1/firm/erase-removed") {
      const b = cp.parseJson(raw);
      mark("matter.erase_allow", null);
      needTeam();
      const x = cp.gov.allowErase(t, uid, b);
      if (x.created) {
        cp.requireFreshReauth(s);
        mark("matter.erase_allow", `${x.permit.matter_id}:${x.permit.uid}`);
      } else cp.auditCtx.delete(res);
      return done({ ok: true, permit: x.permit, ...(x.created ? {} : { duplicate: true }) });
    }
    if (method === "PUT" && p === "/v1/firm/single-confirm") {
      mark("deadline.single_confirm", null);
      needTeam();
      const x = cp.gov.setSingleConfirm(t, uid, cp.parseJson(raw).types);
      if (x.added.length) cp.requireFreshReauth(s);
      for (const ty of [...x.added, ...x.removed]) cp.audit({ tid: t.tid, actor: { kind: "account", id: a.aid }, action: x.added.includes(ty) ? "deadline.single_allow" : "deadline.single_revoke", target: ty, result: "ok" });
      cp.auditCtx.delete(res); // 上面已按类型逐条记过
      return done({ ok: true, single_confirm: cp.gov.state(t).single_confirm });
    }
    const ch = /^\/v1\/firm\/changes\/(fch_[A-Za-z0-9_-]{16})\/(confirm|reject|withdraw)$/.exec(p);
    if (method === "POST" && ch) {
      const act = `firm.change_${ch[2] === "confirm" ? "approve" : ch[2]}`;
      mark(act, ch[1]!);
      needTeam();
      if (ch[2] === "confirm") cp.requireFreshReauth(s);
      const x = cp.gov.decideChange(t, uid, ch[1]!, ch[2] as "confirm" | "reject" | "withdraw");
      mark(act, x.uid ?? x.anon ?? x.switch ?? x.id, { ...(x.kind === "kb_appoint" || x.kind === "kb_must" ? { knowledge: 1 } : {}) });
      return done({ ok: true, change: cp.changeView(t, x, uid) });
    }
    // ─── V55 第 8 项：看板、额度调拨、操作记录 ───
    const needHead = (): void => {
      if (a.role !== "admin" && a.role !== "partner") throw new CpError(403, "firm_role_required", "只有本所管理员和合伙人可以查看");
    };
    if (method === "GET" && p === "/v1/firm/dashboard") {
      needHead();
      needTeam();
      const T = todayNum(cp.now());
      const keys = cp.activity.memberKeysOf(t.tid);
      const sum = (from: number, to: number): { started: number; done: number; approved: number; exported: number } | null => {
        const cs = keys.map((k) => cp.activity.countsOf(t.tid, k, from, to)).filter((c) => c !== null);
        return cs.length ? { started: cs.reduce((n, c) => n + c.started, 0), done: cs.reduce((n, c) => n + c.done_ok, 0), approved: cs.reduce((n, c) => n + c.approved, 0), exported: cs.reduce((n, c) => n + c.exported, 0) } : null;
      };
      const { q, ctx } = cp.qOf(t);
      const tot = totalsOf(q, ctx);
      const live = [...cp.accounts.values()].filter((x) => x.tid === t.tid && cp.memberActive(x));
      const off = cp.gov.statsOff(t);
      return done({
        ok: true,
        days: 28,
        stats_off: off,
        // 任务、签发、对外版导出来自律所电脑上报的使用统计：只给全所合计，不到人；没有电脑报过 = null（界面写“还没有数据”，不写 0）
        totals: sum(T - 27, T),
        before: sum(T - 55, T - 28),
        weeks: [3, 2, 1, 0].map((w) => ({ from: dayStr(T - w * 7 - 6), to: dayStr(T - w * 7), ...(sum(T - w * 7 - 6, T - w * 7) ?? { started: null, done: null, approved: null, exported: null }) })),
        members: { active: live.length, in_use: live.filter((x) => cp.firmMemberUse(x).in_use_30d).length, seats: t.seats, assigned: [...t.seatsByUser.values()].filter((x) => !x.revoked_at).length },
        quota: { used_ratio: ratio(usedOf(q, ctx), tot.total), paused: pausedOf(q, ctx), forecast: forecastExhaust(q, ctx), resets_at: periodBounds(ctx.plan.period, cp.now()).resets_at },
        pending: { releases: cp.gov.state(t).isolation_releases.filter((x) => x.status === "pending").length, risk: cp.gov.state(t).proposals.filter((x) => x.status === "pending").length, confirmations: cp.gov.state(t).confirmations.filter((x) => x.status === "pending").length, changes: cp.gov.state(t).changes.filter((x) => x.status === "pending").length, relay_ops: cp.gov.state(t).relay_ops.filter((x) => x.status === "pending").length },
        personal_matters: cp.gov.countsOf(t),
      });
    }
    if (p === "/v1/firm/quota/allocation" && method === "GET") {
      needHead();
      needTeam();
      const { q, ctx } = cp.qOf(t);
      const seat = Math.max(1, seatUnits(ctx));
      return done({
        ok: true,
        period: q.period_key,
        resets_at: periodBounds(ctx.plan.period, cp.now()).resets_at,
        overage: ctx.contract?.overage ?? null,
        default_multiple: ctx.contract?.member_multiple ?? null,
        members: [...cp.accounts.values()]
          .filter((x) => x.tid === t.tid && cp.memberActive(x))
          .map((x) => {
            const u = cp.uidOfAccount(x);
            const ml = memberLimitOf(ctx, u, q);
            const used = usedOf(q, ctx, u);
            return { aid: x.aid, uid: u, name: x.name, role: x.role, used_pct: Math.round((used / seat) * 1000) / 10, limit_pct: ml.limit === null ? null : Math.round((ml.limit / seat) * 1000) / 10, own_limit: x.quota_limit !== null && x.quota_limit !== undefined, transfer_pct: Math.round((transferNet(q, u) / seat) * 1000) / 10, used_ratio: ml.limit ? ratio(used, ml.limit) : null, hit_days: (q.limit_hits ?? []).filter((h) => h.uid === u && h.day >= q.period_from).map((h) => h.day) };
          }),
        transfers: (q.transfers ?? []).map((x) => cp.transferView(t, x)).reverse(),
      });
    }
    if (method === "POST" && p === "/v1/firm/quota/transfers") {
      mark("quota.transfer", null);
      needAdmin();
      const b = cp.parseJson(raw);
      const from = cp.requireMemberOf(t, String(b.from_aid ?? ""));
      const to = cp.requireMemberOf(t, String(b.to_aid ?? ""));
      if (!cp.memberActive(from) || !cp.memberActive(to)) throw new CpError(409, "transfer_member_inactive", "停用的成员不能调出或调入");
      const { q, ctx } = cp.qOf(t);
      const x = transferQuota(q, ctx, { from: cp.uidOfAccount(from), to: cp.uidOfAccount(to), pct: b.pct, by: uid });
      mark("quota.transfer", to.aid, { pct: x.pct });
      cp.gov.notify(t, [x.from, x.to].filter((u) => u !== uid), { kind: "quota", level: "info", title: `${from.name}调给${to.name} ${x.pct}% 的每席额度`, text: `${a.name}操作，立刻生效，本期有效。` });
      return done({ ok: true, transfer: cp.transferView(t, x) });
    }
    const qt = /^\/v1\/firm\/quota\/transfers\/(qtr_[A-Za-z0-9_-]{16})\/revoke$/.exec(p);
    if (method === "POST" && qt) {
      mark("quota.transfer_revoke", qt[1]!);
      needAdmin();
      const { q, ctx } = cp.qOf(t);
      const x = revokeTransfer(q, ctx, qt[1]!, uid);
      mark("quota.transfer_revoke", cp.accountOfMember(t.tid, x.to)?.aid ?? null, { pct: x.pct });
      cp.gov.notify(t, [x.from, x.to].filter((u) => u !== uid), { kind: "quota", level: "info", title: `撤销了一笔 ${x.pct}% 的额度调拨`, text: `${a.name}操作，立刻生效。` });
      return done({ ok: true, transfer: cp.transferView(t, x) });
    }
    if (method === "GET" && p === "/v1/firm/audit/records") {
      needViewer();
      needTeam();
      const before = Number(url.searchParams.get("before") ?? "");
      const group = url.searchParams.get("group") ?? "all";
      if (!Object.keys(cp.AUDIT_GROUPS).includes(group)) throw new CpError(400, "audit_group_invalid", "没有这个分类");
      const head = cp.auditLog.head(t.tid).seq;
      const out: CpAuditRecord[] = [];
      // 从新到旧按段读，凑满 50 条或读完为止；next 是下一页的起点
      let hi = Number.isSafeInteger(before) && before > 1 ? Math.min(before - 1, head) : head;
      while (hi > 0 && out.length < 50) {
        const lo = Math.max(0, hi - 500);
        const page = cp.auditLog.list(t.tid, lo, hi - lo);
        for (let i = page.length - 1; i >= 0 && out.length < 50; i--) {
          const r = page[i]!;
          hi = r.seq - 1;
          if (group === "all" || cp.AUDIT_GROUPS[group]!.some((x) => r.action.startsWith(x))) out.push(r);
        }
        if (!page.length) break;
        if (out.length < 50) hi = lo;
      }
      return done({ ok: true, records: out.map((r) => ({ seq: r.seq, at: r.at, who: cp.auditWho(t, r), action: r.action, text: AUDIT_ACTION_TEXT[r.action] ?? r.action, target: cp.auditTarget(t, r), ok: r.result === "ok", result: r.result, detail: r.detail ?? null })), next: hi > 0 && out.length === 50 ? hi + 1 : null, total: head });
    }
    // ─── V55 D5：团队看到的合同与结算单 ───
    if (method === "GET" && p === "/v1/firm/contract") {
      needHead();
      return done({ ok: true, ...cp.firmBilling.firmView(t) });
    }
    const fs0 = /^\/v1\/firm\/statements\/(stm_[A-Za-z0-9_-]{16})\/export$/.exec(p);
    if (method === "GET" && fs0) {
      mark("statement.export", fs0[1]!);
      needHead();
      const format = url.searchParams.get("format") ?? "xlsx";
      if (format !== "xlsx" && format !== "csv") throw new CpError(400, "export_format_invalid", "格式须为 xlsx 或 csv");
      const f = cp.statementFile(t, cp.statementOf(t, fs0[1]!, false), format);
      cp.auditThenPersist(res);
      cp.sendFile(res, f.type, f.filename, f.body);
      return true;
    }
    if (method === "PUT" && ["/v1/firm/usage-stats", "/v1/firm/retention", "/v1/firm/member-chain", "/v1/firm/office-members"].includes(p)) {
      mark(`firm.${p.slice("/v1/firm/".length).replace("-", "_")}`, t.tid);
      needAdmin();
      const b = cp.parseJson(raw);
      const g = cp.gov.edit(t);
      if (p.endsWith("usage-stats")) {
        if (typeof b.enabled !== "boolean") throw new CpError(400, "usage_stats_invalid", "enabled 须为 true 或 false");
        g.usage_stats_off = b.enabled ? null : (g.usage_stats_off ?? { at: cp.iso(), by: uid });
        mark("firm.usage_stats", t.tid, { enabled: b.enabled ? 1 : 0 });
        return done({ ok: true, enabled: b.enabled });
      }
      if (p.endsWith("retention")) {
        if (!(b.days === null || (Number.isSafeInteger(b.days) && (b.days as number) >= 365 && (b.days as number) <= 36_500))) throw new CpError(400, "retention_invalid", "保留期须为 365–36500 天，或不设（null）");
        g.retention_days = b.days as number | null;
        mark("firm.retention", t.tid, { days: g.retention_days ?? 0 });
        return done({ ok: true, days: g.retention_days });
      }
      if (p.endsWith("member-chain")) {
        if (b.mode !== "transition" && b.mode !== "required") throw new CpError(400, "member_chain_invalid", "mode 须为 transition 或 required");
        g.member_chain = b.mode;
        cp.feedVersion += 1;
        mark("firm.member_chain", t.tid, { required: b.mode === "required" ? 1 : 0 });
        return done({ ok: true, mode: b.mode });
      }
      // V55 G0②：只按人开通，不再有“全员”——全选也存成名单，之后新加入的成员要另开
      if (b.members === null) throw new CpError(400, "office_members_required", "通用办公只能按人开通：请逐个选成员");
      if (!(Array.isArray(b.members) && b.members.length <= 2000 && b.members.every((u: unknown) => typeof u === "string" && !!cp.accountOfMember(t.tid, u)))) throw new CpError(400, "office_members_invalid", "名单里有不是本所成员的编号");
      const was = g.office_members;
      g.office_members = [...new Set(b.members as string[])];
      const active = [...cp.accounts.values()].filter((x) => x.tid === t.tid && cp.memberActive(x)).length;
      mark("firm.office_members", t.tid, { opened: g.office_members.length, opened_before: was === null ? active : was.length, members: active });
      return done({ ok: true, members: g.office_members });
    }
    if (method === "GET" && p === "/v1/firm/audit/export") {
      mark("firm.audit_export", t.tid);
      needViewer();
      const day = /^\d{4}-\d{2}-\d{2}$/;
      const from = url.searchParams.get("from") ?? dayOf(cp.now() - 30 * DAY_MS);
      const to = url.searchParams.get("to") ?? dayOf(cp.now());
      const format = url.searchParams.get("format") ?? "csv";
      const fromMs = Date.parse(`${from}T00:00:00+08:00`);
      const toMs = Date.parse(`${to}T00:00:00+08:00`) + DAY_MS;
      if (!day.test(from) || !day.test(to) || !Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs || toMs - fromMs > 400 * DAY_MS || (format !== "csv" && format !== "json" && format !== "xlsx")) throw new CpError(400, "export_range_invalid", "日期须为 YYYY-MM-DD、至多 400 天；格式须为 csv、xlsx 或 json");
      const all: CpAuditRecord[] = [];
      for (;;) {
        const page = cp.auditLog.list(t.tid, all.length, 500);
        all.push(...page);
        if (page.length < 500) break;
      }
      const first = all.findIndex((r) => Date.parse(r.at) >= fromMs);
      const recs = first < 0 ? [] : all.slice(first).filter((r) => Date.parse(r.at) < toMs);
      const office = cp.records.list(t.tid, "office", fromMs, toMs);
      const labels = cp.records.list(t.tid, "labels", fromMs, toMs);
      mark("firm.audit_export", t.tid, { records: recs.length, office: office.length, labels: labels.length });
      if (format === "json") {
        // 每日链头连同信封一起给：离线用 verifyHeadsAgainstRecords(heads, records, tid, start) 即可核对这一段没有被改写
        const start = recs.length ? { seq: recs[0]!.seq - 1, hash: recs[0]!.prev } : { seq: 0, hash: AUDIT_GENESIS };
        const heads = await cp.seal("kwl-audit-heads", cp.auditHeadsBody(t));
        cp.auditThenPersist(res);
        cp.sendFile(res, "application/json; charset=utf-8", `firm-audit-${from}-${to}.json`, Buffer.from(JSON.stringify({ tid: t.tid, from, to, exported_at: cp.iso(), start, records: recs, heads, office_records: office, label_records: labels, personal_matters: cp.gov.countsOf(t) }, null, 1)));
        return true;
      }
      const whoIs = (r: CpAuditRecord): string => cp.auditWho(t, r);
      const local = (x: string): string => new Date(Date.parse(x) + 8 * 3600_000).toISOString().slice(0, 19).replace("T", " ");
      const head = ["类别", "时间（北京）", "谁", "做了什么", "对象", "结果", "明细", "序号"];
      const rows: (string | number | null)[][] = [
        ...recs.map((r) => ["操作记录", local(r.at), whoIs(r), AUDIT_ACTION_TEXT[r.action] ?? r.action, r.target ?? "", r.result === "ok" ? "成功" : `未成功（${r.result}）`, r.detail ? Object.entries(r.detail).map(([k, v]) => `${k}=${v}`).join("；") : "", r.seq]),
        ...office.map((r) => ["通用办公去向", local(r.at), cp.nameOfUid(t, r.uid), `第 ${r.turn} 轮（${OFFICE_MODE_TEXT[r.mode]}）`, r.matter_anon ?? "", "", r.files.map((f) => `${f.dir === "out" ? "发出" : "取回"} ${f.name}（${f.size} 字节，SHA-256 ${f.sha256}）`).join("；"), null]),
        ...labels.map((r) => ["对外版标识日志", local(r.at), cp.nameOfUid(t, r.uid), "导出带标识的对外版", "", "", `${r.size} 字节，SHA-256 ${r.sha256}`, null]),
        // V55 第 8 项：本所成员的个人事项数量——只有全所合计一个数，不到人、不含内容
        ...((c) => [["个人事项数量", c.as_of ? local(c.as_of) : "", "", "本所成员的个人事项合计", "", "", c.personal_matters === null ? "还没有电脑报过" : `${c.personal_matters} 个（${c.members} 名成员里 ${c.reported_members} 名的电脑报过）`, null]])(cp.gov.countsOf(t)),
      ];
      cp.auditThenPersist(res);
      if (format === "xlsx") cp.sendFile(res, XLSX_TYPE, `firm-audit-${from}-${to}.xlsx`, writeXlsx([{ name: "审计记录", header: head, rows, widths: [16, 20, 16, 28, 34, 14, 60, 8] }]));
      else cp.sendFile(res, "text/csv; charset=utf-8", `firm-audit-${from}-${to}.csv`, Buffer.from(cp.csv(head, rows)));
      return true;
    }
    if (method === "GET" && p === "/v1/firm/usage/matters") {
      if (a.role !== "admin" && a.role !== "partner") throw new CpError(403, "firm_role_required", "只有本所管理员和合伙人可以查看本所用量");
      const month = url.searchParams.get("month") ?? dayOf(cp.now()).slice(0, 7);
      const format = url.searchParams.get("format") ?? "json";
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !["json", "csv", "xlsx"].includes(format)) throw new CpError(400, "usage_month_invalid", "month 须为 YYYY-MM，format 须为 json、csv 或 xlsx");
      const rows = cp.usageByMatter(t, month);
      if (format === "json") return done({ ok: true, month, rows });
      mark("firm.usage_export", t.tid, { rows: rows.length });
      const head = ["成员", "用途", "匿名事项编号", "请求数", "输入 token", "输出 token", "占本月用量（%）"];
      const out = rows.map((r) => [r.name, cp.USAGE_KIND_TEXT[r.kind], r.anon_matter ?? "", r.requests, r.tokens_in, r.tokens_out, Math.round((r.share ?? 0) * 1000) / 10]);
      cp.auditThenPersist(res);
      if (format === "xlsx") cp.sendFile(res, XLSX_TYPE, `firm-usage-${month}.xlsx`, writeXlsx([{ name: `${month} 用量`, header: head, rows: out, widths: [16, 18, 40, 10, 14, 14, 16] }]));
      else cp.sendFile(res, "text/csv; charset=utf-8", `firm-usage-${month}.csv`, Buffer.from(cp.csv(head, out)));
      return true;
    }
    return false;
  };
  return { governanceDeviceRoute, governanceFirmRoute };
}
