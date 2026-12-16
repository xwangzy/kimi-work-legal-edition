/**
 * 通用办公任务（第 78 批，D-379）：内核一侧的任务登记、附件本机核对、后台取结果与本机留存。
 *
 * 流程：律师在“通用办公”页选类型（PPT / 文档 / 表格 / 深度研究 / 设计）、写要求、可附本机文件 →
 *   附件逐个“暂存”（office.stage）：本机抽取文字，核对本人全部事项的当事人词典与个人标识（证件号、电话、账号、邮箱、出生日期、车牌、案号），
 *   命中即不许附；图片没有文字层，核对不了，一律不许附（V55 G0②） →
 *   确认卡同意后 office.start：要求同样核对一遍，经出站闸门 /o/<任务>/office（op=start）发往云端办公代理 →
 *   云端托管智能体执行（PPT 一般 10～20 分钟）→ 本服务每 15 秒经闸门取一次（op=poll）→ 一轮做好即逐个校验产出文件
 *   （路径白名单、扩展名与文件头一致、摘要与云端声明一致），存进本机加密存储，再通知云端删除这一轮的暂存（op=ack）。
 *   修改轮（office.message）在同一托管会话里继续；律师关闭（office.close）或空闲 2 小时后云端删除会话与上传文件。
 *
 * 办公任务不挂事项、不做令牌化（产出文件要原样可用）：所以涉及当事人与具体个人、具体案件的内容一律不许进通用办公，请在事项里处理。
 */
import { request } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { DomainError } from "@zr-legal/domain";
import { findIdentifiers } from "@zr-legal/tokenizer";
import { cleanOfficeReply, describeOfficeRequest, OFFICE_ATTACH_EXT, OFFICE_IMAGE_REFUSED, OFFICE_JOB_RE, OFFICE_LIMITS, OFFICE_MODE_LABEL, OFFICE_MODES, officeAttachmentNameOk, officeIsImage, officeOutputKindOf, type OfficeMode, type OfficeRequestV1 } from "@zr-legal/research-contract/office";
import { errFields, slog } from "@zr-legal/safe-log";
import type { KernelDb } from "../db.ts";
import { parseDocument } from "./parser.ts";
import { listEntries, readEntry, readEntryText } from "./zip.ts";

export type OfficeJobStatus = "queued" | "running" | "ready" | "failed" | "closed";

export interface OfficeTask {
  tid: string;
  uid: string;
  /** 本机办公任务编号（闸门路径与令牌 rid）。 */
  jobId: string;
}

export interface OfficeGatePort {
  call(task: OfficeTask, body: { op: "start" | "message" | "poll" | "ack" | "close"; request?: OfficeRequestV1; job_id?: string; turn?: number }): Promise<{ status: number; json: any }>;
}

/** 本人事项当事人命中（与无事项问答同一口径；只回事项名称与编号，不回当事人名称）。 */
export type PartyCheck = (text: string, tenantId: string, userId: string) => { matter_id: string; title: string }[];

/** 产出文件登记（本体在 office_files，账本加密）。 */
export interface OfficeFileRef {
  path: string;
  kind: "main" | "preview";
  size: number;
  sha256: string;
}

export interface OfficeTurnView {
  turn: number;
  status: "running" | "done" | "failed" | "cancelled" | "queued";
  prompt: string;
  attachments: { name: string; size: number; sha256: string }[];
  reply: string | null;
  problems: string[];
  files: OfficeFileRef[];
  usage: { input: number; cached: number; output: number; reasoning: number } | null;
  error: { code: string; message: string } | null;
  created_at: string;
  finished_at: string | null;
}

export interface OfficeJobView {
  job_id: string;
  mode: OfficeMode;
  mode_label: string;
  title: string;
  status: OfficeJobStatus;
  turn: number;
  error: { code: string; message: string } | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  /** 在本机排队（前面有任务在做或云端正忙）时：排在前面的还有几个；没在排队为 null。 */
  queue_ahead: number | null;
  turns?: OfficeTurnView[];
}

export interface StagedAttachment {
  stage_id: string;
  name: string;
  size: number;
  sha256: string;
  /** 本机抽到了文字并核对过（图片不许附，所以只有这一种）。 */
  checked: "text";
  /** 文件里嵌着的图片张数、没认出文字的页数：这些地方本机核对不了，在确认卡上如实写。 */
  unchecked: { images: number; pages: number };
}

interface JobRow {
  job_id: string;
  remote_job_id: string | null;
  tenant_id: string;
  user_id: string;
  mode: OfficeMode;
  title: string;
  status: OfficeJobStatus;
  turn: number;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}
interface TurnRow {
  job_id: string;
  turn: number;
  prompt: string;
  attachments: string;
  status: OfficeTurnView["status"];
  reply: string | null;
  problems: string | null;
  usage: string | null;
  files: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  finished_at: string | null;
  acked_at: string | null;
}

const ID_LABEL: Readonly<Record<string, string>> = { id_number: "证件号", phone: "电话号码", account: "银行账号", email: "邮箱", birth_date: "出生日期", plate: "车牌", case_no: "案号" };

