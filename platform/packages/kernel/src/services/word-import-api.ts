/**
 * Word 导回与两版合并的接口（V55 C2、C4）：imports.*、versions.*。
 * 权限与成果页同一个判断；文件从路径读（桌面主进程给的句柄）或直接传内容；审计只记摘要。
 */
import { lstatSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { DomainError, validation } from "@zr-legal/domain";
import type { ConflictChoice } from "@zr-legal/docx-engine";
import type { Identity } from "../identity.ts";
import { commitDraft, draftOf, lineageVersions, type ArtRow } from "./doc-page.ts";
import type { DocPageApiDeps } from "./doc-page-api.ts";
import { cancelImport, importOf, importView, importWord, isHeldArtifact, looksLikeArtifact, mergePreview, mergeVersions, setImport, shareHeld, stageImport, type ImportDeps, type ImportOptions, type Who } from "./word-import.ts";

type Handler = (p: any, id: Identity) => unknown;

const MAX_DOCX = 60 * 1024 * 1024;

export function fileParam(p: any): { filename: string; bytes: Buffer } {
  let bytes: Buffer;
  let filename: string;
  if (p?.path) {
    if (lstatSync(String(p.path)).isSymbolicLink()) throw validation("符号链接不跟随：请选真实文件本身");
    bytes = readFileSync(String(p.path));
    filename = String(p.filename ?? basename(String(p.path)));
  } else if (typeof p?.data_base64 === "string") {
    bytes = Buffer.from(p.data_base64, "base64");
    filename = String(p.filename ?? "未命名.docx");
  } else throw validation("没有收到文件");
  if (bytes.length === 0 || bytes.length > MAX_DOCX) throw validation(bytes.length === 0 ? "这个文件是空的" : "文件太大（上限 60 MB）");
  return { filename, bytes };
}

const who = (v: any): Who | null => (v && typeof v.user_id === "string" && v.user_id ? { user_id: v.user_id } : v && typeof v.name === "string" && v.name.trim() ? { name: v.name } : null);

function optionsOf(v: any): ImportOptions | null {
  const main = who(v?.who);
  if (!main) return null;
  const authors: Record<string, Who> = Object.create(null);
  for (const [k, x] of Object.entries(v?.authors ?? {}).slice(0, 50)) {
    const w = who(x);
    if (w) authors[k] = w;
  }
  return { who: main, authors };
}

function choicesOf(v: any): Record<string, ConflictChoice> {
  const out: Record<string, ConflictChoice> = Object.create(null);
  for (const [k, x] of Object.entries((v ?? {}) as Record<string, any>).slice(0, 2000)) {
    if (x?.take === "mine" || x?.take === "theirs") out[k] = { take: x.take };
    else if (x?.take === "text" && typeof x.text === "string") out[k] = { take: "text", text: x.text };
  }
  return out;
}

export function createWordImportApi(d: DocPageApiDeps & { requireMatterAccess: (matterId: string, who: Identity) => unknown }): Record<string, Handler> {
  const depsOf = (id: Identity): ImportDeps => ({ ...d.depsOf(id), isMember: d.isMember });
  const art = (p: any, id: Identity): ArtRow => {
    const a = d.requireArtifact(String(p?.artifact_version_id ?? ""), id);
    d.requireMatterWriter(a.matter_id, id);
    return a;
  };
  const staged = (p: any, id: Identity) => {
    const deps = depsOf(id);
    const r = importOf(deps, String(p?.import_id ?? ""), id.userId);
    d.requireMatterAccess(r.matter_id, id);
    d.requireMatterWriter(r.matter_id, id);
    return { deps, r };
  };
  const named = (v: Record<string, any>, id: Identity): Record<string, unknown> => ({ ...v, names: Object.fromEntries([...new Set<string>((v.versions ?? []).map((x: any) => x.by))].map((u) => [u, d.nameOf(u, id.tenantId) ?? "同事"])) });

  return {
    /** 选了文件：暂存并返回预览。自己还没保存的改动先合成一版，比对才有确定的“现在的版本”。 */
    "imports.open": (p, id) => {
      const a = art(p, id);
      const deps = depsOf(id);
      const f = fileParam(p);
      return deps.db.tx(() => {
        const latest = lineageVersions(deps, a).at(-1)?.artifact_version_id ?? a.artifact_version_id;
        const mine = draftOf(deps, latest, id.userId);
        if (mine?.running) throw new DomainError("conflict", "AI 正在改这份文书：等它改完，或先停止，再导入", 409, { reason: "running" });
        const saved = mine ? commitDraft(deps, latest, id.userId) : null;
        const r = stageImport(deps, saved?.art ?? a, id.userId, { ...f, external: p?.external === true, ...(p?.base_version_id ? { baseId: String(p.base_version_id) } : {}) });
        return named(importView(deps, r, optionsOf(p?.options)), id);
      });
    },
    "imports.view": (p, id) => {
      const { deps, r } = staged(p, id);
      return named(importView(deps, r, optionsOf(p?.options)), id);
    },
    "imports.set": (p, id) => {
      const { deps, r } = staged(p, id);
      const next = deps.db.tx(() => setImport(deps, r, { ...(p?.base_version_id ? { base_version_id: String(p.base_version_id) } : {}), ...(typeof p?.external === "boolean" ? { external: p.external } : {}) }));
      return named(importView(deps, next, optionsOf(p?.options)), id);
    },
    "imports.apply": (p, id) => {
      const { deps, r } = staged(p, id);
      const options = optionsOf(p?.options);
      if (!options) throw validation("请先说明是谁改的");
      const commentBy = who(p?.comment_by);
      const done = deps.db.tx(() => importWord(deps, r, { options, seen: (Array.isArray(p?.seen) ? p.seen : []).map(String), conflicts: choicesOf(p?.conflicts), ...(commentBy ? { commentBy } : {}) }));
      d.audit(id, "word.import", done.art.artifact_version_id, `${r.external ? "external" : "member"}:${done.art.sha256}`);
      return { artifact_version_id: done.art.artifact_version_id, requests: done.requests, todo: done.todo.length, held: isHeldArtifact(deps, done.art.artifact_version_id) };
    },
    "imports.cancel": (p, id) => {
      const { deps, r } = staged(p, id);
      deps.db.tx(() => cancelImport(deps, r));
      return { ok: true };
    },
    /** 外部回稿：导入者看过后放给同事。 */
    "imports.share": (p, id) => {
      const a = art(p, id);
      const deps = depsOf(id);
      const n = deps.db.tx(() => shareHeld(deps, a));
      if (n > 0) d.audit(id, "word.import.share", a.artifact_version_id, String(n));
      return { shared: n };
    },
    /** 拖进材料区的 Word 是不是某份成果的修改稿。 */
    "imports.match": (p, id) => {
      const mid = String(p?.matter_id ?? "");
      d.requireMatterAccess(mid, id);
      const f = fileParam(p);
      const deps = depsOf(id);
      const m = looksLikeArtifact(deps, mid, f.filename, f.bytes);
      return { match: m && { ...m, filename: deps.restore ? deps.restore(mid, m.filename).text : m.filename } };
    },

    /** 两人各改出一版：以这一版为准时，另一版的改动能不能直接叠上来。 */
    "versions.merge_preview": (p, id) => {
      const a = art(p, id);
      const deps = depsOf(id);
      const list = mergePreview(deps, a.artifact_version_id);
      return { more: list[0]?.more ?? 0, others: list.map(({ other, plan }) => ({ artifact_version_id: other.artifact_version_id, by: other.created_by, by_name: d.nameOf(other.created_by, id.tenantId) ?? "同事", changes: plan.changes, counts: plan.counts, conflicts: plan.conflicts, todo: plan.look.filter((l) => l.todo).length })) };
    },
    "versions.merge": (p, id) => {
      const a = art(p, id);
      const deps = depsOf(id);
      const r = deps.db.tx(() => mergeVersions(deps, a.artifact_version_id, id.userId, new Map(Object.entries(choicesOf(p?.conflicts))), p?.other_id ? String(p.other_id) : null));
      d.audit(id, "draft.merge", r.art.artifact_version_id, r.art.sha256);
      return { artifact_version_id: r.art.artifact_version_id, merged: r.merged, todo: r.todo.length };
    },
  };
}
