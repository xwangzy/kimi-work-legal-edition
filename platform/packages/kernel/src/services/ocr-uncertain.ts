/**
 * 第 79 批：事实引文压到扫描件里认不准的字（parse_ocr_uncertain）时，标出来请律师对照原件。
 * 只看材料最新一版解析；按文字比对（引文里有认不准的字、且至少一侧紧挨的两个字与识别结果一致即算压到），不靠字符区间——
 * 事实锚点按令牌化后的视图定位，和解析文本的区间不是一套坐标。
 */
import type { KernelDb } from "../db.ts";

/** 提交事实时随结果给助手的说明（会经事项令牌化器，用例核对不被姓名规则误认）。 */
export const OCR_WARNINGS_NOTE = "这几条事实的引文落在扫描件里系统认不准或校验不过的字上（见 ocr_warnings）：律师确认前须对照原件核对；文书里引用时写明“原件此处识别不清，请对照原件核对”，不得当作确定事实";

export interface OcrFlag {
  /** 认不准的那几个字连同前后文，给律师在原件上找。 */
  context: string;
  text: string;
  issue: string | null;
  page_no: number;
}

/** 比对时去掉空白与标点（引文常把空格、逗号写得和识别结果不一样）。 */
const squeeze = (s: string) => s.replace(/[\s\p{P}]+/gu, "");

interface Probe {
  t: string;
  left: string;
  right: string;
}

/** 引文里有这几个字，且至少一侧紧挨着的两个字与识别结果一致（引文截在这几个字上的也算）。 */
function hits(q: string, p: Probe): boolean {
  if (!p.t) return false;
  for (let k = q.indexOf(p.t); k >= 0; k = q.indexOf(p.t, k + 1)) {
    const ql = q.slice(Math.max(0, k - p.left.length), k);
    const qr = q.slice(k + p.t.length, k + p.t.length + p.right.length);
    if (p.left && ql === p.left) return true;
    if (p.right && qr === p.right) return true;
    // 引文刚好从这几个字开始或在这里结束：另一侧没得比，认不准的字本身够长（≥ 4）才算
    if (p.t.length >= 4 && (k === 0 || k + p.t.length === q.length)) return true;
  }
  return false;
}

function latestParse(db: KernelDb, documentVersionId: string): string | null {
  return db.get<{ parse_version_id: string }>(`SELECT parse_version_id FROM parse_versions WHERE document_version_id = ? ORDER BY created_at DESC LIMIT 1`, [documentVersionId])?.parse_version_id ?? null;
}

/** 一份材料的认不准处（按材料缓存，一次列表只查一次）。 */
function spansOf(db: KernelDb, documentVersionId: string, cache: Map<string, (OcrFlag & { probe: Probe })[]>): (OcrFlag & { probe: Probe })[] {
  const hit = cache.get(documentVersionId);
  if (hit) return hit;
  const pv = latestParse(db, documentVersionId);
  let rows: { page_no: number; text: string; context: string; issue: string | null }[] = [];
  if (pv) {
    try {
      rows = db.all(`SELECT page_no, text, context, issue FROM parse_ocr_uncertain WHERE parse_version_id = ? AND (key_field = 1 OR issue IS NOT NULL)`, [pv]);
    } catch {
      rows = [];
    }
  }
  const out = rows.map((r) => {
    const ctx = squeeze(r.context);
    const t = squeeze(r.text);
    const i = ctx.indexOf(t);
    const probe: Probe = i < 0 ? { t, left: "", right: "" } : { t, left: ctx.slice(Math.max(0, i - 2), i), right: ctx.slice(i + t.length, i + t.length + 2) };
    return { context: r.context, text: r.text, issue: r.issue, page_no: r.page_no, probe };
  });
  cache.set(documentVersionId, out);
  return out;
}

/** 每条事实压到的认不准处（没有的不在返回里）。 */
/**
 * `restore`：事实引文按令牌形态存（“〔身份证号·…〕”），认不准处是原件文字——比对前先还原成原文（复核 #3：
 * 校验位不符的证号在引文里是代号，直接比对永远对不上，提示到不了事实）。
 */
export function factOcrFlags(
  db: KernelDb,
  facts: readonly { fact_id: string; document_version_id?: string | null; quote?: string | null }[],
  restore?: (quote: string) => string,
): Map<string, OcrFlag[]> {
  const cache = new Map<string, (OcrFlag & { probe: Probe })[]>();
  const out = new Map<string, OcrFlag[]>();
  for (const f of facts) {
    if (!f.document_version_id || !f.quote) continue;
    let plain = f.quote;
    if (restore && plain.includes("〔")) {
      try {
        plain = restore(plain);
      } catch {
        /* 还原不了按原样比对 */
      }
    }
    const q = squeeze(plain);
    const found = spansOf(db, f.document_version_id, cache).filter((s) => (s.issue && s.probe.t.length >= 4 ? q.includes(s.probe.t) : hits(q, s.probe))) // 校验不过的整段（证号、日期、大写金额）本身够长，不看前后文;
    if (found.length) out.set(f.fact_id, found.map(({ probe: _p, ...rest }) => rest).slice(0, 4));
  }
  return out;
}
