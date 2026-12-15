/**
 * 篇幅（V55 恢复第 9 项）：一份文书有多少字、比上一版多或少多少、有没有超过律师定的篇幅。
 *
 * - 字数由内核数正文得出，数法同 Word 状态栏的“字数”：一个汉字或全角标点算一个字，连在一起的字母、数字算一个字；不含页眉页脚、批注和已标删除的文字。
 * - 目标只有两种：不超过多少字；别比上一版长。写进任务或这次修改，做完再核对，超出如实显示，不截断、不重做。
 */
import { DomainError } from "@zr-legal/domain";
import { projectDocx } from "@zr-legal/docx-engine";
import type { KernelDb } from "../db.ts";
import { originalBytes, parseManifest, type ArtRow, type PageDeps } from "./doc-page.ts";

export interface LengthTarget {
  /** 不超过多少字 */
  max?: number;
  /** 别比上一版长 */
  keep?: true;
}
export const LENGTH_MIN = 100;
export const LENGTH_MAX = 100_000;

const WIDE = /[⺀-鿿가-힯豈-﫿︰-﹏＀-￯　-〿“”‘’—…·\u{20000}-\u{3ffff}]/gu;

/** 一段文字的字数（同 Word 的“字数”）。纯函数。 */
export function countText(s: string): number {
  const wide = s.replace(/　/g, " ").match(WIDE)?.length ?? 0;
  const rest = s.replace(WIDE, " ").split(/\s+/).filter(Boolean).length;
  return wide + rest;
}

/** 正文字数；不是 Word 的返回 null。 */
export function docxLength(bytes: Buffer): number {
  return projectDocx(bytes).blocks.reduce((n, b) => n + countText(b.text), 0);
}

const cache = new Map<string, number | null>();
/** 一个成果版本的正文字数（真名形态）。同一版本只数一次；读不出来的返回 null，不编一个数。 */
export function versionLength(deps: PageDeps, art: ArtRow): number | null {
  if (!/\.docx$/i.test(art.filename)) return null;
  const k = `${art.artifact_version_id}|${art.sha256}`;
  if (cache.has(k)) return cache.get(k)!;
  let n: number | null = null;
  try {
    n = docxLength(originalBytes(deps, art));
  } catch {
    return null;
  }
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  cache.set(k, n);
  return n;
}

/** 收到的目标篇幅。没给是 null；写错明确拒绝。 */
export function lengthTargetOf(v: unknown): LengthTarget | null {
  if (v === undefined || v === null) return null;
  const o = v as { max?: unknown; keep?: unknown };
  if (typeof v !== "object" || Array.isArray(v)) throw new DomainError("validation", "篇幅设置不对", 422);
  if (o.keep === true && (o.max === undefined || o.max === null)) return { keep: true };
  if (Number.isSafeInteger(o.max) && (o.max as number) >= LENGTH_MIN && (o.max as number) <= LENGTH_MAX && !o.keep) return { max: o.max as number };
  throw new DomainError("validation", `篇幅请填 ${LENGTH_MIN} 到 ${LENGTH_MAX} 之间的字数`, 422, { field: "length_target" });
}

const parseTarget = (v: unknown): LengthTarget | null => {
  try {
    return lengthTargetOf(typeof v === "string" ? JSON.parse(v) : v);
  } catch {
    return null;
  }
};

/** 给模型的一句要求。keep 的上限由内核数好写进去，不让模型自己估。 */
export function lengthLine(t: LengthTarget | null, before: number | null): string {
  const cap = t?.max ?? (t?.keep ? before : null);
  if (t?.keep && cap === null) return "【篇幅】律师要求：这次改完不要比上一版长。加内容的同时删掉可有可无的话；依据、事实和请求不能为了篇幅删掉。\n";
  if (cap === null || cap === undefined) return "";
  return `【篇幅】律师要求：每份文书正文不超过 ${cap} 字${t?.keep ? "（上一版的字数，别再变长）" : ""}。写得紧凑，不要为了篇幅删掉依据、事实和请求；确实写不下的，先保内容，在最后的答复里说明超在哪里。\n`;
}

export interface LengthCheck {
  target: LengthTarget;
  /** 这次的上限（别再变长的，就是上一版的字数）；没有上一版可比的为 null */
  limit: number | null;
  chars: number;
  over: number;
}

/** 按实际字数核对。纯函数。 */
export function checkLength(t: LengthTarget | null, chars: number | null, before: number | null): LengthCheck | null {
  if (!t || chars === null) return null;
  const limit = t.max ?? before;
  return { target: t, limit, chars, over: limit === null ? 0 : Math.max(0, chars - limit) };
}

const runTarget = (db: KernelDb, runId: string | null): LengthTarget | null => {
  if (!runId) return null;
  const r = db.get<{ input_snapshot: string | null }>(`SELECT input_snapshot FROM runs WHERE run_id = ?`, [runId]);
  try {
    return parseTarget(JSON.parse(r?.input_snapshot ?? "{}")?.length_target);
  } catch {
    return null;
  }
};

/** 这一版是照什么篇幅写的：在文书上改出来的看版本自己的登记，助手在任务里写的看任务。 */
export function targetOfVersion(db: KernelDb, art: Pick<ArtRow, "manifest" | "run_id">): LengthTarget | null {
  const m = parseManifest(art);
  return m.saved_by ? parseTarget(m.draft?.length_target) : runTarget(db, art.run_id);
}

export interface VersionLength {
  chars: number | null;
  /** 比它改自的那一版多（正）或少（负）多少字；没有上一版或数不出来为 null */
  delta: number | null;
  check: LengthCheck | null;
}

/** 一串版本的字数、差与核对。上一版 = 改自的那一版（baseline），没有记录的按先后。 */
export function versionLengths(deps: PageDeps, rows: readonly ArtRow[]): VersionLength[] {
  const at = new Map(rows.map((r, i) => [r.artifact_version_id, i]));
  const chars = rows.map((r) => versionLength(deps, r));
  return rows.map((r, i) => {
    const p = r.baseline_id && at.has(r.baseline_id) ? at.get(r.baseline_id)! : i - 1;
    const before = p >= 0 ? chars[p]! : null;
    const now = chars[i]!;
    return { chars: now, delta: now === null || before === null ? null : now - before, check: checkLength(targetOfVersion(deps.db, r), now, before) };
  });
}

/** 任务页、记录里的一份文书：字数、比上一版的差、有没有超过定的篇幅。不是 Word 的不带。 */
export function artifactLength(deps: PageDeps, artifactVersionId: string): { length?: VersionLength } {
  const art = deps.db.get<ArtRow>(`SELECT * FROM artifact_versions WHERE artifact_version_id = ?`, [artifactVersionId]);
  if (!art || art.status === "superseded" || !/\.docx$/i.test(art.filename)) return {};
  const rows = deps.db.all<ArtRow>(`SELECT * FROM artifact_versions WHERE matter_id = ? AND kind = ? AND audience = ? AND lineage IS ? AND status <> 'superseded' AND version <= ? ORDER BY version`, [art.matter_id, art.kind, art.audience, art.lineage, art.version]);
  const r = versionLengths(deps, rows).pop();
  return r && r.chars !== null ? { length: r } : {};
}
