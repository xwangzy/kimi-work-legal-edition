/**
 * 诊断、脱敏自检、提醒与期限的收口。
 */
import { DomainError, forbidden, notFound, sha256Hex, validation } from "@zr-legal/domain";
import { MatterTokenizer } from "@zr-legal/tokenizer";
import { SUPPORT_MAX_UPLOAD_BYTES } from "@zr-legal/egress-gate";
import { adjudicate, compareAnnotations, normalizeDocs, openEvalBytes, openEvalFile, parseDecisions, reportFileText, runRecallEval, workFileText } from "../../services/recall-eval.ts";
import { calcDeadline } from "../../tools/tools/deadline.ts";
import { nowIso } from "../../db.ts";
import { parseReminderInput } from "../../services/reminders.ts";
import { probeEnvironment } from "../../services/env-probe.ts";
import { randomBytes } from "node:crypto";
import { slog } from "@zr-legal/safe-log";
import { supportErrorText } from "../../services/support-errors.ts";
import { writeExportFile } from "../../services/export-file.ts";
import { type Handler, audit } from "../model.ts";
import type { ApiContext } from "./context.ts";

export const diagnosticsHandlers = (cx: ApiContext): Record<string, Handler> => ({
  // 脱敏诊断包（v9.2 §3.6；Y5 P1-2）：只含白名单结构化事实，导出前对照本机全部当事人与令牌原文自证，设备签名；记审计
  "diagnostics.export": async (_p, id) => {
    const r = await cx.buildDiag(id);
    audit(cx.db, id, "diagnostics.export", "device", cx.keyctx.device.deviceId, r.content_sha256, cx.keyctx);
    if (_p?.save_path) {
      const saved = writeExportFile(String(_p.save_path), Buffer.from(r.data_base64, "base64"), cx.config.workspaceDir);
      return { filename: saved.name, saved: true, content_sha256: r.content_sha256, summary: r.summary };
    }
    return r;
  },
  // 诊断包上传给中软支持（第 9 批 S13；Y2 §3.13“预览将上传的内容 → 确认后上传”）：
  // 预览由内核生成同一份脱敏诊断包、留在内存 10 分钟；律师确认时交回预览的摘要，内核上传的正是那一份（不重新生成）
  "diagnostics.upload_preview": async (_p, id) => {
    const r = await cx.buildDiag(id);
    const t = Date.now();
    // 按文件字节的摘要登记（上传时闸门与支持服务都按这一摘要核对；content_sha256 是包内签名覆盖的内容摘要）
    const bytes = Buffer.from(r.data_base64, "base64");
    const fileSha = sha256Hex(bytes);
    for (const [k, v] of cx.pendingUploads) if (t - v.at > cx.UPLOAD_PREVIEW_TTL_MS || v.userId === id.userId) cx.pendingUploads.delete(k);
    cx.pendingUploads.set(fileSha, { at: t, userId: id.userId, data_base64: r.data_base64 });
    const text = bytes.toString("utf8");
    let pretty = text;
    try {
      pretty = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // 原样显示
    }
    return {
      allowed: cx.deps.governance?.supportUploadAllowed() ?? false,
      configured: !!cx.gate?.supportConfigured && !!cx.deps.controlPlane,
      // 超过上限的包预览时即说明，不去申请工单（复核 S9B-11）
      too_large: bytes.byteLength > SUPPORT_MAX_UPLOAD_BYTES,
      file_sha256: fileSha,
      content_sha256: r.content_sha256,
      summary: r.summary,
      preview: pretty,
    };
  },
  "diagnostics.upload": async (p, id) => {
    const sha = String(p?.file_sha256 ?? "");
    const pending = cx.pendingUploads.get(sha);
    if (!pending || pending.userId !== id.userId || Date.now() - pending.at > cx.UPLOAD_PREVIEW_TTL_MS) throw validation("预览已过期，请重新点“上传给中软支持”生成一份");
    if (!(cx.deps.governance?.supportUploadAllowed() ?? false)) throw forbidden("律所没有开启“上传诊断包给中软支持”：可导出文件后按所内要求发送");
    if (!cx.gate?.supportConfigured || !cx.deps.controlPlane) throw new DomainError("provider_unavailable", "这台电脑没有配置中软支持服务：可导出文件后按所内要求发送", 503);
    const body = Buffer.from(pending.data_base64, "base64");
    if (body.byteLength > SUPPORT_MAX_UPLOAD_BYTES) throw validation("诊断包超过 2 MB，无法上传：请导出文件后按所内要求发送");
    // 先从待上传表取出（复核 S9B-05：并发的第二次提交拿不到同一份预览；失败时放回，可重试）
    cx.pendingUploads.delete(sha);
    // 发送前写本机上传记录（复核 S9B-02）：结果在完成后更新；发送途中内核退出的，下次启动记“结果不明”
    const uploadId = `sup_${randomBytes(8).toString("hex")}`;
    const at = nowIso();
    cx.db.run(`INSERT INTO support_uploads (upload_id, tenant_id, user_id, file_sha256, bytes, status, created_at, updated_at) VALUES (?,?,?,?,?,'pending',?,?)`, [uploadId, id.tenantId, id.userId, sha, body.byteLength, at, at]);
    audit(cx.db, id, "diagnostics.upload_attempt", "support_upload", uploadId, sha, cx.keyctx);
    let ticket: string | null = null;
    const finish = (status: "sent" | "failed" | "unknown", code: string | null) => {
      cx.db.run(`UPDATE support_uploads SET status = ?, error_code = ?, ticket = ?, updated_at = ? WHERE upload_id = ?`, [status, code, ticket, nowIso(), uploadId]);
      audit(cx.db, id, `diagnostics.upload_${status}`, "support_upload", uploadId, sha256Hex(JSON.stringify({ sha, ticket, code })), cx.keyctx);
    };
    const fail = (status: "failed" | "unknown", code: string): never => {
      finish(status, code);
      // 确定没有送达的，预览放回（可直接重试）；结果不明的不放回，免得重复上传
      if (status === "failed") cx.pendingUploads.set(sha, pending);
      throw new DomainError(status === "unknown" ? "provider_unavailable" : "provider_unavailable", supportErrorText(code, status), 502);
    };
    // 结果不明：闸门或支持服务在送出之后才失败（超时、连接中断、闸门退出）
    const UNCERTAIN = new Set(["support_timeout", "gate_exited", "support_unreachable"]);
    let credential: string;
    try {
      credential = await cx.deps.controlPlane.supportToken();
    } catch (e) {
      return fail("failed", `credential:${String((e as Error)?.message ?? "error").slice(0, 40)}`);
    }
    const tk = await cx.gate.support({ step: "ticket", credential });
    if (!tk.ok) return fail("failed", tk.reason);
    const tj = cx.safeJsonText(tk.body);
    if (tk.status !== 200 || typeof tj.ticket !== "string" || typeof tj.upload_token !== "string") return fail("failed", String(tj.error ?? `http_${tk.status}`).slice(0, 60));
    ticket = String(tj.ticket).slice(0, 20);
    const up = await cx.gate.support({ step: "upload", credential, ticket, upload_token: String(tj.upload_token), content_sha256: sha, body_b64: pending.data_base64 });
    if (!up.ok) return fail(UNCERTAIN.has(up.reason) ? "unknown" : "failed", up.reason);
    const uj = cx.safeJsonText(up.body);
    if (up.status !== 200 || uj.ok !== true) return fail(up.status >= 500 ? "unknown" : "failed", String(uj.error ?? `http_${up.status}`).slice(0, 60));
    finish("sent", null);
    return { ticket, expires_at: typeof uj.expires_at === "string" ? uj.expires_at : null, retention_days: 7 };
  },
  // ─── 期限提醒（第 10 批 S9；services/reminders.ts） ───
  "reminders.list": (p, id) => {
    const rs = cx.requireReminders();
    const mine = cx.db.all<Record<string, unknown>>(
      `SELECT r.reminder_id, r.matter_id, r.kind, r.due_date, r.remind_at, r.days_before, r.remind_time, r.note, r.audience, r.version, r.status,
              r.cloud_state, r.cloud_error, r.cloud_targets, r.deadline_id, r.created_at, r.updated_at, m.title AS matter_title, m.collab_scope, m.lifecycle AS matter_lifecycle,
              (SELECT mm.matter_role FROM matter_members mm WHERE mm.matter_id = r.matter_id AND mm.user_id = r.created_by AND mm.removed_at IS NULL) AS my_role,
              EXISTS (SELECT 1 FROM reminder_inbox i WHERE i.reminder_id = r.reminder_id AND i.version = r.version) AS fired
         FROM reminders r JOIN matters m ON m.matter_id = r.matter_id
        WHERE r.tenant_id = ? AND r.created_by = ? AND r.status = 'active' AND m.lifecycle <> 'purged'
          ${p?.matter_id ? "AND r.matter_id = ?" : ""}
        ORDER BY r.due_date, r.remind_at LIMIT 500`,
      p?.matter_id ? [id.tenantId, id.userId, String(p.matter_id)] : [id.tenantId, id.userId],
    );
    // 收到的提醒：本人仍是成员的事项显示事项名与备注；本机没有该事项时只显示期限类型、日期与发出人（D-85；复核 S10A-06）
    const inbox = cx.db.all<Record<string, unknown>>(
      `SELECT i.reminder_id, i.version, i.matter_id, i.kind, i.due_date, i.remind_at, i.note, i.source, i.received_at, i.read_at, i.from_member,
              u.display_name AS from_name,
              (SELECT m.title FROM matters m JOIN open_matter_members mm ON mm.matter_id = m.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
                WHERE m.matter_id = i.matter_id AND m.lifecycle <> 'purged') AS matter_title
         FROM reminder_inbox i LEFT JOIN users u ON u.user_id = i.from_member
        WHERE i.tenant_id = ? ${p?.matter_id ? "AND i.matter_id = ?" : ""}
        ORDER BY i.received_at DESC LIMIT 100`,
      p?.matter_id ? [id.userId, id.tenantId, String(p.matter_id)] : [id.userId, id.tenantId],
    );
    const unread = cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reminder_inbox WHERE tenant_id = ? AND read_at IS NULL`, [id.tenantId])?.n ?? 0;
    return {
      cloud: { configured: rs.cloudConfigured, last: rs.lastCloud },
      reminders: mine.map((r) => ({ ...r, fired: r.fired === 1, mine: true })),
      inbox: inbox.map((r) => ({ ...r, note: r.matter_title === null ? "" : r.note, from_me: r.from_member === id.userId })),
      unread,
      // 云端送来、因核对不通过而没有显示的条数（复核 S10A-04：如实提示，不再只记在运行记录里）
      rejected: rs.rejectSummary(),
    };
  },
  /** 侧栏未读数（复核 S10B-16：不为一个数字拉整张列表）。 */
  "reminders.unread": (_p, id) => {
    cx.requireReminders();
    return { unread: cx.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reminder_inbox WHERE tenant_id = ? AND read_at IS NULL`, [id.tenantId])?.n ?? 0 };
  },
  // 期限推算（v9.4 第 20 批）：设提醒时按法定期间推算届满日，与 Agent 的 calc.deadline 同一计算（纯函数，不读写账本）
  "deadlines.compute": (p) => calcDeadline({ start: p?.start, period: p?.period, rule: p?.rule ?? "civil" } as any),
  "reminders.create": (p, id) => {
    const rs = cx.requireReminders();
    const input = parseReminderInput(p, Date.now());
    cx.reminderMatterGate(input.matter_id, input.audience, id);
    const r = rs.create(input);
    void rs.tick().catch(() => {});
    return cx.reminderOut(r);
  },
  "reminders.update": (p, id) => {
    const rs = cx.requireReminders();
    const rid = String(p?.reminder_id ?? "");
    const cur = rs.get(rid);
    if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
    const input = parseReminderInput({ ...p, matter_id: cur.matter_id }, Date.now());
    cx.reminderMatterGate(cur.matter_id, input.audience, id, "update");
    const r = rs.update(rid, input);
    void rs.tick().catch(() => {});
    return cx.reminderOut(r);
  },
  "reminders.cancel": (p, id) => {
    const rs = cx.requireReminders();
    const rid = String(p?.reminder_id ?? "");
    const cur = rs.get(rid);
    if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
    const r = rs.cancel(rid);
    void rs.tick().catch(() => {});
    return cx.reminderOut(r);
  },
  /** 云端判定请求不合格的提醒（不应出现）由律师点“重试”。 */
  "reminders.retry": (p, id) => {
    const rs = cx.requireReminders();
    const rid = String(p?.reminder_id ?? "");
    const cur = rs.get(rid);
    if (!cur || cur.created_by !== id.userId) throw notFound("提醒");
    const r = rs.retry(rid);
    void rs.tick().catch(() => {});
    return cx.reminderOut(r);
  },
  /** 标为已读：给 items（编号 + 版本）或 all:true。 */
  "reminders.mark_read": (p, id) => {
    cx.requireReminders();
    const at = nowIso();
    if (p?.all === true) return { updated: cx.db.run(`UPDATE reminder_inbox SET read_at = ? WHERE tenant_id = ? AND read_at IS NULL`, [at, id.tenantId]).changes };
    if (!Array.isArray(p?.items)) throw validation("items 须为数组");
    const items = (p.items as unknown[]).slice(0, 200);
    let n = 0;
    for (const it of items) {
      const x = it as { reminder_id?: unknown; version?: unknown };
      if (typeof x?.reminder_id !== "string" || typeof x.version !== "number") continue;
      n += cx.db.run(`UPDATE reminder_inbox SET read_at = ? WHERE tenant_id = ? AND reminder_id = ? AND version = ? AND read_at IS NULL`, [at, id.tenantId, x.reminder_id, x.version]).changes;
    }
    return { updated: n };
  },
  /**
   * 立即巡检一次（界面“立即同步”与测试；平时每分钟自动）。至多等 wait_ms（缺省 10 秒）：网络不通时界面不长时间停住，
   * 巡检在后台继续（复核 S10B-09）。
   */
  "reminders.sync": async (p) => {
    const rs = cx.requireReminders();
    const waitMs = Math.max(0, Math.min(Number(p?.wait_ms ?? 10_000) || 10_000, 60_000));
    let timer: NodeJS.Timeout | undefined;
    const r = await Promise.race([rs.tick(), new Promise<null>((res) => (timer = setTimeout(() => res(null), waitMs)))]);
    clearTimeout(timer);
    return r
      ? { local: r.local, cloud: r.cloud, finished: true, cloud_status: { configured: rs.cloudConfigured, last: rs.lastCloud } }
      : { local: 0, cloud: 0, finished: false, cloud_status: { configured: rs.cloudConfigured, last: rs.lastCloud } };
  },
  /** 本机的诊断包上传记录（最近 20 次；复核 S9B-02）。 */
  "diagnostics.uploads": (_p, id) => ({
    uploads: cx.db.all(`SELECT upload_id, ticket, bytes, status, error_code, created_at, updated_at FROM support_uploads WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 20`, [id.tenantId, id.userId]),
  }),
  // “数据去向说明”页的示例请求（UIUX 增量评审 §3.5）：用随包令牌化器对一段虚构的示例句子现场替换（随机密钥、不写令牌表），
  // 让律师看到发给 AI 的内容真实长什么样；示例句子与人物均为虚构（证件号地区码 99 不存在、手机号为示例号段；复核 S6A-13）
  "privacy.example_request": () => {
    const key = randomBytes(32);
    const original = "承租方：周晓梅，身份证号 990105198806152349，手机 13800000000；出租方：北京某某置业有限公司。请指出租赁合同中违约责任条款的风险。";
    const tz = new MatterTokenizer({ matterKey: key, parties: [{ name: "周晓梅", kind: "person" }, { name: "北京某某置业有限公司", kind: "org" }] });
    const r = tz.tokenize(original);
    key.fill(0);
    return { original, sent: r.text, replaced: r.replaced, fictional: true };
  },
  // 进所评测（S8 来源 B；services/recall-eval.ts）：打开、一致性、裁决、评测、保存都在本机；导出报告由内核重新计算、只含计数
  "eval.open": async (p, id) => {
    cx.requireFirmAdmin(id);
    const deps = { parse: (b: Buffer, f: string, m: string) => cx.parseAny(b, f, m) };
    // 桌面客户端经主进程句柄给路径；web 开发形态由界面传字节
    const r = p?.path ? await openEvalFile(String(p.path), deps) : p?.data_base64 ? await openEvalBytes(Buffer.from(String(p.data_base64), "base64"), String(p?.filename ?? ""), deps) : await openEvalFile("", deps);
    audit(cx.db, id, "eval.open", "device", cx.keyctx.device.deviceId, undefined, cx.keyctx);
    return r;
  },
  // 召回评测只对律所管理员与合伙人开放（复核 S6A-09：与设置页“管理”一致，授权以内核为准）
  "eval.agreement": (p, id) => {
    cx.requireFirmAdmin(id);
    return compareAnnotations(normalizeDocs(p?.a, "甲的标注"), normalizeDocs(p?.b, "乙的标注"));
  },
  "eval.adjudicate": (p, id) => {
    cx.requireFirmAdmin(id);
    const [a] = normalizeDocs([p?.a], "甲的标注");
    const [b] = normalizeDocs([p?.b], "乙的标注");
    return adjudicate(a!, b!, parseDecisions(p?.decisions));
  },
  "eval.recall": (p, id) => {
    cx.requireFirmAdmin(id);
    const r = runRecallEval(normalizeDocs(p?.docs), { fullPseudonym: p?.full_pseudonym === true, caseNumbers: p?.case_numbers === true });
    audit(cx.db, id, "eval.recall", "device", cx.keyctx.device.deviceId, undefined, cx.keyctx);
    return r;
  },
  "eval.save_work": (p, id) => {
    cx.requireFirmAdmin(id);
    const text = workFileText(normalizeDocs(p?.docs, "标注"));
    audit(cx.db, id, "eval.save_work", "device", cx.keyctx.device.deviceId, undefined, cx.keyctx);
    if (!p?.save_path) return { text };
    const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), cx.config.workspaceDir);
    return { saved: true, filename: saved.name };
  },
  "eval.save_report": (p, id) => {
    cx.requireFirmAdmin(id);
    const text = reportFileText(runRecallEval(normalizeDocs(p?.docs), { fullPseudonym: p?.full_pseudonym === true, caseNumbers: p?.case_numbers === true }));
    audit(cx.db, id, "eval.save_report", "device", cx.keyctx.device.deviceId, undefined, cx.keyctx);
    if (!p?.save_path) return { text };
    const saved = writeExportFile(String(p.save_path), Buffer.from(text, "utf8"), cx.config.workspaceDir);
    return { saved: true, filename: saved.name };
  },
  // Windows 环境自检（v9.2 §3.7；Y5 P1-6）：只读、结果缓存 1 小时（刷新时重新检查）；只含枚举与杀软产品名
  "device.env_probe": async (p) => {
    if (!cx.envProbeCache || p?.refresh === true || Date.now() - cx.envProbeCache.at > 3600_000) cx.envProbeCache = { at: Date.now(), result: await probeEnvironment() };
    return cx.envProbeCache.result;
  },
  // 日志级别（Y5 §5.2）：设备页可临时开启 debug，24 小时后自动回到 info；字段规则不变（debug 也只记登记的事件）
  "diagnostics.set_log_level": (p) => {
    const level = (p as { level?: unknown } | undefined)?.level;
    if (level !== "debug" && level !== "info") throw new DomainError("validation", "日志级别只能是 debug 或 info", 422);
    slog.setLevel(level);
    return { level: slog.currentLevel() };
  },
});
