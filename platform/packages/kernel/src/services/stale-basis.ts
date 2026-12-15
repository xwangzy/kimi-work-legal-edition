/**
 * “依据已变”的段落（V55 06 §5.2、§9）：稿子里照旧写着、而它所依据的东西后来变了。只做确定性比对，不调用模型。
 * - 事实：律师把事实改了或驳回了，这一段写的仍是改之前那一条（同一句话，且改掉的日期、金额还在；整条驳回的看是不是在写它）；
 * - 依据：事项里停用的法条、类案，这一段还引着；
 * - 争点：这一段回应的那一项，决定在这段文字写下之后又变了。
 * 律师点“知道了”的不再提示，除非依据又变了一次（state 不同）。
 */
import { createHash } from "node:crypto";
import { factOverlap, specificsOf, textGrams } from "./artifact-facts.ts";
import { artOf, blockKeysOf, lineageVersions, type ArtRow, type PageDeps } from "./doc-page.ts";
import { CHOICE_LABEL, listIssues } from "./matter-record.ts";
import { latestBySubject, listRecords, writeRecord } from "./work-records.ts";

export interface StaleBasis {
  /** 哪里变了，一条一句 */
  reasons: string[];
  state: string;
}
export interface StaleBlock {
  key: string;
  text: string;
  issues: string[] | null;
}

const ITEM = "basis:";
const keysOf = (t: string): Set<string> => new Set(specificsOf(t).map((x) => x.key));
const clip = (t: string, n = 60): string => ([...t].length > n ? `${[...t].slice(0, n).join("")}…` : t);

/** 改动事实时留一条：改之前是怎么写的（事实行只存现在的写法）。 */
export function noteFactChange(deps: PageDeps, p: { matterId: string; userId: string; factId: string; was: string; now: string | null }): void {
  if (p.was.trim() === (p.now ?? "").trim()) return;
  writeRecord(deps, { matterId: p.matterId, kind: "fact.changed", subjectId: p.factId, author: p.userId, body: { was: p.was.slice(0, 2000), now: p.now === null ? null : p.now.slice(0, 2000) } });
}

/** 这一段写的是不是改之前那条事实。 */
export function writesOldFact(block: string, was: string, now: string | null): boolean {
  const sim = factOverlap(textGrams(was), textGrams(block));
  if (now === null) return sim >= 0.5 && [...keysOf(was)].every((k) => keysOf(block).has(k));
  const next = keysOf(now);
  const gone = [...keysOf(was)].filter((k) => !next.has(k));
  const here = keysOf(block);
  // 改的是日期、金额、期限：旧的还在、新的没写上；只改了措辞的不提示
  return sim >= 0.34 && gone.some((k) => here.has(k)) && ![...next].some((k) => !keysOf(was).has(k) && here.has(k));
}

/** 每段文字最近一次改动的时刻：沿版本链看这段从哪一版起就是现在这样。 */
function writtenAt(deps: PageDeps, art: ArtRow): Map<string, string> {
  const out = new Map<string, string>();
  let prev = new Map<string, string>();
  const chain: ArtRow[] = [];
  for (let a: ArtRow | null = art; a && chain.length < 60; a = a.baseline_id ? artOf(deps, a.baseline_id) : null) chain.unshift(a);
  for (const a of chain) {
    const { keys, items } = blockKeysOf(deps, a);
    const cur = new Map(keys.map((k, i) => [k, (items[i] as { text?: string })?.text ?? ""]));
    for (const [k, t] of cur) if (prev.get(k) !== t) out.set(k, a.created_at);
    prev = cur;
  }
  return out;
}

export function staleBasis(deps: PageDeps, art: ArtRow, blocks: readonly StaleBlock[]): Map<string, StaleBasis> {
  const reasons = new Map<string, string[]>();
  const add = (key: string, text: string): void => void reasons.set(key, [...(reasons.get(key) ?? []), text]);
  const since = lineageVersions(deps, art)[0]?.created_at ?? art.created_at;
  const real = (t: string): string => (deps.restore ? deps.restore(art.matter_id, t).text : t);

  const changed = latestBySubject(listRecords<{ was: string; now: string | null }>(deps, art.matter_id, ["fact.changed"]).filter((r) => r.at > since));
  for (const r of changed.values()) {
    const was = real(r.body.was);
    const now = r.body.now === null ? null : real(r.body.now);
    for (const b of blocks) if (b.text.trim() && writesOldFact(b.text, was, now)) add(b.key, now === null ? `事实“${clip(was)}”已被驳回` : `事实改过了。原来：${clip(was)}；现在：${clip(now)}`);
  }
  for (const r of latestBySubject(listRecords<{ name: string; active: boolean }>(deps, art.matter_id, ["authority.set"])).values()) {
    if (r.body.active || r.at <= since) continue;
    const name = real(r.body.name).replace(/\s+/g, "");
    for (const b of blocks) if (name && b.text.replace(/\s+/g, "").includes(name)) add(b.key, `依据“${clip(r.body.name)}”已停用`);
  }
  const late = new Map(listIssues(deps, art.matter_id).filter((i) => i.decided_at && i.decided_at > since).map((i) => [i.issue_id, i]));
  if (late.size > 0 && blocks.some((b) => b.issues?.some((x) => late.has(x)))) {
    const at = writtenAt(deps, art);
    for (const b of blocks)
      for (const id of b.issues ?? []) {
        const i = late.get(id);
        // 已有版本之后新加的段没有时刻：刚写的，不算过时
        if (i && at.has(b.key) && i.decided_at! > at.get(b.key)!) add(b.key, `第 ${i.order} 项“${clip(i.text, 30)}”后来定为：${CHOICE_LABEL[i.choice] ?? i.choice}${i.scope ? `（${clip(i.scope, 30)}）` : ""}`);
      }
  }
  if (reasons.size === 0) return new Map();
  const known = new Map<string, string>();
  const ids = new Set(lineageVersions(deps, art).map((v) => v.artifact_version_id).concat(art.artifact_version_id));
  for (const r of listRecords<{ item: string; state: string; action: string }>(deps, art.matter_id, ["check.mark"])) if (ids.has(r.subject_id) && r.body.item.startsWith(ITEM)) known.set(r.body.item.slice(ITEM.length), r.body.state);
  const out = new Map<string, StaleBasis>();
  for (const [key, list] of reasons) {
    const state = createHash("sha256").update(list.join("\n")).digest("hex").slice(0, 32);
    if (known.get(key) !== state) out.set(key, { reasons: list, state });
  }
  return out;
}

/** “知道了”：这一段照现在的写法留着。 */
export function ackStale(deps: PageDeps, art: ArtRow, userId: string, key: string, state: string): void {
  writeRecord(deps, { matterId: art.matter_id, kind: "check.mark", subjectId: art.artifact_version_id, author: userId, body: { item: ITEM + key, state, action: "explained" } });
}
