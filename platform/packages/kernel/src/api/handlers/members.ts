/**
 * 同事与同步：名册、交接、团队、中继状态。
 */
import { CollabScope, DomainError, forbidden, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { type RosterMember } from "../../services/team-roster.ts";
import { chainSummary } from "../../member-log.ts";
import { clearLearned } from "../../services/learned.ts";
import { clearWritingPrefs, getWritingPrefs, hasPrefs } from "../../services/writing-prefs.ts";
import { syncAlertsView } from "../../services/share-relay.ts";
import { syncExport, syncImport, syncStatus } from "../../sync-engine.ts";
import { type Handler, type OffboardingMatterRow, audit, requireMatterAccess } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const membersHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // ─── 第 73 批（V47，契约 02 §2.1、§2.3）：同事名单与事项成员视图（律师可调） ───
  "team.roster": async (_p, id) => {
    const r = await cx.loadRoster(id, 60_000);
    return {
      available: r.available,
      ...(r.available ? {} : { reason: r.reason }),
      fetched_at: r.fetched_at,
      members: r.members.map((m) => ({ user_id: m.user_id, member_slug: m.member_slug, name: m.name, role: m.role, status: m.status, seat: m.seat, can_receive: m.status === "active" && cx.canReceiveOf(m.user_id, id), is_me: m.user_id === id.userId })),
    };
  },
  // 第 73 批（实拍补）：管理员开通同事之间同步后，成员电脑原要等下一次控制面同步（缺省 10 分钟）才知道——界面打开团队页、事项成员页、
  // 侧栏团队共享提示可见时调这里：同步状态还是“没开通 / 不知道”且距上次控制面同步超过 60 秒才立即同步一次（已有同步在跑就等它）；
  // 已开通、没配中继的不同步；节流对没开通的律所同样有效（界面再频繁地调也至多每 60 秒一次）
  "team.refresh_share_state": async (p, id) => {
    const mid = typeof p?.matter_id === "string" && p.matter_id ? (requireMatterAccess(cx.db, p.matter_id, id).matter_id as string) : null;
    // 第 74 批（10a F-6）：policy = true（打开团队页）——不论同步状态，按同一节流（单飞、至多每 60 秒一次）同步一次控制面：
    // 另一位管理员刚发布的续期 / 关闭 / 开通，发起人与其他电脑打开团队页即看到（原来已开通时不同步，要等下一次例行同步，最长约 10 分钟）
    const anyState = p?.policy === true;
    const team = mid ? cx.db.get<{ collab_scope: string }>(`SELECT collab_scope FROM matters WHERE matter_id = ?`, [mid])?.collab_scope === CollabScope.team : false;
    const stateNow = () => cx.syncStateOf(mid ?? "", team);
    const cp = cx.deps.controlPlane;
    // 第 73 批（P2-2）：给了团队共享事项、本机不是负责人时顺带核对是否已被移出（每个事项至多每 60 秒一次）
    if (mid && team && cx.deps.shareRelay) await cx.deps.shareRelay.probeRemoved(mid).catch(() => false);
    const before = stateNow();
    // 第 73 批（P2-1）：没有席位也可能刚分配——同样按节流同步一次（取到席位令牌后放下中继凭据的退避）
    // 第 74 批（D-319）：规则已过期（expired）同样按节流同步一次——管理员刚续期，成员打开团队页即恢复
    if (!cp || cx.deps.governance?.exitMode() || !(anyState || before === "not_allowed" || before === "unknown" || before === "no_seat" || before === "expired")) return { refreshed: false, sync: before };
    const inflight = cp.syncInFlight();
    if (inflight) {
      await inflight.catch(() => null);
    } else {
      // 复测 P3-C：只按“上次由这里发起的同步”节流（例行同步不计）——打开团队页即立即刷新，再频繁地打开也至多每 60 秒一次
      if (Date.now() - cx.shareRefreshAt < cx.SHARE_REFRESH_MIN_MS) return { refreshed: false, sync: before };
      cx.shareRefreshAt = Date.now();
      await cp.sync().catch(() => null);
    }
    if (before === "no_seat" && cx.deps.governance?.seatToken()) cx.deps.shareRelay?.clearCredentialBackoff();
    const after = stateNow();
    // 规则刚放开：立刻收发一次（收件循环在不能收发时 30 秒才再看一次）
    if (after !== before && cx.deps.shareRelay && !cx.deps.shareRelay.blocked()) void cx.deps.shareRelay.sync().catch(() => undefined);
    return { refreshed: true, sync: after };
  },
  // ─── 共享文件夹同步（§7.1/§7.2：段式导出/摄取/状态；个人事项与无权限事项不出本机） ───
  "sync.export": (p, id) => {
    cx.assertNotExitMode("同步");
    cx.assertFolderSyncAllowed(id);
    const shareDir = String(p?.share_dir ?? "");
    if (!shareDir) throw validation("需要 share_dir（律所自有共享目录，§7.2）");
    const r = syncExport(cx.syncDepsOf(id), { shareDir, ...(p?.matter_id ? { matterId: String(p.matter_id) } : {}) });
    audit(cx.db, id, "sync.export", "tenant", id.tenantId, `${r.segments.length} 段 / ${r.rowsExported} 行`, cx.keyctx);
    return {
      ...r,
      note: "已封口写段（临时名→原子改名）；只同步团队事项，个人事项已跳过；共享目录只是介质，本机 SQLite 即权威",
    };
  },
  "sync.import": (p, id) => {
    cx.assertNotExitMode("同步");
    cx.assertFolderSyncAllowed(id);
    const shareDir = String(p?.share_dir ?? "");
    if (!shareDir) throw validation("需要 share_dir");
    const r = syncImport(cx.syncDepsOf(id), { shareDir });
    audit(cx.db, id, "sync.import", "tenant", id.tenantId, `${r.segmentsApplied} 段应用 / ${r.rowsApplied} 行 / 冲突 ${r.conflicts.length}`, cx.keyctx);
    return {
      ...r,
      note: "只认已封口段；忽略半成品与冲突副本命名（见 warnings）；无权限事项已跳过；被吊销设备写入的段一律拒收（含吊销前尚未导入的部分）",
    };
  },
  "sync.status": (p, id) => {
    const st = syncStatus({ db: cx.db, blobs: cx.blobs, keyctx: cx.keyctx, tenantId: id.tenantId }, { ...(p?.share_dir ? { shareDir: String(p.share_dir) } : {}) }) as { matters: { matter_id: string; collab_scope: string }[] };
    // 每个团队事项的成员链概况（复核 S12B-13：是否锚定、待定条数、链上纪元）
    for (const m of st.matters) if (m.collab_scope === "team") (m as Record<string, unknown>).member_log = chainSummary(cx.chainDeps(id), m.matter_id);
    return { ...st, alerts: syncAlertsView(cx.db, cx.keyctx.device.deviceId) };
  },
  // ─── 成员离所（v9.3 第 14 批续 B-10；评审 Z4 §五第 5 项、P1-8；D-94）───
  // 离所的人在自己电脑上做“离所交接”：只在这台电脑上的事项导出归档交给律所；团队事项把负责人与中继控制交给同事。
  // 管理员在成员页“移出律所”：停用对方全部电脑、释放席位。每台电脑只知道自己参与的事项，所以交接只能由离所的人本人做。
  "members.offboarding": async (_p, id) => {
    // 第 74 批（U-6）：同事名单（两分钟内取过的直接用；取不到用缓存；旧律所体系没有名单）——已离开团队的同事不算可接手人、不算“另有负责人”
    const roster = await cx.rosterForView(id);
    const rows = cx.db.all<OffboardingMatterRow>(
      `SELECT m.matter_id, m.title, m.collab_scope, m.created_at, m.lifecycle FROM matters m
         JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged'
          AND m.matter_id NOT IN (SELECT matter_id FROM sample_matters WHERE removed_at IS NULL)
        ORDER BY m.created_at`,
      [id.userId, id.tenantId],
    );
    const matters = rows.map((m) => cx.offboardingItem(m, id, roster));
    // 按人存在这台电脑上的个人设置（复核 Q4 建议 3）：交接清单最后一步，本人清除
    const personal = { writing_prefs: hasPrefs(getWritingPrefs(cx.db, id.tenantId, id.userId)), qa_conversations: cx.deps.qa?.count(id.tenantId, id.userId) ?? 0 };
    return { matters, pending: matters.filter((x) => x.status !== "ok").length, personal };
  },
  // 第 74 批（D-316）：上报本人的交接计数（内核启动后、每 6 小时、负责人 / 同步管理变化后自动调；force 跳过“没变 / 限频”）。
  // 应答只给是否发出、原因与这两个计数（与上报内容相同）
  "members.handover_report": async (p, id) => {
    const reason = typeof p?.reason === "string" && /^[a-z_]{1,20}$/.test(p.reason) ? p.reason : "manual";
    return cx.reportHandover(id, reason, p?.force === true);
  },
  // 被停用的电脑启动时的提示（D-144，10-23 拍板：只提示、不自动清除）：这台电脑已被律所停用，且本人在这台电脑上还有写作偏好或问答记录
  "members.personal_status": (_p, id) => {
    const revoked = cx.deps.governance?.exitMode()?.code === "device_revoked";
    const writingPrefs = hasPrefs(getWritingPrefs(cx.db, id.tenantId, id.userId));
    const qaConversations = cx.deps.qa?.count(id.tenantId, id.userId) ?? 0;
    return { device_revoked: revoked, writing_prefs: writingPrefs, qa_conversations: qaConversations, prompt_clear: revoked && (writingPrefs || qaConversations > 0) };
  },
  // 离所时清除本人在这台电脑上按人存的数据：写作偏好与问答记录（驻留面第 27 类“留存到律师删除”）。
  // 电脑已停用（退出模式）时也能清：这是删除个人数据，不是新的处理；事项里的材料、成果与已发起任务的输入快照按律所留存规则走，不在这里删
  "members.offboard_clear_personal": (_p, id) => {
    const writingPrefs = clearWritingPrefs(cx.db, id.tenantId, id.userId);
    const learnedCount = clearLearned(cx.db, id.tenantId, id.userId);
    const qaConversations = cx.deps.qa?.clearAll(id.tenantId, id.userId) ?? 0;
    audit(cx.db, id, "member.offboard_clear_personal", "user", id.userId, sha256Hex(JSON.stringify({ writing_prefs: writingPrefs, learned: learnedCount, qa_conversations: qaConversations })), cx.keyctx);
    const done = [writingPrefs > 0 ? "写作偏好" : "", learnedCount > 0 ? "学到的写法、要点与方法" : "", qaConversations > 0 ? `${qaConversations} 个问答` : ""].filter(Boolean);
    return { cleared: { writing_prefs: writingPrefs, qa_conversations: qaConversations }, note: done.length > 0 ? `已清除你在这台电脑上的${done.join("和")}` : "这台电脑上没有你的写作偏好和问答记录" };
  },
  // 团队事项交给一位同事：对方还不是负责人就先设为负责人（成员事件），本人是中继上的控制成员就再移交控制（先设负责人、后移交，中继拒绝时如实返回）
  "members.offboard_handoff": async (p, id) => {
    cx.assertNotExitMode("离所交接");
    const matter = requireMatterAccess(cx.db, String(p?.matter_id ?? ""), id);
    cx.requireMatterOwner(cx.db, matter.matter_id, id, "只有事项负责人能把事项交给同事");
    if (matter.collab_scope !== "team") throw validation("这个事项只在你的电脑上：请导出归档，交给律所或接手的同事");
    const to = String(p?.to_user ?? "");
    if (!to || to === id.userId) throw validation("请选择接手的同事");
    const row = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [matter.matter_id, to]);
    if (!row) throw validation("对方不是这个事项的成员：只能交给事项里的同事");
    // 合并 D1a（D-313）后：已离开团队的同事 canReceiveOf 为假——先按真实原因说“他已不在团队里”（U-6），再判电脑能否接收
    const gone = cx.departedNow(id).get(to);
    if (gone) throw new DomainError("member_not_in_team", `${cx.displayNameOf(to, "这位同事")}已不在团队里：不能交给他，请选另一位同事`, 409, { user_id: to, reason: gone.reason });
    if (!cx.canReceiveOf(to, id)) throw validation("对方的电脑都已停用（或还不能接收团队共享事项），不能接手", { reason: "to_cannot_receive" });
    if (matter.lifecycle !== "active") throw validation("这个事项已结案：请先在事项页“⋯”里重新打开再交给同事，或导出归档交给律所");
    // 第 74 批（D-314）：改为调用负责人转让——设对方为负责人 → 交出同步管理 → 本人降为一起办（离所交接可传 my_role_after: viewer）
    // U-6：失败按真实原因说（名单拒 → “他已不在团队里”；同步异常、连不上各说各的），不再一律包成“同步暂时有异常”
    let r: Record<string, any>;
    try {
      r = (await cx.api["matters.owner_transfer"]!({ matter_id: matter.matter_id, to_user: to, my_role_after: p?.my_role_after === "viewer" ? "viewer" : "editor" }, id)) as Record<string, any>;
    } catch (e) {
      const de = e as DomainError;
      if (de?.code === "member_not_in_team") throw new DomainError("member_not_in_team", `${cx.displayNameOf(to, "这位同事")}已不在团队里：不能交给他，请选另一位同事`, 409, { user_id: to, reason: de.detail?.reason ?? "not_in_roster" });
      throw e;
    }
    const relay: "done" | "not_needed" | "pending" = r.control === "done" ? "done" : r.control === "waiting_sync" ? "pending" : "not_needed";
    audit(cx.db, id, "member.offboard_handoff", "matter", matter.matter_id, to, cx.keyctx);
    return {
      matter_id: matter.matter_id,
      to_user: to,
      owner_set: r.owner_set === true,
      relay,
      state: r.state,
      my_role: r.my_role,
      item: cx.offboardingItem(matter, id, await cx.rosterForView(id)),
      note: String(r.lawyer_note ?? ""),
    };
  },
  // 成员列表（管理员与合伙人）：按控制面签名的设备目录（本机设备表）汇总，姓名取本机记录（本机发出的邀请、事项成员）；所内节点不列
  "members.roster": (_p, id) => {
    cx.requireFirmAdmin(id);
    const devs = cx.db.all<{ device_id: string; member_id: string; role: string; status: string; revoked_at: string | null; created_at: string }>(
      `SELECT device_id, member_id, role, status, revoked_at, created_at FROM devices WHERE tenant_id = ? AND role <> 'node' ORDER BY created_at`,
      [id.tenantId],
    );
    const removals = new Map(
      cx.db.all<{ member_id: string; removed_at: string; seat_released_at: string | null; seat_error: string | null }>(
        `SELECT member_id, removed_at, seat_released_at, seat_error FROM member_removals WHERE tenant_id = ?`,
        [id.tenantId],
      ).map((r) => [r.member_id, r]),
    );
    const byMember = new Map<string, typeof devs>();
    for (const d of devs) byMember.set(d.member_id, [...(byMember.get(d.member_id) ?? []), d]);
    const members = [...byMember].map(([memberId, list]) => {
      const active = list.filter((d) => d.status === "active");
      const latest = (active.length > 0 ? active : list).at(-1)!;
      const rm = removals.get(memberId);
      return {
        member_id: memberId,
        name: cx.displayNameOf(memberId, null),
        role: latest.role,
        is_me: memberId === id.userId,
        // 复核 R15A-02 / R15B-12：只有走过“移出律所”才算已移出；电脑都停用了但没移出的，席位还占着、仍可移出
        status: rm ? "removed" : active.length > 0 ? "active" : "devices_stopped",
        joined_at: list[0]!.created_at,
        devices: list.map((d) => ({ device_id: d.device_id, status: d.status, created_at: d.created_at, revoked_at: d.revoked_at, this_device: d.device_id === cx.keyctx.device.deviceId })),
        removal: rm ? { removed_at: rm.removed_at, seat_released: !!rm.seat_released_at, seat_error: rm.seat_error } : null,
      };
    });
    return { members, can_remove: cx.canRemoveMembers(id) };
  },
  // 移出前要提醒的事（本机知道的部分）：他还负责、且没有别的在用负责人或他是中继控制成员的团队事项；他还有几台在用电脑
  "members.removal_preview": (p, id) => {
    cx.requireFirmAdmin(id);
    const uid = String(p?.member_id ?? "");
    const devices = cx.db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND status = 'active' AND role <> 'node'`, [id.tenantId, uid]);
    const matters = cx.db
      .all<{ matter_id: string; title: string }>(
        `SELECT m.matter_id, m.title FROM matters m JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
          WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle <> 'purged' AND m.collab_scope = 'team'`,
        [uid, id.tenantId],
      )
      .filter((m) => {
        const otherOwner = cx.db
          .all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND matter_role = 'owner' AND removed_at IS NULL AND user_id <> ?`, [m.matter_id, uid])
          .some((o) => cx.hasActiveDevice(id.tenantId, o.user_id));
        return !otherOwner || cx.deps.shareRelay?.controllerOf(m.matter_id) === uid;
      })
      .map((m) => ({ matter_id: m.matter_id, title: m.title, relay_controller: cx.deps.shareRelay?.controllerOf(m.matter_id) === uid }));
    return { member_id: uid, name: cx.displayNameOf(uid, null), is_me: uid === id.userId, active_devices: devices.length, matters };
  },
  // 移出律所（管理员设备）：逐台停用（与“停用这台电脑”同一路径：本机吊销 + 控制面），再释放席位；席位当时释放不了就记下，可再点一次
  "members.remove": async (p, id) => {
    cx.requireAdminDevice(id);
    cx.assertNotExitMode("移出成员");
    // 复核 R15A-03：移出与批准新成员同在持有律所根的那台电脑（开通律所的电脑）上做——开通人自己不能被移出，律所不会失去批准新成员的能力
    if (!cx.holdsFirmRoot()) throw forbidden("移出成员要在开通律所的那台电脑上操作（和批准新成员是同一台）");
    const uid = String(p?.member_id ?? "");
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(uid)) throw validation("成员编号不合法");
    // 不能移出自己（律所至少有 1 位管理员也由此保证：操作者本人就是管理员）
    if (uid === id.userId) throw validation("不能移出自己");
    const devs = cx.db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, uid]);
    if (devs.length === 0) throw notFound("成员");
    const cp: string[] = [];
    for (const d of cx.db.all<{ device_id: string }>(`SELECT device_id FROM devices WHERE tenant_id = ? AND member_id = ? AND status = 'active' AND role <> 'node'`, [id.tenantId, uid])) {
      const r = (await cx.api["devices.revoke"]!({ device_id: d.device_id, reason: "成员离所" }, id)) as { control_plane?: string };
      cp.push(r.control_plane ?? "not_configured");
    }
    let seatError: string | null = null;
    if (cx.deps.controlPlane) {
      const r = await cx.deps.controlPlane.request("POST", `/v1/seats/${uid}/revoke`, {}).catch(() => ({ ok: false as const, error: "cp_unreachable" }));
      // 对方从没拿到过席位：没有要释放的
      if (!r.ok && r.error !== "seat_unknown") seatError = r.error;
    } else seatError = "not_configured";
    const now = new Date().toISOString();
    const prior = cx.db.get<{ seat_released_at: string | null }>(`SELECT seat_released_at FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, uid]);
    // 这次停用了在用的电脑（例如离所后又回来、再次离所），按新的一次移出记；否则只是重试释放席位（复核 R15A-11）
    const fresh = !prior || cp.length > 0;
    const seatReleasedAt = seatError ? (fresh ? null : prior?.seat_released_at ?? null) : now;
    cx.db.run(
      `INSERT INTO member_removals (tenant_id, member_id, removed_at, removed_by, devices_revoked, seat_released_at, seat_error) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(tenant_id, member_id) DO UPDATE SET removed_at = CASE WHEN ? THEN excluded.removed_at ELSE member_removals.removed_at END,
         removed_by = CASE WHEN ? THEN excluded.removed_by ELSE member_removals.removed_by END,
         devices_revoked = member_removals.devices_revoked + excluded.devices_revoked, seat_released_at = ?, seat_error = excluded.seat_error`,
      [id.tenantId, uid, now, id.userId, cp.length, seatReleasedAt, seatError, fresh ? 1 : 0, fresh ? 1 : 0, seatReleasedAt],
    );
    // 他在这台电脑上按人存的数据一并清除（复核 Q4 建议 3）：写作偏好与问答记录。只有共用电脑时才会有——
    // 他自己电脑上的要由他本人在离所交接的最后一步清除（复核 Q5-11）
    const prefsCleared = clearWritingPrefs(cx.db, id.tenantId, uid) + clearLearned(cx.db, id.tenantId, uid);
    const qaCleared = cx.deps.qa?.clearAll(id.tenantId, uid) ?? 0;
    audit(cx.db, id, "member.remove", "member", uid, sha256Hex(JSON.stringify({ devices: cp.length, control_plane: cp, seat_released: !seatError, retry: !fresh, writing_prefs_cleared: prefsCleared, qa_cleared: qaCleared })), cx.keyctx);
    const failed = cp.filter((s) => s === "failed").length;
    const waiting = cp.filter((s) => s === "pending" || s === "submitted").length;
    return {
      member_id: uid,
      devices_revoked: cp.length,
      control_plane: cp,
      seat_released: !seatError,
      note: [
        cp.length > 0 ? `已停用 ${cp.length} 台电脑` : "他的电脑此前都已停用",
        waiting > 0 ? `其中 ${waiting} 台中软还没有确认，联网后自动生效` : "",
        failed > 0 ? `其中 ${failed} 台中软拒绝了停用，须在管理员电脑上再停用一次` : "",
        seatError ? "席位还没有释放（暂时连不上中软），之后每次同步会自动再试" : "已释放 1 个席位",
      ]
        .filter(Boolean)
        .join("；"),
    };
  },
  // 团队事项里电脑已全部停用、但还在事项里的成员（复核 R15A-05）：负责人电脑上提醒移出（移出会换新密钥，他拿不到此后的新内容）
  "members.departed_in_matters": async (_p, id) => {
    // 第 74 批（修复 FX5，真实端到端验收 A·P2-3）：与事项成员页（matters.members.list）同一来源——同事名单两分钟内取过的直接用、否则现取，
    // 取不到用缓存。原来只读磁盘上的名单缓存：没打开过团队页的负责人电脑上缓存是旧的，事项成员页已标“已离开团队”的负责人（11-28 丙的 M3 里的丁）不进提醒
    let roster: Map<string, RosterMember> | null = null;
    try {
      const r = await cx.loadRoster(id, 120_000);
      roster = r.members.length > 0 ? new Map(r.members.map((m) => [m.user_id, m])) : null;
    } catch {
      const c = cx.cachedRoster(id);
      roster = c ? new Map(c.members.map((m) => [m.user_id, m])) : null;
    }
    const rows = cx.db.all<{ matter_id: string; title: string; user_id: string }>(
      `SELECT m.matter_id, m.title, mm2.user_id FROM matters m
         JOIN matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL AND mm.matter_role = 'owner'
         JOIN matter_members mm2 ON mm2.matter_id = m.matter_id AND mm2.removed_at IS NULL AND mm2.user_id <> ?
        WHERE m.tenant_id = ? AND m.status = 'active' AND m.lifecycle = 'active' AND m.collab_scope = 'team'`,
      [id.userId, id.userId, id.tenantId],
    );
    // 第 74 批（D-313）：团队体系里已离开团队的人（签名的离开名单或同事名单）同样列出，带原因（removed / left / disabled）；
    // 旧律所体系的“电脑都已停用”照旧（reason = devices_stopped）
    const gone = cx.departedNow(id);
    const out = rows
      .map((r) => {
        const devs = cx.db.all<{ status: string }>(`SELECT status FROM devices WHERE tenant_id = ? AND member_id = ? AND role <> 'node'`, [id.tenantId, r.user_id]);
        const stopped = devs.length > 0 && devs.every((d) => d.status !== "active");
        const rm = roster?.get(r.user_id) ?? null;
        // 名单（未签名）只用来提醒，不放宽任何事：离开原因按签名名单优先，其次名单上的状态
        const g = gone.get(r.user_id) ?? (rm && rm.status !== "active" ? { reason: (["removed", "left", "disabled"].includes(rm.status) ? rm.status : "disabled") as "removed" | "left" | "disabled" } : null);
        if (!g && !stopped) return null;
        const role = cx.db.get<{ matter_role: string }>(`SELECT matter_role FROM matter_members WHERE matter_id = ? AND user_id = ? AND removed_at IS NULL`, [r.matter_id, r.user_id])?.matter_role ?? null;
        return {
          ...r,
          name: (g ? (rm?.name ?? cx.realNameOf(r.user_id, id.tenantId)) : null) ?? cx.displayNameOf(r.user_id, null),
          removed_from_firm: !!cx.db.get(`SELECT 1 AS x FROM member_removals WHERE tenant_id = ? AND member_id = ?`, [id.tenantId, r.user_id]),
          reason: g ? g.reason : ("devices_stopped" as const),
          confirmed: cx.departedConfirmed(id, r.user_id),
          matter_role: role,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return { items: out };
  },
  // ─── 团队事项经中软共享中继同步（第 11 批 S11；services/share-relay.ts） ───
  "relay.status": () => {
    if (!cx.deps.shareRelay) return { blocked: "not_configured", configured: false, allowed: false, alerts: syncAlertsView(cx.db, cx.keyctx.device.deviceId) };
    // 第 74 批（D-319）：到期提醒随同步状态一并给出（团队页“协作与离开”那一行据此提示成员“请提醒管理员续期”，不另取一次内核状态）
    return { ...cx.deps.shareRelay.status(), share_relay_expiring: cx.shareRelayReminderView() };
  },
  // 立即收发一次（界面“立即同步”与测试）：不能收发时如实返回原因
  "relay.sync": async (_p, id) => {
    if (!cx.deps.shareRelay) throw new DomainError("provider_unavailable", "共享中继未启用", 503);
    cx.assertNotExitMode("同步");
    const r = await cx.deps.shareRelay.sync();
    if (r.push.uploaded > 0 || r.pull.applied > 0) {
      audit(cx.db, id, "relay.sync", "tenant", id.tenantId, sha256Hex(JSON.stringify({ uploaded: r.push.uploaded, applied: r.pull.applied })), cx.keyctx);
    }
    return { ...r, status: cx.deps.shareRelay.status() };
  },
});
