/**
 * 团队共享（第 11 批 S11）的文字：错误代码 → 律师看得懂的说法；“立即同步”之后的一句话（复核 S11B-04③：有错误时不说“已是最新”）。
 */
import type { RelayReport } from "../api.ts";

/** 团队同步告警的说明（第六轮复核 S11A-51/52）。 */
export function syncAlertText(a: { kind: string; title: string | null; peer_member?: string | null; peer_name?: string | null }): string {
  const t = a.title ? `「${a.title}」` : "一个团队事项";
  // 显示姓名，本机不认识时退回成员编号（复核 S12B-27）
  a = { ...a, peer_member: a.peer_name ?? a.peer_member ?? null };
  if (a.kind === "epoch_conflict")
    return `事项${t}的加密密钥在这台电脑与负责人${a.peer_member ? `（${a.peer_member}）` : ""}那里不一致（多为成员调整时这台电脑离线）：这台电脑暂停发出该事项的新改动，免得被移出的人读到。请这位负责人在其电脑上重新轮换密钥（例如移出后再加回任一成员），由他发出的新密钥送到后自动恢复；你是该事项的负责人时，也可以在这台电脑上重新轮换`;
  if (a.kind === "owner_unverifiable")
    return `事项${t}的负责人在这台电脑上暂时无法确认（原负责人的电脑已停用，这台电脑还没收到其他在用负责人的确认）：这台电脑暂停发出该事项的新改动、暂不能调整成员。在用的负责人同步一次后自动恢复；若负责人都已离所，请联系 Kimi Work 客服`;
  // 第 12 批：成员链的四种告警
  if (a.kind === "chain_pending")
    return `事项${t}有成员变更还在等确认（例如由已停用电脑做的变更，等在用的负责人确认；或部分变更还没送到）：这台电脑暂停发出该事项的新内容，只同步成员信息。在用的负责人同步一次后自动恢复；负责人都已离所时请联系 Kimi Work 客服`;
  if (a.kind === "rekey_needed")
    return `事项${t}有成员已被移出，但当前密钥仍包含他（多为两位负责人同时调整成员）：这台电脑暂停发出该事项的新内容，等负责人${a.peer_member ? `（${a.peer_member}）` : ""}的电脑同步时自动换新密钥后恢复；超过一天未处理，其他每位负责人的电脑都会尝试接手（经中软同步的团队事项，由律所指定的负责人处理）`;
  if (a.kind === "epoch_superseded")
    return `事项${t}的密钥在两位负责人同时调整成员时有了两把，这台电脑手里的这把没有被采用：暂停发出新内容，收到被采用的那把后自动恢复并补发；长期不恢复，请负责人在其电脑上再换一次密钥（移出后再加回任一成员）`;
  if (a.kind === "root_conflict")
    return `事项${t}在这台电脑上的成员记录与${a.peer_member ? `负责人（${a.peer_member}）` : "另一位负责人"}发来的起点不同（多为升级时两台电脑各自整理了一次）：这台电脑暂停发出该事项的新内容。请与负责人核实后点“重新同步成员名单”：这台电脑放弃现在的起点，改用在册负责人发来的起点（经中软同步的团队事项，以律所指定的负责人为准；经共享文件夹同步的取先收到的那一份）`;
  if (a.kind === "member_conflict")
    return `事项${t}的两位负责人${a.peer_member ? `（其中一位是 ${a.peer_member}）` : ""}同时互相降级或移出，两项都已生效：这台电脑暂停发出该事项的新内容，也暂不据此移出本机记录。请其他负责人核实后重新调整成员（换新密钥）；没有其他负责人时请联系律所管理员或 Kimi Work 客服`;
  if (a.kind === "revoked_change")
    return `事项${t}里，一台已停用的电脑${a.peer_member ? `（${a.peer_member}）` : ""}做过的移出成员或换密钥没有生效（无法确认是在停用前做的）。请负责人核实：若确需移出，请在自己的电脑上重做`;
  return `事项${t}的团队同步有异常（${a.kind}）`;
}

