/** 签发后另存到律所的文件夹：怎么说（V55 恢复第 8 项）。纯函数。 */
import type { ArchiveCopy, ArchiveForm, ArchiveLayout, ArchiveSettings } from "../api-archive.ts";

export const ARCHIVE_LAYOUT_TEXT: Readonly<Record<ArchiveLayout, string>> = { matter: "每个事项一个文件夹", matter_month: "事项下再按年月", year_matter: "年份下再按事项", flat: "不分事项" };
export const ARCHIVE_FORM_TEXT: Readonly<Record<ArchiveForm, string>> = { internal: "内部稿", external: "对外版" };

/** 分法的下拉：第一项是“按律所建议”（没有建议时写缺省）。 */
export function layoutOptions(s: Pick<ArchiveSettings, "firm_layout">): { value: string; label: string }[] {
  const head = s.firm_layout ? `按本所建议：${ARCHIVE_LAYOUT_TEXT[s.firm_layout]}` : `${ARCHIVE_LAYOUT_TEXT.matter}（缺省）`;
  return [{ value: "", label: head }, ...(Object.keys(ARCHIVE_LAYOUT_TEXT) as ArchiveLayout[]).filter((k) => (s.firm_layout ? true : k !== "matter")).map((k) => ({ value: k, label: ARCHIVE_LAYOUT_TEXT[k] }))];
}

/** 一份的结果：存到哪、没存成为什么。 */
export function copyLine(c: ArchiveCopy): string {
  const f = ARCHIVE_FORM_TEXT[c.form];
  if (c.state === "failed") return `${f}没存成：${c.message || "请重试"}`;
  return `${f}${c.state === "same" ? "已经在那里" : "已存"}：${c.where ?? ""}`;
}
/** 哪几份要再存：没存过的、上次没存成的。 */
export const toRetry = (copies: readonly ArchiveCopy[], forms: readonly ArchiveForm[]): ArchiveForm[] => forms.filter((f) => !copies.some((c) => c.form === f && c.state !== "failed"));
/** 按钮上的字。 */
export function saveLabel(copies: readonly ArchiveCopy[], forms: readonly ArchiveForm[]): string {
  if (copies.some((c) => c.state === "failed")) return "重试";
  return toRetry(copies, forms).length === forms.length ? "存到律所文件夹" : toRetry(copies, forms).length > 0 ? "存其余的" : "再核对一次";
}
