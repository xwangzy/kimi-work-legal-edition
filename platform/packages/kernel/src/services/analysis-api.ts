/** 分析台二期的接口（V55 恢复范围第 2 项）：读要是事项成员，写要有写权限；AI 的调用先过事项的 AI 使用依据，费用记该事项。 */
import { createStyledDocx } from "@zr-legal/docx-engine";
import { DomainError, newId, validation } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";
import { addFact, arrange, assessRisks, caseInfo, createReader, crossGaps, ELEMENT_LABEL, factAttrs, FACT_STANCE_LABEL, listElements, listEvidence, listRisks, nextSteps, RISK_LABEL, seedElements, setCase, setElement, setEvidence, setFactAttr, setFocus, setRisk, suggestFocus, type AnalysisDeps, type Reader } from "./analysis.ts";
import { CASE_TYPES, PACKS } from "./case-packs.ts";
import { crossRows, crossSheet } from "./cross-sheet.ts";
import { markFactWrite } from "./fact-sync.ts";
import { issueFocus, listIssues } from "./matter-record.ts";
import { writeRecord } from "./work-records.ts";

type Handler = (p: any, id: Identity) => unknown;

export interface AnalysisApiDeps {
  depsOf: (tenantId: string) => AnalysisDeps;
  reader: Reader;
  requireMatterAccess: (matterId: string, who: Identity) => { matter_id: string; stance: string | null; stage: string | null };
  requireMatterWriter: (matterId: string, who: Identity) => void;
  /** 不能用 AI 的原因（没有依据、当事人限制等）；能用返回 null */
  modelBlock: (matterId: string) => string | null;
  sensitive: (matterId: string) => boolean;
  /** 律所给“后台读材料”的缺省 */
  readAheadDefault: () => boolean;
  chat: (id: Identity, matterId: string, system: string, user: string, note: string, signal: AbortSignal, subject: string | null) => Promise<string>;
  nameOf: (userId: string, tenantId: string) => string | null;
  audit: (id: Identity, action: string, objectId: string, detail?: string) => void;
}

export const readableDocs = (d: AnalysisDeps, matterId: string): string[] =>
  d.db.all<{ id: string }>(`SELECT document_version_id AS id FROM document_versions dv WHERE matter_id = ? AND quarantined_at IS NULL AND EXISTS (SELECT 1 FROM parse_versions pv JOIN parse_texts pt ON pt.parse_version_id = pv.parse_version_id WHERE pv.document_version_id = dv.document_version_id AND length(pt.content) > 10) ORDER BY created_at, rowid LIMIT 500`, [matterId]).map((x) => x.id);

