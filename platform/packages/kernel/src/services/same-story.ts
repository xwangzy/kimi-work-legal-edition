/**
 * 两段讲的是同一件事（V55 第 25 轮真实任务 m07）：起草时已经写了一段管辖、一段诉讼费的理由，“按已定的写出来”又各写一段，
 * 换了说法、逐句都不相同，句子级的重复检查看不出来。按四字片段的重合度算，只看刚写出来的段落与其他段落。
 *
 * 门槛按 539 份真实成果校过：挨着的两段 0.55、隔开的 0.6；“答辩请求”里的列项本来就要与后文对应，不算。纯函数。
 */
const MIN_LEN = 60;
const ITEM = /^\s*(?:[（(]?[一二三四五六七八九十\d]{1,3}[）)、.．]|合法性[：:])/;
const grams = (s: string): Set<string> => {
  const t = s.replace(/[^\u4e00-\u9fa50-9]/g, "");
  return new Set(Array.from({ length: Math.max(0, t.length - 3) }, (_, i) => t.slice(i, i + 4)));
};
export function sameStory(texts: readonly string[], fresh: (i: number) => boolean): [number, number][] {
  const ps = texts.flatMap((t, i) => (t.trim().length >= MIN_LEN && !ITEM.test(t) ? [{ i, g: grams(t) }] : []));
  const out: [number, number][] = [];
  const used = new Set<number>();
  for (let x = 0; x < ps.length; x++)
    for (let y = x + 1; y < ps.length; y++) {
      const a = ps[x]!, b = ps[y]!;
      if ((!fresh(a.i) && !fresh(b.i)) || used.has(a.i) || used.has(b.i)) continue;
      const small = Math.min(a.g.size, b.g.size);
      if (small === 0) continue;
      let n = 0;
      for (const k of a.g) if (b.g.has(k)) n++;
      if (n / small < (b.i - a.i <= 2 ? 0.55 : 0.6)) continue;
      out.push([a.i, b.i]);
      used.add(a.i).add(b.i);
    }
  return out;
}
