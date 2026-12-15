/**
 * 两版之间的段落对齐（V55 B1a 稳定段落键、C2 三方比对、对外修订稿共用）。
 *
 * 先认完全相同的段落（最长公共子序列），再在中间的空档里按相似度顺序配对（不交叉）；配不上的算新增或删除。
 * 表格格子短、改一个数字就认不出，位置相同（同表同行同列）的给足相似度。
 */
import { sha256Hex } from "@zr-legal/domain";
import { BLOCK_RULE_VERSION, projectDocx, type BlockView, type DocProjection } from "./tracked.ts";

export interface AlignItem {
  text: string;
  /** 表格格子的位置（“2-3-1”），正文段落为 null */
  slot?: string | null;
}

const norm = (s: string): string => s.replace(/[\s　]+/g, "");

/** 二元字组的 Dice 系数（0～1）；不足两个字的按全等算。 */
export function textSimilarity(a: string, b: string): number {
  const x = norm(a);
  const y = norm(b);
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const bag = new Map<string, number>();
  for (let i = 0; i < x.length - 1; i++) bag.set(x.slice(i, i + 2), (bag.get(x.slice(i, i + 2)) ?? 0) + 1);
  let hit = 0;
  for (let i = 0; i < y.length - 1; i++) {
    const g = y.slice(i, i + 2);
    const n = bag.get(g) ?? 0;
    if (n > 0) {
      hit++;
      bag.set(g, n - 1);
    }
  }
  return (2 * hit) / (x.length + y.length - 2);
}

const THRESHOLD = 0.5;

/** b 的每一项对应 a 的哪一项（对不上为 null）；结果保持次序，不交叉。 */
export function alignItems(a: readonly AlignItem[], b: readonly AlignItem[]): (number | null)[] {
  const out: (number | null)[] = b.map(() => null);
  const A = a.map((x) => norm(x.text));
  const B = b.map((x) => norm(x.text));
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) out[head] = head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) {
    out[B.length - 1 - tail] = A.length - 1 - tail;
    tail++;
  }
  const exact: [number, number][] = [];
  const n = A.length - head - tail;
  const m = B.length - head - tail;
  if (n > 0 && m > 0 && n * m <= 16_000_000) {
    const L: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    // 空段落不作锚点：一份文书里空段很多，拿它们对齐会把两边的正文错开
    const eq = (i: number, j: number) => A[head + i] !== "" && A[head + i] === B[head + j];
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = eq(i, j) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    for (let i = 0, j = 0; i < n && j < m; ) {
      if (eq(i, j)) exact.push([head + i++, head + j++]);
      else if (L[i + 1]![j]! >= L[i]![j + 1]!) i++;
      else j++;
    }
  }
  for (const [i, j] of exact) out[j] = i;
  let pi = head;
  let pj = head;
  for (const [i, j] of [...exact, [A.length - tail, B.length - tail] as [number, number]]) {
    fillGap(a, b, A, B, pi, i, pj, j, out);
    pi = i + 1;
    pj = j + 1;
  }
  return out;
}

function fillGap(a: readonly AlignItem[], b: readonly AlignItem[], A: string[], B: string[], a0: number, a1: number, b0: number, b1: number, out: (number | null)[]): void {
  const n = a1 - a0;
  const m = b1 - b0;
  if (n <= 0 || m <= 0) return;
  const score = (i: number, j: number): number => {
    const x = a[a0 + i]!;
    const y = b[b0 + j]!;
    if (!!x.slot !== !!y.slot) return 0;
    if (A[a0 + i] === "" || B[b0 + j] === "") return A[a0 + i] === B[b0 + j] ? 0.01 : x.slot && x.slot === y.slot ? 0.55 : 0;
    const s = textSimilarity(x.text, y.text);
    if (s >= THRESHOLD) return s;
    return x.slot && x.slot === y.slot ? 0.55 : 0;
  };
  if (n * m > 250_000) {
    let i = 0;
    for (let j = 0; j < m && i < n; j++) for (let k = i; k < Math.min(n, i + 40); k++) if (score(k, j) >= THRESHOLD) { out[b0 + j] = a0 + k; i = k + 1; break; }
    return;
  }
  const S: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sc: Float64Array[] = Array.from({ length: n }, (_x, i) => Float64Array.from({ length: m }, (_y, j) => score(i, j)));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) S[i]![j] = Math.max(S[i + 1]![j]!, S[i]![j + 1]!, sc[i]![j]! > 0 ? sc[i]![j]! + S[i + 1]![j + 1]! : 0);
  for (let i = 0, j = 0; i < n && j < m; ) {
    const v = S[i]![j]!;
    if (sc[i]![j]! > 0 && Math.abs(v - (sc[i]![j]! + S[i + 1]![j + 1]!)) < 1e-9) out[b0 + j++] = a0 + i++;
    else if (Math.abs(v - S[i + 1]![j]!) < 1e-9) i++;
    else j++;
  }
}

const slotOf = (b: BlockView): string | null => (b.cell ? `${b.cell.table}-${b.cell.row}-${b.cell.col}` : null);
/** 一段用来对齐的文字：现在看到的；整段标为删除的用删除前的。 */
const bodyOf = (b: BlockView): string => b.text || b.base;
export const alignItemsOf = (p: DocProjection): AlignItem[] => p.blocks.map((b) => ({ text: bodyOf(b), slot: slotOf(b) }));

/** 根版本的段落键：版本文件摘要加序号。同一份文件怎么重建都得到同样的键。 */
export function rootBlockKeys(fileSha: string, count: number): string[] {
  return Array.from({ length: count }, (_x, i) => keyFor(fileSha, i));
}
const keyFor = (fileSha: string, i: number): string => `b${sha256Hex(`${fileSha}:${i}`).slice(0, 14)}`;

/** 子版本的段落键：对得上父版本的沿用父版本的键，新段落取新键。 */
export function childBlockKeys(parent: { items: readonly AlignItem[]; keys: readonly string[] }, child: { items: readonly AlignItem[]; fileSha: string }): string[] {
  const map = alignItems(parent.items, child.items);
  return map.map((i, j) => (i === null ? keyFor(child.fileSha, j) : parent.keys[i]!));
}

/** 一份文件的投影与键（没有父版本时是根）。 */
export function keyedProjection(docx: Buffer, parent?: { items: readonly AlignItem[]; keys: readonly string[] } | undefined): { projection: DocProjection; keys: string[]; items: AlignItem[]; rule: number } {
  const projection = projectDocx(docx);
  const items = alignItemsOf(projection);
  const sha = sha256Hex(docx);
  return { projection, items, keys: parent ? childBlockKeys(parent, { items, fileSha: sha }) : rootBlockKeys(sha, items.length), rule: BLOCK_RULE_VERSION };
}
