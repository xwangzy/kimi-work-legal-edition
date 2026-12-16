/**
 * 批量同类文书的接口（V55 R-15）。看要是事项成员，读原件、改字段、生成要有写权限；用 AI 读之前先过事项的 AI 使用依据。
 * 不能用 AI 时照样能建一批、照着原件手工填、核对、生成——拦的只是“让 AI 读”。
 */
import { DomainError, validation } from "@zr-legal/domain";
import { assertAi, type AiBlock } from "./ai-block.ts";
import type { Identity } from "../identity.ts";
import { BATCH_MAX, batchSubject, getBatch, listBatches, makeOne, rowsOf, saveBatch, type BatchDeps, type BatchHead, type BatchPool, type RowFull, type Who } from "./batch-docs.ts";
import { FILL_EMPTY_KEYS, groupOfKey, labelOfKey, normalizeInput, partsOfKey, whomOf } from "./batch-fields.ts";
import { writeRecord } from "./work-records.ts";

type Handler = (p: any, id: Identity) => unknown;

export interface BatchApiDeps {
  depsOf: (tenantId: string) => BatchDeps;
  pool: BatchPool;
  requireMatterAccess: (matterId: string, who: Identity) => { matter_id: string };
  requireMatterWriter: (matterId: string, who: Identity) => void;
  /** 现在为什么不能用 AI；能用返回 null（断网只提示，不拦） */
  aiBlock: (matterId: string) => AiBlock | null;
  nameOf: (userId: string, tenantId: string) => string | null;
  audit: (id: Identity, action: string, objectId: string, detail?: string) => void;
}

