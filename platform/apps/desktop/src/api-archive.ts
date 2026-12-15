/** 签发后另存到律所的文件夹（V55 恢复第 8 项）：archive.*。 */
import { invoke, type SaveRisk } from "./api.ts";

export type ArchiveLayout = "matter" | "matter_month" | "year_matter" | "flat";
export type ArchiveForm = "internal" | "external";
export interface ArchiveSettings {
  dir: string | null;
  name: string | null;
  layout: ArchiveLayout | null;
  firm_layout: ArchiveLayout | null;
  effective: ArchiveLayout;
  auto: boolean;
  sample: string;
}
export interface ArchiveCopy {
  form: ArchiveForm;
  state: "saved" | "same" | "failed";
  where: string | null;
  code: string | null;
  message: string | null;
  at?: string;
}

export const archiveApi = {
  /** 有没有系统的选文件夹对话框（桌面客户端有，网页开发形态没有）。 */
  canPick: (): boolean => !!window.zrKernel?.pickFolder,
  pick: (): Promise<{ handle: string; name: string; risk: SaveRisk | null } | null> => window.zrKernel?.pickFolder?.() ?? Promise.resolve(null),
  settings: () => invoke<ArchiveSettings>("archive.settings"),
  set: (p: { folder_handle?: string; layout?: ArchiveLayout | null; auto?: boolean }) => invoke<ArchiveSettings>("archive.set", p),
  clear: () => invoke<ArchiveSettings>("archive.clear"),
  check: () => invoke<{ ok: boolean; code: string | null; message: string | null }>("archive.check"),
  list: (artifact_version_id: string) => invoke<{ settings: ArchiveSettings; copies: ArchiveCopy[]; forms: ArchiveForm[] }>("archive.list", { artifact_version_id }),
  save: (artifact_version_id: string, forms?: ArchiveForm[]) => invoke<{ results: ArchiveCopy[]; settings: ArchiveSettings }>("archive.save", { artifact_version_id, ...(forms ? { forms } : {}) }),
};
