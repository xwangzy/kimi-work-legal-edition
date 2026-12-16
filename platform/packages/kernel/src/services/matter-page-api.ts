/**
 * 争点页、对方文书对照、签发页、对外版导出的接口（V55 B2a、B2b、B1b 甲、B1a 后半）。
 * 读要是事项成员，写要有写权限；签发人逐条确认要能签发。审计只记编号与摘要。
 */
import { assertAi, type AiBlock } from "./ai-block.ts";
import { createHash } from "node:crypto";
import { createStyledDocx, renderDocxHtml } from "@zr-legal/docx-engine";
import { DomainError, newId, validation } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";
import { addRequest, commitDraft, load, setDraftRefs, settleOwn, artOf, type ArtRow } from "./doc-page.ts";
import { enqueueEdits, type EditRunDeps } from "./edit-run.ts";
import { buildExternal, exportView, propertiesOf, recordExport, type ExportDeps } from "./external-export.ts";
import { dropParts, listParts, partsDocx, type DraftParts } from "./draft-parts.ts";
import { registerRunDraft } from "./run-draft.ts";
import { applyMarksToSections, askedOf, decideIssue, ownRecordsOfIssues, procDef, seedProcedural, setIssue, TRACKS, WAIVE_REASONS, type Track } from "./issues.ts";
import { issueSheet } from "./issue-sheet.ts";
import { activeAuthorities, activeInstructions, CHOICE_LABEL, listIssues } from "./matter-record.ts";
import { opponentView, seedOpponent, setOpponent, type OppDeps } from "./opponent-map.ts";
import { confirmItem, findingsOf, markCheck, signoffView } from "./signoff.ts";
import { writtenBack } from "./write-back.ts";
import { ISSUE_CHOICES, writeRecord } from "./work-records.ts";

type Handler = (p: any, id: Identity) => unknown;

export type MatterPageDeps = ExportDeps & EditRunDeps & OppDeps;

export interface MatterPageApiDeps {
  depsOf: (id: Identity) => MatterPageDeps;
  requireArtifact: (id: string, who: Identity) => ArtRow;
  requireMatterAccess: (matterId: string, who: Identity) => unknown;
  requireMatterWriter: (matterId: string, who: Identity) => void;
  requireIssuer: (matterId: string, who: Identity) => unknown;
  canSign: (matterId: string, who: Identity) => boolean;
  nameOf: (userId: string, tenantId: string) => string | null;
  isMember: (matterId: string, userId: string) => boolean;
  aiBlock: (matterId: string) => AiBlock | null;
  /** 被停用的电脑不导出；来源许可核对 */
  assertExportAllowed: (art: ArtRow) => void;
  saveTo: (path: string, bytes: Buffer) => { name: string };
  /** 期限总表里与程序性事项对得上的日期（本人待独立核对的不给） */
  procDue: (matterId: string, who: Identity) => { proc_key: string | null; name: string; due: string | null }[];
  audit: (id: Identity, action: string, objectId: string, detail?: string) => void;
}

const sha = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
const text = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim() ? [...v.trim()].slice(0, n).join("") : null);

