/**
 * 材料勾选与添加（第 66 批 D1）：一个事项的材料清单（可勾选或只列）+ 选择文件 + 拖放 + 逐份进度与逐条结果。
 * 首页“@ 材料”、开始面板、事项页、追问“补充材料”用同一个组件，外观与开始面板的材料清单一致（styles-materials-picker.css）。
 *
 * 用法（调用方负责真正导入，组件只管交互）：
 *   <MaterialPicker
 *     matterTitle={matter.title}
 *     documents={visibleMaterials(docs)}                     // 建议先按统一口径过滤；组件内部再去掉已移除/已隔离的
 *     selected={ids} onToggle={(id, on) => ...}            // 可选：不传则只列不勾
 *     onImport={(f) => api.importMaterial(matterId, f)}    // 可选：逐份调用，返回 materials.import 的结果（含 duplicate）；抛错即这份失败
 *     onImported={(outcomes) => reload()}                  // 一批处理完：刷新材料列表
 *   />
 * 有 onToggle 时，导入成功（含“已在本事项，未重复保存”）的那份自动勾上（autoSelect={false} 可关）。
 * onMount（可选）：多一个“只引用、不复制”入口（事项页用）。showList={false}：只要添加区与结果，不列清单。
 */
import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { MATERIAL_ACCEPT, pickMaterialFolder, pickMaterials, planMaterialImports, type MaterialFile, type MaterialImportResult } from "../api.ts";
import { Icon } from "./Icons.tsx";
import { FileTypeIcon } from "./ArtifactRow.tsx";
import { importFailText } from "../lib/errors.ts";
import { importResultText, materialOrigin, MATERIAL_ORIGIN_LABELS, supersededIds, type MaterialLike } from "../lib/material-folder.ts";
import { countProgress } from "../lib/waiting.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { offerAsVersion } from "../lib/word-offer.ts";
import { nav } from "../App.tsx";
import "../styles-materials-picker.css";

const ROLE_TEXT: Record<string, string> = { ours: "我方", theirs: "对方", reference: "参考" };

export interface PickerDoc extends MaterialLike {
  role?: string | null;
  created_at?: string;
}

/** 一份文件的处理结果：ok 为 false 时 text 是说明原因的一句话。 */
export interface ImportOutcome {
  name: string;
  ok: boolean;
  duplicate?: boolean;
  text: string;
  result?: MaterialImportResult;
}

export interface MaterialPickerProps {
  /** 目标事项名：写在添加区与空态里，律师知道文件进哪个事项。 */
  matterTitle: string;
  /** 第 78 批：目标事项编号——有它才能成批导入文件夹与 .zip 压缩包（逐份仍走 onImport 同一口径的 materials.import）。 */
  matterId?: string | null;
  /** 第 73 批：团队共享事项的存入说明补半句“也会加密同步到加进来的同事电脑上”。 */
  sharedNote?: string | null;
  documents: PickerDoc[];
  selected?: string[];
  onToggle?: (documentVersionId: string, on: boolean) => void;
  /** 第 78 批：全选 / 清空一次改多份（不传则逐份调 onToggle——调用方的 onToggle 须用函数式更新）。 */
  onToggleMany?: (documentVersionIds: string[], on: boolean) => void;
  /** 逐份导入（组件按顺序一份一份调）。返回值用于结果一句话与自动勾选。 */
  onImport?: (file: MaterialFile) => Promise<MaterialImportResult>;
  /** 只引用、不复制（materials.mount）。 */
  onMount?: (file: MaterialFile) => Promise<MaterialImportResult>;
  /** 一批处理完（不论成败）。 */
  onImported?: (outcomes: ImportOutcome[]) => void;
  autoSelect?: boolean;
  /** 紧凑：清单矮一些、添加区只留一行（弹层与追问里用）。 */
  compact?: boolean;
  showList?: boolean;
  disabled?: boolean;
  /** 清单下方的一句说明（例如勾选范围）。 */
  hint?: ReactNode;
  /** 每行右侧的附加内容（例如用途标签）。 */
  rowExtra?: (d: PickerDoc) => ReactNode;
  /**
   * 第 67 批（首页上传菜单）：dropZone="root" 时整个组件都接拖放（拖入时整块高亮），有材料时不再显示虚线添加框——
   * 上传入口由调用方放在标题栏（经 openRef 打开本组件的选择文件，进度与结果仍在本组件里显示）。缺省 "box" 与原来相同。
   */
  dropZone?: "box" | "root";
  openRef?: MutableRefObject<(() => void) | null>;
  /** 材料页用：拖进来的 Word 像某份成果的修改稿时，问一句要不要作为新版本导入（V55 06 §5.3）。 */
  offerVersion?: boolean;
}

