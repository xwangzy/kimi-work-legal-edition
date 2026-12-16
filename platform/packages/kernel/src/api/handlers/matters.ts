/**
 * 事项：新建、修改、结案、成员、交接、共享与删除确认。
 */
import { AUTHORIZATION_AUDIT_ACTION, subprocessorsFor } from "../../services/ai-authorization.ts";
import { CollabScope, ConsentStatus, DomainError, ModelEndpoint, forbidden, newId, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { IS_LIBRARY_SQL } from "../../services/library.ts";
import { RETENTION_YEARS, type RelayDeletePlan, closeMatter, lifecycleOf, purgeMatter, reissueReceiptRelayCopy, relayCopyOf, reopenMatter, requireActiveMatter, setLegalHold } from "../../services/matter-lifecycle.ts";
import { type RosterMember } from "../../services/team-roster.ts";
import { type ShareBasisInput, insertShareBasis } from "../../services/share-basis.ts";
import { type SuspectView, recordSuspectReview, summarizeSend } from "../../services/send-preview.ts";
import { addOrUpdateMember, chainSummary, chainView, deleteStatementOf, hasChain, rebootstrapMatter, refreshChain, rotateChainKey, writeAnchor, writeEvent, writeGenesis } from "../../member-log.ts";
import { applyTemplateTodos, planTemplate, templatesView } from "../../services/matter-templates.ts";
import { assertMayJoin } from "../../services/isolation.ts";
import { assertNotSample } from "../../services/sample-matter.ts";
import { assertPersonalMatterAllowed, removedCopySealed } from "../../services/firm-duties.ts";
import { basisCompleteOf, dataLevelOf, parseBasis } from "../../egress/gate-host.ts";
import { buildMatterArchive } from "../../services/matter-archive.ts";
import { canonicalJson, generateMatterKey, unwrapMatterKey } from "@zr-legal/keys";
import { countTokens } from "@zr-legal/tokenizer";
import { deviceTombstoned } from "../../ledger-signer.ts";
import { directoryGated } from "../../device-directory.ts";
import { docxRenderReport } from "../../tools/tools/docx.ts";
import { enqueueRemovals, gateOf, relayRemovalOf, removalEventsOf } from "../../services/firm-governance-api.ts";
import { ensureNodeDevice } from "../../devices.ts";
import { folderViewOf } from "../../services/matter-folder.ts";
import { governanceBody, noteConfirmationUsed, riskMembers } from "../../services/firm-governance.ts";
import { localRunSql } from "../../services/run-ownership.ts";
import { nowIso } from "../../db.ts";
import { pendingChecks, unsignedLatestArtifacts } from "../../services/pending-checks.ts";
import { recordAuthorization, sameAuth } from "../../services/authorization-sync.ts";
import { removalReachesTeam } from "../../services/material-removal.ts";
import { searchBlocked } from "@zr-legal/firm-trust";
import { wrapForEscrow, wrapForMembers, wrapForSelf } from "../../key-wrap.ts";
import { writeExportFile } from "../../services/export-file.ts";
import { type Handler, artifactCitationsFor, audit, basisFrom, matterFactsFrom, matterOut, parseJson, requireMatterAccess } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const mattersHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 事项（§15.2 matters.create/update） ───
  "matters.create": async (body, id) => {
    if (!body?.title || typeof body.title !== "string") throw validation("需要 title");
    if (!body?.stance || typeof body.stance !== "string") throw validation("需要 stance（我方立场）");
    const endpoint = body.model_endpoint ?? ModelEndpoint.standard;
    if (!Object.values(ModelEndpoint).includes(endpoint)) throw validation(`model_endpoint 须为 ${Object.values(ModelEndpoint).join("/")}`);
    const scope = body.collab_scope ?? CollabScope.personal;
    if (!Object.values(CollabScope).includes(scope)) throw validation(`collab_scope 须为 personal/team`);
    if (scope === CollabScope.personal) assertPersonalMatterAllowed(cx.db, id.tenantId, body.confidentiality ?? "normal");
    // 第 73 批（D-307，契约 §2.2）：团队共享——前置（团队空间、律所根证书、非 L3b）与同时加的同事（只认名单里在用的成员）
    const wanted = cx.teamMembersParam(body.members, id);
    if (wanted.length > 0 && scope !== CollabScope.team) throw validation("只有团队共享事项才能同时加同事");
    // 第 74 批（D-324）：设为团队共享时负责人记下的共享依据（界面没有缺省、必选；不是客户授权闸门，也不替代 AI 授权）
    const shareBasisIn = body.share_basis !== undefined && body.share_basis !== null ? cx.shareBasisParam(body.share_basis) : null;
    if (shareBasisIn && scope !== CollabScope.team) throw validation("只有团队共享事项才记录共享依据", { reason: "share_basis_personal" });
    if (scope === CollabScope.team) await cx.assertTeamScopeAllowed(id, { confidentiality: body.confidentiality ?? "normal", consent_status: body.consent_status ?? ConsentStatus.pending });
    // 第 74 批安全修复 FX2（SR-P3-5）：新的团队共享必须同时记下共享依据（D-324“无缺省”；界面三处本来就必选）。存量团队事项不受影响
    if (scope === CollabScope.team && !shareBasisIn) throw cx.shareBasisRequired();
    const roster = wanted.length > 0 ? await cx.rosterForMutation(id) : null;
    const adding = wanted.map((w) => ({ ...w, name: roster ? cx.requireRosterActive(roster, w.user_id).name : cx.displayNameOf(w.user_id, null) }));
    const added: { user_id: string; name: string; matter_role: string; devices_wrapped: number; can_receive: boolean }[] = [];
    const basisJson = basisFrom(body.basis, endpoint);
    // 四项依据给出时由四项派生 consent_status（“已拒绝”保留：当事人限制另由密级表达）
    let consent = body.consent_status ?? ConsentStatus.pending;
    if (basisJson && consent !== "refused") consent = basisCompleteOf({ basis: basisJson }) ? "agreed" : "pending";
    if (!Object.values(ConsentStatus).includes(consent)) throw validation(`consent_status 须为 ${Object.values(ConsentStatus).join("/")}`);
    if (body.confidentiality !== undefined && !["normal", "high", "strict"].includes(body.confidentiality)) throw validation("confidentiality 须为 normal / high / strict");
    const facts = matterFactsFrom(body);
    // 四项依据的记录（第 51 批，D-216）：来源类型 + 出处 + 次处理者清单版本，逐案记录；当事人拒绝时不记
    const basisRec = consent === "refused" ? null : cx.basisRecordFrom(body.basis_source, body.basis_ref, basisJson, id, scope);
    const basisSource = basisRec?.source ?? null;
    // 事项模板（v9.4 第 22 批，C1 #20）：先校验并算好届满日，失败即不创建；阶段没给时用模板的
    const plan = planTemplate(body.template_id, body.template_start, body.stance);
    if (plan && facts.stage === undefined && plan.template.stage) facts.stage = plan.template.stage;
    const keyDates = { ...(plan?.key_dates ?? {}), ...(body.key_dates ?? {}) };
    const matterId = newId("matter");
    let todosAdded = 0;
    cx.db.tx(() => {
      cx.db.run(
        `INSERT INTO matters (matter_id, tenant_id, title, client_name, counterparty, stance, jurisdiction,
                              key_dates, confidentiality, model_endpoint, collab_scope, consent_status, created_by, basis, stage, event_date, region, template_id, basis_source,
                              basis_ref, basis_notice_version)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          matterId,
          id.tenantId,
          body.title,
          body.client_name ?? null,
          body.counterparty ?? null,
          body.stance,
          body.jurisdiction ?? "内地民商事",
          JSON.stringify(keyDates),
          body.confidentiality ?? "normal",
          endpoint,
          scope,
          consent,
          id.userId,
          basisJson,
          facts.stage ?? null,
          facts.event_date ?? null,
          facts.region ?? null,
          plan?.template.id ?? null,
          basisSource,
          basisRec?.ref ?? null,
          basisRec?.notice ?? null,
        ],
      );
      cx.db.run(
        `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport) VALUES (?,?,'owner',?,NULL,NULL,?,?)`,
        [matterId, id.userId, id.userId, cx.keyctx.device.deviceId, cx.nextMemberLamport(cx.db, matterId)],
      );
      // 事项密钥（§5.3 伦理墙由密钥分发实现）：epoch=1，包裹给创建者当前设备 + 恢复托管公钥；
      // 律所根密钥不解事项密钥——恢复只走 recovery 包裹行（M-of-N 重组后解）
      const matterKey = generateMatterKey();
      cx.db.run(`INSERT INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,1,?,?)`, [
        matterId,
        cx.keyctx.device.deviceId,
        wrapForSelf(matterKey, cx.keyctx.device.keys.encPublicKeyPem),
      ]);
      cx.db.run(`INSERT INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,1,'recovery',?)`, [
        matterId,
        wrapForEscrow(matterKey, cx.keyctx.firm),
      ]);
      // 团队事项的成员链起点（第 12 批；个人事项不同步、不写链）
      if (scope === "team" && !cx.config.legacyMemberRows) writeGenesis({ db: cx.db, keyctx: cx.keyctx, tenantId: id.tenantId }, matterId, id.userId, matterKey);
      // 第 73 批（契约 §2.2）：同时加的同事与建事项在同一个事务里（任一失败整体回滚，不留“建了一半”）；成员事件由本机负责人设备签名
      for (const w of adding) {
        cx.noteMemberUser(id, w.user_id, w.name);
        const r = hasChain(cx.db, matterId) ? addOrUpdateMember(cx.chainDeps(id), matterId, w.user_id, w.matter_role) : cx.addMemberRows(id, matterId, w.user_id, w.matter_role);
        added.push({ user_id: w.user_id, name: w.name ?? w.user_id, matter_role: w.matter_role, devices_wrapped: r.wrapped, can_receive: cx.canReceiveOf(w.user_id, id) });
      }
      if (plan) todosAdded = applyTemplateTodos(cx.db, plan, { tenant_id: id.tenantId, matter_id: matterId, created_by: id.userId });
      // 第 74 批（D-324）：共享依据与建事项在同一个事务里（负责人设备签名，随事项段同步给成员）
      if (shareBasisIn) insertShareBasis({ db: cx.db, keyctx: cx.keyctx }, { tenantId: id.tenantId, matterId, userId: id.userId, input: shareBasisIn });
    });
    audit(cx.db, id, "matter.create", "matter", matterId, plan || basisSource ? sha256Hex(JSON.stringify({ ...(plan ? { template: plan.template.id, todos: todosAdded, deadline: !!plan.deadline } : {}), ...(basisRec ? { basis_source: basisRec.source, basis_notice_version: basisRec.notice, has_ref: !!basisRec.ref } : {}) })) : undefined, cx.keyctx);
    for (const a of added) audit(cx.db, id, "matter.member_add", "matter", matterId, a.user_id, cx.keyctx);
    // 第 74 批（FX5，A·P2-1）：团队共享事项的客户授权另记一条签名的授权记录（随同步，同事电脑按它显示与判定）
    const authRec = scope === CollabScope.team && basisJson ? recordAuthorization({ db: cx.db, keyctx: cx.keyctx, tenantId: id.tenantId }, { matterId, userId: id.userId }) : null;
    // D-225：授权记录明文留痕（只增不改）
    if (basisRec) cx.auditAuthorization(id, matterId, basisRec, basisJson, scope, authRec?.record_id ?? null);
    if (shareBasisIn) cx.auditShareBasis(id, matterId);
    // 事项匿名摘要（阶段 6；经控制面下发网关做二次检查，收敛 D-20）：只有匿名编号与数据级别、端点、依据是否齐备
    cx.deps.governance?.enqueueSummary(matterId);
    void cx.deps.controlPlane?.pushSummaries().catch(() => {});
    return {
      matter: matterOut(cx.db.get(`SELECT * FROM matters WHERE matter_id = ?`, [matterId])),
      ...(plan ? { template_applied: { template_id: plan.template.id, todos: todosAdded, deadline: plan.deadline, stance_mismatch: plan.stance_mismatch } } : {}),
      ...(scope === CollabScope.team ? { members_added: added.map((a) => ({ ...a, lawyer_note: cx.memberAddedText(a.name, a.devices_wrapped, a.can_receive, matterId) })), share_basis: cx.shareBasisOf(matterId, scope, id)?.current ?? null } : {}),
    };
  },
  // 事项模板清单（v9.4 第 22 批）：新建事项时选类型；概览里“推荐的方法”按模板的场景卡 id
  "matters.templates": () => ({ templates: templatesView() }),
  "matters.list": (_p, id) => {
    const rows = cx.db.all(
      `SELECT m.matter_id, m.title, m.client_name, m.counterparty, m.stance, m.jurisdiction, m.confidentiality,
              m.model_endpoint, m.collab_scope, m.consent_status, m.basis, m.basis_source, m.basis_ref, m.basis_notice_version, m.full_pseudonym, m.key_dates, m.status, m.created_at, m.stage, m.event_date, m.region,
              m.lifecycle, m.closed_at, m.retention_until, m.legal_hold, m.legal_hold_reason, m.purged_at
         FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
        WHERE m.tenant_id = ? AND m.status = 'active' AND (m.lifecycle <> 'purged' OR ? = 1) AND NOT ${IS_LIBRARY_SQL} ORDER BY m.created_at DESC LIMIT 100`,
      [id.userId, id.tenantId, _p?.include_purged === true ? 1 : 0],
    );
    // 进行中与等你确认的任务（UIUX 增量评审 P0-F：侧栏状态点、窗口标题与系统通知，离开执行页也知道有任务在等你）
    const act = new Map<string, { waiting: number; running: number; waiting_run_id: string | null }>();
    // 第 74 批（FX4 后续，FX9 观察）：同事电脑上发起、正在等他确认的任务只算“进行中”，不算“等你确认”（不进侧栏橙点、窗口标题计数与系统通知）
    for (const r of cx.db.all<{ matter_id: string; run_id: string; status: string; local: number }>(
      `SELECT matter_id, run_id, status, CASE WHEN ${localRunSql("runs")} THEN 1 ELSE 0 END AS local FROM runs WHERE tenant_id = ? AND status IN ('queued','running','waiting_approval','waiting_input') ORDER BY created_at DESC`,
      [cx.keyctx.device.deviceId, id.tenantId],
    )) {
      const a = act.get(r.matter_id) ?? { waiting: 0, running: 0, waiting_run_id: null };
      if (r.local === 1 && (r.status === "waiting_approval" || r.status === "waiting_input")) {
        a.waiting += 1;
        a.waiting_run_id ??= r.run_id;
      } else a.running += 1;
      act.set(r.matter_id, a);
    }
    // 事项列表“进展”与“最近活动”（v9.2 §4.4；Y4 M-1）：待签发的成果数、最近一次任务/材料/成果的时间
    const pendingReview = new Map<string, number>();
    // 第 74 批（D-327）：团队共享事项里交给别人复核的不算“待你复核”
    for (const r of cx.db.all<{ matter_id: string; n: number }>(
      `SELECT a.matter_id, COUNT(*) AS n FROM artifact_versions a LEFT JOIN artifact_review_state rs ON rs.artifact_version_id = a.artifact_version_id
        WHERE a.tenant_id = ? AND a.status = 'pending_review' AND (rs.assignee_id IS NULL OR rs.assignee_id = ?) GROUP BY a.matter_id`,
      [id.tenantId, id.userId],
    ))
      pendingReview.set(r.matter_id, r.n);
    const samples = new Set(cx.db.all<{ matter_id: string }>(`SELECT matter_id FROM sample_matters WHERE removed_at IS NULL`, []).map((r) => r.matter_id));
    const lastAt = new Map<string, string>();
    const bump = (mid: string, at: string | null) => {
      if (at && (!lastAt.has(mid) || at > lastAt.get(mid)!)) lastAt.set(mid, at);
    };
    for (const r of cx.db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(updated_at) AS at FROM runs WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
    for (const r of cx.db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(created_at) AS at FROM document_versions WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
    for (const r of cx.db.all<{ matter_id: string; at: string | null }>(`SELECT matter_id, MAX(created_at) AS at FROM artifact_versions WHERE tenant_id = ? GROUP BY matter_id`, [id.tenantId])) bump(r.matter_id, r.at);
    // D-225：最近一次授权记录的时间与记录人（设置 → 数据去向“各事项授权记录”总览用）
    const lastAuth = new Map<string, { at: string; by: string }>();
    for (const r of cx.db.all<{ object_id: string; actor_id: string; created_at: string }>(
      `SELECT object_id, actor_id, created_at FROM audit_events WHERE tenant_id = ? AND action = ? AND object_kind = 'matter' ORDER BY audit_event_id`,
      [id.tenantId, AUTHORIZATION_AUDIT_ACTION],
    )) lastAuth.set(r.object_id, { at: r.created_at, by: r.actor_id });
    // 第 74 批（FX5，A·P2-1）：团队共享事项里同事记录、经核验收下的授权记录（审计事件可能没同步到）
    for (const r of cx.db.all<{ matter_id: string; recorded_by: string; recorded_at: string }>(
      `SELECT a.matter_id, a.recorded_by, a.recorded_at FROM matter_ai_authorizations a JOIN matters m ON m.matter_id = a.matter_id WHERE m.tenant_id = ? AND a.basis_source IS NOT NULL ORDER BY a.recorded_at`,
      [id.tenantId],
    )) {
      const cur = lastAuth.get(r.matter_id);
      if (!cur || Date.parse(r.recorded_at) > Date.parse(cur.at)) lastAuth.set(r.matter_id, { at: r.recorded_at, by: r.recorded_by });
    }
    // 列表同样经 matterOut：数据级别（L2/L3a/L3b）、四项依据与全部化名常显（第 03 篇 §4.1；复核 S5-A05）
    return {
      matters: rows.map((m: any) => ({
        ...matterOut(m),
        basis_recorded_at: lastAuth.get(m.matter_id)?.at ?? null,
        basis_recorded_by: lastAuth.has(m.matter_id) ? cx.personNameOf(lastAuth.get(m.matter_id)!.by, id.tenantId) : null,
        ...(samples.has(m.matter_id) ? { is_sample: true } : {}),
        // 第 73 批：已被负责人移出（与 matters.get 同一判定；侧栏、列表、搜索标“已移出”、不挂团队共享记号）
        removed_me: m.collab_scope === CollabScope.team && cx.removedFromMatter(m.matter_id),
        // 第 74 批（D-320）：负责人已删除这个团队共享事项（删除声明核验通过；中软上的副本 7 天内彻底清除）
        deleted_by_owner: m.collab_scope === CollabScope.team && cx.deletedByOwner(m.matter_id),
        // 第 74 批（D-330）：中软上的副本被异常删除（原因未确认：删除声明核验不过或没有）——不转只读
        relay_copy_missing: m.collab_scope === CollabScope.team && cx.relayCopyMissing(m.matter_id),
        activity: { ...(act.get(m.matter_id) ?? { waiting: 0, running: 0, waiting_run_id: null }), pending_review: pendingReview.get(m.matter_id) ?? 0, last_at: lastAt.get(m.matter_id) ?? m.created_at },
      })),
    };
  },
  "matters.get": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const docs = cx.db.all(
      `SELECT dv.document_version_id, dv.filename, dv.sha256, dv.size_bytes, dv.mime, dv.storage_mode, dv.created_at, dv.quarantined_at, dv.quarantine_reason, dv.rel_path, dv.supersedes, dv.uploaded_by, dr.role,
              (SELECT pv.quality_flags FROM parse_versions pv WHERE pv.document_version_id = dv.document_version_id ORDER BY pv.created_at DESC, pv.rowid DESC LIMIT 1) AS quality_flags_json
         FROM document_versions dv LEFT JOIN document_roles dr ON dr.document_version_id = dv.document_version_id
        WHERE dv.matter_id = ? ORDER BY dv.created_at DESC`,
      [matter.matter_id],
    ).map(({ quality_flags_json, ...d }: any) => ({
      ...d,
      // 第 79 批 D-406：最新解析版本的解析标记（扫描页、识别不清页……）。材料表原先读 d.quality_flags 却从未返回，扫描件也只显示“已读取”
      quality_flags: parseJson<string[]>(quality_flags_json ?? null, []),
      // 第 76 批 R4-08（D-355 待拍板的保守默认）：本人此刻移除这份会不会随同步传到同事电脑（团队共享事项里负责人或导入者才会）——
      // 界面据此写移除确认文案，不靠界面猜
      removal_reaches_team: removalReachesTeam(cx.db, matter.matter_id, id.userId, d.uploaded_by),
    }));
    const runs = cx.db.all(
      `SELECT run_id, scenario, status, created_at, input_snapshot FROM runs WHERE matter_id = ? ORDER BY created_at DESC LIMIT 50`,
      [matter.matter_id],
    ).map((r: any) => {
      const snap = parseJson<any>(r.input_snapshot, {});
      return { run_id: r.run_id, scenario: r.scenario, status: r.status, created_at: r.created_at, mode: snap?.run_options?.mode ?? null, goal: typeof snap?.goal === "string" ? snap.goal.slice(0, 120) : null, title: typeof snap?.title === "string" ? snap.title : null };
    });
    const myRole = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, id.userId])?.matter_role ?? null;
    const isSample = !!cx.db.get(`SELECT 1 AS x FROM sample_matters WHERE matter_id = ? AND removed_at IS NULL`, [matter.matter_id]);
    // 案卷文件夹（第 48 批）：本机关联的文件夹（路径只在这台电脑）
    // D-225：授权记录历史（明文，新的在前）——事项页与签发页的“客户授权”一行据此显示
    const authHistory = cx.authorizationHistoryOf(matter.matter_id, matter.collab_scope);
    const shareBasis = cx.shareBasisOf(matter.matter_id, matter.collab_scope, id);
    return {
      // V55 恢复第 6 项：现在为什么不能用 AI（代码、说明、下一步）；null = 能用
      ai_block: cx.aiBlockFor(matter.matter_id),
      matter: {
        ...matterOut(matter),
        my_role: myRole,
        ...(isSample ? { is_sample: true } : {}),
        folder: folderViewOf(matter),
        basis_recorded_at: authHistory[0]?.recorded_at ?? null,
        basis_recorded_by: authHistory[0]?.recorded_by ?? null,
        authorization_history: authHistory,
        // 第 73 批（P2-3）：按事项范围的次处理者清单与数据去向
        subprocessors: subprocessorsFor(matter.collab_scope),
        data_flows: cx.dataFlowsOf(matter.matter_id, matter.collab_scope),
        // V55 恢复第 8 项：这个事项关了外部检索没有；null = 没连控制面的形态，没有这个开关
        search_blocked: cx.deps.governance && cx.deps.firmGov ? searchBlocked(governanceBody(cx.db, id.tenantId), cx.deps.governance.anonIdOf(matter.matter_id)) : null,
        // 第 73 批（P3-3、P2-2）：能不能在这台电脑上写（只看成员、已结案、已被负责人移出都不能）与“已被移出这个事项”
        can_write: cx.canWriteMatter(matter.matter_id, id),
        removed_me: cx.removedFromMatter(matter.matter_id),
        removed_sealed: cx.removedFromMatter(matter.matter_id) && !!cx.deps.controlPlane && cx.deps.firmGov?.supported !== false && removedCopySealed(cx.db, id.tenantId, matter.matter_id, id.userId, cx.removalIds(matter.matter_id, id)),
        deleted_by_owner: matter.collab_scope === CollabScope.team && cx.deletedByOwner(matter.matter_id),
        relay_copy_missing: matter.collab_scope === CollabScope.team && cx.relayCopyMissing(matter.matter_id),
        // 第 74 批（D-324）：团队共享事项的共享依据（没有记录为 null：负责人看到“补记共享依据”，同事看到“负责人还没补记”）
        ...(matter.collab_scope === CollabScope.team ? { share_basis: shareBasis?.current ?? null, share_basis_history: shareBasis?.history ?? [] } : {}),
      },
      documents: docs,
      runs,
      run_policy: cx.runPolicyView(matter.matter_id),
    };
  },
  "matters.update": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    // 第 73 批：要改的字段放在 patch 里（V46 10b 记的“改 collab_scope 返回无可更新字段”即调用方把字段放在了顶层）
    if (p?.patch === undefined && p && typeof p === "object" && Object.keys(p).some((k) => k !== "matter_id")) {
      throw validation("要改的字段请放在 patch 里：{ matter_id, patch: { … } }", { reason: "patch_missing" });
    }
    const body = { ...(p?.patch ?? {}) };
    // 第 74 批（D-324）：共享依据不是事项列——单独取出（转团队共享时随转换一起记；已是团队共享的补记或更正）
    const shareBasisRaw = body.share_basis;
    delete body.share_basis;
    // 第 73 批（D-307，契约 §2.5）：“谁能看到”只有负责人能改；个人 → 团队须满足团队事项的前置；团队 → 个人不允许（原实现是静默分叉）
    let toTeam = false;
    if (body.collab_scope !== undefined) {
      if (!(Object.values(CollabScope) as string[]).includes(body.collab_scope)) throw validation(`collab_scope 非法值 ${body.collab_scope}`);
      if (body.collab_scope === matter.collab_scope) delete body.collab_scope;
      else {
        cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能改“谁能看到”");
        if (matter.collab_scope === CollabScope.team) throw cx.teamFault("scope_irreversible", "团队共享事项不能改回只有我：要结束共享请移出同事或结案", 409, { reason: "team_to_personal" });
        requireActiveMatter(cx.db, matter.matter_id);
        await cx.assertTeamScopeAllowed(id, { confidentiality: body.confidentiality ?? matter.confidentiality, consent_status: body.consent_status ?? matter.consent_status });
        // 第 74 批安全修复 FX2（SR-P3-5）：只有我 → 团队共享须同时记下共享依据（同一事务里记）
        if (shareBasisRaw === undefined || shareBasisRaw === null) throw cx.shareBasisRequired();
        toTeam = true;
      }
      if (Object.keys(body).length === 0 && (shareBasisRaw === undefined || shareBasisRaw === null)) return { matter: matterOut(matter), note: "“谁能看到”没有变化" };
    }
    // 第 74 批（D-324）：共享依据只有负责人能记、只记团队共享事项（含这次转换的）、事项进行中
    let shareBasisIn: ShareBasisInput | null = null;
    if (shareBasisRaw !== undefined && shareBasisRaw !== null) {
      shareBasisIn = cx.shareBasisParam(shareBasisRaw);
      cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能记录共享依据");
      if (!toTeam && matter.collab_scope !== CollabScope.team) throw validation("只有团队共享事项才记录共享依据", { reason: "share_basis_personal" });
      requireActiveMatter(cx.db, matter.matter_id);
      // 只记共享依据（补记、更正）：不动事项行与策略版本（它不是授权，也不影响 AI 与同步）
      if (Object.keys(body).length === 0) {
        cx.db.tx(() => insertShareBasis({ db: cx.db, keyctx: cx.keyctx }, { tenantId: id.tenantId, matterId: matter.matter_id, userId: id.userId, input: shareBasisIn! }));
        cx.auditShareBasis(id, matter.matter_id);
        return { matter: matterOut(matter), share_basis: cx.shareBasisOf(matter.matter_id, matter.collab_scope, id)?.current ?? null, lawyer_note: "已记下共享依据：同事在数据去向里能看到" };
      }
    }
    // 第 73 批（D-307 补拦截）：已是团队共享的事项不能再设为“客户要求不上云”（strict 或记客户拒绝云端处理 → L3b）——
    // 同事之间同步要经中软转送加密内容，与客户的要求字面冲突；团队共享又不能改回只有我，所以只能另建一个只有我的事项
    if (matter.collab_scope === CollabScope.team && (body.confidentiality !== undefined || body.consent_status !== undefined)) {
      const before = dataLevelOf(matter.confidentiality, matter.consent_status);
      const next = dataLevelOf(body.confidentiality ?? matter.confidentiality, body.consent_status ?? matter.consent_status);
      if (next === "L3b" && before !== "L3b") {
        throw cx.teamFault("team_scope_conflict", "这个事项已是团队共享，经中软转送加密内容；客户要求不上云时，请为这部分工作另建一个只有我的事项", 409, { reason: body.consent_status === "refused" ? "consent_refused" : "strict" });
      }
    }
    const fields: string[] = [];
    const values: unknown[] = [];
    // 第 73 批（P2-3）：这次更新之后的事项范围（授权记录按它记次处理者清单版本）
    const scopeAfter: string = toTeam ? CollabScope.team : matter.collab_scope;
    const simple = ["title", "client_name", "counterparty", "stance", "jurisdiction", "confidentiality"] as const;
    for (const f of simple) {
      if (body[f] !== undefined) {
        fields.push(`${f} = ?`);
        values.push(body[f]);
      }
    }
    if (body.key_dates !== undefined) {
      // 关键日期就是概览“期限”里显示的：示例事项同样不改（复核 Q5-09）
      assertNotSample(cx.db, matter.matter_id, "改关键日期");
      fields.push(`key_dates = ?`);
      values.push(JSON.stringify(body.key_dates));
    }
    const factPatch = Object.entries(matterFactsFrom(body));
    // 阶段、事件时点、地域：示例事项不改（界面只读，内核同样拦；复核 Q4 建议 3）
    if (factPatch.length > 0) assertNotSample(cx.db, matter.matter_id, "改阶段、事件时点或地域");
    for (const [k, v] of factPatch) {
      fields.push(`${k} = ?`);
      values.push(v);
    }
    // 四项依据（W1，收敛偏离 D-21；复核 S5-A09）：分项记录时 consent_status 只由四项派生（显式给出的同意状态不覆盖派生值）；
    // 当事人拒绝云端处理的记录保留——须律师核实后单独清除（consent_status: pending），不随补录四项而静默翻转
    const hasBasis = body.basis !== undefined ? body.basis !== null : !!parseBasis(matter.basis);
    // 四项依据的记录（第 48 批 D-202；第 51 批 D-216 加出处与次处理者清单版本）：本次更新结束时三列一起只写一次。规则：最终是“当事人拒绝”一律 NULL；
    // 随四项一起改写时没给 basis_source 即逐项编辑（NULL）；只改端点把某项改回待确认、清除拒绝记录时都清为 NULL（须重新记录）；
    // 来源清为 NULL 的一切路径同时清空出处与版本
    let basisSourceNext: { v: ReturnType<typeof cx.basisRecordFrom> } | null = null;
    if (body.basis !== undefined) {
      const bj = basisFrom(body.basis, String(body.model_endpoint ?? matter.model_endpoint));
      fields.push(`basis = ?`);
      values.push(bj);
      basisSourceNext = { v: matter.consent_status === "refused" || body.consent_status === "refused" ? null : cx.basisRecordFrom(body.basis_source, body.basis_ref, bj, id, scopeAfter) };
      if (matter.consent_status !== "refused") {
        fields.push(`consent_status = ?`);
        values.push(bj && basisCompleteOf({ basis: bj }) ? "agreed" : "pending");
      }
    }
    // 只改端点（不同时给四项）：按新端点复核“不适用”的约束——转委托与次处理者在标准端点或自带密钥下不能“不适用”，自动改为“待确认”（失败关闭，复核 S5-A16）
    let basisReopened = false;
    if (body.model_endpoint !== undefined && body.basis === undefined) {
      const cur = parseBasis(matter.basis);
      if (cur && cur.subprocessor === "not_applicable" && body.model_endpoint !== "private" && body.model_endpoint !== "none") {
        const bj = JSON.stringify({ ...cur, subprocessor: "pending" });
        fields.push(`basis = ?`);
        values.push(bj);
        if (matter.consent_status !== "refused") {
          fields.push(`consent_status = ?`);
          values.push("pending");
        }
        basisReopened = true;
        basisSourceNext = { v: null };
      }
    }
    if (body.consent_status !== undefined && hasBasis) {
      const clearRefusal = matter.consent_status === "refused" && body.consent_status === "pending";
      if (body.consent_status !== "refused" && !clearRefusal) {
        // 已分项记录四项依据：同意状态由四项派生，界面无需（也不能）直接改写
        delete body.consent_status;
      } else if (clearRefusal) {
        // 清除拒绝记录后按（本次给出的或现有的）四项重新派生
        const bj = body.basis !== undefined ? basisFrom(body.basis, String(body.model_endpoint ?? matter.model_endpoint)) : matter.basis;
        body.consent_status = bj && basisCompleteOf({ basis: bj }) ? "agreed" : "pending";
        // 记录方式按本次给出的重新核（律师的默认设置可能已经关了）；没给就清为 NULL
        basisSourceNext = { v: body.basis !== undefined ? cx.basisRecordFrom(body.basis_source, body.basis_ref, bj, id, scopeAfter) : null };
      }
      if (body.consent_status === "refused") basisSourceNext = { v: null };
    }
    // 只记录（或重新记录）授权依据、不改四项（第 51 批：次处理者清单更新后按新清单重新记录、首次用 AI 时补记出处）：按现有四项核
    let basisRecordOnly = false;
    if (!basisSourceNext && body.basis === undefined) {
      if (body.basis_source !== undefined) {
        basisSourceNext = { v: matter.consent_status === "refused" ? null : cx.basisRecordFrom(body.basis_source, body.basis_ref, matter.basis, id, scopeAfter) };
        basisRecordOnly = true;
      } else if (body.basis_ref !== undefined) {
        throw validation("记录授权依据的出处须同时给出依据类型（basis_source）");
      }
    }
    if (basisSourceNext) {
      fields.push(`basis_source = ?`, `basis_ref = ?`, `basis_notice_version = ?`);
      values.push(basisSourceNext.v?.source ?? null, basisSourceNext.v?.ref ?? null, basisSourceNext.v?.notice ?? null);
    }
    // 全部化名（第 02 篇 §8.3：L3a 强制；L2 可由事项负责人开启——机构名称也替换为代号）
    if (body.full_pseudonym !== undefined) {
      if (typeof body.full_pseudonym !== "boolean") throw validation("full_pseudonym 须为布尔值");
      fields.push(`full_pseudonym = ?`);
      values.push(body.full_pseudonym ? 1 : 0);
    }
    // 模型端点 / 协作范围 / 当事人同意：策略类变更（审计事件入签名链留痕；签发人角色签名在同步阶段接入）
    for (const [f, allowed] of [
      ["model_endpoint", Object.values(ModelEndpoint)],
      ["collab_scope", Object.values(CollabScope)],
      ["consent_status", Object.values(ConsentStatus)],
    ] as const) {
      if (body[f] !== undefined) {
        if (!(allowed as readonly string[]).includes(body[f])) throw validation(`${f} 非法值 ${body[f]}`);
        fields.push(`${f} = ?`);
        values.push(body[f]);
      }
    }
    if (fields.length === 0) throw validation("无可更新字段");
    // 策略类变更（密级、四项依据、同意状态、端点、协作范围、全部化名、当事人）递增策略版本，并作废该事项尚未作废的出站批准——
    // 进行中的运行须按新策略重新确认（复核 S5-B02；闸门另按凭据里的策略版本独立核对）
    const POLICY_FIELDS = ["confidentiality", "basis", "consent_status", "model_endpoint", "collab_scope", "full_pseudonym", "client_name", "counterparty"];
    // 只记录授权依据同样算策略变更（放开或拦下模型推理、匿名摘要随之变化）
    const policyChange = POLICY_FIELDS.some((f) => body[f] !== undefined) || basisReopened || basisRecordOnly;
    if (policyChange) fields.push(`policy_version = policy_version + 1`);
    cx.db.tx(() => {
      cx.db.run(`UPDATE matters SET ${fields.join(", ")} WHERE matter_id = ?`, [...values, matter.matter_id]);
      // 个人 → 团队：本机负责人立即锚定成员链（原先等首个同步周期，期间加人走不上链的旧路径）；不是锚定者（多位负责人时）留给同步时锚定
      if (toTeam && !cx.config.legacyMemberRows && !hasChain(cx.db, matter.matter_id)) {
        const owners = cx.db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL ORDER BY user_id`, [matter.matter_id]).map((r) => r.user_id);
        const anchorer = owners.includes(matter.created_by) ? matter.created_by : (owners[0] ?? null);
        if (anchorer === cx.keyctx.device.cert.memberId) writeAnchor(cx.chainDeps(id), matter.matter_id);
      }
      // 第 74 批（D-324）：共享依据与转团队共享在同一个事务里
      if (shareBasisIn) insertShareBasis({ db: cx.db, keyctx: cx.keyctx }, { tenantId: id.tenantId, matterId: matter.matter_id, userId: id.userId, input: shareBasisIn });
    });
    // 审批相关字段（审批策略指纹的组成）变化才作废批准；当事人（词典）变化只影响令牌化，不作废（复核 S5-B18）
    const APPROVAL_FIELDS = ["confidentiality", "basis", "consent_status", "model_endpoint", "collab_scope", "full_pseudonym"];
    if (APPROVAL_FIELDS.some((f) => body[f] !== undefined) || basisReopened) cx.deps.approvals?.revokeMatter(matter.matter_id);
    // 事项匿名摘要随策略变化重新上报（摘要不变不排队）
    if (policyChange) {
      cx.deps.governance?.enqueueSummary(matter.matter_id);
      void cx.deps.controlPlane?.pushSummaries().catch(() => {});
    }
    // 审计只记变更了哪些字段（当事人名称等低熵内容不进摘要；同阶段 4 审查 S4-14 口径）
    // 只改端点触发的四项依据自动改写同样记入审计（复核 A 第二次复核建议）
    audit(cx.db, id, "matter.update", "matter", matter.matter_id, sha256Hex(JSON.stringify({ fields: Object.keys(body).sort(), ...(basisReopened ? { basis_reopened: "subprocessor" } : {}), ...(basisSourceNext ? { basis_source: basisSourceNext.v?.source ?? null, basis_notice_version: basisSourceNext.v?.notice ?? null } : {}) })), cx.keyctx);
    let after = cx.db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
    // 第 74 批（FX5，A·P2-1）：团队共享事项的客户授权改动了（记录、重新确认、改四项、撤回）——记一条签名的授权记录，随同步给同事电脑
    const authRec = after?.collab_scope === CollabScope.team && !sameAuth(matter, after) ? recordAuthorization({ db: cx.db, keyctx: cx.keyctx, tenantId: id.tenantId }, { matterId: matter.matter_id, userId: id.userId }) : null;
    if (authRec) after = cx.db.get<any>(`SELECT * FROM matters WHERE matter_id = ?`, [matter.matter_id]);
    // D-225：每次记录或重新确认授权都追加一条明文记录（历史不覆盖）
    if (basisSourceNext?.v) cx.auditAuthorization(id, matter.matter_id, basisSourceNext.v, after?.basis ?? null, after?.collab_scope ?? scopeAfter, authRec?.record_id ?? null);
    if (shareBasisIn) cx.auditShareBasis(id, matter.matter_id);
    return {
      matter: matterOut(after),
      ...(shareBasisIn ? { share_basis: cx.shareBasisOf(matter.matter_id, scopeAfter, id)?.current ?? null } : {}),
      note: `关键口径变更已记录（审计事件已入签名链）；策略事件的签发人角色签名在同步阶段接入${basisReopened ? "。改用有第三方处理者的端点后，“转委托与次处理者”已改为待确认，请核实后补录" : ""}`,
      ...(toTeam ? { lawyer_note: cx.deps.governance?.shareRelayAllowed() ? "已改为团队共享：加进来的同事会收到这个事项（不能再改回只有我）" : "已改为团队共享（不能再改回只有我）。所内开通同事之间同步后，加进来的同事才会收到" } : {}),
    };
  },
  // ─── 当事人告知函（v9 第 05 篇“四项依据”：任一项待确认时可一键生成告知函；措辞按第 02 篇 §12 对外口径；回执由律师线下取得后在事项头更新四项依据） ───
  // —— 事项数据生命周期（用户 10-13 指令“数据生命周期管理”；迁移 0021）——
  // 结案 → 保留期（默认 10 年，可设 1–30 年）→ 删除（密码学擦除 + 签名回执）；法律保全期间不得删除。均须事项负责人。
  "matters.lifecycle": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const lc = lifecycleOf(cx.db, matter.matter_id);
    const needed = !!cx.deps.needsSecondPerson?.(matter.collab_scope) && lc.lifecycle !== "purged";
    const gate = (action: "delete" | "release_hold") => {
      const g = gateOf(cx.chainDeps(id), { tenantId: id.tenantId, matterId: matter.matter_id, action, actor: id.userId });
      return g.ok ? { ok: true, confirmed_by_name: cx.personNameOf(g.confirmation.confirmed_by, id.tenantId) ?? "风控", until: g.confirmation.expires_at } : { ok: false, reason: g.reason };
    };
    return {
      lifecycle: lc,
      retention_years: RETENTION_YEARS,
      // V55 G1a：本所定的保留期（天；负责人只能延长），没定为 null
      retention_default_days: cx.retentionDays(matter.collab_scope, id.tenantId),
      // V55 G0⑥：删除与解除保全要不要风控确认、现在有没有
      second_person: needed ? { needed: true, risk_names: riskMembers(cx.db, id.tenantId).map((r) => cx.personNameOf(r.uid, id.tenantId) ?? "风控"), delete: gate("delete"), release_hold: gate("release_hold") } : { needed: false },
      receipt: lc.lifecycle === "purged" ? cx.receiptView(matter.matter_id) : null,
    };
  },
  "matters.close": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "结案需要事项负责人角色");
    const out = await closeMatter(cx.lifecycleDeps(), matter.matter_id, p?.retention_years, cx.retentionDays(matter.collab_scope, id.tenantId));
    audit(cx.db, id, "matter.closed", "matter", matter.matter_id, sha256Hex(String(out.lifecycle.retention_until)), cx.keyctx);
    return out;
  },
  "matters.reopen": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "重新打开需要事项负责人角色");
    const lc = reopenMatter(cx.lifecycleDeps(), matter.matter_id);
    audit(cx.db, id, "matter.reopened", "matter", matter.matter_id, undefined, cx.keyctx);
    return { lifecycle: lc };
  },
  "matters.hold": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "设置或解除法律保全需要事项负责人角色");
    const on = p?.on === true;
    // V55 G0⑥：团队事项解除保全须风控确认（设置保全照旧）。解除只动本机，依据是治理文件里的确认记录
    // 一份确认只解除一次：以后再设保全，要重新申请
    const lc = cx.db.tx(() => {
      const used = !on && lifecycleOf(cx.db, matter.matter_id).legal_hold ? cx.requireSecondPerson(matter, "release_hold", id) : null;
      const r = setLegalHold(cx.lifecycleDeps(), matter.matter_id, on, p?.reason);
      if (used) noteConfirmationUsed(cx.db, id.tenantId, used);
      return r;
    });
    audit(cx.db, id, on ? "matter.legal_hold_set" : "matter.legal_hold_cleared", "matter", matter.matter_id, on ? sha256Hex(String(lc.legal_hold_reason)) : undefined, cx.keyctx);
    return { lifecycle: lc };
  },
  "matters.purge": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "删除事项数据需要事项负责人角色");
    // V55 G0⑥：团队事项的删除（提前与到期都算）须风控确认；没有确认记录就不做任何事
    cx.requireSecondPerson(matter, "delete", id);
    // 第 74 批（D-320）：团队共享事项经中软同步过——本机是中继上的控制成员（或还不知道）就由这台电脑删掉中软上的副本；
    // 同步由另一位负责人管理时如实写“由他删除”（中继只认控制成员）
    const sr = cx.deps.shareRelay;
    const onRelay = matter.collab_scope === CollabScope.team && !!sr && !!cx.db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ?`, [matter.matter_id]);
    const ctl = onRelay ? sr!.controllerOf(matter.matter_id) : null;
    const relayPlan: RelayDeletePlan | undefined = onRelay ? (ctl && ctl !== id.userId ? { by: "other", name: cx.realNameOf(ctl, id.tenantId) } : { by: "me" }) : undefined;
    // 第 74 批（D-330 第 2 条）：负责人设备签名的删除声明（成员链 deleted 事件，引用本机链头）——须在本机擦除之前签好（擦除会删掉成员链）；
    // 随删除请求交给中软，同事的电脑据此核验是不是在册负责人删的
    const statement = relayPlan?.by === "me" ? deleteStatementOf(cx.chainDeps(id), matter.matter_id) : null;
    // V55：中继按成员链核对这份声明，链也先留一份（删除时交给中继；擦除会删掉成员链）
    if (statement) sr!.stashChain(matter.matter_id);
    await purgeMatter(cx.lifecycleDeps(), matter.matter_id, {
      by: id.userId,
      confirm_title: p?.confirm_title,
      early: p?.early,
      reason: p?.reason,
      // 删除清单摘要进签名的删除审计事件（同一事务）：链复核据此区分“按清单清除”与篡改
      audit: (digest) => audit(cx.db, id, "matter.purged", "matter", matter.matter_id, digest, cx.keyctx),
      ...(relayPlan ? { relayPlan } : {}),
    });
    // 先本机擦除（上面已完成、回执已签），再删中软上的副本：最多等 10 秒；没回来就在后台继续，有了结果补发回执（ShareRelaySync.onRemoteDelete）；
    // 没删成排队自动重试
    if (relayPlan?.by === "me" && sr) {
      const remote = sr.deleteRemote(matter.matter_id, statement).catch(() => null);
      const res = await Promise.race([remote, new Promise<null>((r) => setTimeout(() => r(null), cx.REMOTE_DELETE_WAIT_MS).unref())]);
      // 这一次就没删成（同步暂停、连不上）：回执里写明原因与“会自动重试”（以后的重试结果到了再补发）
      if (res?.outcome === "pending") reissueReceiptRelayCopy({ db: cx.db, signer: cx.keyctx.device.signer, deviceId: cx.keyctx.device.deviceId }, matter.matter_id, relayCopyOf(res));
      audit(cx.db, id, "matter.relay_copy_delete", "matter", matter.matter_id, undefined, cx.keyctx);
    }
    return { lifecycle: lifecycleOf(cx.db, matter.matter_id), receipt: cx.receiptView(matter.matter_id) };
  },
  // 第 73 批：被负责人移出的成员删除这台电脑上的副本（只在本机记为“已被移出”时允许——中继答“不是读者”、本机不是负责人；
  // 不能借此绕过负责人删除团队事项）。密码学擦除与回执同 matters.purge（同一个 matter.purged 审计事件，链复核照常核对删除清单），
  // 另记 matter.local_copy_removed；不碰中继与同事。之后 matters.list 不再列出
  "matters.remove_local_copy": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 第 74 批（D-320）：负责人已删除这个事项（中软上的副本已删、本机据中继 410 得知）——同样可以删本机副本
    const ownerDeleted = matter.collab_scope === CollabScope.team && cx.deletedByOwner(matter.matter_id);
    if (matter.collab_scope !== CollabScope.team || (!cx.removedFromMatter(matter.matter_id) && !ownerDeleted)) {
      throw new DomainError("forbidden", "只有已被负责人移出、或负责人已删除的团队共享事项才能在这里删除本机副本；要删除事项，请找负责人（结案后删除）", 403, { reason: "not_removed" });
    }
    // V55 G1c：被移出的这一份，先把移出的计数报到中软再擦
    if (cx.deps.firmGov && cx.deps.controlPlane && cx.deps.firmGov.supported !== false && !ownerDeleted) {
      const ev = removalEventsOf(cx.chainDeps(id), matter.matter_id, id.userId);
      const viaRelay = ev.length === 0 ? relayRemovalOf(cx.chainDeps(id), matter.matter_id, id.userId) : null;
      if (viaRelay) ev.push(viaRelay);
      if (ev.length > 0) {
        enqueueRemovals(cx.db, id.tenantId, ev);
        await cx.deps.firmGov.flush("member_removal").catch(() => undefined);
        if (!cx.db.get(`SELECT 1 AS x FROM cp_outbox WHERE tenant_id = ? AND kind = 'member_removal' AND dedupe_key = ? AND sent_at IS NOT NULL`, [id.tenantId, ev[0]!.event_id])) throw new DomainError("provider_unavailable", "还没有删除：你被移出这件事要先报给中软留记录（不含任何内容），现在连不上。请联网后再试", 503, { reason: "removal_not_reported" });
        // 有风控负责人的所：移出只封存，风控允许之后才能清除
        if (removedCopySealed(cx.db, id.tenantId, matter.matter_id, id.userId, ev.map((x) => x.event_id)))
          throw new DomainError("forbidden", "这台电脑上的副本已封存：你已看不到新内容，清除要先由本所风控负责人允许", 403, { reason: "removed_copy_sealed" });
      }
    }
    await purgeMatter(cx.lifecycleDeps(), matter.matter_id, {
      by: id.userId,
      confirm_title: p?.confirm_title,
      mode: "local_copy",
      localCopyReason: ownerDeleted && !cx.removedFromMatter(matter.matter_id) ? "owner_deleted" : "removed",
      audit: (digest) => audit(cx.db, id, "matter.purged", "matter", matter.matter_id, digest, cx.keyctx),
    });
    audit(cx.db, id, "matter.local_copy_removed", "matter", matter.matter_id, undefined, cx.keyctx);
    return {
      lifecycle: lifecycleOf(cx.db, matter.matter_id),
      receipt: cx.receiptView(matter.matter_id),
      lawyer_note: ownerDeleted ? "已删除这台电脑上的副本：负责人已删除这个事项，中软上的加密副本也已删除" : "已删除这台电脑上的副本：负责人与其他同事那边的事项不受影响",
    };
  },
  // 结案归档导出（第 02 篇 §9.13 开放格式；services/matter-archive.ts）：含案卷原文，只由事项负责人发起并记审计
  "matters.archive": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "导出结案归档需要事项负责人角色");
    cx.assertNotRevokedForExport("导出归档");
    const out = buildMatterArchive(
      {
        db: cx.db,
        blobs: cx.blobs,
        tokens: cx.tokens ?? null,
        deviceId: cx.keyctx.device.deviceId,
        signer: cx.keyctx.device.signer,
        deviceCert: cx.keyctx.device.cert,
        firmRootPublicKeyPem: cx.keyctx.firm.rootPublicKeyPem,
        nameOf: (u) => cx.personNameOf(u, id.tenantId),
      },
      matter.matter_id,
      { by: id.userId },
    );
    // 桌面客户端：内核直接写到律师在系统对话框里选定的位置（不经渲染进程与浏览器下载；Y5 P1-4）
    // 写成功之后才记“已导出归档”（复核 R15A-06：离所交接清单按这条审计判定，写失败不能显示成已导出）
    const saved = p?.save_path ? writeExportFile(String(p.save_path), out.zip, cx.config.workspaceDir) : null;
    audit(cx.db, id, "matter.archive_exported", "matter", matter.matter_id, sha256Hex(out.zip), cx.keyctx);
    return {
      filename: saved?.name ?? out.filename,
      ...(saved ? { saved: true } : { data_base64: out.zip.toString("base64") }),
      bytes: out.zip.length,
      sha256: sha256Hex(out.zip),
      counts: out.manifest.counts,
      missing: out.manifest.missing,
    };
  },
  "matters.deletion_receipt": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const r = cx.receiptView(matter.matter_id);
    if (!r) throw notFound("删除回执");
    return r;
  },
  "matters.consent_notice": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 写入告知函成果：须有写权限，结案事项只读（复核 C-B12）
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const client = matter.client_name ?? "（当事人）";
    const report = docxRenderReport(cx.blobs, {
      title: "关于使用人工智能辅助工具处理委托事项的告知函",
      sections: [
        {
          heading: "一、拟使用的工具与处理方式",
          paragraphs: [
            `尊敬的 ${client}：`,
            `就「${matter.title}」事项，本所拟使用 Kimi Work 法律行业发行版（人工智能辅助工具）协助处理相关材料。`,
            "案卷默认在本所律师的电脑上处理和保存。调用模型时，模型会收到任务涉及的文档内容，其中证件号、账号、手机号、住址和自然人姓名在发送前替换为代号，机构名称保留（可应您要求对本事项开启全部化名）；请求经中软国际法律模型网关转至 Kimi 大模型（月之暗面），网关不落盘，上游留存以企业协议为准。",
            "联网检索默认只发出令牌化并去除已知当事人名称的查询；含当事人名称的查询须经办律师逐条确认，确认后可按原文发出（保留机构当事人名称；已识别的自然人姓名与证件、账号不发出）。识别可能遗漏，每一次出站均有记录可查。",
          ],
        },
        {
          heading: "二、处理者、数据去向与您的选择",
          paragraphs: [
            "受托与转委托：中软国际作为受托方处理推理与检索的过境数据，Kimi 大模型由月之暗面提供（转委托）；次处理者清单可应您要求提供。",
            "每一次向外发送均有逐条记录（数据去向卡），本所可应您要求出示。",
            "如事项涉及敏感个人信息（如医疗健康、金融账户、行踪轨迹、未满十四周岁未成年人的信息），本所将在处理前另行取得您的单独同意，并对该事项启用全部化名与逐条确认的检索。",
            "您可以拒绝云端处理或拒绝使用人工智能：本所将仅使用本机能力（整理、比对、脱敏、法条核验、文书生成）或（如已部署）本所私有模型处理您的事项，可能带来质量与时效差异，本所将如实说明。",
          ],
        },
        {
          heading: "三、回执",
          paragraphs: [
            "请勾选并签署：□ 同意按上述方式处理；□ 同意，但要求全部化名（机构名称同样替换为代号）；□ 拒绝云端处理（仅本机能力或本所私有模型）；□ 不同意使用人工智能处理本事项。",
            "签署人：＿＿＿＿＿＿＿＿　日期：＿＿＿＿年＿＿月＿＿日",
            "（本函由系统按模板生成，发出前须经经办律师复核；模板版本 consent-notice-v9.2，批量告知与回执管理在 G1 管理控制台提供）",
          ],
        },
      ],
    }, matter.matter_id);
    const artifactId = newId("artifactVersion");
    const v = cx.db.get<{ next: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM artifact_versions WHERE matter_id = ? AND kind = 'consent_notice' AND audience = 'internal'`,
      [matter.matter_id],
    )!;
    cx.db.run(
      `INSERT INTO artifact_versions
        (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status,
         filename, sha256, storage_uri, open_items, manifest, created_by)
       VALUES (?,?,?,NULL,'consent_notice',?,NULL,'internal','draft',?,?,?,?,?,?)`,
      [
        artifactId,
        id.tenantId,
        matter.matter_id,
        v.next,
        `当事人告知函-${matter.title.slice(0, 20)}-v${v.next}.docx`,
        report.sha256,
        report.storage_uri,
        "[]",
        JSON.stringify({ template: "consent-notice-v9.2", note: "模板生成，发出前须律师复核；回执取得后请在事项头更新四项依据" }),
        id.userId,
      ],
    );
    audit(cx.db, id, "matter.consent_notice", "matter", matter.matter_id, report.sha256, cx.keyctx);
    return { artifact_version_id: artifactId, filename: `当事人告知函-${matter.title.slice(0, 20)}-v${v.next}.docx`, sha256: report.sha256, note: "告知函已生成（草稿）；回执取得后请在事项头的四项依据中更新（客户已同意的，将“委托/保密授权”与“转委托与次处理者”改为已确认）" };
  },
  // ─── 令牌化工作区（v9 第 02 篇 §8.3–§8.4）：当事人词典与还原（还原只给可信界面渲染与文书导出） ───
  "matters.parties.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    return { parties: cx.tokens.listParties(matter.matter_id), full_pseudonym: cx.tokens.fullPseudonym(matter.matter_id) };
  },
  "matters.parties.upsert": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    try {
      cx.tokens.upsertParty(matter.matter_id, { name: String(p?.name ?? ""), kind: p?.kind, aliases: Array.isArray(p?.aliases) ? p.aliases : [], role: p?.role ?? null }, id.userId);
    } catch (e) {
      throw validation((e as Error).message);
    }
    // 词典变更影响出站令牌化：策略版本递增（审计入签名链，只记摘要）
    cx.db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
    // 审计只记动作与条目数（审查 S4-14：姓名熵低，未加盐的哈希可字典还原）
    audit(cx.db, id, "matter.parties.upsert", "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: "upsert", kind: p?.kind === "person" ? "person" : "org", entries: cx.tokens.listParties(matter.matter_id).length })), cx.keyctx);
    return { parties: cx.tokens.listParties(matter.matter_id) };
  },
  /** 别名处置（复核 S4-20）：确认学得的别名、驳回学得的别名或停用自动派生的字号、撤销停用。 */
  "matters.parties.alias": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const action = p?.action === "confirm" || p?.action === "reject" || p?.action === "restore" ? p.action : null;
    if (!action) throw validation("action 须为 confirm、reject 或 restore");
    let changed: boolean;
    try {
      changed = cx.tokens.aliasAction(matter.matter_id, String(p?.name ?? ""), String(p?.alias ?? ""), action, id.userId);
    } catch (e) {
      throw validation((e as Error).message);
    }
    if (changed) {
      cx.db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
      audit(cx.db, id, `matter.parties.alias_${action}`, "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: action, entries: cx.tokens.listParties(matter.matter_id).length })), cx.keyctx);
    }
    return { changed, parties: cx.tokens.listParties(matter.matter_id) };
  },
  "matters.parties.remove": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const removed = cx.tokens.removeParty(matter.matter_id, String(p?.name ?? ""));
    if (removed) {
      cx.db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
      audit(cx.db, id, "matter.parties.remove", "matter", matter.matter_id, sha256Hex(JSON.stringify({ op: "remove", entries: cx.tokens.listParties(matter.matter_id).length })), cx.keyctx);
    }
    return { removed, parties: cx.tokens.listParties(matter.matter_id) };
  },
  // 事项待办（v9.4 第 20 批，C1 §3.2）：手工待办 + 从任务与成果推出的待办；文字为律师原文，审计不记文字
  // 统一待核清单（v9.4 第 21 批，主文 §6.4）：事实、审阅表、审查意见、论点、成果未决项、引用逐条决定，一处列全
  "matters.pending_checks": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const checks = pendingChecks(cx.db, matter.matter_id);
    for (const a of unsignedLatestArtifacts(cx.db, matter.matter_id)) {
      if (!/\.(docx|md|txt|markdown)$/i.test(a.filename)) continue;
      const c = artifactCitationsFor(cx.db, cx.blobs, cx.lawdb, a);
      const n = (c?.support_pending ?? 0) + (c?.unsupported ?? 0);
      if (c?.checked && n > 0)
        checks.push({ kind: "citations", count: n, text: `《${a.filename}》有 ${n} 处引用要逐条决定${c.unsupported ? `（${c.unsupported} 处标为不支持，须改正）` : ""}`, target: { artifact_version_id: a.artifact_version_id } });
    }
    return { checks, total: checks.reduce((k, x) => k + x.count, 0) };
  },
  /**
   * 第 74 批（D-324）：补记或更正团队共享事项的共享依据（负责人；事项进行中）。依据没有缺省；“其他”须写说明；出处可空。
   * 只增不改（历史保留）；写签名审计；随事项段同步给成员（同事只读显示，记录人是这位负责人）。不改授权、不影响同步与 AI。
   */
  "matters.share_basis.set": async (p, id) => {
    const mid = String(p?.matter_id ?? "");
    requireMatterAccess(cx.db, mid, id);
    // 先核依据（没给、不在三项之内、“其他”没写说明都在这里拒），再走 matters.update 的负责人、范围与进行中核验
    cx.shareBasisParam(p?.share_basis);
    return cx.api["matters.update"]!({ matter_id: mid, patch: { share_basis: p.share_basis } }, id);
  },
  /** 发送前疑似未替换的姓名（Y5 §4.3 ②③）：对任务将用到的材料与任务说明预跑后二次检测，去掉律师已判“不是姓名”的。只在本机界面显示。 */
  "matters.suspects.list": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const docIds = Array.isArray(p?.document_version_ids) ? (p.document_version_ids as unknown[]).map(String).slice(0, 50) : [];
    const level = dataLevelOf(matter.confidentiality, matter.consent_status);
    const r = summarizeSend(cx.db, cx.tokens, matter.matter_id, docIds, String(p?.goal ?? ""), level === "L3a" || matter.full_pseudonym === 1, { fullScan: level === "L3a", extraTexts: [String(matter.stance ?? ""), String(matter.jurisdiction ?? "")] });
    return { suspects: r.suspects.slice(0, 200) as SuspectView[], summary: r.summary };
  },
  /** 律师对疑似姓名的判定：是姓名 → 加入当事人名单（之后发送前替换）；不是 → 本事项不再提示。审计只记条数。 */
  "matters.suspects.review": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterWriter(cx.db, matter.matter_id, id);
    const { tokens } = cx;
    if (!tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const items = Array.isArray(p?.items) ? (p.items as { value?: unknown; decision?: unknown }[]) : [];
    if (items.length === 0 || items.length > 200) throw validation("须有 1–200 条判定");
    const clean = items.map((x) => ({ value: String(x?.value ?? "").trim(), decision: x?.decision }));
    for (const x of clean) {
      if (x.value.length < 2 || x.value.length > 64) throw validation("每条文字须为 2–64 字");
      if (x.decision !== "name" && x.decision !== "not_name") throw validation("判定须为 name 或 not_name");
    }
    const names = clean.filter((x) => x.decision === "name");
    const rejected: string[] = [];
    cx.db.tx(() => {
      for (const x of names) {
        try {
          tokens.upsertParty(matter.matter_id, { name: x.value, kind: "person" }, id.userId);
        } catch (e) {
          rejected.push(`${x.value}：${(e as Error).message}`);
          continue;
        }
        recordSuspectReview(cx.db, matter.matter_id, x.value, "name", id.userId);
      }
      for (const x of clean.filter((y) => y.decision === "not_name")) recordSuspectReview(cx.db, matter.matter_id, x.value, "not_name", id.userId);
      // 词典变了：出站令牌化随之改变（同 matters.parties.upsert）
      if (names.length > rejected.length) cx.db.run(`UPDATE matters SET policy_version = policy_version + 1 WHERE matter_id = ?`, [matter.matter_id]);
    });
    audit(cx.db, id, "matter.suspects_reviewed", "matter", matter.matter_id, sha256Hex(JSON.stringify({ name: names.length - rejected.length, not_name: clean.length - names.length, rejected: rejected.length })), cx.keyctx);
    return { added_to_parties: names.length - rejected.length, dismissed: clean.length - names.length, rejected };
  },
  "matters.tokens.restore": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    if (!cx.tokens) throw new DomainError("provider_unavailable", "令牌化工作区未启用", 503);
    const text = String(p?.text ?? "");
    if (text.length > 2_000_000) throw validation("文本过长");
    const m = cx.restoreWindow(id, matter.matter_id);
    // 单次调用同样受条数上限约束（复核 B3-A16）：先数文本里的代号，累计会超出即拒绝——不能一次取走整张令牌表
    const incoming = countTokens(text);
    if (m.calls >= cx.RESTORE_MAX_CALLS_PER_MIN || m.restored + incoming > cx.RESTORE_MAX_TOKENS_PER_MIN) {
      if (!m.throttled) {
        // 限流本身记审计（复核 B3-A15：最值得追查的正是这类批量取原文）
        m.throttled = true;
        cx.safeAudit(id, "matter.tokens_restore_throttled", matter.matter_id, { calls: m.calls, restored: m.restored, incoming, window_start: new Date(m.windowStart).toISOString() });
      }
      throw new DomainError("rate_limited", "还原请求过于频繁，已暂停一分钟（界面正常浏览不会触发；如持续出现请联系所内 IT）", 429);
    }
    if (!m.started) {
      m.started = true;
      cx.safeAudit(id, "matter.tokens_restore_started", matter.matter_id, { window_start: new Date(m.windowStart).toISOString() });
    }
    m.calls++;
    const r = cx.tokens.restore(matter.matter_id, text);
    m.restored += r.restored;
    return r;
  },
  // ─── 事项成员与密钥分发（§5.3：加入补包裹、移出轮换密钥） ───
  "matters.members.add": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能加人或移出同事");
    cx.requireRelayController(matter.matter_id, "加人");
    cx.requireNoSyncAlert(matter.matter_id, "加人");
    // 结案或已删除的事项不再加入成员（复核 C-A05；须先重新打开）
    requireActiveMatter(cx.db, matter.matter_id);
    const userId = String(p?.user_id ?? "");
    if (!userId) throw validation("需要 user_id");
    assertMayJoin(cx.db, matter.matter_id, userId);
    const matterRole = String(p?.matter_role ?? "editor");
    if (!["owner", "editor", "reviewer", "issuer", "viewer"].includes(matterRole)) throw validation("matter_role 非法");
    // 中继控制成员降为非负责人之前须先移交（第 12 批：否则此后谁都不能在中继上调整成员、轮换密钥）
    if (matterRole !== "owner" && cx.deps.shareRelay?.controllerOf(matter.matter_id) === userId) {
      const nm = cx.displayNameOf(userId) ?? userId;
      const roleText = matterRole === "viewer" ? "只看" : matterRole === "editor" ? "一起办" : "非负责人";
      // 律师端没有移交入口（matters.relay_handoff 只在内核）：请管理员协助
      throw new DomainError("forbidden", `${nm}负责这个事项与同事之间的同步，不能改成${roleText}：请联系管理员`, 403, { reason: "relay_controller_role_change", controller_user_id: userId, controller_name: nm });
    }
    // 第 73 批（D-308，契约 §2.4）：账号工作空间里只认团队同事名单里在用的成员（连不上用缓存；缓存也没有 → roster_unavailable），存名单里的真实姓名
    const roster = await cx.rosterForMutation(id);
    const name = roster ? cx.requireRosterActive(roster, userId).name : cx.displayNameOf(userId, null);
    // 成员链（第 12 批）：加人与改角色是成员事件，带对方在用设备在当前纪元的包裹摘要
    const chained = hasChain(cx.db, matter.matter_id);
    const r = cx.db.tx(() => {
      cx.noteMemberUser(id, userId, name);
      return chained ? addOrUpdateMember(cx.chainDeps(id), matter.matter_id, userId, matterRole) : cx.addMemberRows(id, matter.matter_id, userId, matterRole);
    });
    audit(cx.db, id, "matter.member_add", "matter", matter.matter_id, userId, cx.keyctx);
    const canReceive = cx.canReceiveOf(userId, id);
    return {
      matter_id: matter.matter_id,
      user_id: userId,
      name: name ?? userId,
      epoch: r.epoch,
      devices_wrapped: r.wrapped,
      can_receive: canReceive,
      lawyer_note: cx.memberAddedText(name ?? userId, r.wrapped, canReceive, matter.matter_id),
      note: chained
        ? r.wrapped > 0
          ? "已按当前密钥纪元为对方 active 设备补包裹（对方设备方可解事项密钥）；变更已记入成员链"
          : "变更已记入成员链；对方的设备（含之后登记的）由负责人的电脑在同步时自动补发密钥"
        : r.wrapped > 0
          ? "已按当前密钥纪元为对方 active 设备补包裹（对方设备方可解事项密钥）"
          : "对方尚无登记设备：其设备登记后需重新执行补包裹",
    };
  },
  "matters.members.remove": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 第 74 批（K-3）：要移出的是负责人、同事名单说他已离开团队、本机却还没收到中软签名的确认：先同步一次控制面（取最新的签名目录）再判断
    {
      const uid0 = String(p?.user_id ?? "");
      const g0 = uid0 ? cx.departedNow(id).get(uid0) : undefined;
      const isOwner0 = !!cx.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND matter_role = 'owner' AND removed_at IS NULL`, [matter.matter_id, uid0]);
      // 第 74 批（D-330 第 5 条）：签名的离开名单也要 10 分钟内签发（recent），不新鲜同样先同步一次
      if (isOwner0 && g0 && (!g0.confirmed || !g0.recent) && cx.deps.controlPlane && !cx.deps.governance?.exitMode()) {
        const inflight = cx.deps.controlPlane.syncInFlight();
        await (inflight ?? cx.deps.controlPlane.sync()).catch(() => null);
      }
    }
    // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能加人或移出同事");
    cx.requireRelayController(matter.matter_id, "移出同事");
    cx.requireNoSyncAlert(matter.matter_id, "移出同事");
    const userId = String(p?.user_id ?? "");
    const target = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, userId]);
    if (!target) throw notFound("事项成员");
    // 已离所的负责人（他的电脑已全部停用，B-10）可以由其他负责人直接移出：他已不能再操作，留着只会让事项一直挂着一位找不到的负责人
    // 复核 R15A-01：只看“电脑都已停用”会把换电脑、丢电脑的人误判成离所——还须本机有移出记录，或调用方明确确认他已离所
    const targetDevices = cx.db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, userId]);
    const allStopped = targetDevices.length > 0 && targetDevices.every((d) => d.status !== "active");
    const removedRecord = !!cx.db.get(`SELECT 1 AS x FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, userId]);
    let departed = allStopped && (removedRecord || p?.confirm_departed === true);
    // 第 74 批（K-3，D-313）：团队体系里已离开团队的负责人（被移出 / 本人退出 / 停用，电脑并没有停用）——在册负责人确认后可以把他移出（移出即换新密钥）。
    // 依据只认控制面签名的离开名单（本机目录未过期）：同事名单不是签名文件，只能收紧；还须本机另有在用的负责人（移出后事项不会没人管）。
    // 他若还负责这个事项的同事之间同步，上面的 requireRelayController 已先要求接手（D-315）
    if (target.matter_role === "owner" && !departed) {
      const gone = cx.departedNow(id).get(userId) ?? null;
      if (gone) {
        if (!gone.confirmed) throw validation("名单显示他已离开团队，但这台电脑还没收到中软的确认：联网同步一次后再移出", { reason: "departed_unsigned" });
        // D-330 第 5 条（复核 SR-P2-2）：确认是 10 分钟前的、刚才同步也没取到新的——他可能已被重新启用，先不移出
        if (!gone.recent) throw validation("这台电脑上中软确认他已离开团队的记录超过 10 分钟没有更新（刚才同步也没取到最新的）：联网后再移出", { reason: "departed_stale" });
        if (p?.confirm_departed !== true) throw validation("他已离开团队：确认后才能把他从事项移出——移出后会换新密钥，他电脑上已有的副本收不回", { reason: "departed_unconfirmed" });
        const liveOwners = cx.db
          .all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL AND user_id <> ?`, [matter.matter_id, userId])
          .filter((o) => (o.user_id === id.userId ? !deviceTombstoned(cx.db, cx.keyctx.device.deviceId) : !cx.departedNow(id).has(o.user_id) && cx.hasActiveDevice(id.tenantId, o.user_id)));
        if (liveOwners.length === 0) throw validation("这个事项没有别的在用负责人：现在不能把他移出", { reason: "no_other_owner" });
        departed = true;
      }
    }
    if (target.matter_role === "owner" && !departed) {
      throw validation(allStopped ? "他的电脑都已停用，但这台电脑不知道他是否已离所（也可能正在换电脑）：确认他已离所后再移出" : "不能移出事项负责人（须先移交负责人）", allStopped ? { reason: "departed_unconfirmed" } : undefined);
    }
    const removeAction = target.matter_role === "owner" ? "matter.member_remove_departed" : "matter.member_remove";
    // 第 73 批（D-308，契约 §2.4）：移出的结果说明——他此后拿不到新内容；已同步到他电脑上的不会被收回
    const removedName = cx.displayNameOf(userId) ?? userId;
    const removedText =
      target.matter_role === "owner"
        ? `已把${removedName}移出这个事项，并换了新密钥：他的电脑拿不到此后的新内容；他电脑上已有的副本收不回`
        : `已把${removedName}移出这个事项：他的电脑拿不到此后的新内容；已同步到他电脑上的不会被收回`;
    let newEpoch = 0;
    let wrapped = 0;
    // 成员链（第 12 批）：移出与轮换写在同一条成员事件里（新纪元只包给链上未移出成员的在用设备）
    if (hasChain(cx.db, matter.matter_id)) {
      const r = cx.db.tx(() => rotateChainKey(cx.chainDeps(id), matter.matter_id, { reason: `member.remove ${userId}`, memberChange: { user: userId, role: null } }));
      audit(cx.db, id, removeAction, "matter", matter.matter_id, userId, cx.keyctx);
      // V55 G1c：移出这件事报给中软（编号、时刻、移出后人数；不含内容），同一事项一天移出多人时由云端通知风控
      if (cx.deps.firmGov && cx.deps.controlPlane && matter.collab_scope === CollabScope.team) {
        enqueueRemovals(cx.db, id.tenantId, removalEventsOf(cx.chainDeps(id), matter.matter_id, userId));
        void cx.deps.firmGov.flush("member_removal").catch(() => undefined);
      }
      return {
        matter_id: matter.matter_id,
        removed: userId,
        name: removedName,
        new_epoch: r.epoch,
        devices_wrapped: r.wrapped,
        lawyer_note: removedText,
        note: "已轮换事项密钥（新纪元）：移出成员的设备拿不到新密钥；其历史签名与旧纪元包裹行保留；变更已记入成员链",
      };
    }
    const removeLamport = cx.nextMemberLamport(cx.db, matter.matter_id);
    cx.db.tx(() => {
      // 墓碑（阻断项修复：行级 DELETE 会被同步回灌复活——removed_* + 作者权威 + 较新者胜）
      cx.db.run(`UPDATE matter_members SET removed_at = ?, removed_lamport = ?, author_device = ?, row_lamport = ? WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [
        nowIso(),
        removeLamport,
        cx.keyctx.device.deviceId,
        removeLamport,
        matter.matter_id,
        userId,
      ]);
      // 移出即轮换（§5.3）：新事项密钥只包裹给「有效成员（墓碑过滤）」的 active 设备 + 恢复托管；
      // 旧纪元行保留——旧内容对原持有者可读、新内容不可读
      newEpoch = cx.currentMatterEpoch(cx.db, matter.matter_id) + 1;
      const newKey = generateMatterKey();
      const remaining = wrapForMembers(cx.db, id.tenantId, cx.currentMembersOf(matter.matter_id), newKey);
      for (const d of remaining) {
        cx.db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, newEpoch, d.device_id, d.wrapped_key]);
      }
      cx.db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [matter.matter_id, newEpoch, wrapForEscrow(newKey, cx.keyctx.firm)]);
      cx.db.run(`INSERT INTO key_epochs (scope, scope_id, epoch, reason) VALUES ('matter', ?, ?, ?)`, [matter.matter_id, newEpoch, `member.remove ${userId}`]);
      // 负责人在本机轮换出新纪元（只包给本机认定的成员）：本机的纪元冲突随之解除（第七轮复核 S11B-55 并发轮换的出路）
      cx.db.run(`DELETE FROM sync_alerts WHERE matter_id = ? AND kind = 'epoch_conflict'`, [matter.matter_id]);
      wrapped = remaining.length;
    });
    audit(cx.db, id, removeAction, "matter", matter.matter_id, userId, cx.keyctx);
    return {
      matter_id: matter.matter_id,
      removed: userId,
      name: removedName,
      new_epoch: newEpoch,
      devices_wrapped: wrapped,
      lawyer_note: removedText,
      note: "已轮换事项密钥（新纪元）：移出成员的设备拿不到新密钥；其历史签名与旧纪元包裹行保留",
    };
  },
  "matters.members.list": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 名单只用来标姓名与“已离开团队”：两分钟内取过的直接用；取不到用缓存；会话失效等也不挡住看成员
    let roster: Map<string, RosterMember> | null = null;
    try {
      const r = await cx.loadRoster(id, 120_000);
      roster = r.members.length > 0 ? new Map(r.members.map((m) => [m.user_id, m])) : null;
    } catch {
      const c = cx.cachedRoster(id);
      roster = c ? new Map(c.members.map((m) => [m.user_id, m])) : null;
    }
    const nodeMembers = new Set(cx.db.all<{ member_id: string }>(`SELECT DISTINCT member_id FROM devices WHERE tenant_id = ? AND role = 'node'`, [id.tenantId]).map((r) => r.member_id));
    const rows = cx.db
      .all<{ user_id: string; matter_role: string; added_at: string }>(`SELECT user_id, matter_role, added_at FROM matter_members WHERE matter_id = ? AND removed_at IS NULL ORDER BY added_at, user_id`, [matter.matter_id])
      .filter((r) => r.user_id !== "node_service" && !nodeMembers.has(r.user_id));
    const myRole = rows.find((r) => r.user_id === id.userId)?.matter_role ?? null;
    const isOwner = myRole === "owner";
    const team = matter.collab_scope === CollabScope.team;
    // 第 73 批（P2-2）：本机不是负责人的团队共享事项：向中继核对本机还是不是读者（每个事项至多每 60 秒一次）
    const removedMe = team && !isOwner && cx.deps.shareRelay ? await cx.deps.shareRelay.probeRemoved(matter.matter_id).catch(() => cx.removedFromMatter(matter.matter_id)) : false;
    // 能不能在这台电脑上改成员（负责人；经中继同步的须是控制成员；本机无法确认负责人时不能；结案的不加人）
    const foreign = cx.deps.shareRelay?.foreignController(matter.matter_id) ?? null;
    const blocked = !!cx.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'owner_unverifiable'`, [matter.matter_id]);
    // 第 74 批（D-313）：离开团队按签名的离开名单或同事名单（两者有其一即标“已离开团队”）；departed_confirmed = 签名且本机目录未过期（移出已离开的负责人只认这一项）
    const gone = cx.departedNow(id);
    const members = rows
      .map((r) => {
        const m = roster?.get(r.user_id) ?? null;
        const g = r.user_id === id.userId ? null : (gone.get(r.user_id) ?? null);
        const rosterGone = !!m && m.status !== "active" && r.user_id !== id.userId;
        return {
          user_id: r.user_id,
          name: m?.name ?? cx.displayNameOf(r.user_id) ?? r.user_id,
          matter_role: r.matter_role,
          can_receive: cx.canReceiveOf(r.user_id, id),
          seat: m?.seat ?? null,
          departed: rosterGone || !!g,
          departed_reason: g?.reason ?? (rosterGone ? (m!.status as "removed" | "left" | "disabled") : null),
          departed_confirmed: r.user_id === id.userId ? false : cx.departedConfirmed(id, r.user_id),
          is_me: r.user_id === id.userId,
          added_at: r.added_at,
        };
      })
      .sort((a, b) => (a.matter_role === "owner" ? 0 : 1) - (b.matter_role === "owner" ? 0 : 1) || a.added_at.localeCompare(b.added_at));
    // 第 74 批（D-315）：同步管理由一位已离开团队的同事负责时，在册负责人可以接手（confirmed = 签名的离开名单；只有名单说离开时先同步一次再接手）。
    // D-330 第 1 条：“他的电脑全部停用”不再算（中软那边同样不认：在职的人换电脑时同事不能抢走同步管理）
    const ctlGone = !!foreign && foreign !== "~" && foreign !== "?" && gone.has(foreign);
    // 第 74 批（修复 FX5，A·P2-4）：负责人转让停在“等对方同步一次”（本机发起、还没交完）：成员页持续显示状态行与“继续交接”
    const transferPending = team && isOwner && !removedMe ? cx.transferPendingOf(matter.matter_id, id, roster) : null;
    const takeover =
      team && isOwner && ctlGone && !removedMe
        ? { available: true, controller_user_id: foreign!, controller_name: cx.realNameOf(foreign!, id.tenantId), confirmed: !!gone.get(foreign!)?.confirmed }
        : null;
    return {
      matter_id: matter.matter_id,
      collab_scope: matter.collab_scope,
      my_role: myRole,
      is_owner: isOwner,
      can_manage: isOwner && !foreign && !blocked && !removedMe && !(team && cx.deletedByOwner(matter.matter_id)) && (matter.lifecycle ?? "active") === "active",
      removed_me: removedMe,
      // 第 74 批（D-320）：负责人已删除这个事项（删除声明核验通过；sync 为 deleted）
      deleted_by_owner: team && cx.deletedByOwner(matter.matter_id),
      // 第 74 批（D-330）：中软上的副本被异常删除（原因未确认；sync 为 copy_missing）
      relay_copy_missing: team && cx.relayCopyMissing(matter.matter_id),
      relay_controller: cx.deps.shareRelay?.controllerOf(matter.matter_id) ?? null,
      takeover,
      transfer_pending: transferPending,
      members,
      sync: cx.syncStateOf(matter.matter_id, team),
    };
  },
  // ─── 开放导出（§7.3：事件 JSON Lines + 证书与签发证明，可离线验签，不靠数据锁定续费） ───
  "matters.exportLedger": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const events = cx.db.all<any>(`SELECT * FROM signed_events WHERE matter_id = ? ORDER BY seq`, [matter.matter_id]);
    const deviceIds = [...new Set(events.map((e) => e.signer_device_id as string))];
    const deviceRows = deviceIds
      .map((d) => cx.db.get(`SELECT device_id, member_id, role, status, cert_json FROM devices WHERE device_id = ?`, [d]))
      .filter(Boolean);
    const approvalProofs = cx.db.all<any>(
      `SELECT a.approval_id, a.artifact_version_id, a.artifact_sha256, a.signed_payload, a.signature, a.signer_device_id, a.key_epoch
         FROM approvals a JOIN artifact_versions av ON av.artifact_version_id = a.artifact_version_id
        WHERE av.matter_id = ? AND a.signed_payload IS NOT NULL ORDER BY a.created_at`,
      [matter.matter_id],
    );
    const lines = [
      JSON.stringify({
        type: "header",
        firm_root_public_key: cx.keyctx.firm.rootPublicKeyPem,
        tenant_id: id.tenantId,
        matter_id: matter.matter_id,
        exported_at: new Date().toISOString(),
        format: "kwl-ledger-export-v1",
        note: "开放导出（§7.3）：签名事件 JSON Lines + 设备证书 + 签发证明包；第三方可不依赖本数据库离线验签",
      }),
      // 见证行自带 type 列（事件类型）：改名 event_type，行类型标记放最后，不被覆盖（与结案归档同口径）
      ...events.map((e) => JSON.stringify({ ...e, event_type: e.type, type: "signed_event" })),
      ...deviceRows.map((d) => JSON.stringify({ type: "device_cert", ...d })),
      ...approvalProofs.map((a) => JSON.stringify({ type: "approval_proof", ...a })),
    ];
    audit(cx.db, id, "matter.export_ledger", "matter", matter.matter_id, undefined, cx.keyctx);
    return {
      filename: `ledger-${matter.matter_id}-${new Date().toISOString().slice(0, 10)}.jsonl`,
      content: lines.join("\n") + "\n",
      signed_events: events.length,
      approval_proofs: approvalProofs.length,
    };
  },
  // ─── 成员链（第 12 批；member-log.ts） ───
  // 事项的成员链概况与事件列表（只有编号、种类、作者成员、逻辑时钟与状态；不含包裹）
  "matters.member_log": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const summary = chainSummary(cx.chainDeps(id), matter.matter_id);
    if (!summary.anchored) return { matter_id: matter.matter_id, ...summary, events: [] };
    const v = chainView(cx.chainDeps(id), matter.matter_id);
    const events = [...v.events.values()]
      .sort((a, b) => a.p.lamport - b.p.lamport || (a.id < b.id ? -1 : 1))
      .map((e) => {
        const st = v.status.get(e.id);
        const b = e.p.body as Record<string, unknown>;
        const key = b.key as { epoch?: number } | undefined;
        return {
          event_id: e.id,
          kind: e.p.kind,
          lamport: e.p.lamport,
          at: e.p.at,
          author_member: e.member,
          author_device: e.p.author_device,
          user: typeof b.user === "string" ? b.user : null,
          role: b.role === undefined ? undefined : b.role,
          epoch: key?.epoch ?? null,
          status: st?.s ?? "pending",
          reason: st && st.s !== "valid" ? st.why : null,
          root: v.root?.id === e.id,
        };
      });
    return { matter_id: matter.matter_id, ...summary, events };
  },
  // 中继控制成员移交（D-94 在链上表达）：本人须是中继上的控制成员，对方须是链上在册的负责人；先调中继（控制权以中继为准），成功后写 control 事件
  "matters.relay_handoff": async (p, id) => {
    cx.assertNotExitMode("中继控制成员移交");
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "中继控制成员移交需要事项负责人角色");
    // 有同步告警时不移交（复核 S12A-13：待定事件可能正改变谁是负责人）
    // 第 74 批（D-314）：拒绝原因带 detail.reason，负责人转让据此换成律师层的话
    if (cx.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [matter.matter_id])) throw new DomainError("forbidden", "这个事项有团队同步告警，处理之前不能移交中继控制成员", 403, { reason: "sync_alert" });
    if (!cx.deps.shareRelay) throw new DomainError("provider_unavailable", "共享中继未启用", 503);
    if (!hasChain(cx.db, matter.matter_id)) throw validation("该事项还没有成员链：本机同步一次（锚定）后再移交");
    const to = String(p?.to_user ?? "");
    if (cx.deps.shareRelay.controllerOf(matter.matter_id) !== id.userId) throw new DomainError("forbidden", "只有中继上的控制成员（最先经中继同步该事项的负责人）可以移交", 403, { reason: "not_controller" });
    if (to === id.userId) throw validation("不能移交给自己");
    // 对方按成员链（不是投影）须是在册负责人（复核 S12A-13）
    if (chainView(cx.chainDeps(id), matter.matter_id).members.get(to)?.role !== "owner") throw validation("只能移交给本事项在册的负责人（须先把对方设为负责人）");
    // 先按链核一次本人仍是负责人（复核 S12B-24：先改中继、后写链，写链失败时中继上其实已移交）
    if (chainView(cx.chainDeps(id), matter.matter_id).members.get(id.userId)?.role !== "owner") throw forbidden("这台电脑按成员链已不是负责人，不能移交（请先同步）");
    let controller: string;
    try {
      controller = (await cx.deps.shareRelay.handoffControl(matter.matter_id, to)).controller;
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "relay_push_failed";
      if (code === "to_not_reader") throw validation("对方还没有经中继同步过这个事项，或他的电脑已不在这个事项的读者里（含已停用）：请对方先打开并同步一次，再移交", { reason: "to_not_reader" });
      if (code === "not_controller") throw new DomainError("forbidden", "中继上的控制成员已不是你（可能上一次移交已经生效）：这台电脑正在向中继重新确认，请稍后查看", 403, { reason: "not_controller" });
      throw new DomainError("provider_unavailable", `中继暂时不能办理移交（${code}），请稍后再试`, 503, { reason: "relay_unavailable" });
    }
    let chainNote = "移交已记入成员链";
    try {
      cx.db.tx(() => writeEvent(cx.chainDeps(id), matter.matter_id, "control", { to }));
    } catch {
      // 中继上已经移交（控制权以中继为准）；只是链上的记录没写成（等待中继答复期间本机被降级等）：如实说明，不报失败
      chainNote = "成员链上的移交记录没有写成（这台电脑在移交期间已不是负责人），其他成员的电脑会从中继得知新的控制成员";
    }
    audit(cx.db, id, "matter.relay_handoff", "matter", matter.matter_id, to, cx.keyctx);
    return { matter_id: matter.matter_id, controller, note: `已移交中继控制成员：此后这个事项的成员调整与密钥轮换须由对方操作；${chainNote}` };
  },
  // 第 74 批（D-314，A6 K-2）：把负责人交给同事。按序：① 对方须是同事名单里在用、能接收团队共享事项、本事项在册的成员；
  // ② 链上把对方设为负责人（他还不是时）；③ 本人是中继上的控制成员则移交控制（对方还没在这个事项里同步过自己的改动 → 停在这一步，
  // 如实返回 waiting_sync，本人仍是负责人；再调一次即从这里续做）；④ 前三步都成才把本人降为“一起办 / 只看”。
  // 每一步都是本人负责人设备签名的成员事件；不经管理员、律所根与恢复托管；控制权没交出之前一律不降级本人（同 members.add 的保护）。
  /**
   * 第 74 批 FX9（设计评分 P3-2）：撤销一次停在“等对方同步一次”的负责人转让（选错人、对方已离开团队）。只记一条本机审计、收起待续状态；
   * 不改同事名单——对方已被设为负责人的仍是负责人（界面如实说，要改回在他那一行改角色，已离开的走“从事项移出…”）。
   */
  "matters.owner_transfer_cancel": async (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const mid = matter.matter_id as string;
    cx.requireMatterOwner(cx.db, mid, id, "只有事项负责人能撤销交接");
    const roster = matter.collab_scope === CollabScope.team ? await cx.rosterForMutation(id).catch(() => null) : null;
    const pend = cx.transferPendingOf(mid, id, roster);
    if (!pend) throw new DomainError("conflict", "这个事项没有进行中的负责人交接（可能已经交完或已撤销）：请刷新后查看", 409, { reason: "no_pending_transfer" });
    audit(cx.db, id, "matter.owner_transfer_cancelled", "matter", mid, canonicalJson({ to: pend.to_user }), cx.keyctx);
    const stillOwner = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, pend.to_user])?.matter_role === "owner";
    return { matter_id: mid, cancelled: true, to_user: pend.to_user, name: pend.name, departed: pend.departed, to_still_owner: stillOwner };
  },
  "matters.owner_transfer": async (p, id) => {
    cx.assertNotExitMode("把负责人交给同事");
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    const mid = matter.matter_id as string;
    refreshChain(cx.chainDeps(id), mid);
    cx.requireMatterOwner(cx.db, mid, id, "只有事项负责人能把负责人交给同事");
    if (matter.collab_scope !== CollabScope.team) throw validation("这个事项只在你的电脑上，没有同事可以接手：要交给同事，请先改为团队共享并加进他", { reason: "not_team" });
    requireActiveMatter(cx.db, mid);
    if (!hasChain(cx.db, mid)) throw validation("这台电脑还没确认这个事项的同事名单：先同步一次再交", { reason: "chain_missing" });
    const to = String(p?.to_user ?? "");
    if (!to || to === id.userId) throw validation("请选择接手的同事", { reason: "to_invalid" });
    const after = p?.my_role_after ?? "editor";
    if (after !== "editor" && after !== "viewer") throw validation("交出后你的角色须为 editor（一起办）或 viewer（只看）", { reason: "my_role_after_invalid" });
    // ① 对方：本事项在册成员、名单里在用、能接收
    const row = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [mid, to]);
    if (!row) throw validation("对方不是这个事项的成员：先把他加进事项，再把负责人交给他", { reason: "not_matter_member" });
    const roster = await cx.rosterForMutation(id);
    const rm = roster?.get(to) ?? null;
    const who = rm?.name ?? cx.displayNameOf(to, "这位同事")!;
    if (roster && (!rm || rm.status !== "active")) {
      throw cx.teamFault("member_not_in_team", `${who}已不在团队里（${rm?.status === "disabled" ? "已停用" : "已离开团队"}）：不能把负责人交给他`, 409, { user_id: to, reason: rm ? rm.status : "not_in_roster" });
    }
    if (!cx.canReceiveOf(to, id)) throw validation(`${who}的电脑现在不能接收团队共享事项（还没经团队确认，或电脑都已停用）：等他的电脑可以接收后再交给他`, { reason: "to_cannot_receive" });
    cx.requireNoSyncAlert(mid, "把负责人交给同事");
    if (cx.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [mid])) throw new DomainError("forbidden", "这个事项的同事之间同步有异常（见事项成员页的提示），处理好之前不能把负责人交出去", 403, { reason: "sync_alert" });
    const relay = cx.deps.shareRelay ?? null;
    const fc = relay?.foreignController(mid) ?? null;
    // 不知道同步由谁管理（刚开始收发、所内规则要更新）：与加人、移出同一句（requireRelayController）
    if (fc === "?" || fc === "~") cx.requireRelayController(mid, "把负责人交给同事");
    // ② 链上把对方设为负责人（同 members.add：名单、控制成员、告警、结案的门禁都在那里再核一次）
    let ownerSet = false;
    if (chainView(cx.chainDeps(id), mid).members.get(to)?.role !== "owner") {
      try {
        await cx.api["matters.members.add"]!({ matter_id: mid, user_id: to, matter_role: "owner" }, id);
      } catch (e) {
        if ((e as DomainError)?.code === "member_not_in_team") throw cx.teamFault("member_not_in_team", `${who}已不在团队里：不能把负责人交给他`, 409, { user_id: to, reason: (e as DomainError).detail?.reason ?? "not_in_roster" });
        throw e;
      }
      ownerSet = true;
    }
    // ③ 本人是中继上的控制成员：移交（先改中继、后写链，同 matters.relay_handoff）
    let control: "done" | "not_needed" | "waiting_sync" = "not_needed";
    if (relay && relay.controllerOf(mid) === id.userId) {
      try {
        await cx.api["matters.relay_handoff"]!({ matter_id: mid, to_user: to }, id);
        control = "done";
      } catch (e) {
        const why = (e as DomainError)?.detail?.reason;
        if (why === "to_not_reader") control = "waiting_sync";
        else if (why === "not_controller") throw new DomainError("forbidden", "这个事项的同事之间同步刚刚换了人管理（可能上一次已经交出）：这台电脑正在重新确认，请稍后再试", 403, { reason: "not_controller" });
        else if (why === "sync_alert") throw new DomainError("forbidden", "这个事项的同事之间同步有异常（见事项成员页的提示），处理好之前不能把负责人交出去", 403, { reason: "sync_alert" });
        else if ((e as DomainError)?.code === "provider_unavailable") throw new DomainError("provider_unavailable", `${ownerSet ? `已把${who}设为负责人，` : ""}但现在连不上，同事之间同步的管理还没交出去：你仍是负责人，请稍后再试一次`, 503, { reason: "relay_unavailable", owner_set: ownerSet });
        else throw e;
      }
    }
    if (control === "waiting_sync") {
      // 第 74 批（修复 FX5，A·P2-4）：记下交给谁、交出后自己是什么——事项成员页据此持续显示“还没交完”与“继续交接”（transferPendingOf）
      audit(cx.db, id, "matter.owner_transfer_waiting", "matter", mid, canonicalJson({ to, after }), cx.keyctx);
      return {
        matter_id: mid,
        to_user: to,
        name: who,
        state: "waiting_sync",
        owner_set: ownerSet,
        control,
        my_role: "owner",
        lawyer_note: `${ownerSet ? `已把${who}设为负责人；` : ""}还差一步：要等${who}的电脑在这个事项里同步过一次自己的改动（例如导入一份材料或改一处内容），才能把同事之间同步的管理交给他。他做完后回到这里再点一次“继续”；在那之前你仍是负责人。`,
      };
    }
    // ④ 前三步都成：本人降为一起办 / 只看。按链再核一次（等待中继答复期间可能变了）；控制权仍在本人时不降级（否则此后谁都不能调整这个事项的同事）
    refreshChain(cx.chainDeps(id), mid);
    const v = chainView(cx.chainDeps(id), mid);
    if (v.members.get(to)?.role !== "owner") throw new DomainError("conflict", `这台电脑上${who}还不是负责人（可能同事之间的改动还没同步到）：请稍后再试`, 409, { reason: "to_not_owner" });
    if (v.members.get(id.userId)?.role !== "owner") throw new DomainError("conflict", "这台电脑按同事名单已不是负责人（可能别的负责人刚改过）：请刷新后查看", 409, { reason: "not_owner" });
    if (relay && relay.controllerOf(mid) === id.userId) throw new DomainError("forbidden", "同事之间同步的管理还在你这里，不能先把自己改成一起办或只看：请稍后再试", 403, { reason: "relay_controller_role_change" });
    if (relay) {
      const fc2 = relay.foreignController(mid);
      if (fc2 === "?" || fc2 === "~") cx.requireRelayController(mid, "把负责人交给同事");
    }
    cx.db.tx(() => addOrUpdateMember(cx.chainDeps(id), mid, id.userId, after));
    audit(cx.db, id, "matter.owner_transfer", "matter", mid, to, cx.keyctx);
    const roleText = after === "viewer" ? "只看" : "一起办";
    return {
      matter_id: mid,
      to_user: to,
      name: who,
      state: "done",
      owner_set: ownerSet,
      control,
      my_role: after,
      lawyer_note: `已把负责人交给${who}：你现在是“${roleText}”。以后加人、移出、改角色都由${who}来做${control === "done" ? "，同事之间同步的管理也已交给他" : ""}。`,
    };
  },
  // 第 74 批（D-315）：同步管理由一位已离开团队的同事负责时，在册负责人自助接手（中继按控制面签名的离开名单再核一次）。
  // 只给链上在册的负责人、事项没有同步告警、他确已离开（签名的离开名单，本机目录未过期且 10 分钟内签发——D-330；只有名单说离开或不新鲜时先同步一次控制面）。
  // 成功后在成员链上写 control {to: 我}（显示用，中继为准），本机成为处置者：补包裹与轮换在这次收发里恢复。
  "matters.relay_takeover": async (p, id) => {
    cx.assertNotExitMode("改由你负责同步");
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能改由自己负责同步");
    if (matter.collab_scope !== CollabScope.team) throw validation("这个事项只在你的电脑上，没有同事之间同步：不用改由你负责", { reason: "not_team" });
    if (!cx.deps.shareRelay) throw new DomainError("provider_unavailable", "这台电脑还没开通同事之间同步", 503, { reason: "relay_not_configured" });
    if (!hasChain(cx.db, matter.matter_id)) throw validation("这个事项还没在同事之间同步过：先点“立即同步”，再接手", { reason: "no_chain" });
    if (chainView(cx.chainDeps(id), matter.matter_id).members.get(id.userId)?.role !== "owner") throw forbidden("这台电脑按最新的成员记录已不是负责人，不能接手（请先同步）");
    // 无同步告警（待定的成员事件可能正改变谁是负责人；与移交同一口径）
    if (cx.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind <> 'revoked_change'`, [matter.matter_id])) {
      throw new DomainError("forbidden", "这个事项的同事之间同步有异常，处理之前不能改由你负责同步：负责人的电脑同步一次后会自动恢复", 403, { reason: "sync_alert" });
    }
    const writeControl = (): boolean => {
      if (chainView(cx.chainDeps(id), matter.matter_id).controlTo === id.userId) return true;
      try {
        cx.db.tx(() => writeEvent(cx.chainDeps(id), matter.matter_id, "control", { to: id.userId }));
        return true;
      } catch {
        return false;
      }
    };
    const ctl = cx.deps.shareRelay.controllerOf(matter.matter_id);
    if (!ctl) throw validation("这个事项还没有人管理同事之间同步：不用接手", { reason: "no_controller" });
    if (ctl === id.userId) {
      writeControl();
      return { matter_id: matter.matter_id, controller: id.userId, previous: null, already: true, lawyer_note: "这个事项的同事之间同步已由你管理" };
    }
    const prevName = cx.realNameOf(ctl, id.tenantId);
    const who = prevName ?? "负责同步的同事";
    // 他确已离开：只认签名的离开名单（目录未过期且 10 分钟内签发——D-330 第 1、5 条；“电脑全部停用”不再算，中软那边同样不认）；
    // 只有同事名单说离开、或签名的确认不新鲜时，先同步一次控制面取最新的签名目录
    let gone = cx.departedNow(id).get(ctl) ?? null;
    if (gone && (!gone.confirmed || !gone.recent) && cx.deps.controlPlane && !cx.deps.governance?.exitMode()) {
      const inflight = cx.deps.controlPlane.syncInFlight();
      await (inflight ?? cx.deps.controlPlane.sync()).catch(() => null);
      gone = cx.departedNow(id).get(ctl) ?? null;
    }
    if (!gone) {
      // 只是电脑都已停用（可能正在换电脑；旧律所体系没有离开名单）：不能接手——中软那边同样不认（D-330 第 1 条）
      const devs = cx.db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, ctl]);
      if (devs.length > 0 && devs.every((d) => d.status !== "active")) {
        throw validation(`${who}的电脑都已停用：他换了电脑的，请他在新电脑上同步一次；他已离所的，请联系中软客服处理这个事项`, { reason: "relay_controller_devices_stopped", controller_user_id: ctl, controller_name: prevName });
      }
      throw validation(`${who}还在团队里：只能由他在自己的电脑上把同步交给你负责`, { reason: "controller_active", controller_user_id: ctl, controller_name: prevName });
    }
    if (!gone.confirmed) throw validation(`名单显示${who}已离开团队，但这台电脑还没收到中软的确认：联网同步一次后再接手`, { reason: "departed_unsigned" });
    if (!gone.recent) throw validation(`这台电脑上中软确认${who}已离开团队的记录超过 10 分钟没有更新（刚才同步也没取到最新的）：联网后再接手`, { reason: "departed_stale" });
    // V55 第 8 项：离开名单由中软签发，凭它放宽权限的事，都要在册负责人在这台电脑上亲自确认
    if (p?.confirm !== true) throw validation(`${who}已离开团队：确认后才能改由你负责同步`, { reason: "departed_unconfirmed" });
    let controller: string;
    try {
      controller = (await cx.deps.shareRelay.claimControl(matter.matter_id)).controller;
    } catch (e) {
      const code = (e as { code?: string })?.code ?? "relay_claim_failed";
      if (code === "not_found" || code === "http_404") throw new DomainError("provider_unavailable", "中软的同步服务还没升级到能接手的版本：请稍后再试，仍不行请联系中软客服", 503, { reason: "relay_claim_unsupported" });
      if (code === "controller_active") throw validation(`中软那边还没确认${who}已离开团队：稍后再试`, { reason: "controller_active" });
      if (code === "claimer_not_reader") throw validation("你的电脑还没在这个事项里同步过自己的改动（或已不在接收名单里）：先点“立即同步”，再接手", { reason: "claimer_not_reader" });
      if (code === "not_reader") throw new DomainError("forbidden", "你的电脑已不在这个事项的接收名单里：不能接手", 403, { reason: "not_reader" });
      if (code === "feed_stale") throw new DomainError("provider_unavailable", "中软的同步服务暂时确认不了同事的状态：请稍后再试", 503, { reason: "feed_stale" });
      if (code === "matter_reset" || code === "relay_rebuilt" || code === "matter_unknown") {
        cx.deps.shareRelay.refetchHistory(matter.matter_id);
        throw new DomainError("provider_unavailable", "这个事项的同步状态正在重新确认：先点“立即同步”，再接手", 503, { reason: code });
      }
      throw new DomainError("provider_unavailable", `暂时不能改由你负责同步（${code}）：请稍后再试`, 503, { reason: "relay_claim_failed", code });
    }
    const chained = writeControl();
    audit(cx.db, id, "matter.relay_takeover", "matter", matter.matter_id, ctl, cx.keyctx);
    // 本机成为处置者：立即收发一次（补包裹、轮换在导出前的链处置里做）
    void cx.deps.shareRelay.sync().catch(() => undefined);
    return {
      matter_id: matter.matter_id,
      controller,
      previous: ctl,
      already: false,
      chain_recorded: chained,
      lawyer_note: `已改由你负责这个事项的同事之间同步：之后加人、移出、换新密钥都在你的电脑上做${prevName ? `；${prevName}已离开团队，可以把他从事项移出` : ""}`,
    };
  },
  // 本机重新引导该事项（起点冲突、成员事件长期待定时的人工出路）：清本机成员链与已摄取标记，下次收到时按首同步规则重新采用起点
  "matters.sync_rebootstrap": (p, id) => {
    const matterId = String(p?.matter_id ?? "");
    const m = cx.db.get<{ collab_scope: string; lifecycle: string }>(`SELECT collab_scope, lifecycle FROM matters WHERE matter_id = ? AND tenant_id = ?`, [matterId, id.tenantId]);
    // 本机曾是该事项成员即可（被伪造的链移出的成员也要能重新引导）
    if (!m || !cx.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ?`, [matterId, id.userId])) throw new DomainError("not_found", "事项不存在或无权查看", 404);
    if (m.collab_scope !== "team" || m.lifecycle === "purged") throw validation("只有团队事项可以重新引导");
    rebootstrapMatter(cx.db, matterId);
    cx.deps.shareRelay?.refetchHistory(matterId);
    audit(cx.db, id, "matter.sync_rebootstrap", "matter", matterId, undefined, cx.keyctx);
    return { matter_id: matterId, note: "已清除本机的成员链：重新确认之前暂停发出该事项；之后只采用本机记录里在册负责人发来的起点（经中继的事项只认中继上的控制成员）" };
  },
  // ─── 节点逐事项授权（§5.3 服务成员；v0 同机节点设备，跨机器加入流程 G1） ───
  "matters.node_authorize": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id);
    requireActiveMatter(cx.db, matter.matter_id);
    // 当事人限制（L3b：strict 或当事人拒绝云端处理的记录）强制不授权节点（律所执行器不处理 L3b；复核 A 范围外观察）
    if (dataLevelOf(matter.confidentiality, matter.consent_status) === "L3b") {
      throw forbidden("当事人限制（L3b）的事项不允许授权节点（只在成员电脑上运行）");
    }
    // V55 G0⑧（d）：启用了设备目录的律所不开放节点授权——节点设备不进目录，按同一条规则拿不到事项密钥
    if (directoryGated(cx.db, id.tenantId)) throw new DomainError("forbidden", "本所按设备目录发放事项内容，所内节点没有登记在目录里：这期间不能授权所内节点", 403, { reason: "node_not_listed" });
    // v0 同机形态默认 node_<firm>（5a）；跨工作区节点可显式指定已登记的节点设备（其证书须已在库）
    const nodeDeviceId = String(p?.node_device_id ?? "");
    let node: { deviceId: string; memberId?: string };
    if (nodeDeviceId) {
      const row = cx.db.get<{ device_id: string; status: string; member_id: string }>(`SELECT device_id, status, member_id FROM devices WHERE device_id = ? AND tenant_id = ?`, [nodeDeviceId, id.tenantId]);
      if (!row || row.status !== "active") throw validation(`节点设备 ${nodeDeviceId} 未登记或已吊销（须先登记其证书）`);
      node = { deviceId: row.device_id, memberId: row.member_id };
    } else {
      const nd = ensureNodeDevice(cx.db, cx.keyctx.keysDir, id, { firmSlug: cx.config.firmSlug });
      node = { deviceId: nd.deviceId, memberId: nd.memberId };
    }
    // 成员链（第 12 批）：节点是服务成员（viewer），授权是成员事件 + 节点设备在当前纪元的包裹摘要
    if (hasChain(cx.db, matter.matter_id) && node.memberId) {
      const nodeMember = node.memberId;
      const r = cx.db.tx(() => {
        cx.db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [nodeMember, id.tenantId, nodeMember]);
        assertMayJoin(cx.db, matter.matter_id, nodeMember);
        const out = addOrUpdateMember(cx.chainDeps(id), matter.matter_id, nodeMember, "viewer");
        cx.db.run(`UPDATE matters SET node_allowed = 1 WHERE matter_id = ?`, [matter.matter_id]);
        return out;
      });
      audit(cx.db, id, "matter.node_authorize", "matter", matter.matter_id, node.deviceId, cx.keyctx);
      return {
        matter_id: matter.matter_id,
        node_device_id: node.deviceId,
        epoch: r.epoch,
        note: "已把当前纪元事项密钥包裹给节点设备（节点由此可解本事项新内容；伦理墙事项与 strict 事项不可授权）；授权已记入成员链",
      };
    }
    const epoch = cx.currentMatterEpoch(cx.db, matter.matter_id);
    const myWrap = cx.db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [
      matter.matter_id,
      epoch,
      cx.keyctx.device.deviceId,
    ]);
    if (!myWrap) throw new DomainError("internal", "本机缺少当前纪元事项密钥，无法为节点授权", 500);
    const matterKey = unwrapMatterKey(myWrap.wrapped_key, cx.keyctx.device.keys.encPrivateKeyPem);
    cx.db.tx(() => {
      for (const w of wrapForMembers(cx.db, id.tenantId, [node.memberId ?? ""], matterKey, { skip: (x) => x !== node.deviceId }))
        cx.db.run(`INSERT OR IGNORE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,?,?)`, [matter.matter_id, epoch, w.device_id, w.wrapped_key]);
      // 节点是显式的「服务成员」（§5.3）：节点内核身份须为事项成员方可走同一访问校验链路
      if (node.memberId) {
        cx.db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [node.memberId, id.tenantId, node.memberId]);
        cx.db.run(
          `INSERT INTO matter_members (matter_id, user_id, matter_role, added_by, removed_at, removed_lamport, author_device, row_lamport) VALUES (?,?,'viewer',?,NULL,NULL,?,?)
           ON CONFLICT(matter_id, user_id) DO UPDATE SET removed_at = NULL, removed_lamport = NULL, author_device = excluded.author_device, row_lamport = excluded.row_lamport`,
          [matter.matter_id, node.memberId, id.userId, cx.keyctx.device.deviceId, cx.nextMemberLamport(cx.db, matter.matter_id)],
        );
      }
      cx.db.run(`UPDATE matters SET node_allowed = 1 WHERE matter_id = ?`, [matter.matter_id]);
    });
    audit(cx.db, id, "matter.node_authorize", "matter", matter.matter_id, node.deviceId, cx.keyctx);
    return {
      matter_id: matter.matter_id,
      node_device_id: node.deviceId,
      epoch,
      note: "已把当前纪元事项密钥包裹给节点设备（节点由此可解本事项新内容；伦理墙事项与 strict 事项不可授权）",
    };
  },
  "matters.node_revoke": (p, id) => {
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    // 成员链（第 12 批）：先补写到期的吊销标记、刷新投影（下面的负责人检查读投影）
    refreshChain(cx.chainDeps(id), matter.matter_id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id);
    const node = cx.db.get<{ device_id: string; member_id: string }>(`SELECT device_id, member_id FROM devices WHERE device_id = ?`, [`node_${cx.config.firmSlug}`]);
    // 成员链（第 12 批）：包裹摘要已在链上、成员设备会互相转发，只删本机那一行收不回——改为移出节点成员并轮换
    if (hasChain(cx.db, matter.matter_id)) {
      const nodeMember = node?.member_id;
      const isMember = !!nodeMember && !!cx.db.get(`SELECT 1 AS x FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, nodeMember]);
      if (isMember) {
        cx.requireRelayController(matter.matter_id, "撤销节点授权");
        cx.requireNoSyncAlert(matter.matter_id, "撤销节点授权");
      }
      const r = cx.db.tx(() => {
        const out = isMember ? rotateChainKey(cx.chainDeps(id), matter.matter_id, { reason: `node.revoke ${node!.device_id}`, memberChange: { user: nodeMember!, role: null } }) : null;
        cx.db.run(`UPDATE matters SET node_allowed = 0 WHERE matter_id = ?`, [matter.matter_id]);
        return out;
      });
      audit(cx.db, id, "matter.node_revoke", "matter", matter.matter_id, undefined, cx.keyctx);
      return {
        matter_id: matter.matter_id,
        ...(r ? { new_epoch: r.epoch } : {}),
        note: r ? "已移出节点并轮换事项密钥（节点解不开新内容；其曾持有的旧纪元密钥无法远程收回，如实告知）；撤销已记入成员链" : "节点不是本事项成员，已关闭节点授权",
      };
    }
    cx.db.tx(() => {
      if (node) {
        const epoch = cx.currentMatterEpoch(cx.db, matter.matter_id);
        cx.db.run(`DELETE FROM matter_keys WHERE matter_id = ? AND epoch = ? AND wrapped_for = ?`, [matter.matter_id, epoch, node.device_id]);
      }
      cx.db.run(`UPDATE matters SET node_allowed = 0 WHERE matter_id = ?`, [matter.matter_id]);
    });
    audit(cx.db, id, "matter.node_revoke", "matter", matter.matter_id, undefined, cx.keyctx);
    return {
      matter_id: matter.matter_id,
      note: "已删除节点当前纪元的密钥包裹（节点不再能解新内容；其曾持有的旧纪元密钥无法远程收回，如实告知）",
    };
  },
});