export function createAnalysisApi(a: AnalysisApiDeps): Record<string, Handler> {
  const inflight = new Map<string, AbortController>();
  const read = (p: any, id: Identity) => a.requireMatterAccess(String(p?.matter_id ?? ""), id);
  const write = (p: any, id: Identity) => {
    const m = read(p, id);
    a.requireMatterWriter(m.matter_id, id);
    return m;
  };
  const ai = (matterId: string): void => {
    const why = a.modelBlock(matterId);
    if (why) throw new DomainError("forbidden", `${why}，现在不能用 AI 读材料或整理`, 403, { reason: "model_block" });
  };
  const view = (matterId: string, id: Identity): Record<string, unknown> => {
    const d = a.depsOf(id.tenantId);
    const m = a.requireMatterAccess(matterId, id);
    const evidence = listEvidence(d, matterId);
    const elements = listElements(d, matterId);
    const docs = readableDocs(d, matterId);
    const issues = listIssues(d, matterId);
    const focus = issueFocus(d, matterId);
    const unread = evidence.filter((e) => !e.digest && docs.includes(e.document_version_id)).map((e) => e.document_version_id);
    return {
      case: caseInfo(d, matterId, { sensitive: a.sensitive(matterId), firmDefault: a.readAheadDefault() }),
      case_types: CASE_TYPES,
      evidence,
      unread,
      no_text: evidence.filter((e) => !docs.includes(e.document_version_id)).map((e) => e.document_version_id),
      ...a.reader.status(matterId),
      arranging: inflight.has(`arrange|${matterId}`) || inflight.has(`risk|${matterId}`),
      issues: issues.filter((i) => i.type === "ours" || i.type === "opponent" || i.type === "court").map((i) => ({ issue_id: i.issue_id, type: i.type, order: i.order, text: i.text, choice: i.choice })),
      // 归到哪几个法庭焦点；还没归的给一个按文字比出来的建议
      focus: Object.fromEntries(focus),
      focus_guess: suggestFocus(issues, focus),
      elements,
      element_labels: ELEMENT_LABEL,
      facts: Object.fromEntries(factAttrs(d, matterId)),
      fact_labels: FACT_STANCE_LABEL,
      steps: nextSteps(d, matterId, { arbitration: m.stage === "arbitration" }),
      cross_gaps: crossGaps(evidence),
      risks: listRisks(d, matterId).map((r) => ({ ...r, by_name: a.nameOf(r.by, id.tenantId) })),
      risk_labels: RISK_LABEL,
      ai_block: a.modelBlock(matterId),
    };
  };
  const once = async <T>(key: string, f: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    if (inflight.has(key)) throw new DomainError("conflict", "正在整理，等这一次完成", 409, { reason: "busy" });
    const ac = new AbortController();
    inflight.set(key, ac);
    try {
      return await f(AbortSignal.any([ac.signal, AbortSignal.timeout(240_000)]));
    } finally {
      inflight.delete(key);
    }
  };
  const chatOf = (id: Identity, mid: string) => (s: string, u: string, note: string, signal: AbortSignal, subject: string | null): Promise<string> => a.chat(id, mid, s, u, note, signal, subject);
  return {
    "analysis.view": (p, id) => view(read(p, id).matter_id, id),
    "analysis.case": (p, id) => {
      const m = write(p, id);
      setCase(a.depsOf(id.tenantId), { matterId: m.matter_id, userId: id.userId }, { case_type: p?.case_type, read_ahead: p?.read_ahead });
      a.audit(id, "matter.case_set", m.matter_id, JSON.stringify({ t: p?.case_type ?? null, r: p?.read_ahead ?? null }));
      return view(m.matter_id, id);
    },
    /** 读材料：不给编号就读全部没读过的。立即返回，界面轮询 analysis.view 看进度。 */
    "analysis.read": (p, id) => {
      const m = write(p, id);
      ai(m.matter_id);
      const d = a.depsOf(id.tenantId);
      const ok = new Set(readableDocs(d, m.matter_id));
      const want = (Array.isArray(p?.document_version_ids) ? (p.document_version_ids as unknown[]).map(String) : [...ok]).filter((x) => ok.has(x));
      if (want.length === 0) throw validation("没有可以读的材料：材料还在识别，或没有文字");
      void a.reader.start({ matterId: m.matter_id, userId: id.userId, tenantId: id.tenantId }, want, true);
      a.audit(id, "matter.materials_read", m.matter_id, String(want.length));
      return view(m.matter_id, id);
    },
    "analysis.stop": (p, id) => {
      const m = write(p, id);
      a.reader.stop(m.matter_id);
      for (const k of ["arrange", "risk"]) inflight.get(`${k}|${m.matter_id}`)?.abort();
      return view(m.matter_id, id);
    },
    "analysis.evidence": (p, id) => {
      const m = write(p, id);
      setEvidence(a.depsOf(id.tenantId), { matterId: m.matter_id, userId: id.userId }, p ?? {});
      return view(m.matter_id, id);
    },
    "analysis.element": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      d.db.tx(() => setElement(d, { matterId: m.matter_id, userId: id.userId }, p ?? {}));
      return view(m.matter_id, id);
    },
    "analysis.element_remove": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      if (!listElements(d, m.matter_id).some((e) => e.element_id === p?.element_id)) throw new DomainError("not_found", "这条要件已经删掉了", 404);
      d.db.tx(() => writeRecord(d, { matterId: m.matter_id, kind: "element.remove", subjectId: String(p.element_id), author: id.userId, body: {} }));
      return view(m.matter_id, id);
    },
    /** 按案件类型的清单列要件（不用 AI）。 */
    "analysis.seed": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      const c = caseInfo(d, m.matter_id, { sensitive: false, firmDefault: false });
      if (!c.case_type || !PACKS[c.case_type]) throw validation("这个案件类型还没有要件清单。可以自己加，或用“让 AI 整理”", { reason: "no_pack" });
      const emp = typeof p?.employer_is_us === "boolean" ? p.employer_is_us : null;
      const r = d.db.tx(() => seedElements(d, { matterId: m.matter_id, userId: id.userId }, c.case_type, m.stance, emp));
      return { ...view(m.matter_id, id), seeded: r };
    },
    "analysis.arrange": async (p, id) => {
      const m = write(p, id);
      ai(m.matter_id);
      const r = await once(`arrange|${m.matter_id}`, (signal) => arrange(a.depsOf(id.tenantId), { matterId: m.matter_id, userId: id.userId }, chatOf(id, m.matter_id), signal));
      return { ...view(m.matter_id, id), arranged: r };
    },
    "analysis.fact": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      d.db.tx(() => setFactAttr(d, { matterId: m.matter_id, userId: id.userId }, p ?? {}));
      return view(m.matter_id, id);
    },
    "analysis.fact_add": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      const r = d.db.tx(() => addFact(d, { matterId: m.matter_id, userId: id.userId }, p ?? {}));
      if (!r.duplicate) {
        markFactWrite(d.db, m.matter_id, r.fact_id);
        a.audit(id, "fact.added", m.matter_id, r.fact_id);
      }
      return { ...view(m.matter_id, id), added: r };
    },
    /** 这一项争点属于哪几个法庭焦点（可以多个；空 = 移出来）。 */
    "analysis.focus": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      d.db.tx(() => setFocus(d, { matterId: m.matter_id, userId: id.userId }, p ?? {}));
      return view(m.matter_id, id);
    },
    /** 质证意见表排成一份内部稿 Word（不经模型）；下载时照内部稿带标识、留痕。 */
    "analysis.cross_sheet": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      const rows = crossRows(listEvidence(d, m.matter_id));
      if (rows.length === 0) throw validation("还没有要质证的证据。先在证据里把对方提交的勾上“要质证”");
      const t = d.db.get<{ title: string; tenant_id: string }>(`SELECT title, tenant_id FROM matters WHERE matter_id = ?`, [m.matter_id])!;
      const put = d.blobs.put(createStyledDocx(crossSheet(t.title, rows)), m.matter_id);
      const aid = newId("artifactVersion");
      const filename = "质证意见表.docx";
      d.db.tx(() => {
        const n = d.db.get<{ n: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM artifact_versions WHERE matter_id = ? AND kind = 'agent_report' AND audience = 'internal'`, [m.matter_id])!.n;
        d.db.run(
          `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
           VALUES (?,?,?,NULL,'agent_report',?,NULL,'internal','draft',?,?,?,'[]',?,?,?)`,
          [aid, t.tenant_id, m.matter_id, n, filename, put.sha256, put.storage_uri, JSON.stringify({ tool: "analysis.cross_sheet", note: "按证据页的质证意见生成，未经模型", draft: { form: "original" } }), id.userId, `cross-sheet:${m.matter_id}`],
        );
      });
      a.audit(id, "analysis.cross_sheet", m.matter_id, put.sha256);
      return { artifact_version_id: aid, filename };
    },
    "analysis.assess": async (p, id) => {
      const m = write(p, id);
      ai(m.matter_id);
      const r = await once(`risk|${m.matter_id}`, (signal) => assessRisks(a.depsOf(id.tenantId), { matterId: m.matter_id, userId: id.userId }, chatOf(id, m.matter_id), signal));
      return { ...view(m.matter_id, id), assessed: r };
    },
    "analysis.risk": (p, id) => {
      const m = write(p, id);
      const d = a.depsOf(id.tenantId);
      d.db.tx(() => setRisk(d, { matterId: m.matter_id, userId: id.userId }, p ?? {}));
      if (p?.confirmed === true) a.audit(id, "matter.risk_confirmed", m.matter_id, String(p?.issue_id ?? ""));
      return view(m.matter_id, id);
    },
  };
}
export { createReader };