export function MaterialPicker(p: MaterialPickerProps) {
  const docs = p.documents.filter((d) => !d.quarantined_at);
  const old = supersededIds(p.documents);
  const selected = p.selected ?? [];
  const showList = p.showList ?? true;
  const fileRef = useRef<HTMLInputElement>(null);
  const mountRef = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<{ i: number; total: number; name: string } | null>(null);
  const [outcomes, setOutcomes] = useState<ImportOutcome[]>([]);
  const disabled = !!p.disabled || !!busy;
  // 第 66 批第二轮（独立评审 R2-5）：材料多于 8 份时给一个筛选框（按文件名；勾过的总是留在列表里）
  const [q, setQ] = useState("");
  const qq = q.trim().toLowerCase();
  const listed = qq ? docs.filter((d) => d.filename.toLowerCase().includes(qq) || selected.includes(d.document_version_id)) : docs;

  const run = async (files: FileList | MaterialFile[] | null, mode: "import" | "mount") => {
    const fn = mode === "import" ? p.onImport : p.onMount;
    if (!fn || !files || files.length === 0 || busy) return;
    const out: ImportOutcome[] = [];
    const picked = new Set(selected);
    setOutcomes([]);
    // 第 78 批：文件夹与 .zip 压缩包先在本机展开成逐份清单（只引用不复制的不展开）
    setBusy({ i: 0, total: 0, name: "" });
    const offer = p.offerVersion && p.matterId && mode === "import" ? await offerAsVersion(p.matterId, files as ArrayLike<MaterialFile>) : null;
    if (offer?.fail) out.push({ name: "", ok: false, text: offer.fail });
    const plan =
      mode === "import"
        ? await planMaterialImports(p.matterId, offer?.files ?? files, fn, (name) => setBusy({ i: 0, total: 0, name: `正在展开《${name}》…` }))
        : { jobs: Array.from(files as ArrayLike<MaterialFile>).map((f) => ({ name: f.name, run: () => fn(f) })), skipped: [], notes: [] as string[], done: () => {} };
    for (const s of plan.skipped) out.push({ name: s.name, ok: false, text: `${s.name}：${s.reason}` });
    for (const n of plan.notes) out.push({ name: "", ok: false, text: n });
    try {
      for (const [i, job] of plan.jobs.entries()) {
        setBusy({ i: i + 1, total: plan.jobs.length, name: job.name });
        try {
          const r = await job.run();
          const text = mode === "mount" ? `已关联（只读引用原文件，不复制），${Number(r.chars ?? 0).toLocaleString()} 字` : importResultText(job.name, r);
          out.push({ name: job.name, ok: true, duplicate: !!r.duplicate, text, result: r });
          if (p.onToggle && (p.autoSelect ?? true) && r.document_version_id && !picked.has(r.document_version_id)) {
            picked.add(r.document_version_id);
            p.onToggle(r.document_version_id, true);
          }
        } catch (e) {
          out.push({ name: job.name, ok: false, text: importFailText(job.name, (e as Error).message) });
        }
        if (plan.jobs.length <= 60 || i % 10 === 9 || i === plan.jobs.length - 1) setOutcomes([...out]);
      }
      setOutcomes([...out]);
    } finally {
      plan.done();
      setBusy(null);
      p.onImported?.(out);
      // 第 75 批：导入完成广播一次数据变更（上手进度、侧栏等即时刷新，不等定时）
      if (out.some((o) => o.ok !== false)) notifyDataChanged();
      if (offer?.go) nav(offer.go);
    }
  };

  const rootDrop = p.dropZone === "root";
  useEffect(() => {
    if (!p.openRef) return;
    p.openRef.current = p.onImport && !disabled ? () => void pickMaterials(fileRef.current, (f) => run(f, "import")) : null;
    return () => {
      if (p.openRef) p.openRef.current = null;
    };
  });
  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      if (!disabled) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setOver(false);
      if (!disabled && e.dataTransfer.files.length > 0) void run(e.dataTransfer.files, p.onImport ? "import" : "mount");
    },
  };
  const showBox = !rootDrop || !!busy || (showList && docs.length === 0);
  return (
    <div className={`mp${p.compact ? " mp-compact" : ""}${rootDrop ? " mp-rootdrop" : ""}${rootDrop && over ? " over" : ""}`} {...(rootDrop ? dropHandlers : {})}>
      {rootDrop && over && (
        <div className="mp-over" aria-hidden="true">
          <Icon.upload /> 松手即存入「{p.matterTitle}」
        </div>
      )}
      {showList && docs.length > 8 && (
        <input className="mp-filter" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`在 ${docs.length} 份材料里找`} aria-label="按文件名筛选材料" />
      )}
      {showList && p.onToggle && listed.length > 1 && (
        <div className="mp-bulk">
          {(() => {
            const ids = listed.map((d) => d.document_version_id);
            const allOn = ids.every((x) => selected.includes(x));
            const toggleAll = (on: boolean) => {
              const change = on ? ids.filter((x) => !selected.includes(x)) : ids.filter((x) => selected.includes(x));
              if (change.length === 0) return;
              if (p.onToggleMany) p.onToggleMany(change, on);
              else for (const x of change) p.onToggle!(x, on);
            };
            return (
              <>
                <label className="mp-bulk-all">
                  <input
                    type="checkbox"
                    aria-label={qq ? "全选筛出的材料" : "全选材料"}
                    checked={allOn}
                    ref={(el) => {
                      if (el) el.indeterminate = !allOn && ids.some((x) => selected.includes(x));
                    }}
                    disabled={!!p.disabled}
                    onChange={() => toggleAll(!allOn)}
                  />
                  {qq ? `全选筛出的 ${ids.length} 份` : `全选（${ids.length} 份）`}
                </label>
                {selected.length > 0 && (
                  <button type="button" className="btn-link mp-bulk-clear" disabled={!!p.disabled} onClick={() => (p.onToggleMany ? p.onToggleMany([...selected], false) : selected.forEach((x) => p.onToggle!(x, false)))}>
                    清空已选（{selected.length}）
                  </button>
                )}
              </>
            );
          })()}
        </div>
      )}
      {showList && docs.length > 0 && (
        <div className="mp-list" role="group" aria-label={`「${p.matterTitle}」的材料`}>
          {qq && listed.length === 0 && <div className="mp-none">没有文件名含“{q.trim()}”的材料</div>}
          {listed.map((d) => {
            const on = selected.includes(d.document_version_id);
            const origin = materialOrigin(d);
            const body = (
              <>
                <span className="mp-ico" aria-hidden="true"><FileTypeIcon filename={d.filename} /></span>
                <span className="mp-name" title={d.rel_path ?? d.filename}>{d.filename}</span>
              </>
            );
            return (
              <div key={d.document_version_id} className={`mp-row${on ? " on" : ""}`}>
                {p.onToggle ? (
                  <label className="mp-doc">
                    <input type="checkbox" aria-label={d.filename} checked={on} disabled={!!p.disabled} onChange={() => p.onToggle!(d.document_version_id, !on)} />
                    {body}
                  </label>
                ) : (
                  <span className="mp-doc">{body}</span>
                )}
                {origin !== "upload" && <span className="tag tag-gray mp-tag">{MATERIAL_ORIGIN_LABELS[origin]}</span>}
                {old.has(d.document_version_id) && <span className="tag tag-gray mp-tag" title="同一位置的文件已更新，这是之前的版本">旧版本</span>}
                {d.role && ROLE_TEXT[d.role] && !p.rowExtra && <span className="tag tag-gray mp-tag">{ROLE_TEXT[d.role]}</span>}
                {p.rowExtra?.(d)}
              </div>
            );
          })}
        </div>
      )}
      {p.hint}
      {(p.onImport || p.onMount) && (
        <div
          className={`mp-drop${over && !rootDrop ? " over" : ""}${showList && docs.length === 0 ? " mp-drop-empty" : ""}${showBox ? "" : " mp-drop-hidden"}`}
          {...(rootDrop ? {} : { ...dropHandlers, onDragLeave: () => setOver(false) })}
        >
          <span className="mp-drop-icon" aria-hidden="true"><Icon.attach /></span>
          {busy ? (
            <span role="status" className="mp-busy">
              {busy.total === 0 ? busy.name || "正在准备…" : busy.total > 1 ? `正在添加第 ${countProgress(busy.i, busy.total)?.text ?? `${busy.i}/${busy.total}`} 份：` : "正在添加："}
              {busy.total === 0 ? null : busy.name}
            </span>
          ) : (
            <span className="mp-drop-text">
              {showList && docs.length === 0 ? `「${p.matterTitle}」还没有材料：拖到这里，或` : "拖到这里，或"}
              {p.onImport && (
                <button type="button" className="btn-link mp-add" disabled={disabled} onClick={() => void pickMaterials(fileRef.current, (f) => run(f, "import"))}>选择文件</button>
              )}
              {p.onImport && p.matterId && window.zrKernel?.pickFolder && (
                <>
                  {"、"}
                  <button
                    type="button"
                    className="btn-link mp-add"
                    disabled={disabled}
                    onClick={() =>
                      void pickMaterialFolder()
                        .then((f) => f && run([f], "import"))
                        .catch((e) => window.alert(`没能导入文件夹：${(e as Error).message}`))
                    }
                  >
                    导入文件夹
                  </button>
                </>
              )}
              {p.onMount && (
                <>
                  {p.onImport ? "；也可以" : ""}
                  <button type="button" className="btn-link mp-add" disabled={disabled} onClick={() => void pickMaterials(mountRef.current, (f) => run(f, "mount"))}>只引用、不复制</button>
                </>
              )}
              {!p.compact && (
                <span className="mp-drop-note">
                  {p.matterId ? "可一次选多份，也可拖入整个文件夹或 .zip 压缩包；" : ""}存入「{p.matterTitle}」，加密保存一份副本{p.sharedNote ? `，${p.sharedNote}` : ""}，原文件不改动
                </span>
              )}
            </span>
          )}
          <input ref={fileRef} type="file" multiple hidden accept={MATERIAL_ACCEPT} onChange={(e) => void run(e.target.files, "import")} />
          <input ref={mountRef} type="file" multiple hidden accept={MATERIAL_ACCEPT} onChange={(e) => void run(e.target.files, "mount")} />
        </div>
      )}
      {outcomes.length > 0 && (
        <ul className="mp-results" aria-live="polite">
          {outcomes.length > 12 && (
            <li className="mp-sum">
              {(() => {
                const ok = outcomes.filter((o) => o.ok && !o.duplicate).length;
                const dup = outcomes.filter((o) => o.ok && o.duplicate).length;
                const fail = outcomes.filter((o) => !o.ok && o.name).length;
                return `已添加 ${ok} 份${dup ? `，${dup} 份已在本事项未重复保存` : ""}${fail ? `，${fail} 份没有添加（原因见下）` : ""}`;
              })()}
            </li>
          )}
          {(outcomes.length > 12 ? [...outcomes.filter((o) => !o.ok).slice(0, 40), ...outcomes.filter((o) => o.ok).slice(-5)] : outcomes).map((o, i) => (
            <li key={`${o.name}-${i}`} className={o.ok ? (o.duplicate ? "mp-dup" : "mp-ok") : "mp-fail"}>
              {o.ok ? `${o.name}：${o.text}` : o.text}
            </li>
          ))}
          {!busy && (
            <li className="mp-results-close">
              <button type="button" className="btn-link" onClick={() => setOutcomes([])}>收起</button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