export function createMatterPageApi(d: MatterPageApiDeps): Record<string, Handler> {
  const matter = (p: any, id: Identity, write = false): string => {
    const mid = String(p?.matter_id ?? "");
    d.requireMatterAccess(mid, id);
    if (write) d.requireMatterWriter(mid, id);
    return mid;
  };
  const art = (p: any, id: Identity, write = false): ArtRow => {
    const a = d.requireArtifact(String(p?.artifact_version_id ?? ""), id);
    if (write) d.requireMatterWriter(a.matter_id, id);
    return a;
  };
  /** 首部称谓与登记的地位对不上时照导出的理由：只有能签发的律师能写。 */
  const partiesNote = (p: any, a: ArtRow, id: Identity): string | null => {
    const note = text(p?.parties_note, 200);
    if (note === null) return null;
    d.requireIssuer(a.matter_id, id);
    if ([...note].length < 4) throw new DomainError("validation", "理由至少写 4 个字", 422);
    return note;
  };
  const names = (id: Identity, ids: Iterable<string | null | undefined>): Record<string, string> => Object.fromEntries([...new Set([...ids].filter((x): x is string => !!x))].map((u) => [u, u === id.userId ? (d.nameOf(u, id.tenantId) ?? "你") : (d.nameOf(u, id.tenantId) ?? "同事")]));
  const issuesOut = (mid: string, id: Identity): Record<string, unknown> => {
    const deps = d.depsOf(id);
    const issues = listIssues(deps, mid);
    const asked = askedOf(deps, mid);
    const ds = d.procDue(mid, id);
    const told = ownRecordsOfIssues(deps, mid, issues);
    const first = (re: RegExp): { name: string; due: string | null } | undefined => ds.find((x) => re.test(x.name));
    const dueOf = (track: string | null, key: string | null): { name: string; due: string | null } | null => {
      const def = procDef(track, key);
      if (!def) return null;
      return ds.find((x) => x.proc_key === key) ?? (def.due === "hearing" ? first(/开庭/) : def.due === "doc" ? first(/举证/) : undefined) ?? null;
    };
    return {
      issues: issues.map((i) => ({ ...i, choice_label: CHOICE_LABEL[i.choice] ?? null, choices: ISSUE_CHOICES[i.type].filter((c) => c !== "later" || i.type !== "procedural" || procDef(i.track, i.proc_key)?.later === true), ...(i.type === "procedural" ? { proc: procDef(i.track, i.proc_key), due: dueOf(i.track, i.proc_key) } : {}), ...(told.has(i.issue_id) ? { own_record: told.get(i.issue_id) } : {}) })),
      asked,
      waive_reasons: WAIVE_REASONS,
      names: names(id, [...issues.flatMap((i) => [i.author, i.decided_by]), asked?.to, asked?.by]),
      me: id.userId,
    };
  };
  const signoffOut = (a: ArtRow, id: Identity): Record<string, unknown> => {
    const v = signoffView(d.depsOf(id), a, id.userId);
    let canWrite = true;
    try {
      art({ artifact_version_id: a.artifact_version_id }, id, true);
    } catch {
      canWrite = false; // 只看的成员、已结案、被移出：界面据此收起写入口
    }
    return { ...v, can_sign: d.canSign(a.matter_id, id), can_write: canWrite, status: a.status, filename: a.filename, names: names(id, [...v.checked.map((c) => c.done?.by), ...v.confirm.map((c) => c.by)]) };
  };

  const recordOut = (mid: string, id: Identity): Record<string, unknown> => {
    const deps = d.depsOf(id);
    const who = <T extends { author: string }>(x: T): T & { author_name: string | null } => ({ ...x, author_name: d.nameOf(x.author, id.tenantId) });
    return { instructions: activeInstructions(deps, mid).map(who), authorities: activeAuthorities(deps, mid).map(who) };
  };
  const partsFor = (p: any, mid: string, id: Identity): DraftParts[] => {
    const { db } = d.depsOf(id);
    const runId = String(p?.run_id ?? "");
    return db.get(`SELECT 1 AS x FROM runs WHERE run_id = ? AND matter_id = ?`, [runId, mid]) ? listParts(db, runId) : [];
  };
  return {
    // ── 争点 ──
    /** 本案指示与采用的依据：以后在这个事项里起草、修改都照做；停用后留着记录。 */
    "matter.record": (p, id) => recordOut(matter(p, id), id),
    /** 起草按节交付：已经写好、还没合成文书的几节（段落标记已换成正文；没定的项显示占位）。 */
    "drafts.parts": (p, id) => {
      const mid = matter(p, id);
      const issues = listIssues(d.depsOf(id), mid);
      return { drafts: partsFor(p, mid, id).map((x) => ({ title: x.title, first_at: x.first_at, at: x.at, sections: applyMarksToSections(x.sections, issues).sections })) };
    },
    /** 没写完就停了：把已写好的几节存成一份草稿（存下后不再算“没写完的”）。 */
    "drafts.parts_save": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const runId = String(p?.run_id ?? "");
      const x = partsFor(p, mid, id).find((v) => v.title === p?.title);
      if (!x) throw new DomainError("not_found", "这几节已经存成文书，或任务重新运行过了：刷新后看最新的", 404);
      const run = deps.db.get<{ status: string; created_by: string; tenant_id: string }>(`SELECT status, created_by, tenant_id FROM runs WHERE run_id = ?`, [runId])!;
      if (run.created_by !== id.userId) throw new DomainError("forbidden", "只有发起这个任务的人可以存", 403);
      if (!["succeeded", "partial", "failed", "cancelled", "timed_out", "expired"].includes(run.status)) throw new DomainError("conflict", "助手还在写：写完会自动成为一份文书，想现在就要先停下任务", 409);
      const m = applyMarksToSections(x.sections, listIssues(deps, mid));
      const filename = `${x.title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 50) || "文书"}（没写完）.docx`;
      const stored = deps.blobs.put(partsDocx({ ...x, sections: m.sections }), mid);
      // tool 记 docx.render_report：内容同样是助手写的代号形态，之后逐处修改、按节读回走同一条路
      const reg = registerRunDraft(deps.db, mid, runId, { kind: "agent_report", filename, sha256: stored.sha256, storage_uri: stored.storage_uri, manifest: { tool: "docx.render_report", unfinished: true, sections: m.sections.length } });
      dropParts(deps.db, runId, x.title);
      const art = reg.artifact_version_id;
      const row = artOf(deps, art);
      if (row) deps.db.tx(() => setDraftRefs(deps, row, id.userId, m.marked));
      d.audit(id, "draft.parts_saved", art);
      return { artifact_version_id: art, filename };
    },
    /** 一个任务结束时写回了什么（04 §4.2“本次记下了这些”）；没写回过是 null。停用了的不再列。 */
    "matter.recorded": (p, id) => {
      const mid = matter(p, id);
      const deps = d.depsOf(id);
      const w = writtenBack(deps, mid, String(p?.run_id ?? ""));
      if (!w) return { recorded: null };
      const pick = <T extends { id: string }>(all: readonly T[], ids: readonly string[]): T[] => all.filter((x) => ids.includes(x.id));
      return {
        recorded: {
          instructions: pick(activeInstructions(deps, mid), w.instructions).map((x) => ({ id: x.id, text: x.text })),
          authorities: pick(activeAuthorities(deps, mid), w.authorities).map((x) => ({ id: x.id, name: x.name, quote: x.quote, source: x.source })),
          reasons: listIssues(deps, mid).filter((i) => w.reasons.includes(i.issue_id) && i.decision_reason).map((i) => ({ id: i.issue_id, no: i.order, text: i.text, reason: i.decision_reason })),
          facts: w.facts,
        },
      };
    },
    "matter.instruction": (p, id) => {
      const mid = matter(p, id);
      d.requireMatterWriter(mid, id);
      const deps = d.depsOf(id);
      const old = p?.id ? activeInstructions(deps, mid).find((x) => x.id === p.id) : undefined;
      const text = String(p?.text ?? old?.text ?? "").trim().slice(0, 1000);
      if (!text) throw validation("请写下指示");
      deps.db.tx(() => writeRecord(deps, { matterId: mid, kind: "instruction.set", subjectId: old?.id ?? newId("workItem"), author: id.userId, body: { text, active: p?.active !== false } }));
      return recordOut(mid, id);
    },
    "matter.authority": (p, id) => {
      const mid = matter(p, id);
      d.requireMatterWriter(mid, id);
      const deps = d.depsOf(id);
      const old = p?.id ? activeAuthorities(deps, mid).find((x) => x.id === p.id) : undefined;
      const name = String(p?.name ?? old?.name ?? "").trim().slice(0, 300);
      if (!name) throw validation("请写明依据的名称与条号");
      deps.db.tx(() => writeRecord(deps, { matterId: mid, kind: "authority.set", subjectId: old?.id ?? newId("workItem"), author: id.userId, body: { name, quote: p?.quote !== undefined ? String(p.quote).trim().slice(0, 4000) || null : (old?.quote ?? null), source: p?.source !== undefined ? String(p.source).trim().slice(0, 60) || null : (old?.source ?? null), active: p?.active !== false } }));
      return recordOut(mid, id);
    },
    "issues.list": (p, id) => issuesOut(matter(p, id), id),
    "issues.seed": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const track: Track = TRACKS.includes(p?.track) ? p.track : "litigation";
      deps.db.tx(() => seedProcedural(deps, mid, id.userId, track));
      return issuesOut(mid, id);
    },
    "issues.set": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const iid = deps.db.tx(() => setIssue(deps, mid, id.userId, { issue_id: p?.issue_id ? String(p.issue_id) : null, type: String(p?.type ?? ""), text: String(p?.text ?? ""), choice: p?.choice ? String(p.choice) : null }));
      return { issue_id: iid, ...issuesOut(mid, id) };
    },
    "issues.remove": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const i = listIssues(deps, mid).find((x) => x.issue_id === p?.issue_id);
      if (!i) throw new DomainError("not_found", "找不到这一项", 404);
      if (i.type === "procedural") throw validation("程序性事项不能删，不提的请选“不提”");
      deps.db.tx(() => writeRecord(deps, { matterId: mid, kind: "issue.remove", subjectId: i.issue_id, author: id.userId, body: { reason: text(p?.reason, 400) } }));
      return issuesOut(mid, id);
    },
    /** 一次可以定几项（批量“否认”“不知情”用）；承认、部分承认、不提一次一项。 */
    "issues.decide": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const ids = Array.isArray(p?.issue_ids) ? [...new Set((p.issue_ids as unknown[]).map(String))].slice(0, 100) : [String(p?.issue_id ?? "")];
      const choice = String(p?.choice ?? "");
      if (ids.length > 1 && !["deny", "unknown", "undecided"].includes(choice)) throw validation("承认、部分承认和不提要一项一项定");
      deps.db.tx(() => {
        for (const i of ids) decideIssue(deps, mid, id.userId, { issue_id: i, choice, scope: p?.scope ?? null, reason: p?.reason ?? null, told_by: p?.told_by ?? null });
      });
      d.audit(id, "issue.decide", mid, sha(JSON.stringify([ids, choice])));
      return issuesOut(mid, id);
    },
    "issues.ask": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const to = String(p?.to ?? "");
      const open = p?.status !== "done";
      if (open && !d.isMember(mid, to)) throw validation("只能请本事项的成员来定");
      const cur = askedOf(deps, mid);
      deps.db.tx(() => writeRecord(deps, { matterId: mid, kind: "issue.ask", subjectId: `ask:${mid}`, author: id.userId, body: { to: open ? to : (cur?.to ?? id.userId), status: open ? "open" : "done", note: text(p?.note, 400) } }));
      return issuesOut(mid, id);
    },

    /** “导出一页”：争点清单排成一份内部稿 Word，给不用产品的合伙人看。下载时照内部稿带标识、留痕。 */
    "issues.sheet": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const issues = listIssues(deps, mid);
      if (issues.length === 0) throw validation("争点清单还是空的，没有可以导出的内容");
      const m = deps.db.get<{ title: string; tenant_id: string }>(`SELECT title, tenant_id FROM matters WHERE matter_id = ?`, [mid])!;
      const bytes = createStyledDocx(issueSheet(m.title, issues));
      const put = deps.blobs.put(bytes, mid);
      const aid = newId("artifactVersion");
      const filename = "争点与回应方式（请定）.docx";
      deps.db.tx(() => {
        const n = deps.db.get<{ n: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM artifact_versions WHERE matter_id = ? AND kind = 'agent_report' AND audience = 'internal'`, [mid])!.n;
        deps.db.run(
          `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
           VALUES (?,?,?,NULL,'agent_report',?,NULL,'internal','draft',?,?,?,'[]',?,?,?)`,
          [aid, m.tenant_id, mid, n, filename, put.sha256, put.storage_uri, JSON.stringify({ tool: "issues.sheet", note: "按争点清单生成，未经模型", draft: { form: "original" } }), id.userId, `issue-sheet:${mid}`],
        );
      });
      d.audit(id, "issues.sheet", mid, put.sha256);
      return { artifact_version_id: aid, filename };
    },

    // ── 对方文书逐段对照 ──
    "opponent.view": (p, id) => {
      const mid = matter(p, id);
      const deps = d.depsOf(id);
      const doc = String(p?.document_version_id ?? "");
      const v = opponentView(deps, mid, doc);
      if (!v.started && p?.start === true) {
        d.requireMatterWriter(mid, id);
        deps.db.tx(() => seedOpponent(deps, mid, doc, id.userId));
        return { ...opponentView(deps, mid, doc), ...issuesOut(mid, id) };
      }
      return { ...v, ...issuesOut(mid, id) };
    },
    "opponent.set": (p, id) => {
      const mid = matter(p, id, true);
      const deps = d.depsOf(id);
      const doc = String(p?.document_version_id ?? "");
      const changes = (Array.isArray(p?.changes) ? p.changes : []).slice(0, 500).map((c: any) => ({ i: Number(c?.i), hash: String(c?.hash ?? ""), ...(Array.isArray(c?.issues) ? { issues: c.issues.map(String).slice(0, 30) } : {}), skip: c?.skip === true }));
      if (changes.length === 0) throw validation("没有要写入的对照");
      deps.db.tx(() => setOpponent(deps, mid, doc, id.userId, changes));
      return opponentView(deps, mid, doc);
    },

    // ── 交付前检查与签发 ──
    "checks.run": (p, id) => {
      const a = art(p, id);
      const deps = d.depsOf(id);
      const r = findingsOf(deps, a);
      return { doc_type: r.docType, refs_known: r.refsKnown, findings: r.findings };
    },
    "checks.mark": (p, id) => {
      const a = art(p, id, true);
      const deps = d.depsOf(id);
      const action = p?.action;
      if (!["false_positive", "explained", "clear"].includes(action)) throw validation("处置方式不对");
      deps.db.tx(() => markCheck(deps, a, id.userId, { item: String(p?.item ?? ""), action, note: p?.note ?? null }));
      d.audit(id, "check.mark", a.artifact_version_id, sha(String(p?.item ?? "") + action));
      return signoffOut(a, id);
    },
    /** “按已定的写出来”：已经定了、稿中还是占位的项，一次交给 AI 写。 */
    "drafts.write_decided": (p, id) => {
      const a = art(p, id, true);
      assertAi(d.aiBlock(a.matter_id), "AI 现在不能改");
      const deps = d.depsOf(id);
      const { findings, issues } = findingsOf(deps, a);
      const todo = findings.filter((f) => f.kind === "decided_not_written" && f.block);
      if (todo.length === 0) throw new DomainError("conflict", "没有已定而没写进稿子的项", 409);
      // 同一项在两节都有占位的（事实一节、请求一节）：第一处写全，后面只写与那一节有关的一层
      const seen = new Set<string>();
      const spots = [...new Map(todo.map((f) => [f.block!, f])).values()].map((f) => ({ block: f.block!, mine: [...new Set(todo.filter((x) => x.block === f.block).flatMap((x) => issues.filter((i) => i.issue_id === x.issue_id)))] }));
      // 挨着的几段都只是认可（没有范围、没有理由）：签约、付款、交货这类事实合成一段，不写成一项一句“属实，予以认可”
      const keys = load(deps, a, id.userId).keys;
      const plain = (x: (typeof spots)[number]): boolean => x.mine.length > 0 && x.mine.every((i) => i.choice === "admit" && !i.scope && !i.decision_reason);
      const jobs: { blocks: string[]; mine: typeof issues; merge: boolean }[] = [];
      for (const x of spots) {
        const last = jobs.at(-1);
        if (last?.merge && plain(x) && keys.indexOf(x.block) === keys.indexOf(last.blocks.at(-1)!) + 1) {
          last.blocks.push(x.block);
          last.mine.push(...x.mine.filter((i) => !last.mine.includes(i)));
        } else jobs.push({ blocks: [x.block], mine: [...x.mine], merge: plain(x) });
      }
      const ids = deps.db.tx(() =>
        jobs.map(({ blocks, mine }) => {
          const say = mine.map((i) => `第 ${i.order} 项“${i.text}”：律师定为${CHOICE_LABEL[i.choice] ?? i.choice}${i.scope ? `，承认到：${i.scope}` : ""}${i.decision_reason ? `；${i.type === "opponent" ? "律师写明" : "理由"}：${i.decision_reason}` : ""}${seen.has(i.issue_id) ? "。这一项前面那一节已经完整回应过：这里用一两句只写它与本节这项请求的关系，不再重复态度、事实与举证责任" : ""}`).join("\n");
          for (const i of mine) seen.add(i.issue_id);
          const head = blocks.length > 1 ? `这 ${blocks.length} 段占位都是认可的事实，合成一段写：第一段用 replace_paragraph 换成合并后的文字（items 填全部项），其余几段用 delete_paragraph 删掉。按律师已定的回应方式写：` : mine.length > 1 && mine.every((i) => i.choice === "admit" && !i.scope && !i.decision_reason) ? "把这一段的占位换成正文：这几项都是认可的事实，合在一段里一起认可，不一项一段。按律师已定的回应方式写：" : "把这一段的占位换成正文，按律师已定的回应方式写：";
          return addRequest(deps, a, { userId: id.userId, blocks, text: `${head}\n${say}`, category: "decided" }).subject_id;
        }),
      );
      return { running: enqueueEdits(deps, a, id.userId, ids), count: todo.length };
    },
    /** 送签发、签发前：起草人自己的修改并入正文，工作副本合成版本。返回要签的那一版。 */
    "signoff.prepare": (p, id) => {
      const a = art(p, id, true);
      const deps = d.depsOf(id);
      const made = deps.db.tx(() => {
        settleOwn(deps, a.artifact_version_id, id.userId);
        return commitDraft(deps, a.artifact_version_id, id.userId, { tool: "signoff.prepare" });
      });
      const cur = made?.art ?? a;
      if (made) d.audit(id, "draft.commit", cur.artifact_version_id, cur.sha256);
      return { artifact_version_id: cur.artifact_version_id, saved: made !== null, signoff: signoffOut(artOf(deps, cur.artifact_version_id)!, id) };
    },
    "signoff.view": (p, id) => signoffOut(art(p, id), id),
    "signoff.confirm": (p, id) => {
      const a = art(p, id, true);
      d.requireIssuer(a.matter_id, id);
      const action = p?.action;
      if (!["confirm", "return", "clear", "recheck"].includes(action)) throw validation("动作不对");
      const deps = d.depsOf(id);
      deps.db.tx(() => confirmItem(deps, a, id.userId, { item: String(p?.item ?? ""), state: String(p?.state ?? ""), action, note: p?.note ?? null }));
      d.audit(id, `signoff.${action}`, a.artifact_version_id, sha(String(p?.item ?? "")));
      return signoffOut(a, id);
    },

    // ── 对外版 ──
    "external.view": (p, id) => {
      const a = art(p, id);
      const v = exportView(d.depsOf(id), a, id.userId);
      return { ...v, label_optional: !!d.depsOf(id).labelLog, can_sign: d.canSign(a.matter_id, id), status: a.status, names: names(id, [v.signed?.by, ...v.exports.map((x) => x.by)]) };
    },
    /** “预览对方会看到什么”：就是将要导出的那份字节。 */
    "external.preview": (p, id) => {
      const a = art(p, id);
      d.assertExportAllowed(a);
      const r = buildExternal(d.depsOf(id), a, id.userId, { form: p?.form === "redline" ? "redline" : "clean", baseline: p?.baseline ? String(p.baseline) : null, visibleLabel: p?.visible_label !== false, partiesNote: partiesNote(p, a, id) });
      return { filename: r.filename, unmarked: r.unmarked, stats: r.stats, html: renderDocxHtml(r.bytes).html, properties: propertiesOf(r.bytes), data_base64: r.bytes.toString("base64") };
    },
    "external.export": (p, id) => {
      const a = art(p, id, true);
      d.assertExportAllowed(a);
      const deps = d.depsOf(id);
      const form = p?.form === "redline" ? "redline" : "clean";
      const visibleLabel = p?.visible_label !== false;
      const note = partiesNote(p, a, id);
      const r = buildExternal(deps, a, id.userId, { form, baseline: p?.baseline ? String(p.baseline) : null, visibleLabel, partiesNote: note });
      const digest = sha(r.bytes);
      // 不带可见标识的：先把标识日志排进上报队列再写文件——中途断电宁可多一条日志，不能少一条
      if (!visibleLabel) deps.labelLog!({ sha256: digest, size: r.bytes.byteLength });
      const saved = p?.save_path ? d.saveTo(String(p.save_path), r.bytes) : null;
      deps.db.tx(() => recordExport(deps, a, id.userId, { sha256: digest, form, filename: saved?.name ?? r.filename, baseline: r.baseline, visibleLabel, partiesNote: note }));
      d.audit(id, "artifact.exported_external", a.artifact_version_id, digest);
      return { filename: saved?.name ?? r.filename, sha256: digest, unmarked: r.unmarked, ...(saved ? { saved: true } : { data_base64: r.bytes.toString("base64") }) };
    },
  };
}
