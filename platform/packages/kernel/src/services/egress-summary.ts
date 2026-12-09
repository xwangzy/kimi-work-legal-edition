/**
 * 数据去向卡（v9 第 03 篇 §8.4）：按任务汇总本机事项账本里的去向记录与执行域事件，给出一句话与分项计数——
 * “本任务向 Kimi 模型（经中软网关）发送了 3 份文档的 42 个段落、共 18,240 字，其中证件、账户、联系方式与自然人姓名替换为代号 11 处；
 *   向中软检索服务发送 6 条令牌化查询（1 条经你确认后改写）；本机抓取 4 个公开网页（2 个域名）；在本机执行域中运行代码 9 次（无网络）……”
 * 只读，查询原文只在本机显示（逐条记录由 egress.records 提供）。
 */
import type { KernelDb } from "../db.ts";

export interface EgressSummary {
  run_id: string;
  model: { requests: number; documents: number; segments: number; chars: number; tokens_present: Record<string, number>; replaced_at_gate: number; destinations: string[] };
  /** confirmed_original：经律师逐条确认按原文发出（含机构当事人名称）的条数——单列，不计为“令牌化查询”（复核 S5-A01）。 */
  search: { sent: number; generalized: number; confirmed: number; confirmed_original: number; blocked: number };
  fetch: { pages: number; domains: string[]; blocked: number };
  /** 第 78 批：专业数据库检索——本所订阅库（北大法宝、威科先行，purpose prodb）与平台库（经中软检索服务，purpose research）；sources 是显示名。 */
  databases: { sent: number; blocked: number; sources: string[] };
  exec: { runs: number };
  blocked: { purpose: string; reason: string; at: string }[];
  unresolved: number;
  /** 第 74 批：同事电脑上发起的任务（团队共享事项经同步收到）——记录只读，结果不明的不计入 unresolved、不要求本机核对。 */
  foreign?: boolean;
  sentence: string;
}

interface RecordRow {
  destination_kind: string;
  destination_host: string;
  chars: number;
  segments: number;
  pseudonym_counts: string;
  doc_refs: string;
  note: string | null;
  outcome: string;
  created_at: string;
}

const MODEL_DEST: Record<string, string> = {
  legal_gateway: "Kimi 模型（经中软网关）",
  maas_model: "Kimi 模型（经中软网关）",
  byok_model: "Kimi 模型（律所自带密钥，不经中软）",
  private_model: "律所私有模型",
};

/** 专业数据库去向的显示名：本所订阅库按主机，平台库统称。 */
const DB_HOST_LABEL: Record<string, string> = { "apim-gateway.pkulaw.com": "北大法宝", "mcp.wkinfo.com.cn": "威科先行" };
const dbLabel = (purpose: string, host: string) => (purpose === "research" ? "平台数据库（经中软检索服务）" : (DB_HOST_LABEL[host] ?? host));

function json<T>(s: string | null | undefined, d: T): T {
  try {
    return (JSON.parse(s ?? "") as T) ?? d;
  } catch {
    return d;
  }
}