/**
 * 律师层的一句话（Z3 评审 3.5、5.5）：同步告警不讲密钥、起点、控制成员，只说哪个事项暂停、谁处理后恢复；
 * 原来的长说明（syncAlertText）作为“详情”只给管理员看。
 */
export function syncAlertSummary(a: { title: string | null; peer_member?: string | null; peer_name?: string | null }): string {
  const t = a.title ? `「${a.title}」` : "有一个事项";
  const who = a.peer_name ?? a.peer_member ?? null;
  return `${t}暂时不能同步给同事，负责人${who ? ` ${who} ` : ""}处理后会自动恢复。`;
}

/**
 * 同步告警的第二段“谁来处理、怎么处理”（V16 审计第 11 条：三段式——暂停了 → 谁来处理 → 详情折叠）。
 * 律师只需要知道找谁、点什么；原来的长说明（syncAlertText）进“详情”。纯函数。
 */
export function syncAlertAction(a: { kind: string; peer_member?: string | null; peer_name?: string | null }): string {
  const who = a.peer_name ?? a.peer_member ?? null;
  const owner = who ? `负责人 ${who}` : "事项负责人";
  if (a.kind === "root_conflict") return `请与${owner}核实后，由你或负责人点一次“重新同步成员名单”。`;
  if (a.kind === "owner_unverifiable" || a.kind === "chain_pending") return "等在用的负责人同步一次即可；负责人都已离所时，请联系 Kimi Work 客服。";
  if (a.kind === "member_conflict") return "请其他负责人核实后重新调整成员；没有其他负责人时，请联系律所管理员。";
  if (a.kind === "revoked_change") return `请${owner}核实：确需移出的，在自己的电脑上重做一次。`;
  return `需要${owner}在他的电脑上同步一次，之后自动恢复。`;
}

/** “重新同步成员名单”（原“本机重新引导”）只给管理员与该事项的负责人（评审 Z4 §五第 4 项、P1-4）。纯函数。 */
export function canResyncMembers(admin: boolean, isMatterOwner: boolean | undefined): boolean {
  return admin || isMatterOwner === true;
}

/** 律师层一行状态（Z3 评审 5.5）：正常 / 有 n 个事项暂停同步 / 暂停原因一句话。纯函数。 */
/** 没有 AI 使用名额（中继凭据 credential_no_seat / 名额被收回 credential_seat_revoked）。纯函数。 */
export function credentialNoSeat(st: { credential_error?: string | null } | null | undefined): boolean {
  return st?.credential_error === "credential_no_seat" || st?.credential_error === "credential_seat_revoked";
}

/**
 * 律师层一行状态（Z3 评审 5.5）。第 73 批第二轮复评（T8 / 跨页 D）：全库一套状态词——“同事之间同步：<已开通 / 未开通 / 已暂停 / 用不了>[ · 一句说明]”，
 * 与团队策略首行（已开通 / 未开通 / 已过期）同一套，不再写“正常”。纯函数。
 */
/**
 * 第 74 批（线上两机实测 12-01：8446 被拦，中继从没连通，21 段积压，团队页却只写“已开通”）：最近一次收发因网络失败、且晚于上次成功——
 * 与内核 syncStateOf 的 unreachable 同一判定（不含 tls_ / credential_，它们各有说法）。纯函数。
 */
export function relayOffline(st: { push_last_error?: string | null; push_last_error_at?: string | null; push_last_ok_at?: string | null; pull_last_error?: string | null; pull_last_error_at?: string | null; pull_last_ok_at?: string | null }): boolean {
  const failed = (err?: string | null, at?: string | null, ok?: string | null) => !!err && !!at && (!ok || at > ok) && /timeout|connect|unreachable|gate_|http_5\d\d|relay_error/.test(err);
  return failed(st.push_last_error, st.push_last_error_at, st.push_last_ok_at) || failed(st.pull_last_error, st.pull_last_error_at, st.pull_last_ok_at);
}

