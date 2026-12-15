/**
 * 从材料区拖进来的 Word，先在本机比一下：像不像这个事项里某份成果的修改稿（V55 06 §5.3）。
 * 像就问一句“作为新版本导入”还是“当作材料导入”；不像、认不出、读不开都照常当材料，不打扰。
 */
import type { MaterialFile } from "../api.ts";
import { wordImport, type ImportView } from "../api-doc.ts";
import { ask } from "./ask.ts";
import { isWord } from "./doc-page.ts";

/** 一次选了很多份是在整理案卷，逐份比对又慢又烦人：多于这个数就不问。 */
export const OFFER_MAX = 5;

/** 刚选好的导入稿，免得跳到成果页后再取一次。 */
let staged: ImportView | null = null;
export const stageImportView = (v: ImportView): void => {
  staged = v;
};
export const takeStagedImport = (id: string): ImportView | null => {
  const v = staged?.import_id === id ? staged : null;
  if (v) staged = null;
  return v;
};

export const offerText = (filename: string, sure: boolean): { title: string; body: string; yes: string; no: string } => ({
  title: `这${sure ? "是" : "像是"}《${filename.replace(/\.docx$/i, "")}》的修改稿`,
  body: "作为新版本导入：改了哪里会逐处标出来，由你接受或拒绝，原来那一版留着。当作材料导入：只放进材料，稿子不变。",
  yes: "作为新版本导入",
  no: "当作材料导入",
});

/**
 * 返回要继续当材料导入的文件，和导完之后要去的地址（没有选“作为新版本”时为 null）。
 * 一次只带一份去成果页，后面的照常当材料。
 */
export async function offerAsVersion<F extends MaterialFile>(matterId: string, files: ArrayLike<F>): Promise<{ files: F[]; go: string | null; fail?: string }> {
  const all = Array.from(files);
  const words = all.filter((f) => isWord(f.name));
  if (words.length === 0 || words.length > OFFER_MAX) return { files: all, go: null };
  for (const f of words) {
    const m = await wordImport.match(matterId, f).then((r) => r.match).catch(() => null);
    if (!m || !(await ask(offerText(m.filename, m.sure)))) continue;
    const rest = all.filter((x) => x !== f);
    try {
      const v = await wordImport.open(m.artifact_version_id, f);
      stageImportView(v);
      return { files: rest, go: `/doc/${v.artifact_version_id}?import=${v.import_id}` };
    } catch (e) {
      return { files: rest, go: null, fail: `${f.name}：${(e as Error).message}` };
    }
  }
  return { files: all, go: null };
}