/** 要求与附件文字里的个人或案件标识（与闸门 officeIdentifierHits 同一口径）。纯函数。 */
export function officeIdentifiers(text: string): string[] {
  const out = new Set<string>();
  // 案号须显式开启识别（tokenizer 缺省不认案号）
  for (const h of findIdentifiers(text, [], { caseNumbers: true })) if (ID_LABEL[h.category]) out.add(ID_LABEL[h.category]!);
  return [...out];
}

/** 产出文件的文件头与扩展名一致（不一致的不收：托管侧的产出是不可信输入）。纯函数。 */
export function officeMagicOk(path: string, buf: Buffer): boolean {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  const head = buf.subarray(0, 8);
  if (ext === "pptx" || ext === "docx" || ext === "xlsx") return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  if (ext === "pdf") return head.subarray(0, 5).toString("latin1") === "%PDF-";
  if (ext === "png") return head.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === "jpg" || ext === "jpeg") return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  if (ext === "md" || ext === "csv" || ext === "html") return !buf.subarray(0, 4096).includes(0);
  return false;
}

/** PPT 文字（每页的文本框），用于附件本机核对。 */
export function pptxText(buf: Buffer): string {
  const out: string[] = [];
  for (const e of listEntries(buf)) {
    if (!/^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(e.name)) continue;
    const xml = readEntryText(buf, e.name) ?? "";
    out.push(
      [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)]
        .map((m) => m[1]!)
        .join(" ")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&"),
    );
  }
  return out.join("\n");
}

/**
 * Word、Excel、PPT 文件里正文以外的文字：页眉页脚、批注、脚注尾注、文本框、工作表名、单元格批注、图表、文件属性。
 * 附件是原件发出去的，正文抽取不取的地方也得核对（V55 工作包 T：这些地方写着当事人名字的，原先一份也拦不住）。
 * 同一段里拆成几块的文字连起来，其余标记处断行。
 */