export function createBatchApi(a: BatchApiDeps): Record<string, Handler> {
  const read = (p: any, id: Identity) => a.requireMatterAccess(String(p?.matter_id ?? ""), id);
  const write = (p: any, id: Identity): Who => {
    const m = read(p, id);
    a.requireMatterWriter(m.matter_id, id);
    return { matterId: m.matter_id, userId: id.userId, tenantId: id.tenantId };
  };
  const stopped = (matterId: string): boolean => {
    const b = a.aiBlock(matterId);
    return !!b && !b.soft;
  };
  const load = (d: BatchDeps, matterId: string, batchId: unknown): { batch: BatchHead; rows: RowFull[] } => {
    const batch = getBatch(d, matterId, String(batchId ?? ""));
    return { batch, rows: rowsOf(d, matterId, batch, a.pool.reading(batch.batch_id)) };
  };
  const view = (matterId: string, id: Identity, batchId: unknown): Record<string, unknown> => {
    const { batch, rows } = load(a.depsOf(id.tenantId), matterId, batchId);
    const name = (u: string | null): string | null => (u ? (a.nameOf(u, id.tenantId) ?? "已离开的成员") : null);
    return {
      batch: { batch_id: batch.batch_id, title: batch.title, by_name: name(batch.by), at: batch.at },
      rows: rows.map(({ row }) => ({ ...row, checked: row.checked && { by_name: name(row.checked.by), at: row.checked.at }, fields: row.fields.map((f) => ({ ...f, by: name(f.by) })), notes: row.notes.map((n) => ({ ...n, by: name(n.by) })) })),
      ai_block: a.aiBlock(matterId),
      max: BATCH_MAX,
    };
  };
  const rowOf = (d: BatchDeps, matterId: string, p: any): { batch: BatchHead; f: RowFull } => {
    const { batch, rows } = load(d, matterId, p?.batch_id);
    const f = rows.find((r) => r.row.document_version_id === String(p?.document_version_id ?? ""));
    if (!f) throw new DomainError("not_found", "这一批里没有这份原件", 404);
    if (f.row.state === "gone") throw new DomainError("conflict", "原件已经移出事项", 409, { reason: "gone" });
    return { batch, f };
  };
  const startRead = (who: Who, batchId: string, docs: string[]): void => {
    assertAi(a.aiBlock(who.matterId), "AI 现在不能读，可以照着原件自己填", "forbidden", 403);
    a.pool.start(who, batchId, docs);
  };
  const edit = (d: BatchDeps, who: Who, batchId: string, docId: string, body: Record<string, unknown>): void =>
    void writeRecord(d, { matterId: who.matterId, kind: "batch.edit", subjectId: batchSubject(batchId, docId), author: who.userId, body });

  return {
    "batches.list": (p, id) => {
      const m = read(p, id);
      const d = a.depsOf(id.tenantId);
      return {
        batches: listBatches(d, m.matter_id).map((b) => {
          const rows = rowsOf(d, m.matter_id, b, a.pool.reading(b.batch_id)).map((x) => x.row);
          const n = (...s: string[]): number => rows.filter((r) => s.includes(r.state)).length;
          // 生成后改过表、又核对好了的：算核对好的，等着重新生成
          const redo = rows.filter((r) => r.state === "stale" && r.checked).length;
          return { batch_id: b.batch_id, title: b.title, by_name: a.nameOf(b.by, id.tenantId), at: b.at, total: rows.length, made: n("made"), checked: n("checked") + redo, reading: n("reading"), unread: n("unread"), failed: n("failed"), open: n("open", "ready", "stale") - redo };
        }),
        ai_block: a.aiBlock(m.matter_id),
        max: BATCH_MAX,
      };
    },
    "batches.view": (p, id) => view(read(p, id).matter_id, id, p?.batch_id),
    /** 建一批；能用 AI 的直接开始读，read=false 或不能用 AI 的只建表，律师自己填。 */
    "batches.create": (p, id) => {
      const who = write(p, id);
      const d = a.depsOf(id.tenantId);
      const batchId = saveBatch(d, who, { title: p?.title, docs: p?.docs });
      a.audit(id, "batches.create", who.matterId, batchId);
      if (p?.read !== false && !stopped(who.matterId)) a.pool.start(who, batchId, getBatch(d, who.matterId, batchId).docs);
      return view(who.matterId, id, batchId);
    },
    /** 改名、加减原件、删掉这一批（已经生成的文书留在成果里）。 */
    "batches.update": (p, id) => {
      const who = write(p, id);
      const d = a.depsOf(id.tenantId);
      const b = getBatch(d, who.matterId, String(p?.batch_id ?? ""));
      const active = p?.active !== false;
      if (!active) a.pool.stop(who.matterId, b.batch_id);
      const docs = active ? (p?.docs ?? b.docs) : b.docs;
      saveBatch(d, who, { batch_id: b.batch_id, title: p?.title ?? b.title, docs, active });
      if (!active) {
        a.audit(id, "batches.remove", who.matterId, b.batch_id);
        return { removed: true };
      }
      const added = (docs as string[]).filter((x) => !b.docs.includes(x));
      if (added.length > 0 && p?.read !== false && !stopped(who.matterId)) a.pool.start(who, b.batch_id, added);
      return view(who.matterId, id, b.batch_id);
    },
    /** 读：缺省是还没读和没读成的；点名的可以重读，律师填过的值留着。 */
    "batches.read": (p, id) => {
      const who = write(p, id);
      const { batch, rows } = load(a.depsOf(id.tenantId), who.matterId, p?.batch_id);
      const want = Array.isArray(p?.docs) ? p.docs.map(String) : null;
      const docs = rows.filter(({ row }) => row.state !== "gone" && (want ? want.includes(row.document_version_id) : row.state === "unread" || row.state === "failed")).map(({ row }) => row.document_version_id);
      if (docs.length === 0) throw validation("没有要读的原件");
      startRead(who, batch.batch_id, docs);
      return view(who.matterId, id, batch.batch_id);
    },
    "batches.stop": (p, id) => {
      const who = write(p, id);
      const b = getBatch(a.depsOf(id.tenantId), who.matterId, String(p?.batch_id ?? ""));
      const stopped = a.pool.stop(who.matterId, b.batch_id);
      return { ...view(who.matterId, id, b.batch_id), stopped };
    },
    /**
     * 改一处。action：set 填值；keep 看过、照用；skip 不写这一项；clear 撤回自己的处理；drop 去掉这一名当事人 / 这笔款；
     * add 加一名当事人或一笔款（key = a / r / m）。empty=true：这个值填到各份还空着的同一项（执行法院、已履行）。
     */
    "batches.field": (p, id) => {
      const who = write(p, id);
      const d = a.depsOf(id.tenantId);
      const action = String(p?.action ?? "");
      const key = String(p?.key ?? "");
      if (p?.empty === true) {
        if (action !== "set" || !FILL_EMPTY_KEYS.has(key)) throw validation("这一项每份不一样，要逐份填");
        const n = normalizeInput(key, String(p?.value ?? ""));
        if ("error" in n) throw validation(n.error);
        const { batch, rows } = load(d, who.matterId, p?.batch_id);
        d.db.tx(() => {
          for (const { row } of rows) if (!row.blank && row.state !== "gone" && row.state !== "reading" && row.fields.some((f) => f.key === key && f.state === "missing")) edit(d, who, batch.batch_id, row.document_version_id, { key, action, value: n.value, was: null });
        });
        return view(who.matterId, id, batch.batch_id);
      }
      const { batch, f } = rowOf(d, who.matterId, p);
      const docId = f.row.document_version_id;
      const field = f.check.fields.find((x) => x.key === key);
      const put = (body: Record<string, unknown>): void => d.db.tx(() => edit(d, who, batch.batch_id, docId, { value: null, was: null, ...whom(body.key as string), ...body }));
      const whom = (k: string): { whom?: string } => ((g) => (g ? { whom: whomOf(f.raw, g) } : {}))(groupOfKey(k));
      if (action === "set") {
        if (!partsOfKey(key)) throw validation("没有这一项");
        const n = normalizeInput(key, String(p?.value ?? ""));
        if ("error" in n) throw validation(n.error, { key });
        put({ key, action, value: n.value });
      } else if (action === "keep") {
        // 认可的是眼前这个值 / 这条提醒：之后变了要重新看
        const note = f.check.notes.find((x) => x.key === key && x.state === "open");
        if (note) put({ key, action, was: note.text });
        else if (field?.can_keep) put({ key, action, was: field.value });
        else throw validation("这一处和原件对不上，请改成原件的写法，或自己填");
      } else if (action === "skip") {
        if (!field?.can_skip) throw validation(`${labelOfKey(key)}是申请书必须写的，不能略过`);
        put({ key, action });
      } else if (action === "clear") {
        if (!partsOfKey(key) && groupOfKey(key) !== key && !key.startsWith("n:")) throw validation("没有这一项");
        put({ key, action });
      } else if (action === "drop") {
        if (groupOfKey(key) !== key || !f.check.fields.some((x) => x.key.startsWith(`${key}.`))) throw validation("没有这一项");
        const side = key[0]!;
        if (side !== "m" && new Set(f.check.fields.filter((x) => x.key.startsWith(side) && groupOfKey(x.key)).map((x) => groupOfKey(x.key))).size < 2) throw validation("至少要留一名");
        put({ key, action });
      } else if (action === "add") {
        if (!["a", "r", "m"].includes(key)) throw validation("没有这一项");
        const used = d.db
          .all<{ payload: string }>(`SELECT payload FROM work_records WHERE matter_id = ? AND subject_id = ? AND kind IN ('batch.read','batch.edit')`, [who.matterId, batchSubject(batch.batch_id, docId)])
          .flatMap((r) => [...r.payload.matchAll(new RegExp(`"key":"${key}(\\d{1,2})`, "g"))].map((m) => Number(m[1])));
        const no = Math.max(key === "m" ? 0 : 1, ...used) + 1;
        if (no > 20) throw validation("这一类加得太多了，请分成两份处理");
        const main = key === "m" ? "amount" : "name";
        const n = normalizeInput(`${key}${no}.${main}`, String(p?.value ?? ""));
        if ("error" in n) throw validation(n.error, { key });
        const label = key === "m" ? normalizeInput(`m${no}.label`, String(p?.label ?? "")) : null;
        if (label && "error" in label) throw validation("这笔款叫什么还没有填", { key });
        d.db.tx(() => {
          if (label && "value" in label) edit(d, who, batch.batch_id, docId, { key: `m${no}.label`, action: "set", value: label.value, was: null, whom: "" });
          edit(d, who, batch.batch_id, docId, { key: `${key}${no}.${main}`, action: "set", value: n.value, was: null, whom: "" });
        });
      } else throw validation("不认识的处理方式");
      return view(who.matterId, id, batch.batch_id);
    },
    /** 这一份核对好了 / 撤回。确认的是律师看到的那一组值（rev），期间有人改过要重新看。 */
    "batches.check": (p, id) => {
      const who = write(p, id);
      const d = a.depsOf(id.tenantId);
      const { batch, f } = rowOf(d, who.matterId, p);
      const on = p?.on !== false;
      if (on) {
        if (f.row.state === "reading") throw new DomainError("conflict", "还在读，读完再核对", 409);
        if (f.row.blank || f.check.open > 0) throw new DomainError("conflict", f.row.blank ? "还没有填" : `还有 ${f.check.open} 处要处理`, 409, { reason: "open" });
        if (p?.rev !== f.state_key) throw new DomainError("conflict", "刚才有改动，请再看一眼", 409, { reason: "changed" });
      }
      d.db.tx(() => void writeRecord(d, { matterId: who.matterId, kind: "batch.check", subjectId: batchSubject(batch.batch_id, f.row.document_version_id), author: who.userId, body: { state: on ? f.state_key : "" } }));
      a.audit(id, on ? "batches.check" : "batches.uncheck", who.matterId, `${batch.batch_id}/${f.row.document_version_id}`);
      return view(who.matterId, id, batch.batch_id);
    },
    /** 生成：缺省是核对好、还没生成的各份；一份出错不影响其他份，原因随结果返回。 */
    "batches.make": (p, id) => {
      const who = write(p, id);
      const d = a.depsOf(id.tenantId);
      const { batch, rows } = load(d, who.matterId, p?.batch_id);
      const want = Array.isArray(p?.docs) ? p.docs.map(String) : null;
      const list = rows.filter(({ row }) => (want ? want.includes(row.document_version_id) : row.checked && row.state !== "made" && !row.doc?.edited));
      if (list.length === 0) throw validation("没有核对好、等着生成的。先核对完再生成");
      const results = list.map((f) => {
        const docId = f.row.document_version_id;
        try {
          const made = makeOne(d, who, batch, f, { over: p?.over === true });
          a.audit(id, "batches.make", who.matterId, made);
          return { document_version_id: docId, artifact_version_id: made, error: null, reason: null };
        } catch (e) {
          return { document_version_id: docId, artifact_version_id: null, error: e instanceof DomainError ? e.message : "没有生成，可以再试一次", reason: e instanceof DomainError ? String(e.detail?.reason ?? e.code) : "error" };
        }
      });
      return { ...view(who.matterId, id, batch.batch_id), results };
    },
  };
}
