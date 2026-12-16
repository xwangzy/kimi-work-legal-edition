/**
 * 期限与分工的接口（V55 A5、A5b、R-43）：送达登记、期限总表、第二人确认、期限表与日历文件导出、给客户的告知草稿、待办指派、首页“要你处理的”。
 */
import type { DeadlineMatterType } from "@zr-legal/firm-trust";
import { createStyledDocx, type DocBlock } from "@zr-legal/docx-engine";
import { DomainError, newId, validation } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";
import type { PageDeps } from "./doc-page.ts";
import { ARB_PACKS } from "./arbitration-rules.ts";
import { blindService, board, boardIcs, boardXlsx, checkService, closeDeadline, computeStanding, CONFIRM_TEXT, DOUBLE_ENTRY_NOTE, listDeadlines, listServices, NOT_COVERED, removeService, setDeadline, setService, STANDING_TYPES, type Board, type ExportRow, type ServiceView } from "./deadline-board.ts";
import { isRestDay } from "../tools/tools/cn-holidays.ts";
import { askedOf, procDef } from "./issues.ts";
import { listIssues } from "./matter-record.ts";
import { WRITE_ROLES } from "./review-flow.ts";
import { deriveDeadlines, guessServed, isOwnFiling, SERVED_DOCS, SERVED_HOW } from "./served-documents.ts";
import { runsWithDates, stageHint, unregisteredDates, type DateHint, type RegisteredDates } from "./matter-hints.ts";
import { latestBySubject, listRecords, writeRecord } from "./work-records.ts";

type Handler = (p: any, id: Identity) => unknown;

export interface BoardDeps extends PageDeps {
  materialText: (matterId: string, documentVersionId: string) => string | null;
}

export interface BoardApiDeps {
  depsOf: (id: Identity) => BoardDeps;
  requireMatterAccess: (matterId: string, who: Identity) => any;
  requireMatterWriter: (matterId: string, who: Identity) => void;
  nameOf: (userId: string, tenantId: string) => string | null;
  today: () => string;
  /** 律所风控把某类事项的普通关键期限放宽为单人（strict 的不受影响） */
  relaxed: (id: Identity, type: DeadlineMatterType) => boolean;
  /** 给本人设（改、撤）这一项期限的提醒；due 为 null 时撤掉 */
  remind: (id: Identity, matterId: string, d: { deadline_id: string; name: string; due: string | null; rule_kind: string | null }) => void;
  saveTo: (path: string, bytes: Buffer) => { name: string };
  audit: (id: Identity, action: string, objectId: string, detail?: string) => void;
}

export interface TodoView {
  todo_id: string;
  text: string;
  due: string | null;
  owner: string | null;
  status: "open" | "done" | "void";
  author: string;
  at: string;
}

/** 往前数 n 个工作日（按放假安排）。 */
const workdaysBefore = (date: string, n: number): string => {
  let t = Date.parse(`${date}T00:00:00Z`);
  for (let left = n; left > 0; ) {
    t -= 86_400_000;
    if (!isRestDay(new Date(t).toISOString().slice(0, 10))) left--;
  }
  return new Date(t).toISOString().slice(0, 10);
};

const listTodos = (deps: PageDeps, mid: string): TodoView[] =>
  [...latestBySubject(listRecords(deps, mid, ["todo.set"])).values()]
    .map((r) => ({ todo_id: r.subject_id, text: r.body.text, due: r.body.due ?? null, owner: r.body.owner ?? null, status: r.body.status, author: r.author, at: r.at }))
    .filter((t) => t.status !== "void")
    .sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.at.localeCompare(b.at));

