/**
 * 成果安全预览（第 04 篇 §5.1 ③）：HTML 产物在无网隔离框架中预览（清洗 + sandbox="" + 注入 CSP）；
 * Markdown/文本产物用安全渲染（只生成元素，不注入 HTML）；其他格式只给下载（下载件交 Office 前由内核剥离外部关系）。
 *
 * 隔离框架按内容摘要换新元素（previewFrameKey，第 62 批 Word 预览空白根因修复）：同一个框架上连改 srcdoc 会让跨进程框架永久不出图。
 * “重新载入预览”同样是换新元素，给万一仍不显示时的人工恢复。
 *
 * V41 第 67 批（工作线 E）：Word 排成浅灰画布上的白色 A4 纸；Excel 按表格排（不套文书纸面），多张工作表在框架外做表签、
 * 框架里一次只放一张表（框架不执行脚本，表签只能在外面；切换表签即换一个新框架，同样不在原框架上改 srcdoc）。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { buildPreviewDoc, previewFrameKey, sandboxWarm, splitSheets, whenSandboxWarm, type PreviewCite } from "../lib/safe-preview.ts";
import { noteCompact, previewNoteText } from "../lib/fit-note.ts";
import { TOKEN_RE } from "../lib/tokens.ts";
import { Markdown } from "./Markdown.tsx";
import "../styles-preview.css";

const UNNAMED_SHEET = "（未命名）";

/**
 * 界面当前明暗（V42 预览画布）：ui-prefs 把结果写在 <html data-theme>；隔离框架里读不到，深色时由这里告诉 buildPreviewDoc 换深色画布。
 * 主题一变 srcDoc 随之变，框架按内容摘要换新元素（不在原框架上改 srcdoc，见 previewFrameKey）。
 */
function subscribeTheme(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined" || typeof document === "undefined") return () => {};
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => mo.disconnect();
}
const uiIsDark = (): boolean => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
function useDarkUi(): boolean {
  return useSyncExternalStore(subscribeTheme, uiIsDark, () => false);
}

/** 表签上的表名：在本机界面还原代号（与正文一样只在本机显示；React 按文字输出，不当 HTML）。 */
function sheetLabel(name: string, map?: Map<string, string | null>): string {
  if (!map || map.size === 0) return name || UNNAMED_SHEET;
  return name.replace(TOKEN_RE, (m) => map.get(m) ?? m) || UNNAMED_SHEET;
}

/**
 * 预览说明一行（第 75 批，V49 评审 §4 第 8 条）：放得下写全文，放不下换短说明（全文在悬停提示里），不再省略号截断。
 * 全文显示时量它要多宽（scrollWidth），宽度变化时（ResizeObserver）比一次；fixed：成果页右侧预览始终用短说明（第 66 批）。
 */
function FitNote({ full, short, fixed }: { full: string; short: string; fixed?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const need = useRef(0);
  const [compact, setCompact] = useState(false);
  // 换了说明（Word ↔ Excel）重新量
  useLayoutEffect(() => {
    need.current = 0;
    setCompact(false);
  }, [full]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (fixed || !el) return;
    const check = () => {
      if (!compact) need.current = el.scrollWidth;
      setCompact(noteCompact(need.current, el.clientWidth));
    };
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fixed, compact, full]);
  return (
    <span ref={ref} className="sp-note-text" title={full}>
      {fixed || compact ? short : full}
    </span>
  );
}

/**
 * 插入后让框架尺寸变一下再复原（第 79 批）：页面刚打开时插入的隔离框架一片空白（载入事件也不到达），
 * 框架尺寸一变（实测宽或高改 1 像素）立刻出图。所以每个预览框架插入后缩 1 像素、两帧后复原（插入后 0.25、1、3、6 秒各一次），律师看不出来。
 */
function nudgeOnMount(f: HTMLIFrameElement | null): void {
  if (f) nudgeFrame(f);
}

function nudgeFrame(f: HTMLIFrameElement): void {
  // 从插入时起算，不等载入事件：页面刚打开时这类框架的载入事件实测不到达；立即变尺寸也无效
  const once = () => {
    if (!f.isConnected) return;
    f.style.width = "calc(100% - 1px)";
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        f.style.width = "";
      }),
    );
  };
  // 页面刚打开时合成要更久才就绪（实测 1 秒时变尺寸仍无效），再补 3 秒、6 秒两次；每次只是一次重排
  for (const ms of [250, 1000, 3000, 6000]) window.setTimeout(once, ms);
}

