/**
 * 一行说明放不下时换短说明（第 75 批，V49 评审 §4 第 8 条，否决项）：任务页预览上方的说明
 * “预览（排版为近似效果……以 Word 打开为准）”在 1266 / 1203 宽度被省略号截断、也没有悬停全文。
 * 现在量一次全文需要的宽度：放得下写全文；放不下换成短说明（“近似预览 · 以 Word 打开为准”），全文在悬停提示里；
 * 变宽到放得下时换回全文。纯函数，界面里由 ResizeObserver 在宽度变化时调用（components/SafePreview.tsx）。
 */

/**
 * need：全文一行需要的宽度（全文显示时量到的 scrollWidth；还没量过为 0）；avail：说明这一格现在的宽度（clientWidth）。
 * 还没量过时先按全文显示（量过才知道）。
 */
export function noteCompact(need: number, avail: number): boolean {
  if (!(need > 0) || !(avail > 0)) return false;
  return need > avail;
}

/** 预览说明的全文与短说明（Word / Excel / 隔离预览）。 */
export function previewNoteText(kind: "doc" | "sheet" | "html"): { full: string; short: string } {
  if (kind === "sheet") return { full: "预览（排版为近似效果：列宽、合并单元格、对齐与数字格式按原文件显示，公式显示保存时的结果；以 Excel 打开为准）", short: "近似预览 · 以 Excel 打开为准" };
  if (kind === "doc") return { full: "预览（排版为近似效果，修订以绿色插入、红色删除显示；以 Word 打开为准）", short: "近似预览 · 以 Word 打开为准" };
  return { full: "隔离预览：不执行脚本、不加载任何外部资源、链接不可点击。", short: "隔离预览" };
}
