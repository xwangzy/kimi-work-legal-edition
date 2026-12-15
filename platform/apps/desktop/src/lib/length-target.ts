/** 目标篇幅与字数差的显示（V55 恢复第 9 项）。字数都由内核数好，这里只写成字。 */
import type { LengthTarget, VersionLength } from "../api-matter-ask.ts";

export const LENGTH_PRESETS = [1000, 2000, 3000, 5000] as const;
export const LENGTH_MIN = 100;
export const LENGTH_MAX = 100_000;

export const n = (x: number): string => x.toLocaleString("en-US").replace(/,/g, " ");

export const targetText = (t: LengthTarget | null | undefined): string => (!t ? "篇幅不限" : t.keep ? "别再变长" : `不超过 ${n(t.max ?? 0)} 字`);

/** 下拉里的一项 ↔ 目标。custom = 自己填。 */
export const targetOf = (v: string): LengthTarget | null => (v === "keep" ? { keep: true } : /^\d+$/.test(v) ? { max: Number(v) } : null);
export const valueOf = (t: LengthTarget | null): string => (!t ? "" : t.keep ? "keep" : String(t.max));

/** 自己填的字数：只收整数，太小太大都说明白。 */
export function customTarget(raw: string): { target: LengthTarget } | { error: string } {
  const s = raw.replace(/[,，\s字]/g, "");
  const k = /^\d+$/.test(s) ? Number(s) : NaN;
  if (!Number.isSafeInteger(k) || k < LENGTH_MIN || k > LENGTH_MAX) return { error: `请填 ${LENGTH_MIN} 到 ${LENGTH_MAX} 之间的字数` };
  return { target: { max: k } };
}

/** “1 240 字，比上一版少 320 字”。没有上一版只写字数；数不出来（不是 Word）不写。 */
export function lengthText(l: VersionLength | null | undefined, o: { short?: boolean } = {}): string {
  if (!l || l.chars === null) return "";
  const d = l.delta;
  const diff = d === null ? "" : d === 0 ? (o.short ? "字数没变" : "，和上一版一样长") : `${o.short ? "" : "，比上一版"}${d > 0 ? "多" : "少"} ${n(Math.abs(d))} 字`;
  return o.short ? `${n(l.chars)} 字${diff ? ` · ${diff}` : ""}` : `${n(l.chars)} 字${diff}`;
}

/** 超过定的篇幅才有一句；在范围内不打扰。 */
export function overText(l: VersionLength | null | undefined): string {
  const c = l?.check;
  if (!c || c.over <= 0 || c.limit === null) return "";
  return c.target.keep ? `定了“别再变长”，多了 ${n(c.over)} 字` : `超过定的 ${n(c.limit)} 字，多 ${n(c.over)} 字`;
}