/** cites：引用角标（v9.4 第 20 批 C-03），见 lib/citation-review.ts previewCites。 */
/** compactNote（第 66 批）：说明收成“近似预览”，完整说法放悬停提示（成果页右侧预览空间小）。 */
export function SafePreview({ filename, text, tokenMap, office, cites, compactNote }: { filename: string; text: string; tokenMap?: Map<string, string | null>; office?: boolean; cites?: PreviewCite[]; compactNote?: boolean }) {
  const lower = filename.toLowerCase();
  // office：内核把 DOCX/XLSX 渲染成的白名单 HTML（修订、批注、表格），同样在隔离框架中显示
  const isHtml = office || lower.endsWith(".html") || lower.endsWith(".htm");
  const isSheet = !!office && /\.xlsx?$/.test(lower);
  const split = useMemo(() => (isSheet ? splitSheets(text) : null), [isSheet, text]);
  // 选中的表签记着属于哪个文件：换了文件回到第一张，同一文件出新版本时留在原来那张
  const [pick, setPick] = useState<{ file: string; i: number }>({ file: filename, i: 0 });
  const count = split?.sheets.length ?? 0;
  const active = count > 0 ? Math.min(pick.file === filename ? pick.i : 0, count - 1) : 0;
  const docHtml = split && count > 0 ? split.head + split.sheets[active]!.html + split.tail : text;
  const dark = useDarkUi();
  const citePrefix = split && active > 0 ? split.sheets.slice(0, active).map((s) => s.html).join("") : "";
  // Word 成果用白色 A4 纸面；Excel 用表格版式；两者都放在预览画布上（深色界面换深色画布，纸与表格仍是白底）
  const srcDoc = useMemo(
    () => (isHtml ? buildPreviewDoc(docHtml, tokenMap, { paper: !!office && !isSheet, sheet: isSheet, ...(office && dark ? { dark: true } : {}), ...(cites ? { cites } : {}), ...(citePrefix ? { citePrefix } : {}) }) : ""),
    [isHtml, docHtml, tokenMap, office, isSheet, dark, cites, citePrefix],
  );
  const frameKey = useMemo(() => previewFrameKey(srcDoc), [srcDoc]);
  const [reloads, setReloads] = useState(0);
  // 第 79 批：隔离框架进程保活就绪后才插预览框架（根因见 lib/safe-preview.ts ensureSandboxKeepAlive）
  const [warm, setWarm] = useState(sandboxWarm);
  useEffect(() => {
    if (!isHtml || warm) return;
    let live = true;
    void whenSandboxWarm(document).then(() => live && setWarm(true));
    return () => {
      live = false;
    };
  }, [isHtml, warm]);
  // 内容稳定后再插框架（第 79 批）：成果页打开时代号表与引用角标先后到达，60 毫秒内换了三个框架，最后一个永不出图。
  // 内容 120 毫秒不变才挂框架，期间只显示画布
  const mountKey = `${frameKey}:${reloads}`;
  const [stable, setStable] = useState<string | null>(null);
  useEffect(() => {
    if (!isHtml) return;
    const t = window.setTimeout(() => setStable(mountKey), 120);
    return () => clearTimeout(t);
  }, [isHtml, mountKey]);
  if (isHtml) {
    const note = previewNoteText(isSheet ? "sheet" : office ? "doc" : "html");
    return (
      <div className={`safe-preview${isSheet ? " sp-is-sheet" : office ? " sp-is-doc" : ""}`}>
        <div className="sp-note">
          <FitNote full={note.full} short={note.short} fixed={!!compactNote} />
          <button type="button" className="btn-link sp-reload" onClick={() => setReloads((n) => n + 1)} title="预览区没有显示内容时，点这里重新载入">
            重新载入预览
          </button>
        </div>
        {split && count > 0 && (
          <div className="sp-sheets" role="tablist" aria-label="工作表">
            {split.sheets.map((s, i) => {
              const label = sheetLabel(s.name, tokenMap);
              return (
                <button key={i} type="button" role="tab" aria-selected={i === active} className={`sp-sheet${i === active ? " on" : ""}`} title={label} onClick={() => setPick({ file: filename, i })}>
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {warm && stable === mountKey ? (
          <iframe key={mountKey} title={filename} sandbox="" srcDoc={srcDoc} referrerPolicy="no-referrer" className="sp-frame" data-frame-key={frameKey} ref={nudgeOnMount} />
        ) : (
          <div className="sp-frame" aria-hidden="true" />
        )}
      </div>
    );
  }
  if (lower.endsWith(".md") || lower.endsWith(".txt") || lower.endsWith(".markdown")) {
    return (
      <div className="safe-preview sp-md">
        <Markdown text={text} tokenMap={tokenMap} {...(cites ? { cites } : {})} />
      </div>
    );
  }
  return <p className="muted">这种文件不能在应用内预览，请下载后用本机软件打开。</p>;
}

/** Office 预览生成失败（内核渲染报错、文件校验不符等）：说清原因并给重试，不再误报“这种文件不能预览”。 */
export function PreviewError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="safe-preview sp-error" role="alert">
      <p>预览没有生成：{message || "没有给出具体原因"}</p>
      <p className="muted">文件本身不受影响，仍可下载；重试一次通常就能显示。</p>
      <button type="button" className="btn" onClick={onRetry}>
        重新生成预览
      </button>
    </div>
  );
}