export function summarizeEgress(db: KernelDb, runId: string, opts: { foreign?: boolean } = {}): EgressSummary {
  const rows = db.all<RecordRow>(
    `SELECT destination_kind, destination_host, chars, segments, pseudonym_counts, doc_refs, note, outcome, created_at FROM egress_records WHERE run_id = ? ORDER BY created_at`,
    [runId],
  );
  const s: EgressSummary = {
    run_id: runId,
    model: { requests: 0, documents: 0, segments: 0, chars: 0, tokens_present: {}, replaced_at_gate: 0, destinations: [] },
    search: { sent: 0, generalized: 0, confirmed: 0, confirmed_original: 0, blocked: 0 },
    fetch: { pages: 0, domains: [], blocked: 0 },
    databases: { sent: 0, blocked: 0, sources: [] },
    exec: { runs: 0 },
    blocked: [],
    unresolved: 0,
    sentence: "",
  };
  const docs = new Set<string>();
  const domains = new Set<string>();
  const modelDests = new Set<string>();
  const dbSources = new Set<string>();
  for (const r of rows) {
    const note = json<Record<string, any>>(r.note, {});
    const purpose = String(note.purpose ?? (r.destination_kind in MODEL_DEST ? "model" : ""));
    // 第 74 批：同事电脑上的任务——它的结果不明只有他的电脑能核对，这里不计
    if (r.outcome === "unknown" && !opts.foreign) s.unresolved += 1;
    if (r.outcome === "blocked") {
      s.blocked.push({ purpose, reason: String(note.reason ?? ""), at: r.created_at });
      if (purpose === "search") s.search.blocked += 1;
      if (purpose === "fetch") s.fetch.blocked += 1;
      if (purpose === "prodb" || purpose === "research") s.databases.blocked += 1;
      continue;
    }
    if (r.outcome !== "sent" && r.outcome !== "unknown") continue;
    if (purpose === "model") {
      s.model.requests += 1;
      s.model.segments += r.segments;
      s.model.chars += r.chars;
      modelDests.add(r.destination_kind);
      for (const d of json<{ document_version_id?: string }[]>(r.doc_refs, [])) if (d?.document_version_id) docs.add(d.document_version_id);
      for (const [k, v] of Object.entries(json<Record<string, number>>(r.pseudonym_counts, {}))) s.model.tokens_present[k] = (s.model.tokens_present[k] ?? 0) + Number(v || 0);
      for (const v of Object.values((note.replaced_at_gate ?? {}) as Record<string, number>)) s.model.replaced_at_gate += Number(v || 0);
    } else if (purpose === "search") {
      s.search.sent += 1;
      if (note.query?.decision === "generalized") s.search.generalized += 1;
      if (note.query?.decision === "confirmed_original") s.search.confirmed_original += 1;
      if (note.approval_id) s.search.confirmed += 1;
    } else if (purpose === "prodb" || purpose === "research") {
      s.databases.sent += 1;
      dbSources.add(dbLabel(purpose, r.destination_host));
    } else if (purpose === "fetch") {
      s.fetch.pages += 1;
      const u = String(note.url?.final ?? note.url?.requested ?? "");
      try {
        if (u) domains.add(new URL(u).hostname);
      } catch {
        // 记录里的 URL 不规范：不计域名
      }
    }
  }
  s.model.documents = docs.size;
  s.model.destinations = [...modelDests];
  s.fetch.domains = [...domains];
  s.databases.sources = [...dbSources];
  s.exec.runs = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM run_events WHERE run_id = ? AND type = 'agent.exec.finished'`, [runId])?.n ?? 0;
  s.sentence = sentence(s);
  if (opts.foreign) {
    s.foreign = true;
    s.sentence = `这是同事在他电脑上发起的任务，下面是随同步收到的记录（只读，以他电脑上的为准）：${s.sentence}`;
  }
  return s;
}

/** 代号类别的说法（与律师端胶囊、数据去向卡同一口径：labels.ts TOKEN_CATEGORY_LABELS）。 */
const TOKEN_CAT: Readonly<Record<string, string>> = { person: "姓名", org: "公司名称", id_number: "证件号", phone: "电话", account: "账号", uscc: "信用代码", address: "地址", plate: "车牌", email: "邮箱", case_no: "案号", birth_date: "出生日期" };

function sentence(s: EgressSummary): string {
  const parts: string[] = [];
  if (s.model.requests > 0) {
    const dest = s.model.destinations.map((d) => MODEL_DEST[d] ?? d).filter((v, i, a) => a.indexOf(v) === i).join("、");
    const tokens = Object.values(s.model.tokens_present).reduce((a, b) => a + b, 0);
    parts.push(
      `本任务向${/^[A-Za-z]/.test(dest) ? " " : ""}${dest}发送了 ${s.model.requests} 次请求${s.model.documents ? `，涉及 ${s.model.documents} 份文档` : ""}，共 ${s.model.chars.toLocaleString("zh-CN")} 字` +
        `（含给 AI 的工作说明与可用工具，每次请求都会重复发送）` +
        (tokens > 0
          ? `，其中${Object.entries(s.model.tokens_present).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([k]) => TOKEN_CAT[k] ?? k).join("、")}在发出前换成了代号（按请求累计 ${tokens} 处：每次请求都带着前面的对话，同一处会重复计入）`
          : "，内容里没有要换成代号的当事人信息"),
    );
  }
  if (s.search.sent > 0) {
    const general = s.search.sent - s.search.generalized - s.search.confirmed_original;
    const items = [
      general > 0 ? `${general} 条一般性查询（令牌化、去除已知当事人名称）` : "",
      s.search.generalized ? `${s.search.generalized} 条改写后发出` : "",
      s.search.confirmed_original ? `${s.search.confirmed_original} 条经你逐条确认按原文发出（含机构当事人名称）` : "",
    ].filter(Boolean);
    parts.push(`向中软检索服务发送 ${s.search.sent} 条查询（${items.join("，")}）`);
  }
  if (s.databases.sent > 0) parts.push(`向专业数据库发送 ${s.databases.sent} 条检索（${s.databases.sources.join("、")}；不带事项编号与案卷文件，每条都经你在确认卡上同意）`);
  if (s.fetch.pages > 0) parts.push(`本机抓取 ${s.fetch.pages} 个公开网页（${s.fetch.domains.length} 个域名）`);
  if (s.exec.runs > 0) parts.push(`在本机执行域中运行代码 ${s.exec.runs} 次（无网络）`);
  const blocked = s.blocked.length ? `另有 ${s.blocked.length} 次在发出前被软件拦下（没有发出）。` : "";
  const unresolved = s.unresolved ? `${s.unresolved} 次出站结果不明，已进入对账。` : "";
  if (parts.length === 0) return `本任务没有向这台电脑之外发送任何内容。${blocked}${unresolved}`;
  return `${parts.join("；")}；原件与成果的其余副本未离开律所侧。${blocked}${unresolved}`;
}