export function teamShareLine(st: { blocked: string | null; alerts?: unknown[] | null; stuck?: number | null; stuck_matters?: number | null; policy_fallback?: boolean | null; policy_fallback_reason?: string | null; credential_error?: string | null; push_last_error?: string | null; push_last_error_at?: string | null; push_last_ok_at?: string | null; pull_last_error?: string | null; pull_last_error_at?: string | null; pull_last_ok_at?: string | null }): string {
  const n = st.alerts?.length ?? 0;
  if (st.blocked === "exit_mode") return "同事之间同步：已暂停 · 这台电脑的许可失效或已被停用";
  // 第 73 批（验收 P2-1）：没有名额时如实说（原来落到“连不上”）
  if (credentialNoSeat(st)) return "同事之间同步：用不了 · 你还没有分配到 AI 使用名额，请找管理员在“设置 → 团队”里分配";
  // 第 74 批（SR3-P1-1）：客户端版本低于要求（中继凭据 426 client_outdated，团队共享要求 0.13.0 起）
  if (/client_upgrade_required|client_outdated/.test(st.credential_error ?? "")) return "同事之间同步：用不了 · 这台电脑的客户端版本低于要求，请升级到最新版本";
  // 第 73 批（D-309）：规则没允许如实说“未开通”（与事项成员页、选同事处同一说法）
  // 第 74 批（D-319，A7 U-2）：规则回退按原因如实说——过期要管理员续期（原来一律写“联网后自动恢复”，与实情不符）
  if (st.blocked === "not_allowed") return st.policy_fallback ? `同事之间同步：已暂停 · ${FALLBACK_LINE[st.policy_fallback_reason ?? ""] ?? FALLBACK_LINE.none_received}` : "同事之间同步：未开通 · 管理员开通后，团队共享事项才会在同事电脑之间同步";
  // 第 74 批（线上实测）：连不上时如实说（与事项成员页、名单处同一说法“暂时连不上 Kimi Work”）
  if (relayOffline(st)) return "同事之间同步：已开通 · 暂时连不上 Kimi Work，改动先留在这台电脑上，连上后自动同步";
  if (n > 0) return `同事之间同步：已开通 · 有 ${n} 个事项暂停同步，负责人处理后自动恢复`;
  if (st.stuck) return `同事之间同步：已开通 · 有 ${st.stuck_matters ?? 1} 个事项的改动暂时发不出去，会自动重试`;
  return "同事之间同步：已开通";
}

/** 第 74 批（D-319）：本所规则在这台电脑上回退到最严的原因 → “已暂停”后面那半句（内核 relay.status.policy_fallback_reason）。 */
const FALLBACK_LINE: Readonly<Record<string, string>> = {
  expired: "本所规则已过期，请管理员在 设置 → 团队 里续期",
  none_received: "这台电脑还没收到最新的本所规则，联网后自动恢复",
  signers_insufficient: "本所规则的确认人数不够，请管理员在 设置 → 团队 里重新确认",
  unrecognized_newer: "本所规则比这台电脑上的软件新，请更新软件",
};

