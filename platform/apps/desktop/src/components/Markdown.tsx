/**
 * 安全的 Markdown 渲染（只生成 React 元素，不注入 HTML）：标题、段落、列表、引用、代码块、表格、粗体、行内代码。
 * 链接只显示文字（不可点击，不导航、不打开外部浏览器——第 04 篇 §1.2 约束 3）。代号按 tokenMap 还原并淡色标记。
 */
import { Fragment, type ReactNode } from "react";
import { splitTokens } from "../lib/tokens.ts";
import { parseBlocks, type Block } from "../lib/markdown-blocks.ts";
import { factBadgeOf, type PreviewCite } from "../lib/safe-preview.ts";
import { scanMarks } from "../lib/cite-scan.ts";

/** cites：成果里的引用角标（v9.4 第 20 批 C-03）——第 n 次出现的引用后加角标，颜色与悬停说明由调用方给。 */
export function Markdown({ text, tokenMap, cites }: { text: string; tokenMap?: Map<string, string | null>; cites?: PreviewCite[] }) {
  const blocks = parseBlocks(text);
  const cx: CiteCx | undefined = cites && cites.length > 0 ? { cites, seen: new Map(), raws: [...new Set(cites.map((c) => c.raw))].sort((a, b) => b.length - a.length) } : undefined;
  return <div className="md">{blocks.map((b, i) => renderBlock(b, i, tokenMap, cx))}</div>;
}

interface CiteCx {
  cites: PreviewCite[];
  seen: Map<string, number>;
  raws: string[];
  /** 第 75 批（D-332）：当前段落里对上的事实（渲染段落时收集，渲染完按段加右上角角标）。 */
  facts?: { fact: "confirmed" | "proposed"; title: string }[];
}

/** 段落级渲染：先渲染行内（同时收集本段事实），有事实时在段首加一枚右上角角标（浮在右上，不压正文）。 */
function withFactBadge(cx: CiteCx | undefined, render: () => ReactNode): { body: ReactNode; cls?: string } {
  if (!cx) return { body: render() };
  cx.facts = [];
  const body = render();
  const b = factBadgeOf(cx.facts);
  cx.facts = undefined;
  if (!b) return { body };
  return {
    body: (
      <>
        <span className={`fact-badge fact-badge-${b.status}`} title={b.title}>
          {b.label}
        </span>
        {body}
      </>
    ),
    cls: `fact-block fact-block-${b.status}`,
  };
}

function renderBlock(b: Block, key: number, map?: Map<string, string | null>, cx?: CiteCx): ReactNode {
  switch (b.t) {
    case "h": {
      const Tag = (["h3", "h3", "h4", "h5"] as const)[b.level - 1] ?? "h5";
      return <Tag key={key}>{inline(b.text, map, cx)}</Tag>;
    }
    case "p": {
      const r = withFactBadge(cx, () => inline(b.text, map, cx));
      return <p key={key} className={r.cls}>{r.body}</p>;
    }
    case "ul":
      return <ul key={key}>{b.items.map((it, i) => item(i, it, map, cx))}</ul>;
    case "ol":
      // 保留原文起始编号（第 71 批第二轮）：流式半截与被段落隔开的列表都按原文编号
      return <ol key={key} start={b.start !== 1 ? b.start : undefined}>{b.items.map((it, i) => item(i, it, map, cx))}</ol>;
    case "quote": {
      const r = withFactBadge(cx, () => inline(b.text, map, cx));
      return <blockquote key={key} className={r.cls}>{r.body}</blockquote>;
    }
    case "code":
      countCites(b.text, cx);
      return <pre key={key}><code>{b.text}</code></pre>;
    case "hr":
      return <hr key={key} />;
    case "table":
      return (
        <div className="md-table" key={key}>
          <table className="data">
            <thead><tr>{b.head.map((h, i) => <th key={i}>{inline(h, map, cx)}</th>)}</tr></thead>
            <tbody>
              {b.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) => {
                    const f = withFactBadge(cx, () => inline(c, map, cx));
                    return <td key={j} className={f.cls}>{f.body}</td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
  }
}

function item(i: number, text: string, map: Map<string, string | null> | undefined, cx: CiteCx | undefined): ReactNode {
  const r = withFactBadge(cx, () => inline(text, map, cx));
  return <li key={i} className={r.cls}>{r.body}</li>;
}

/** 行内：`代码`、**粗体**、[文字](链接 → 只显示文字)、代号还原。 */
function inline(text: string, map?: Map<string, string | null>, cx?: CiteCx): ReactNode {
  const parts: ReactNode[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) parts.push(<Fragment key={k++}>{withCites(text.slice(last, at), map, cx)}</Fragment>);
    // 代码与链接文字不加角标，但照样数出现次数（复核 Q3-04）
    if (m[1] !== undefined) {
      countCites(m[1], cx);
      parts.push(<code key={k++}>{tokens(m[1], map)}</code>);
    }
    else if (m[2] !== undefined) parts.push(<strong key={k++}>{withCites(m[2], map, cx)}</strong>);
    else {
      countCites(m[3] ?? "", cx);
      parts.push(<span key={k++} className="md-link" title={m[4]}>{tokens(m[3] ?? "", map)}</span>);
    }
    last = at + m[0].length;
  }
  if (last < text.length) parts.push(<Fragment key={k++}>{withCites(text.slice(last), map, cx)}</Fragment>);
  return parts;
}

/** 只数出现次数、不加角标（代码、链接文字；复核 Q3-04：编号与内核一致）。 */
function countCites(text: string, cx: CiteCx | undefined): void {
  if (cx) scanMarks(text, cx.raws, cx.seen);
}

/** 文字段里的引用后加角标（按出现先后数第几次，与内核编号一致，见 lib/cite-scan.ts scanMarks）；没有角标时同 tokens。 */
function withCites(text: string, map: Map<string, string | null> | undefined, cx: CiteCx | undefined): ReactNode {
  if (!cx || !cx.raws.some((r) => text.includes(r))) return tokens(text, map);
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const h of scanMarks(text, cx.raws, cx.seen)) {
    const c = cx.cites.find((x) => x.raw === h.raw && x.nth === h.nth);
    if (c?.fact) {
      // 第 75 批（D-332）：事实不在日期后加上标——日期加细虚下划线，状态由段落右上角角标说
      out.push(<Fragment key={k++}>{tokens(text.slice(last, h.start), map)}</Fragment>);
      out.push(<span key={k++} className={`fact-at fact-at-${c.fact}`}>{text.slice(h.start, h.end)}</span>);
      cx.facts?.push({ fact: c.fact, title: c.title });
      last = h.end;
      continue;
    }
    out.push(<Fragment key={k++}>{tokens(text.slice(last, h.end), map)}</Fragment>);
    if (c) out.push(<sup key={k++} className={`cite-mark cite-tone-${c.tone}`} title={c.title}>{c.mark}</sup>);
    last = h.end;
  }
  out.push(<Fragment key={k++}>{tokens(text.slice(last), map)}</Fragment>);
  return out;
}

export function tokens(text: string, map?: Map<string, string | null>): ReactNode {
  if (!map || map.size === 0) return text;
  return splitTokens(text, map).map((s, i) =>
    s.kind === "text" ? (
      <Fragment key={i}>{s.text}</Fragment>
    ) : s.value ? (
      <span key={i} className="tok-restored" title={`代号 ${s.token}：真名只在你的电脑上显示`}>{s.value}</span>
    ) : (
      <span key={i} className="tok-raw" title="未能还原的代号（未知或冲突代号不还原）">{s.token}</span>
    ),
  );
}
