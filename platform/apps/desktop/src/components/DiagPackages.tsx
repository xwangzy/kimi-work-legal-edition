/**
 * 设置 → 备份与安全：已经传给客服的诊断包，单独列出，自己可以删（V55 恢复第 8 项）。
 * 没传过的不占地方。云端查不到时列本机记录，并说明不是最新的。
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.ts";
import { diagApi } from "../api-diag.ts";
import { packageRows, packagesNote, type CloudPackage, type UploadRecord } from "../lib/diag-packages.ts";
import { dayTime } from "../lib/labels.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { UPLOADS_CHANGED } from "./SupportUpload.tsx";

export function DiagPackages() {
  const [local, setLocal] = useState<UploadRecord[] | null>(null);
  const [cloud, setCloud] = useState<CloudPackage[] | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [msg, setMsg] = useState("");
  const load = useCallback(async () => {
    setChecking(true);
    const [l, c] = await Promise.all([
      api.diagnosticsUploads().then((r) => r.uploads).catch(() => [] as UploadRecord[]),
      diagApi.packages().catch(() => ({ supported: false, reason: "offline", packages: [] as CloudPackage[] })),
    ]);
    setLocal(l);
    setCloud(c.supported ? c.packages : null);
    setReason(c.supported ? null : (c.reason ?? "offline"));
    setChecking(false);
  }, []);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(UPLOADS_CHANGED, on);
    return () => window.removeEventListener(UPLOADS_CHANGED, on);
  }, [load]);
  const rows = packageRows(cloud, local ?? []);
  if (!local || (rows.length === 0 && !msg)) return null;
  const remove = async (ticket: string) => {
    setMsg("");
    try {
      const r = await diagApi.remove(ticket);
      setMsg(r.already_gone ? "客服那边已经没有这一份了。" : `已删除 ${ticket}。`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  return (
    <div className="help-row">
      <div className="help-row-main">
        <div className="help-row-text">
          <div className="help-row-title">已上传的诊断包</div>
          <p className="help-row-desc">这台电脑传给客服的，最多存 7 天，你也可以提前删。{packagesNote(reason)}</p>
        </div>
        <div className="help-row-actions">
          <button type="button" className="btn-ghost btn-sm" disabled={checking} onClick={() => (setMsg(""), void load())}>
            {checking ? "正在查…" : "刷新"}
          </button>
        </div>
      </div>
      <ul className="dpk-list">
        {rows.map((r) => (
          <li key={r.key}>
            <span className="dpk-at num">{dayTime(r.at)}</span>
            <span className="dpk-ticket mono">{r.ticket ?? "没有工单号"}</span>
            <span className={`dpk-state is-${r.tone}`}>{r.text}</span>
            <span className="dpk-size num">{r.bytes === null ? "" : `${Math.max(1, Math.ceil(r.bytes / 1024))} KB`}</span>
            <span className="dpk-act">{r.removable && r.ticket && <ConfirmButton className="btn-link" label="删除" question="删掉后客服就看不到这一份了，不能恢复。问题还没解决的，可能要重新上传。" confirmLabel="删除" onConfirm={() => remove(r.ticket!)} />}</span>
          </li>
        ))}
      </ul>
      {msg && (
        <div className="help-row-msg" role="status">
          {msg}
        </div>
      )}
    </div>
  );
}