export function createBoardApi(d: BoardApiDeps): Record<string, Handler> {
  const mat = (p: any, id: Identity, write = false): string => {
    const mid = String(p?.matter_id ?? "");
    d.requireMatterAccess(mid, id);
    if (write) d.requireMatterWriter(mid, id);
    return mid;
  };
  const members = (deps: PageDeps, mid: string): { user_id: string; matter_role: string }[] => deps.db.all(`SELECT user_id, matter_role FROM matter_members WHERE matter_id = ? AND removed_at IS NULL`, [mid]);
  const view = (mid: string, id: Identity): Board => {
    const deps = d.depsOf(id);
    const ms = members(deps, mid);
    const team = deps.db.get<{ s: string }>(`SELECT collab_scope AS s FROM matters WHERE matter_id = ?`, [mid])?.s === "team";
    return board(deps, mid, id.userId, { writers: ms.filter((m) => WRITE_ROLES.has(m.matter_role)).map((m) => m.user_id), team, relaxed: (t) => d.relaxed(id, t) });
  };
  const opts = (mid: string, id: Identity) => {
    const ms = new Map(members(d.depsOf(id), mid).map((m) => [m.user_id, m.matter_role]));
    return { today: d.today(), isMember: (u: string) => ms.has(u), canWrite: (u: string) => WRITE_ROLES.has(ms.get(u) ?? "") };
  };
  const out = (mid: string, id: Identity): Record<string, unknown> => {
    const deps = d.depsOf(id);
    const b = view(mid, id);
    const todos = listTodos(deps, mid);
    const ms = members(deps, mid);
    const ids = new Set([...ms.map((m) => m.user_id), ...b.deadlines.flatMap((x) => [x.owner, x.author, x.confirmed_by]), ...b.services.flatMap((x) => [x.author, x.checker, x.check.by]), ...todos.flatMap((t) => [t.owner, t.author])].filter((x): x is string => !!x));
    return {
      ...b,
      todos,
      today: d.today(),
      me: id.userId,
      writers: ms.filter((m) => WRITE_ROLES.has(m.matter_role)).map((m) => m.user_id),
      names: Object.fromEntries([...ids].map((u) => [u, d.nameOf(u, id.tenantId) ?? "同事"])),
      confirm_text: CONFIRM_TEXT,
      not_covered: NOT_COVERED,
      double_entry: DOUBLE_ENTRY_NOTE,
    };
  };
  /** 提醒跟着期限走：改了日期改同一条，作废、办完就撤。 */
  const sync = (mid: string, id: Identity, deadlineIds: readonly string[]): void => {
    const now = new Map(listDeadlines(d.depsOf(id), mid).map((x) => [x.deadline_id, x]));
    for (const x of deadlineIds) {
      const v = now.get(x);
      d.remind(id, mid, { deadline_id: x, name: v?.name ?? "", due: v && v.status === "open" ? v.due : null, rule_kind: v?.rule_kind ?? null });
    }
  };
  const rowsOf = (p: any, id: Identity): { rows: ExportRow[]; services: Map<string, ServiceView> } => {
    const deps = d.depsOf(id);
    const mids = p?.matter_id ? [mat(p, id)] : active(deps, id, ["deadline.set"]);
    const services = new Map<string, ServiceView>();
    const rows: ExportRow[] = [];
    for (const mid of mids) {
      const title = deps.db.get<{ title: string }>(`SELECT title FROM matters WHERE matter_id = ?`, [mid])?.title ?? "";
      const b = view(mid, id);
      const hidden = new Set(b.to_check);
      for (const s of listServices(deps, mid)) if (!hidden.has(s.service_id)) services.set(s.service_id, s);
      // 请我独立核对、我还没填的不进我导出的表：不能从导出里看到第一人填的
      rows.push(...b.deadlines.filter((x) => !x.blind).map((x) => ({ ...x, matter_id: mid, matter_title: title, owner_name: x.owner ? d.nameOf(x.owner, id.tenantId) : null })));
    }
    rows.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
    return { rows, services };
  };
  /** 本人是成员、有这几类记录的进行中事项。 */
  const active = (deps: PageDeps, id: Identity, kinds: readonly string[]): string[] =>
    deps.db
      .all<{ m: string }>(
        `SELECT DISTINCT w.matter_id AS m FROM work_records w JOIN matters t ON t.matter_id = w.matter_id JOIN open_matter_members mm ON mm.matter_id = w.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL
          WHERE w.kind IN (${kinds.map(() => "?").join(",")}) AND t.tenant_id = ? AND t.lifecycle = 'active'`,
        [id.userId, ...kinds, id.tenantId],
      )
      .map((r) => r.m);

  const api: Record<string, Handler> = {
    "deadlines.board": (p, id) => out(mat(p, id), id),
    /** 登记表单要的选项（文书类型、送达方式、机构、常设期限）。 */
    "deadlines.options": () => ({
      documents: SERVED_DOCS.map((x) => ({ key: x.key, label: x.label })),
      how: SERVED_HOW,
      institutions: ARB_PACKS.map((x) => ({ id: x.id, name: x.name, rules: x.rules, effective: x.effective, verified_on: x.verified_on })),
      standing: STANDING_TYPES.map(({ key, label, start_means }) => ({ key, label, start_means })),
      not_covered: NOT_COVERED,
    }),
    /** 本事项里看着像送达文书、还没登记送达的材料。 */
    "services.suggest": (p, id) => {
      const mid = mat(p, id);
      const deps = d.depsOf(id);
      const done = new Set([...listServices(deps, mid).map((s) => s.document_version_id), ...listDeadlines(deps, mid).map((x) => x.document_version_id)]);
      const ours = (deps.db.get<{ c: string | null }>(`SELECT client_name AS c FROM matters WHERE matter_id = ?`, [mid])?.c ?? "").split(/[、,，;；\n]/).map((x) => x.trim()).filter(Boolean);
      const docs = deps.db.all<{ document_version_id: string; filename: string }>(
        `SELECT dv.document_version_id, dv.filename FROM document_versions dv WHERE dv.matter_id = ? ORDER BY dv.created_at DESC LIMIT 200`,
        [mid],
      );
      return {
        items: docs
          .filter((x) => !done.has(x.document_version_id))
          .flatMap((x) => {
            const t = deps.materialText(mid, x.document_version_id) ?? "";
            const g = guessServed(x.filename, t);
            return g && !isOwnFiling(g.doc_type, t, ours) ? [{ ...x, ...g }] : [];
          })
          .slice(0, 20),
      };
    },
    /** 任务里填过、还没登记的日期；给事项编号只看这一件，不给看本人全部进行中的事项。只提示，登记由律师做。 */
    "dates.unregistered": (p, id) => {
      const deps = d.depsOf(id);
      const mids = p?.matter_id
        ? [mat(p, id)]
        : deps.db
            .all<{ m: string }>(
              `SELECT t.matter_id AS m FROM matters t JOIN open_matter_members mm ON mm.matter_id = t.matter_id AND mm.user_id = ? AND mm.removed_at IS NULL WHERE t.tenant_id = ? AND t.lifecycle = 'active'`,
              [id.userId, id.tenantId],
            )
            .map((r) => r.m);
      const seen = new Map<string, RegisteredDates>();
      const registered = (mid: string): RegisteredDates => {
        const was = seen.get(mid);
        if (was) return was;
        const all = listDeadlines(deps, mid);
        const now = { deadlines: all.map((x) => ({ name: x.name, due: x.due })), standing: all.filter((x) => x.category === "standing").map((x) => ({ rule_kind: x.rule_kind ?? null, start: x.start ?? null })), served: listServices(deps, mid).map((x) => x.served_on) };
        seen.set(mid, now);
        return now;
      };
      return { items: unregisteredDates(runsWithDates(deps.db, mids), registered, d.today()) };
    },
    /** 材料显示案子已经走得比登记的阶段靠后：提示一句，改不改由律师点。 */
    "matters.stageHint": (p, id) => {
      const mid = mat(p, id);
      const deps = d.depsOf(id);
      const m = deps.db.get<{ stance: string | null; stage: string | null }>(`SELECT stance, stage FROM matters WHERE matter_id = ?`, [mid]);
      if (!m) return { hint: null };
      const docs = deps.db.all<{ document_version_id: string; filename: string }>(`SELECT document_version_id, filename FROM document_versions WHERE matter_id = ? AND quarantined_at IS NULL ORDER BY created_at DESC LIMIT 200`, [mid]);
      return { hint: stageHint(m, docs.map((x) => ({ ...x, text: (deps.materialText(mid, x.document_version_id) ?? "").slice(0, 400) }))) };
    },
    /** 不写入，只算给律师看。 */
    "services.preview": (p, id) => {
      mat(p, id);
      return { deadlines: deriveDeadlines({ doc_type: String(p?.doc_type ?? ""), served_on: String(p?.served_on ?? ""), foreign: p?.foreign === true, simple: p?.simple === true, institution: p?.institution ?? null }) };
    },
    "services.set": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const before = listDeadlines(deps, mid).map((x) => x.deadline_id);
      const sid = deps.db.tx(() => setService(deps, mid, id.userId, p ?? {}, opts(mid, id)));
      if (p?.remind !== false) sync(mid, id, [...new Set([...before, ...listDeadlines(deps, mid).map((x) => x.deadline_id)])]);
      d.audit(id, "service.registered", mid, sid);
      return { service_id: sid, ...out(mid, id) };
    },
    "services.remove": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const gone = listDeadlines(deps, mid).filter((x) => x.service_id === p?.service_id).map((x) => x.deadline_id);
      deps.db.tx(() => removeService(deps, mid, id.userId, String(p?.service_id ?? "")));
      sync(mid, id, gone);
      d.audit(id, "service.removed", mid, String(p?.service_id ?? ""));
      return out(mid, id);
    },
    "services.blind": (p, id) => {
      const mid = mat(p, id, true);
      const b = blindService(d.depsOf(id), mid, String(p?.service_id ?? ""), id.userId);
      return { ...b, registered_by_name: d.nameOf(b.registered_by, id.tenantId) ?? "同事" };
    },
    "services.check": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const r = deps.db.tx(() => checkService(deps, mid, String(p?.service_id ?? ""), id.userId, p ?? {}, opts(mid, id)));
      d.audit(id, r.match ? "service.confirmed" : "service.mismatch", mid, String(p?.service_id ?? ""));
      return { ...r, board: out(mid, id) };
    },
    "deadlines.standing": (p) => computeStanding(String(p?.rule_kind ?? ""), String(p?.start ?? "")),
    "deadlines.save": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const did = deps.db.tx(() => setDeadline(deps, mid, id.userId, p ?? {}, opts(mid, id)));
      if (p?.remind !== false) sync(mid, id, [did]);
      return { deadline_id: did, ...out(mid, id) };
    },
    "deadlines.close": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      deps.db.tx(() => closeDeadline(deps, mid, id.userId, String(p?.deadline_id ?? ""), String(p?.status ?? ""), p?.note ?? null));
      sync(mid, id, [String(p?.deadline_id ?? "")]);
      return out(mid, id);
    },
    /** 总表带出的提醒按现在的总表对一遍：收到同事的改动后、每轮提醒巡检前由内核调（同事更正、撤销送达时本机没有动作，提醒不会自己跟着改）。 */
    "deadlines.realign": (_p, id) => {
      const deps = d.depsOf(id);
      const by = new Map<string, string[]>();
      for (const r of deps.db.all<{ m: string; x: string }>(`SELECT matter_id AS m, deadline_id AS x FROM reminders WHERE tenant_id = ? AND created_by = ? AND status = 'active' AND deadline_id IS NOT NULL`, [id.tenantId, id.userId])) by.set(r.m, [...(by.get(r.m) ?? []), r.x]);
      for (const [mid, ids] of by) {
        try {
          d.requireMatterAccess(mid, id);
        } catch {
          continue; // 已经不是成员：提醒由成员变更那一套处理
        }
        sync(mid, id, ids);
      }
      return { matters: by.size };
    },
    /** 期限表（xlsx，供导入本所登记系统）与日历文件（ics，留在本机）。 */
    "deadlines.export": (p, id) => {
      const { rows, services } = rowsOf(p, id);
      if (rows.length === 0) throw validation("还没有登记过期限");
      const cal = p?.format === "ics";
      const bytes = cal ? boardIcs(rows, new Date()) : boardXlsx(rows, services);
      const filename = `期限表_${d.today().replace(/-/g, "")}.${cal ? "ics" : "xlsx"}`;
      const saved = p?.save_path ? d.saveTo(String(p.save_path), bytes) : null;
      d.audit(id, "deadlines.exported", p?.matter_id ? String(p.matter_id) : id.tenantId, cal ? "ics" : "xlsx");
      return saved ? { saved: true, filename: saved.name, rows: rows.length } : { filename, rows: rows.length, data_base64: bytes.toString("base64") };
    },
    /** 给客户的告知草稿：按登记的内容拼成一份 Word，和其他文书一样修改、签发、导出对外版。 */
    "services.notice": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const v = view(mid, id).services.find((x) => x.service_id === p?.service_id);
      if (!v || v.blind) throw new DomainError("not_found", "找不到这次送达", 404);
      const m = deps.db.get<{ title: string; client_name: string | null; tenant_id: string }>(`SELECT title, client_name, tenant_id FROM matters WHERE matter_id = ?`, [mid])!;
      const ds = listDeadlines(deps, mid).filter((x) => x.service_id === v.service_id);
      const cn = (t: string): string => t.replace(/^(\d{4})-0?(\d{1,2})-0?(\d{1,2})$/, "$1年$2月$3日");
      const para = (text: string): DocBlock => ({ kind: "p", runs: [{ text }] });
      const blocks: DocBlock[] = [
        { kind: "title", text: "文书送达及期限告知函" },
        para(`${m.client_name ?? "【待填：客户名称】"}：`),
        para(`就${m.title}一案，${v.served_to}已于${cn(v.served_on)}收到${v.doc_label.split(/[（/]/)[0]!.trim()}${v.case_no ? `（案号：${v.case_no}）` : ""}。现将由此产生的期限告知如下：`),
        ...ds.map((x, i) => para(`${i + 1}. ${x.name}：${x.due ? `${cn(x.due)}届满` : "须另行确定"}${x.basis ? `（依据：${x.basis}）` : ""}。`)),
        para("请贵方在上述期限届满前，尽早提供与本案有关的合同、往来函件、付款与交付凭证等材料，并告知对上述文书所述事实的意见。文书载明的期限与上述日期不一致的，以文书载明为准。"),
        para("特此告知。"),
      ];
      const bytes = createStyledDocx(blocks);
      const put = deps.blobs.put(bytes, mid);
      const aid = newId("artifactVersion");
      const filename = "送达及期限告知函.docx";
      deps.db.tx(() => {
        const n = deps.db.get<{ n: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM artifact_versions WHERE matter_id = ? AND kind = 'agent_report' AND audience = 'internal'`, [mid])!.n;
        deps.db.run(
          `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
           VALUES (?,?,?,NULL,'agent_report',?,NULL,'internal','draft',?,?,?,'[]',?,?,?)`,
          [aid, m.tenant_id, mid, n, filename, put.sha256, put.storage_uri, JSON.stringify({ tool: "services.notice", service_id: v.service_id, note: "按送达登记生成，未经模型", draft: { form: "original" } }), id.userId, `notice:${v.service_id}`],
        );
      });
      return { artifact_version_id: aid, filename };
    },

    // ── 待办指派 ──
    "todos.set": (p, id) => {
      const mid = mat(p, id, true);
      const deps = d.depsOf(id);
      const old = p?.todo_id ? listTodos(deps, mid).find((t) => t.todo_id === p.todo_id) : null;
      if (p?.todo_id && !old) throw new DomainError("not_found", "找不到这条待办", 404);
      const text = String(p?.text ?? old?.text ?? "").trim().slice(0, 500);
      if (!text) throw validation("请写要办什么");
      const owner = p?.owner === undefined ? (old?.owner ?? null) : p.owner || null;
      if (owner && !opts(mid, id).isMember(String(owner))) throw validation("只能指派给本事项的成员");
      const due = p?.due === undefined ? (old?.due ?? null) : p.due || null;
      const status = p?.status ?? old?.status ?? "open";
      const tid = old?.todo_id ?? newId("workItem");
      deps.db.tx(() => writeRecord(deps, { matterId: mid, kind: "todo.set", subjectId: tid, author: id.userId, body: { text, owner, due, status } }));
      return { todo_id: tid, ...out(mid, id) };
    },

    /** 首页“期限与待办”：跨事项，只列要本人处理的与近期到期的。 */
    "work.inbox": (p, id) => {
      const deps = d.depsOf(id);
      const today = d.today();
      const days = Math.min(Math.max(Number(p?.days ?? 30) || 30, 1), 366);
      const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
      const items: Record<string, unknown>[] = [];
      for (const mid of active(deps, id, ["deadline.set", "service.set", "todo.set", "issue.ask", "issue.set"])) {
        const matter_title = deps.db.get<{ title: string }>(`SELECT title FROM matters WHERE matter_id = ?`, [mid])?.title ?? "";
        const at = { matter_id: mid, matter_title };
        const b = view(mid, id);
        for (const s of b.services) {
          if (s.blind) items.push({ kind: "check", ...at, service_id: s.service_id, from: d.nameOf(s.author, id.tenantId) ?? "同事", due: null, sort: 0 });
          else if (s.check.state === "mismatch" && (s.author === id.userId || s.check.by === id.userId)) items.push({ kind: "mismatch", ...at, service_id: s.service_id, text: s.doc_label, diff: s.check.diff, due: null, sort: 0 });
        }
        for (const x of b.deadlines) if (!x.blind && x.status === "open" && ((x.due && x.due <= until) || x.due === null)) items.push({ kind: "deadline", ...at, deadline_id: x.deadline_id, text: x.name, due: x.due, overdue: x.due !== null && x.due < today, confirm_state: x.confirm_state, mine: x.owner === null || x.owner === id.userId, sort: 1 });
        for (const t of listTodos(deps, mid)) if (t.status === "open" && (t.owner === id.userId || (t.owner === null && t.author === id.userId))) items.push({ kind: "todo", ...at, todo_id: t.todo_id, text: t.text, due: t.due, overdue: t.due !== null && t.due < today, sort: 1 });
        // 程序性事项：最后时点前 5 个工作日仍待定的每天都在；挂开庭日而开庭日没登记的，列出满 14 天后提醒去登记
        if (members(deps, mid).some((m) => m.user_id === id.userId && WRITE_ROLES.has(m.matter_role))) {
          for (const i of listIssues(deps, mid).filter((x) => x.type === "procedural" && (x.choice === "undecided" || x.choice === "later"))) {
            const def = procDef(i.track, i.proc_key);
            if (!def) continue;
            const hit = b.deadlines.find((x) => !x.blind && x.status === "open" && x.proc_key === i.proc_key) ?? (def.due === "hearing" ? b.deadlines.find((x) => !x.blind && x.status === "open" && /开庭/.test(x.name)) : undefined);
            if (hit?.due) {
              if (workdaysBefore(hit.due, 5) <= today) items.push({ kind: "procedural", ...at, issue_id: i.issue_id, text: i.text, due: hit.due, overdue: hit.due < today, need: "decide", sort: 0 });
            } else if (def.due === "hearing" && Date.now() - Date.parse(i.at) >= 14 * 86_400_000) items.push({ kind: "procedural", ...at, issue_id: i.issue_id, text: i.text, due: null, overdue: false, need: "hearing_date", sort: 0 });
          }
        }
        const ask = askedOf(deps, mid);
        if (ask && ask.to === id.userId) items.push({ kind: "issues", ...at, from: d.nameOf(ask.by, id.tenantId) ?? "同事", text: ask.note, open: listIssues(deps, mid).filter((i) => i.type === "opponent" && i.choice === "undecided").length, due: null, sort: 0 });
      }
      // 任务里填过、期限总表里没有的日期（只有能改这件事项的人看得到，看得到也只是提示）
      // 先筛再列，不截断：截断过的清单会把临近的开庭挤掉，还会让“另有几项没登记”算少（V55 三项复评）
      const writable = new Map<string, boolean>();
      const canWrite = (mid: string): boolean => {
        const was = writable.get(mid);
        if (was !== undefined) return was;
        const now = members(deps, mid).some((m) => m.user_id === id.userId && WRITE_ROLES.has(m.matter_role));
        writable.set(mid, now);
        return now;
      };
      const longAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 45 * 86_400_000).toISOString().slice(0, 10);
      for (const h of (api["dates.unregistered"]!({}, id) as { items: DateHint[] }).items) {
        // 送达日是很久以前的不再在首页提（多半早已答辩、上诉过）；起算日算出来已经届满的登记了也没用。两种在事项页里仍列着
        if (h.kind === "served" && h.date < longAgo) continue;
        const ends = h.kind === "standing" && h.rule_kind ? computeStanding(h.rule_kind, h.date).due : null;
        if (ends !== null && ends < today) continue;
        if (canWrite(h.matter_id)) items.push({ kind: "date", matter_id: h.matter_id, matter_title: h.matter_title, key: h.key, text: h.name, date: h.date, due: h.kind === "stated" ? h.date : ends, overdue: false, sort: 1 });
      }
      // 没有日子的送达提示排在有日子的后面
      const when = (x: Record<string, any>): string => String(x.due ?? (x.kind === "date" ? "9999" : ""));
      items.sort((a, b) => Number(a.sort) - Number(b.sort) || when(a).localeCompare(when(b)));
      return { today, items: items.map(({ sort: _s, ...x }) => x) };
    },
  };
  return api;
}