export function ooxmlSideText(buf: Buffer): string {
  const out: string[] = [];
  for (const e of listEntries(buf)) {
    if (!/\.(?:xml|rels)$/i.test(e.name) || /(?:^|\/)(?:styles|theme\d*|fontTable|settings|webSettings|numbering|\[Content_Types\])\.xml$|\/theme\//i.test(e.name)) continue;
    const xml = readEntryText(buf, e.name) ?? "";
    // 工作表名、图形的替代文字、超链接地址写在属性里
    for (const m of xml.matchAll(/<(?:sheet|[a-z]+:docPr|[a-z]+:cNvPr|Relationship)\b[^>]*>/g)) for (const a of m[0].matchAll(/\s(?:name|descr|title|Target)="([^"]*)"/g)) out.push(a[1]!);
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(e.name)) {
      for (const m of xml.matchAll(/<(?:odd|even|first)(?:Header|Footer)>([^<]*)</g)) out.push(m[1]!); // 单元格另按表格取，这里只补打印的页眉页脚
      continue;
    }
    out.push(xml.replace(/<\/(?:[a-z0-9]+:)?(?:p|si|comment|title|creator|subject|keywords|description)>/gi, "\n").replace(/<(?:[a-z0-9]+:)?(?:br|tab|cr)\b[^>]*>/g, " ").replace(/<\/(?:[a-z0-9]+:)?(?:t|r|rPr|pPr|text|instrText|delText)>|<(?:[a-z0-9]+:)?(?:t|r|rPr|text|instrText|delText)(?:\s[^>]*)?>/g, "").replace(/<[^>]*>/g, "\n"));
  }
  return out.join("\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/\n{2,}/g, "\n");
}

const OFFICE_IMG = /\.(?:png|jpe?g|gif|bmp|tiff?|emf|wmf|webp|svg)$/i;
/** 不带当事人信息、可以跳过的非文字部件：打印机设置、嵌入字体。 */
const OFFICE_HARMLESS = /(?:^|\/)(?:printerSettings\/[^/]+\.bin|fonts\/[^/]+\.(?:odttf|fntdata|ttf))$/i;
/**
 * 一份 Word、Excel、PPT 里能核对的全部文字，连同嵌在里面的 Office 文件。图片与缩略图数出来由人看；
 * 别的嵌入对象（旧式 OLE、网页片段、音视频）本机读不了，整份不收——不能一边读不到一边写“本机已核对”。
 */
export function officeFileText(name: string, bytes: Buffer, depth = 0): { text: string; images: number } {
  const ext = name.toLowerCase().split(".").pop()!;
  const out = [ext === "pptx" ? pptxText(bytes) : parseDocument(name, "", bytes).text, ooxmlSideText(bytes)];
  let images = 0;
  for (const e of listEntries(bytes)) {
    if (e.name.endsWith("/") || /\.(?:xml|rels|vml)$/i.test(e.name) || OFFICE_HARMLESS.test(e.name)) {
      if (/\.vml$/i.test(e.name)) out.push((readEntryText(bytes, e.name) ?? "").replace(/<[^>]*>/g, "\n"));
      continue;
    }
    if (OFFICE_IMG.test(e.name)) {
      images++;
      continue;
    }
    if (/\.(?:docx|xlsx|pptx)$/i.test(e.name) && depth < 3) {
      const r = officeFileText(e.name, readEntry(e), depth + 1);
      out.push(r.text);
      images += r.images;
      continue;
    }
    throw new DomainError("office_attachment", `“${name}”里嵌着别的对象（${e.name.split("/").pop()!.slice(0, 40)}），里面写了什么这台电脑核对不了，没有附上。请在原文件里删掉它，或换成图片、表格后再附`, 422, { reason: "embedded" });
  }
  return { text: out.join("\n"), images };
}

const TITLE_MAX = 40;
export function officeTitleOf(prompt: string): string {
  const t = prompt.replace(/\s+/g, " ").trim();
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX)}…` : t;
}

/** 本机套接字上的闸门调用（POST /o/<任务>/office；响应 ≤ 72 MiB）。 */
export function officeSocketPort(o: { socket: () => Promise<string>; token: (task: OfficeTask) => string }): OfficeGatePort {
  return {
    async call(task, body) {
      const socketPath = await o.socket();
      const payload = Buffer.from(JSON.stringify(body));
      const sending = body.op === "start" || body.op === "message";
      return new Promise((resolve, reject) => {
        const req = request(
          {
            socketPath,
            path: `/o/${encodeURIComponent(task.jobId)}/office`,
            method: "POST",
            headers: { "content-type": "application/json", "content-length": payload.byteLength, authorization: `Bearer ${o.token(task)}`, host: "gate.kwl" },
            timeout: sending ? 200_000 : 130_000,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on("data", (c: Buffer) => {
              size += c.byteLength;
              if (size > 72 * 1024 * 1024) {
                req.destroy(new Error("office_response_too_large"));
                return;
              }
              chunks.push(c);
            });
            res.on("end", () => {
              let json: any = {};
              try {
                json = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              } catch {
                json = {};
              }
              resolve({ status: res.statusCode ?? 0, json });
            });
            res.on("error", reject);
          },
        );
        req.on("timeout", () => req.destroy(new Error("gate_timeout")));
        req.on("error", reject);
        req.end(payload);
      });
    },
  };
}

/** 个人首次使用告知的版本：告知的内容变了就加一版，重新确认一次。 */
export const OFFICE_NOTICE_VERSION = "2026-12";

/** 能不能用（V55 G0②）：团队与律所缺省关，由管理员按人开通（治理文件）；个人首次使用先确认告知。 */
export type OfficeAccess = { state: "open" } | { state: "needs_notice" } | { state: "closed"; reason: "not_opened" | "not_listed" | "unknown" };

export interface OfficeJobsDeps {
  /** 文件去向（发出的附件、取回的成品）记给律所后台；个人空间不传。 */
  trace?: (t: { job: string; turn: number; mode: OfficeMode; dir: "out" | "in"; files: { name: string; sha256: string; size: number }[] }, tenantId: string) => void;
  access?: (tenantId: string, userId: string) => OfficeAccess;
  /** PDF 抽文字（与材料导入同一条解析流水线，含本机文字识别）。 */
  readPdf?: (buf: Buffer, filename: string) => Promise<{ text: string; unreadablePages: number; pageCount: number | null }>;
  db: KernelDb;
  gate: OfficeGatePort;
  parties: PartyCheck;
  now?: () => number;
  pollMs?: number;
  onChange?: (jobId: string, status: OfficeJobStatus) => void;
}

const STAGE_TTL_MS = 30 * 60_000;

/** 每位律师同时在做的办公任务上限（再多的排队，不拒绝）。 */
const OFFICE_PER_USER = 2;

export class OfficeJobs {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  /** 暂存的附件（内存，30 分钟；不落盘：发出后只留名称、大小、摘要）。 */
  private readonly staged = new Map<string, StagedAttachment & { tid: string; uid: string; bytes: Buffer; at: number }>();
  private readonly d: OfficeJobsDeps;
  /**
   * 排队（第 78 批，取代“请稍后再试”的冷启动拒绝）：本人已有 2 个在做，或云端回“正忙 / 本所同时在做的已满”（429）时，
   * 这一轮留在本机排队（内存，带要求与附件），每次轮询按先后再试；律师看到“排队中”，可以随时关闭取消。客户端重启后排队中的按“没有发出”收尾。
   */
  private readonly pending = new Map<string, { task: OfficeTask; op: "start" | "message"; req: OfficeRequestV1; n: number; remote?: string | undefined; since: number }>();
  constructor(d: OfficeJobsDeps) {
    this.d = d;
  }
  /** 排在这一轮前面的还有几轮（本机队列里，按先后）。 */
  queuedAhead(jobId: string): number | null {
    const me = this.pending.get(jobId);
    if (!me) return null;
    return [...this.pending.values()].filter((x) => x.since < me.since).length;
  }
  private enqueue(task: OfficeTask, op: "start" | "message", req: OfficeRequestV1, n: number, remote?: string): void {
    // 重试时保留原先后（drainQueue 发出前记下 retrySince）
    if (!this.pending.has(task.jobId)) this.pending.set(task.jobId, { task, op, req, n, remote, since: this.retrySince.get(task.jobId) ?? this.now() });
    this.notify(task.jobId, "queued");
    this.startPolling(false);
  }
  private readonly retrySince = new Map<string, number>();
  private busyCount(tid: string, uid: string): number {
    return this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM office_jobs WHERE tenant_id = ? AND user_id = ? AND status = 'running'`, [tid, uid])!.n;
  }
  /** 依次发出排队中的轮次（本人在做的少于 2 个才发；云端仍忙就继续排）。 */
  private async drainQueue(): Promise<void> {
    for (const [jobId, q] of [...this.pending.entries()].sort((a, b) => a[1].since - b[1].since)) {
      const row = this.d.db.get<{ status: string }>(`SELECT status FROM office_jobs WHERE job_id = ?`, [jobId]);
      if (!row || row.status !== "queued") {
        this.pending.delete(jobId);
        continue;
      }
      if (this.busyCount(q.task.tid, q.task.uid) >= OFFICE_PER_USER) continue;
      this.pending.delete(jobId);
      this.retrySince.set(jobId, q.since);
      await this.send(q.task, q.op, q.req, q.n, q.remote).catch(() => undefined);
      this.retrySince.delete(jobId);
    }
  }
  /** 客户端重启：上一次排队中的（内存里已没有要求与附件）按“没有发出、不计费”收尾。 */
  recoverQueued(): void {
    const rows = this.d.db.all<{ job_id: string; turn: number; remote_job_id: string | null }>(`SELECT job_id, turn, remote_job_id FROM office_jobs WHERE status = 'queued'`, []);
    for (const r of rows) if (!this.pending.has(r.job_id)) this.failTurn(r.job_id, r.turn, "office_queue_lost", "排队时客户端重启了，这一轮没有发出、不计费：请重新提交", false);
  }
  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private iso(): string {
    return new Date(this.now()).toISOString();
  }

  /** immediate=false：只挂上定时器（排队时不立刻重试，等下一拍）。 */
  startPolling(immediate = true): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.d.pollMs ?? 15_000);
    this.timer.unref();
    if (immediate) void this.tick();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 要求（或附件文字）的本机核对：命中本人事项的当事人或个人、案件标识即拒绝。 */
  private screen(text: string, tid: string, uid: string, what: string): void {
    const hits = this.d.parties(text, tid, uid);
    if (hits.length) {
      throw new DomainError("office_blocked", `${what}涉及你的事项中的当事人（${hits.map((h) => `“${h.title}”`).slice(0, 3).join("、")}${hits.length > 3 ? " 等" : ""}）：通用办公会把内容原样发给 Kimi，不替换姓名和编号，请到事项里处理。没有发出。`, 403, { matters: hits.slice(0, 10) });
    }
    const ids = officeIdentifiers(text);
    if (ids.length) throw new DomainError("office_blocked", `${what}里有${ids.join("、")}：通用办公会把内容原样发给 Kimi，不替换姓名和编号，涉及具体个人或案件的内容请在事项里处理。删去后再发。`, 403, { kinds: ids });
  }

  access(tid: string, uid: string): OfficeAccess {
    return this.d.access?.(tid, uid) ?? { state: "open" };
  }
  private requireOpen(tid: string, uid: string): void {
    const a = this.access(tid, uid);
    if (a.state === "closed") throw new DomainError("office_closed", a.reason === "unknown" ? "还没有取到本所的设置，不能确定你能不能用通用办公：连上网络后再试" : a.reason === "not_listed" ? "本所开通了通用办公，还没有给你开：请管理员把你加进可用名单" : "本所还没有开通通用办公：请管理员在网页控制台里开通", 403, { reason: a.reason });
    if (a.state === "needs_notice") throw new DomainError("office_notice", "第一次使用通用办公，请先看过告知并确认", 409);
  }

  /** 附件暂存：读文件、核对类型大小、抽文字做本机核对。 */
  async stage(input: { path: string; filename?: string }, tid: string, uid: string): Promise<StagedAttachment> {
    this.requireOpen(tid, uid);
    for (const [k, v] of this.staged) if (this.now() - v.at > STAGE_TTL_MS) this.staged.delete(k);
    const name: string = String(input.filename ?? input.path.split(/[\\/]/).pop() ?? "");
    if (officeIsImage(name)) throw new DomainError("office_attachment", `${OFFICE_IMAGE_REFUSED}。“${name.slice(0, 40)}”没有附上`, 422, { reason: "image" });
    if (!officeAttachmentNameOk(name)) throw new DomainError("office_attachment", `“${String(name).slice(0, 40)}”的类型不支持：只能附 ${OFFICE_ATTACH_EXT.join("、")}`, 422, { reason: "type" });
    const st = statSync(input.path);
    if (!st.isFile() || st.size <= 0) throw new DomainError("office_attachment", "所选文件是空的或不是普通文件", 422, { reason: "empty" });
    if (st.size > OFFICE_LIMITS.attachmentMaxBytes) throw new DomainError("office_attachment", `“${name}”超过 ${OFFICE_LIMITS.attachmentMaxBytes / 1024 / 1024} MB`, 422, { reason: "too_large" });
    const bytes = readFileSync(input.path);
    const ext = name.toLowerCase().split(".").pop()!;
    let text = "";
    const unchecked = { images: 0, pages: 0 };
    try {
      if (ext === "pdf") {
        if (!this.d.readPdf) throw new DomainError("office_attachment", "这台电脑现在读不了 PDF，没有附上", 422, { reason: "unreadable" });
        const r = await this.d.readPdf(bytes, name);
        text = r.text;
        unchecked.pages = r.unreadablePages;
        // 一页也认不出：等于整份没核对，按图片对待
        if (!text.trim()) throw new DomainError("office_attachment", `“${name}”里一个字也没认出来，里面有没有当事人信息核对不了，没有附上`, 422, { reason: "no_text" });
      } else {
        if (ext === "docx" || ext === "pptx" || ext === "xlsx") ({ text, images: unchecked.images } = officeFileText(name, bytes));
        else text = parseDocument(name, "", bytes).text;
      }
    } catch (e) {
      if (e instanceof DomainError) throw e;
      throw new DomainError("office_attachment", `“${name}”打不开（文件可能已损坏或加密），没有附上`, 422, { reason: "unreadable" });
    }
    // 文件名随附件一起发出，也要核对
    this.screen(name.replace(/\.[^.]+$/, ""), tid, uid, `附件“${name}”的文件名`);
    this.screen(text, tid, uid, `附件“${name}”`);
    const sha = createHash("sha256").update(bytes).digest("hex");
    const id = `ofs_${randomBytes(12).toString("hex")}`;
    const s: StagedAttachment = { stage_id: id, name, size: bytes.byteLength, sha256: sha, checked: "text", unchecked };
    this.staged.set(id, { ...s, tid, uid, bytes, at: this.now() });
    return s;
  }

  private takeStaged(ids: unknown, tid: string, uid: string): OfficeRequestV1["attachments"] {
    const list = Array.isArray(ids) ? ids : [];
    if (list.length > OFFICE_LIMITS.maxAttachments) throw new DomainError("office_attachment", `一次至多附 ${OFFICE_LIMITS.maxAttachments} 个文件`, 422, { reason: "too_many" });
    return list.map((id) => {
      const s = this.staged.get(String(id));
      if (!s || s.tid !== tid || s.uid !== uid) throw new DomainError("office_attachment", "附件已过期（超过 30 分钟），请重新添加", 422, { reason: "expired" });
      return { name: s.name, size: s.size, sha256: s.sha256, b64: s.bytes.toString("base64") };
    });
  }

  private request(mode: unknown, prompt: unknown, stageIds: unknown, tid: string, uid: string): OfficeRequestV1 {
    this.requireOpen(tid, uid);
    if (typeof mode !== "string" || !(OFFICE_MODES as readonly string[]).includes(mode)) throw new DomainError("validation", "办公类型只能是 PPT、文档、表格、深度研究、设计", 400);
    const p = typeof prompt === "string" ? prompt.replace(/\r\n?/g, "\n").trim() : "";
    if (p.length < 4) throw new DomainError("validation", "要求太短：请写清要做什么", 400);
    if (p.length > OFFICE_LIMITS.promptMaxChars) throw new DomainError("validation", `要求至多 ${OFFICE_LIMITS.promptMaxChars} 字`, 400);
    this.screen(p, tid, uid, "要求");
    return { v: 1, mode: mode as OfficeMode, prompt: p, attachments: this.takeStaged(stageIds, tid, uid) };
  }

  /** 发起（律师在确认卡上同意后）。 */
  async start(input: { mode: unknown; prompt: unknown; stage_ids?: unknown }, tid: string, uid: string): Promise<OfficeJobView> {
    const req = this.request(input.mode, input.prompt, input.stage_ids, tid, uid);
    const jobId = `ofc_${randomBytes(16).toString("hex")}`;
    const at = this.iso();
    this.d.db.tx(() => {
      this.d.db.run(`INSERT INTO office_jobs (job_id, tenant_id, user_id, mode, title, status, turn, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'queued', 1, ?, ?)`, [jobId, tid, uid, req.mode, officeTitleOf(req.prompt), at, at]);
      this.insertTurn(jobId, 1, req, at);
    });
    // 本人已有 2 个在做：排队，前面的做完自动发出（第 78 批，原为直接拒绝）
    if (this.busyCount(tid, uid) >= OFFICE_PER_USER || this.pending.size > 0) this.enqueue({ tid, uid, jobId }, "start", req, 1);
    else await this.send({ tid, uid, jobId }, "start", req, 1);
    return this.get(jobId, tid, uid)!;
  }

  /** 修改轮（同一托管会话）。 */
  async message(jobId: string, input: { prompt: unknown; stage_ids?: unknown }, tid: string, uid: string): Promise<OfficeJobView> {
    const row = this.row(jobId, tid, uid);
    if (!row) throw new DomainError("not_found", "没有这个办公任务", 404);
    if (row.status === "closed") throw new DomainError("office_job_closed", "这个任务已经关闭（空闲超过 2 小时或已关闭）：请新建一个任务", 409);
    if (row.status === "running" || row.status === "queued") throw new DomainError("office_turn_running", "上一轮还在做：等它完成再提修改", 409);
    if (!row.remote_job_id) throw new DomainError("office_job_closed", "这个任务没有在云端开始：请新建一个任务", 409);
    const req = this.request(row.mode, input.prompt, input.stage_ids, tid, uid);
    const n = row.turn + 1;
    const at = this.iso();
    this.d.db.tx(() => {
      this.d.db.run(`UPDATE office_jobs SET status = 'queued', turn = ?, error_code = NULL, error_message = NULL, updated_at = ? WHERE job_id = ?`, [n, at, jobId]);
      this.insertTurn(jobId, n, req, at);
    });
    if (this.busyCount(tid, uid) >= OFFICE_PER_USER || this.pending.size > 0) this.enqueue({ tid, uid, jobId }, "message", req, n, row.remote_job_id);
    else await this.send({ tid, uid, jobId }, "message", req, n, row.remote_job_id);
    return this.get(jobId, tid, uid)!;
  }

  private insertTurn(jobId: string, n: number, req: OfficeRequestV1, at: string): void {
    this.d.db.run(`INSERT INTO office_turns (job_id, turn, prompt, attachments, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)`, [
      jobId,
      n,
      req.prompt,
      JSON.stringify(req.attachments.map(({ name, size, sha256 }) => ({ name, size, sha256 }))),
      at,
    ]);
  }

  private async send(task: OfficeTask, op: "start" | "message", req: OfficeRequestV1, n: number, remote?: string): Promise<void> {
    let r: { status: number; json: any };
    try {
      r = await this.d.gate.call(task, { op, request: req, ...(remote ? { job_id: remote } : {}) });
    } catch (e) {
      slog.event("KERNEL_OFFICE_SEND_FAILED", errFields(e));
      this.failTurn(task.jobId, n, "office_gate_unreachable", "出站闸门不可用：没有发出", op === "start");
      throw new DomainError("office_unavailable", "出站闸门不可用：没有发出", 503);
    }
    // 云端正忙、本所同时在做的已满：排队等前面的做完（不是失败，不报“请稍后再试”）
    if (r.status === 429 && /^office_(?:busy|tenant_busy)$/.test(String(r.json?.error?.code ?? ""))) {
      this.enqueue(task, op, req, n, remote);
      return;
    }
    if (r.status !== 202 || !OFFICE_JOB_RE.test(String(r.json?.job_id ?? ""))) {
      const noRoute = r.status === 404 && (r.json?.error?.code === "not_found" || r.json?.error?.code === "route_not_found" || !r.json?.error);
      const code = noRoute ? "office_not_available" : String(r.json?.error?.code ?? `office_http_${r.status}`).slice(0, 60);
      const msg = noRoute ? "本所的云端服务还不支持通用办公（需要云端 1.13.0 或以上并配置办公代理），这次没有发出，不计费" : String(r.json?.error?.message ?? "通用办公没有开始").slice(0, 300);
      this.failTurn(task.jobId, n, code, msg, op === "start");
      throw new DomainError("office_unavailable", msg, r.status >= 400 && r.status < 600 ? r.status : 502, { code });
    }
    const at = this.iso();
    this.d.db.tx(() => {
      this.d.db.run(`UPDATE office_jobs SET remote_job_id = COALESCE(remote_job_id, ?), status = 'running', updated_at = ? WHERE job_id = ?`, [r.json.job_id, at, task.jobId]);
      this.d.db.run(`UPDATE office_turns SET status = 'running' WHERE job_id = ? AND turn = ?`, [task.jobId, n]);
      this.d.trace?.({ job: task.jobId, turn: n, mode: req.mode, dir: "out", files: req.attachments.map(({ name, sha256, size }) => ({ name, sha256, size })) }, task.tid);
    });
    this.notify(task.jobId, "running");
    this.startPolling();
  }

  /**
   * closeJob = 发起这一步就没成（云端没有开始、什么也没发出）：本机不留这条任务——否则列表里多一条“已结束、做好的文件仍在这台电脑上”的空任务
   * （12-08 实跑发现）。律师仍在新建页，要求原样留着，拦截原因显示在输入框上方，改了再发即可。
   */
  private failTurn(jobId: string, n: number, code: string, message: string, closeJob: boolean): void {
    if (closeJob) {
      this.d.db.tx(() => {
        this.d.db.run(`DELETE FROM office_turns WHERE job_id = ?`, [jobId]);
        this.d.db.run(`DELETE FROM office_jobs WHERE job_id = ? AND remote_job_id IS NULL`, [jobId]);
      });
      slog.event("KERNEL_OFFICE_START_REFUSED", { code });
      this.notify(jobId, "closed");
      return;
    }
    const at = this.iso();
    this.d.db.tx(() => {
      this.d.db.run(`UPDATE office_turns SET status = 'failed', error_code = ?, error_message = ?, finished_at = ? WHERE job_id = ? AND turn = ?`, [code, message, at, jobId, n]);
      this.d.db.run(`UPDATE office_jobs SET status = ?, error_code = ?, error_message = ?, updated_at = ? WHERE job_id = ?`, [closeJob ? "closed" : "failed", code, message, at, jobId]);
      if (closeJob) this.d.db.run(`UPDATE office_jobs SET closed_at = ? WHERE job_id = ? AND closed_at IS NULL`, [at, jobId]);
    });
    this.notify(jobId, closeJob ? "closed" : "failed");
  }

  private row(jobId: string, tid: string, uid: string): JobRow | undefined {
    return this.d.db.get<JobRow>(`SELECT * FROM office_jobs WHERE job_id = ? AND tenant_id = ? AND user_id = ?`, [jobId, tid, uid]);
  }

  get(jobId: string, tid: string, uid: string): OfficeJobView | null {
    const row = this.row(jobId, tid, uid);
    if (!row) return null;
    const turns = this.d.db.all<TurnRow>(`SELECT * FROM office_turns WHERE job_id = ? ORDER BY turn`, [jobId]).map(turnView);
    return { ...jobView(row, this.queuedAhead(jobId)), turns };
  }

  list(tid: string, uid: string, limit = 100): OfficeJobView[] {
    return this.d.db.all<JobRow>(`SELECT * FROM office_jobs WHERE tenant_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT ?`, [tid, uid, limit]).map((r) => jobView(r, this.queuedAhead(r.job_id)));
  }

  /** 一份产出文件（本机解密后的字节；摘要按实际字节复核）。 */
  file(jobId: string, turn: number, path: string, tid: string, uid: string): { name: string; bytes: Buffer } {
    if (!this.row(jobId, tid, uid)) throw new DomainError("not_found", "没有这个办公任务", 404);
    const t = this.d.db.get<TurnRow>(`SELECT * FROM office_turns WHERE job_id = ? AND turn = ?`, [jobId, turn]);
    const f = parse<OfficeFileRef[]>(t?.files ?? null, []).find((x) => x.path === path);
    if (!f) throw new DomainError("not_found", "没有这个文件", 404);
    const row = this.d.db.get<{ bytes: Buffer }>(`SELECT bytes FROM office_files WHERE job_id = ? AND turn = ? AND path = ?`, [jobId, turn, path]);
    if (!row) throw new DomainError("not_found", "这个文件的内容不在本机（可能已删除）", 404);
    const bytes = Buffer.from(row.bytes);
    if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) throw new DomainError("hash_mismatch", "文件与登记的摘要不符（完整性校验失败）", 500);
    return { name: path.split("/").pop()!, bytes };
  }

  /** 关闭：通知云端删除会话与上传文件；本机产出保留。 */
  async close(jobId: string, tid: string, uid: string): Promise<OfficeJobView> {
    const row = this.row(jobId, tid, uid);
    if (!row) throw new DomainError("not_found", "没有这个办公任务", 404);
    this.pending.delete(jobId);
    if (row.status !== "closed" && row.remote_job_id) {
      const r = await this.d.gate.call({ tid, uid, jobId }, { op: "close", job_id: row.remote_job_id }).catch(() => null);
      if (!r || (r.status !== 200 && r.status !== 404)) throw new DomainError("office_unavailable", "没能通知云端关闭（网络或服务暂时不可用）：稍后再试", 503);
    }
    const at = this.iso();
    this.d.db.tx(() => {
      this.d.db.run(`UPDATE office_turns SET status = 'cancelled', finished_at = ? WHERE job_id = ? AND status IN ('queued','running')`, [at, jobId]);
      this.d.db.run(`UPDATE office_jobs SET status = 'closed', closed_at = COALESCE(closed_at, ?), updated_at = ? WHERE job_id = ?`, [at, at, jobId]);
    });
    this.notify(jobId, "closed");
    return this.get(jobId, tid, uid)!;
  }

  /** 删除本机记录与产出（先关闭云端）。 */
  async remove(jobId: string, tid: string, uid: string): Promise<{ ok: true }> {
    const v = this.get(jobId, tid, uid);
    if (!v) throw new DomainError("not_found", "没有这个办公任务", 404);
    if (v.status !== "closed") await this.close(jobId, tid, uid);
    this.d.db.tx(() => {
      this.d.db.run(`DELETE FROM office_files WHERE job_id = ?`, [jobId]);
      this.d.db.run(`DELETE FROM office_turns WHERE job_id = ?`, [jobId]);
      this.d.db.run(`DELETE FROM office_jobs WHERE job_id = ?`, [jobId]);
    });
    this.notify(jobId, "closed");
    return { ok: true };
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const rows = this.d.db.all<JobRow>(`SELECT * FROM office_jobs WHERE status = 'running' AND remote_job_id IS NOT NULL ORDER BY updated_at LIMIT 20`, []);
      for (const r of rows) await this.pollOne(r).catch((e) => slog.event("KERNEL_OFFICE_POLL_FAILED", errFields(e)));
      await this.drainQueue();
      if (this.pending.size === 0 && this.d.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM office_jobs WHERE status = 'running'`, [])!.n === 0) this.stop();
    } finally {
      this.ticking = false;
    }
  }

  async pollOne(row: JobRow): Promise<void> {
    const task: OfficeTask = { tid: row.tenant_id, uid: row.user_id, jobId: row.job_id };
    const r = await this.d.gate.call(task, { op: "poll", job_id: row.remote_job_id! });
    if (r.status === 404) {
      this.failTurn(row.job_id, row.turn, "office_job_lost", "云端已没有这个任务（关闭超过 24 小时或服务重建）：请新建一个任务", true);
      return;
    }
    if (r.status !== 200) return;
    const j = r.json ?? {};
    if (j.status === "running" || Number(j.turn) !== row.turn) return;
    const at = this.iso();
    const usage = JSON.stringify({ usage: j.usage ?? null, fees: j.fees ?? null });
    // 旧云端（1.13.0 之前的回复没清理）照样清一遍
    const reply = typeof j.reply === "string" ? cleanOfficeReply(j.reply).slice(0, 4000) : null;
    const cloudProblems: string[] = Array.isArray(j.problems) ? j.problems.filter((x: unknown): x is string => typeof x === "string").slice(0, 20) : [];
    if (j.status === "done") {
      const files: OfficeFileRef[] = [];
      const bodies: Buffer[] = [];
      const local: string[] = [];
      for (const f of Array.isArray(j.files) ? j.files : []) {
        if (!f || typeof f.path !== "string" || typeof f.b64 !== "string") continue;
        const kind = officeOutputKindOf(`output/${f.path}`);
        if (!kind || kind !== f.kind) {
          local.push(`跳过了一个路径不合规的文件`);
          continue;
        }
        const buf = Buffer.from(f.b64, "base64");
        const sha = createHash("sha256").update(buf).digest("hex");
        if (typeof f.sha256 === "string" && f.sha256 !== sha) {
          local.push(`文件 ${f.path.split("/").pop()} 的摘要与云端声明不符，没有收存`);
          continue;
        }
        if (!officeMagicOk(f.path, buf)) {
          local.push(`文件 ${f.path.split("/").pop()} 的内容与扩展名不符，没有收存`);
          continue;
        }
        if (files.some((x) => x.path === f.path)) continue;
        files.push({ path: f.path, kind, size: buf.byteLength, sha256: sha });
        bodies.push(buf);
      }
      if (!files.some((f) => f.kind === "main")) {
        this.d.db.run(`UPDATE office_turns SET reply = ?, problems = ?, usage = ? WHERE job_id = ? AND turn = ?`, [reply, JSON.stringify([...cloudProblems, ...local]), usage, row.job_id, row.turn]);
        this.failTurn(row.job_id, row.turn, "office_output_invalid", "这一轮的产出没有通过本机校验：可以再提一次修改让它重做", false);
      } else {
        this.d.db.tx(() => {
          // 文件本体进账本（SQLCipher）；同一轮重取时先清掉旧行
          this.d.db.run(`DELETE FROM office_files WHERE job_id = ? AND turn = ?`, [row.job_id, row.turn]);
          files.forEach((f, i) => this.d.db.run(`INSERT INTO office_files (job_id, turn, path, kind, size, sha256, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)`, [row.job_id, row.turn, f.path, f.kind, f.size, f.sha256, bodies[i]!]));
          this.d.db.run(`UPDATE office_turns SET status = 'done', reply = ?, problems = ?, usage = ?, files = ?, finished_at = ? WHERE job_id = ? AND turn = ?`, [reply, JSON.stringify([...cloudProblems, ...local]), usage, JSON.stringify(files), at, row.job_id, row.turn]);
          this.d.db.run(`UPDATE office_jobs SET status = 'ready', error_code = NULL, error_message = NULL, updated_at = ? WHERE job_id = ?`, [at, row.job_id]);
          this.d.trace?.({ job: row.job_id, turn: row.turn, mode: row.mode, dir: "in", files: files.map((f) => ({ name: f.path.split("/").pop()!, sha256: f.sha256, size: f.size })) }, row.tenant_id);
        });
        this.notify(row.job_id, "ready");
      }
    } else if (j.status === "failed" || j.status === "cancelled") {
      this.d.db.run(`UPDATE office_turns SET usage = ?, reply = ?, problems = ? WHERE job_id = ? AND turn = ?`, [usage, reply, JSON.stringify(cloudProblems), row.job_id, row.turn]);
      this.failTurn(row.job_id, row.turn, String(j.error?.code ?? "office_failed").slice(0, 60), String(j.error?.message ?? "这一轮没有完成").slice(0, 300), j.closed === true);
    } else return;
    // 这一轮的产出已落本机：通知云端删除暂存（会话保留，可继续修改）
    const a = await this.d.gate.call(task, { op: "ack", job_id: row.remote_job_id!, turn: row.turn }).catch(() => null);
    if (a && (a.status === 200 || a.status === 404)) this.d.db.run(`UPDATE office_turns SET acked_at = ? WHERE job_id = ? AND turn = ?`, [this.iso(), row.job_id, row.turn]);
  }

  private notify(jobId: string, status: OfficeJobStatus): void {
    try {
      this.d.onChange?.(jobId, status);
    } catch {
      /* 通知失败不影响落库 */
    }
  }

  /** 给确认卡的一句话（不含附件内容）。 */
  static describe(mode: OfficeMode, prompt: string, attachments: { name: string }[]): string {
    return describeOfficeRequest({ mode, prompt, attachments: attachments.map((a) => ({ name: a.name, size: 0, sha256: "", b64: "" })) });
  }
}

function parse<T>(s: string | null, d: T): T {
  if (!s) return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
}

function jobView(r: JobRow, queueAhead: number | null): OfficeJobView {
  return {
    job_id: r.job_id,
    mode: r.mode,
    mode_label: OFFICE_MODE_LABEL[r.mode] ?? r.mode,
    title: r.title,
    status: r.status,
    turn: r.turn,
    error: r.error_code ? { code: r.error_code, message: r.error_message ?? "" } : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    closed_at: r.closed_at,
    queue_ahead: queueAhead,
  };
}

function turnView(t: TurnRow): OfficeTurnView {
  const u = parse<{ usage?: OfficeTurnView["usage"] } | null>(t.usage, null);
  return {
    turn: t.turn,
    status: t.status,
    prompt: t.prompt,
    attachments: parse(t.attachments, []),
    reply: t.reply ? cleanOfficeReply(t.reply) : null,
    problems: parse<string[]>(t.problems, []),
    files: parse<OfficeFileRef[]>(t.files, []).map(({ path, kind, size, sha256 }) => ({ path, kind, size, sha256 })),
    usage: u?.usage ?? null,
    error: t.error_code ? { code: t.error_code, message: t.error_message ?? "" } : null,
    created_at: t.created_at,
    finished_at: t.finished_at,
  };
}