/** 错误代码 → 律师看得懂的说法（v9.4：不再出现“中继、控制面、控制成员、席位”）。 */
export function relayErrorText(code: string | null | undefined): string | null {
  if (!code) return null;
  if (code === "waiting_for_owner") return "这个事项的负责人还没有同步过：负责人的电脑同步一次后，这里的改动会自动发出";
  if (code === "epoch_not_established")
    return "这个事项的成员在这台电脑上有调整，同步服务上还没有生效：正在等负责同步的同事那边送达。若是在律所关闭“同事之间同步”期间做的移出，被移出的人仍可能收到其他成员的新内容——请那位负责人在其电脑上重做移出，或联系 Kimi Work 客服";
  if (code === "credential_backoff") return "暂时连不上 Kimi Work：稍后自动重试";
  if (code === "relay_push_failed" || code === "relay_blob_failed" || code === "relay_import_failed") return "本机处理改动时出错（可能是文件被占用），稍后自动重试";
  if (code === "segment_too_large" || code === "too_many_readers") return "有一批改动过大或事项成员过多，无法经同步服务发出；请联系 Kimi Work 客服，或先经律所共享文件夹同步";
  if (code === "not_reader") return "这台电脑已不在其中某个事项里，那批改动没有发出";
  // 第 74 批（D-320）：负责人删除了某个团队共享事项（中软上的副本已删）——那个事项不再同步，改动没有发出
  if (code === "matter_deleted_by_owner" || code === "matter_deleted") return "负责人已删除其中一个事项，那个事项不再和同事同步";
  // 第 74 批（D-330）：中软说已删除、但没有负责人签名的删除记录——原因未确认，不当作负责人删除，自动重试
  if (code === "relay_copy_missing") return "中软上有一个事项的副本被异常删除（原因未确认，不是负责人删除的）：这台电脑会自动重试；请告诉负责人或律所管理员联系 Kimi Work 客服核实";
  if (code === "relay_matter_conflict") return "同步服务上这个事项的状态异常，改动暂存在这台电脑；请联系 Kimi Work 客服处理，处理后会自动重发";
  if (code === "staging_full") return "这台电脑上暂存的同事材料过多，已暂停取回，处理完后自动继续";
  if (code === "inbox_full") return "这台电脑上等待处理的同事改动过多，已暂停取回，处理完后自动继续";
  if (code === "export_failed") return "整理本机改动时出错（可能是磁盘已满），稍后自动重试";
  if (code === "device_pending_full") return "这台电脑上传了较多尚未完成的内容，稍后自动继续";
  if (code === "tenant_storage_full") return "本所在 Kimi Work 同步服务上的存储已满，请联系 Kimi Work 客服";
  if (code === "tenant_unavailable") return "Kimi Work 同步服务暂时不可用，会自动重试";
  if (/^tls_|_tls_/.test(code)) return "与 Kimi Work 同步服务的加密连接核对未通过，已停止收发（请联系 IT）";
  if (/timeout|connect|unreachable|gate_|http_5|relay_error/.test(code)) return "暂时连不上 Kimi Work：会自动重试";
  // 第三轮实拍：名额被释放 / 收回（立即同步的结果句）与没有名额同一说法，不说“账号或许可不可用”
  if (/no_seat|seat_revoked/.test(code)) return "你还没有分配到 AI 使用名额，同事之间同步用不了：请找管理员在“设置 → 团队”里分配";
  // 第 74 批（SR3-P1-1）：客户端版本低于要求（团队共享要求 0.13.0 起），云端不签发同步凭据——如实说要升级，不说成“账号或许可不可用”
  if (/client_upgrade_required|client_outdated/.test(code)) return "这台电脑的客户端版本低于要求，同事之间同步用不了：请升级到最新版本";
  if (/credential_|license/.test(code)) return "本所账号或许可暂时不可用，同事之间同步已暂停";
  if (code === "relay_not_allowed") return "同步服务按本所规则拒绝了请求（规则可能刚更改），稍后自动重试";
  if (/digest_mismatch|blob_mismatch|blob_ref_invalid/.test(code)) return "有一份同事的改动核对不通过，已跳过并会重试";
  return "有改动没有同步成功";
}

/** “立即同步”之后的一句话（复核 S11B-04③）。 */
export function syncOutcomeText(r: { push: RelayReport; pull: RelayReport }): string {
  const errs = [...r.push.errors, ...r.pull.errors];
  const done = `发出 ${r.push.uploaded} 条改动，收到并合入 ${r.pull.applied} 条同事的改动`;
  if (errs.length === 0) return r.push.uploaded + r.pull.applied === 0 ? "已是最新" : done;
  return `${r.push.uploaded + r.pull.applied > 0 ? `${done}；` : ""}有部分没有完成：${relayErrorText(errs[0])}`;
}
