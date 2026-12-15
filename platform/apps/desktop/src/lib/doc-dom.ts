/** 成果页正文里一段的 DOM：画出增删标记、读回现在的文字、光标位置与字数互换。只在浏览器里用。 */
import type { Piece } from "./doc-page.ts";

export function paint(el: HTMLElement, pieces: readonly Piece[], selected: string | null): void {
  const f = document.createDocumentFragment();
  for (const p of pieces) {
    if (!p.mark && !p.locked && !p.hole && !p.b && !p.i && !p.u) {
      f.append(p.t);
      continue;
    }
    const s = document.createElement("span");
    s.textContent = p.t;
    s.className = [p.mark ? `dm dm-${p.mark} o-${p.origin}` : "", p.mark && p.change === selected ? "on" : "", p.hole ? "doc-hole" : "", p.b ? "doc-strong" : "", p.i ? "doc-em" : "", p.u ? "doc-ul" : ""].filter(Boolean).join(" ");
    if (p.change && p.origin !== "self") s.dataset.c = p.change;
    if (p.gone) s.dataset.gone = "1";
    if (p.locked) s.dataset.lock = "1";
    if (p.hole) s.dataset.hole = "1";
    if (p.locked || p.gone) s.contentEditable = "false";
    f.append(s);
  }
  // 空段也要放得下光标
  if (pieces.length === 0) f.append("");
  el.replaceChildren(f);
}

const gone = (n: Node | null, root: Node): boolean => {
  for (let x: Node | null = n; x && x !== root; x = x.parentNode) if ((x as HTMLElement).dataset?.gone) return true;
  return false;
};
function* texts(root: Node): Generator<Text> {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n; n = w.nextNode()) if (!gone(n, root)) yield n as Text;
}
/** 现在的正文（不含被删的字）。 */
export function textOf(el: HTMLElement): string {
  let t = "";
  for (const n of texts(el)) t += n.data;
  return t.replace(/[\r\n]+/g, "").replace(/ /g, " ");
}
/** 光标在正文的第几个字后面；不在这一段里返回 null。 */
export function offsetOf(el: HTMLElement, node: Node | null, offset: number): number | null {
  if (!node || !el.contains(node)) return null;
  const r = document.createRange();
  r.selectNodeContents(el);
  r.setEnd(node, offset);
  let n = 0;
  for (const t of texts(el)) {
    if (t === r.endContainer) return n + r.endOffset;
    if (r.comparePoint(t, 0) > 0) break;
    n += t.data.length;
  }
  return n;
}
export function caretOffset(el: HTMLElement): { from: number; to: number } | null {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0) return null;
  const r = s.getRangeAt(0);
  const from = offsetOf(el, r.startContainer, r.startOffset);
  const to = offsetOf(el, r.endContainer, r.endOffset);
  return from === null || to === null ? null : { from, to };
}
export function setCaret(el: HTMLElement, at: number | "end"): void {
  const s = window.getSelection();
  if (!s) return;
  const r = document.createRange();
  let left = at === "end" ? Number.POSITIVE_INFINITY : at;
  let placed = false;
  for (const t of texts(el)) {
    if (t.parentElement?.closest("[data-lock]") && el.contains(t.parentElement.closest("[data-lock]"))) {
      if (left <= t.data.length && left !== 0) {
        r.setStartAfter(t.parentElement.closest("[data-lock]")!);
        placed = true;
        break;
      }
      left -= t.data.length;
      continue;
    }
    if (left <= t.data.length) {
      r.setStart(t, left);
      placed = true;
      break;
    }
    left -= t.data.length;
  }
  if (!placed) {
    r.selectNodeContents(el);
    r.collapse(false);
  }
  r.collapse(true);
  s.removeAllRanges();
  s.addRange(r);
}
/** 这次按键会动到别人还没处理的修改。 */
export function hitsLocked(el: HTMLElement, ranges: readonly StaticRange[]): boolean {
  for (const sr of ranges) {
    const r = document.createRange();
    try {
      r.setStart(sr.startContainer, sr.startOffset);
      r.setEnd(sr.endContainer, sr.endOffset);
    } catch {
      continue;
    }
    if (r.collapsed) continue;
    for (const l of el.querySelectorAll("[data-lock]")) if (r.intersectsNode(l)) {
      // 只是边挨着边不算
      const x = document.createRange();
      x.selectNodeContents(l);
      if (r.compareBoundaryPoints(Range.END_TO_START, x) < 0 && r.compareBoundaryPoints(Range.START_TO_END, x) > 0) return true;
    }
  }
  return false;
}
/** 光标在这一段的第一行 / 最后一行：再按上下键就到另一段。 */
export function atEdge(el: HTMLElement, dir: -1 | 1): boolean {
  const s = window.getSelection();
  if (!s || s.rangeCount === 0) return false;
  const r = s.getRangeAt(0).cloneRange();
  const c = r.getClientRects()[0] ?? r.startContainer.parentElement?.getBoundingClientRect();
  if (!c) return true;
  const all = document.createRange();
  all.selectNodeContents(el);
  const rs = [...all.getClientRects()].filter((x) => x.width > 0);
  if (rs.length === 0) return true;
  const top = Math.min(...rs.map((x) => x.top));
  const bottom = Math.max(...rs.map((x) => x.bottom));
  return dir < 0 ? c.top - top < c.height * 0.8 : bottom - c.bottom < c.height * 0.8;
}
