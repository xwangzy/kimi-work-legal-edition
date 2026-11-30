/**
 * 第 74 批 FX9（产品评分 M2，10a F-9）：律所根备份——开通成功后的强提示卡（App 外壳挂一次，“稍后”只关这一次启动）与设置 → 团队里常显的一行。
 * “导出整机恢复包…”复用设置 → 备份与安全里的恢复包导出（同一套保存位置、恢复码只显示一次、试一下）。说法见 lib/firm-root.ts。
 */
import { useEffect, useState } from "react";
import { recovery, team } from "../api.ts";
import { FIRM_ROOT_ACTION, FIRM_ROOT_HOW, RECOVERY_CHANGED, RECOVERY_CREATE, FIRM_ROOT_LEAD, FIRM_ROOT_TITLE, firmRootOf, firmRootPromptDue, firmRootRelevant, firmRootStatusLine, secondAdminHint, type FirmRootStatus } from "../lib/firm-root.ts";
import { Modal } from "./Modal.tsx";
import { SettingRow } from "./SettingRow.tsx";
import { useWorkspace } from "./WorkspaceSwitch.tsx";


/** 去设置 → 备份与安全，并直接开始导出恢复包。 */
export function startRecoveryExport(): void {
  window.location.hash = "#/connections/backup";
  window.setTimeout(() => {
    document.getElementById("recovery-backup")?.scrollIntoView({ block: "start" });
    window.dispatchEvent(new Event(RECOVERY_CREATE));
  }, 350);
}

function useFirmRoot(): { f: FirmRootStatus | null; otherAdmins: number; kind: "personal" | "team" | null; ready: boolean } {
  const ws = useWorkspace();
  const [f, setF] = useState<FirmRootStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [otherAdmins, setOtherAdmins] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () =>
      void recovery
        .backupStatus()
        .then((st: unknown) => {
          if (!live) return;
          setF(firmRootOf(st));
          setLoaded(true);
        })
        .catch(() => live && setLoaded(true));
    load();
    window.addEventListener(RECOVERY_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(RECOVERY_CHANGED, load);
    };
  }, []);
  // 团队里还有没有别的在用的管理员（只用于提示；读不到按没有）
  useEffect(() => {
    if (!ws.ready || !firmRootRelevant(ws.kind, f)) return;
    let live = true;
    const me = ws.list?.current?.aid ?? null;
    team
      .members()
      .then((d) => live && setOtherAdmins((d.members ?? []).filter((m) => m.role === "admin" && m.status === "active" && m.aid !== me).length))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [ws.ready, ws.kind, f?.held, ws.list?.current?.aid]);
  return { f, otherAdmins, kind: ws.kind, ready: ws.ready && loaded };
}

/** 这次启动里已经弹过（“稍后”）——只记在内存里：重新打开应用会再提示，直到导出。 */
let laterThisRun = false;

/** 开通成功后的强提示卡（App 外壳挂一次）。 */
export function FirmRootBackupPrompt() {
  const { f, otherAdmins, kind, ready } = useFirmRoot();
  const [open, setOpen] = useState(!laterThisRun);
  if (!ready || !open || laterThisRun || !firmRootPromptDue(kind, f)) return null;
  const later = () => {
    laterThisRun = true;
    setOpen(false);
  };
  const hint = secondAdminHint(otherAdmins);
  return (
    <Modal title={FIRM_ROOT_TITLE} onClose={later}>
      <p className="firm-root-lead">{FIRM_ROOT_LEAD}</p>
      <p className="muted">{FIRM_ROOT_HOW}</p>
      {hint && <p className="muted">{hint}</p>}
      <div className="modal-actions">
        <button type="button" className="btn-ghost" onClick={later}>
          稍后
        </button>
        <button
          type="button"
          className="btn-primary"
          autoFocus
          onClick={() => {
            later();
            startRecoveryExport();
          }}
        >
          {FIRM_ROOT_ACTION}
        </button>
      </div>
    </Modal>
  );
}

/** 设置 → 团队里常显的一行（持有律所根的电脑上）：“律所根未备份 / 已于 x 备份”。 */
export function FirmRootRow() {
  const { f, otherAdmins, kind, ready } = useFirmRoot();
  if (!ready || !f || !firmRootRelevant(kind, f)) return null;
  const st = firmRootStatusLine(f);
  const hint = secondAdminHint(otherAdmins);
  return (
    <SettingRow label="律所根" hint={FIRM_ROOT_LEAD} id="row-firm-root">
      <div className="firm-root-row">
        <span className="firm-root-state">
          <span className={`sdot ${st.tone === "ok" ? "sdot-ok" : "sdot-warn"}`} aria-hidden="true" />
          {st.text}
        </span>
        <button type="button" className={st.tone === "ok" ? "btn-ghost btn-sm" : "btn-primary btn-sm"} onClick={startRecoveryExport}>
          {f.packaged_at ? "再导出一份…" : FIRM_ROOT_ACTION}
        </button>
      </div>
      {hint && <p className="setting-hint firm-root-hint">{hint}</p>}
    </SettingRow>
  );
}
