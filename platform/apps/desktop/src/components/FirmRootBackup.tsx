/**
 * 第 74 批 FX9（产品评分 M2，10a F-9）：律所根备份——首页顶部提示胶囊（首次进入首页时一次，不打断操作）、设置 → 团队页置顶条与常显的一行、侧栏底部提醒（Sidebar）。
 * “导出整机恢复包…”复用设置 → 备份与安全里的恢复包导出（同一套保存位置、恢复码只显示一次、试一下）。说法见 lib/firm-root.ts。
 */
import { useEffect, useState } from "react";
import { api, recovery, team, teamMatters } from "../api.ts";
import { FIRM_ROOT_ACTION, RECOVERY_CHANGED, RECOVERY_CREATE, firmRootCoverOf, firmRootLead, firmRootNotice, firmRootOf, firmRootPromptDue, firmRootRelevant, firmRootStatusLine, secondAdminHint, type FirmRootCover, type FirmRootStatus } from "../lib/firm-root.ts";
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

function useFirmRoot(): { f: FirmRootStatus | null; otherAdmins: number; cover: FirmRootCover | null; kind: "personal" | "team" | null; ready: boolean } {
  const ws = useWorkspace();
  const [f, setF] = useState<FirmRootStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [otherAdmins, setOtherAdmins] = useState(0);
  const [cover, setCover] = useState<FirmRootCover | null>(null);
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
    // 0.13.1：其他管理员有没有经律所根确认过的电脑（本机设备清单，按人计）、本所规则要几位确认——决定“这台电脑丢了还能不能续期”怎么说
    void Promise.all([api.devices().catch(() => null), teamMatters.shareRelayStatus()]).then(([devs, sr]) => live && setCover(firmRootCoverOf(devs, sr?.threshold)));
    return () => {
      live = false;
    };
  }, [ws.ready, ws.kind, f?.held, ws.list?.current?.aid]);
  return { f, otherAdmins, cover, kind: ws.kind, ready: ws.ready && loaded };
}

/**
 * 这次启动里首页已经提示过——只记在内存里：重新打开应用会再提示一次，直到导出。
 * 第 74 批 FX9（设计评分第二轮）：原来是弹窗，开发形态下几次在律师打开事项 / 复核页之后才弹出、盖住正在看的页面；
 * 改成不打断的提示：首页顶部一枚提示胶囊（首次进入首页时出现，离开首页后这次启动不再出现）+ 团队页置顶条 + 侧栏底部提醒。
 */
let homeNoticeDone = false;

/** 首页顶部的提示胶囊（App 外壳只在首页挂）。不是弹窗，不挡操作。 */
export function FirmRootHomeNotice({ onHome, merged = false, onDue }: { onHome: boolean; /** 缺恢复包的提示已经在上面说了 */ merged?: boolean; onDue?: (due: boolean) => void }) {
  const { f, cover, kind, ready } = useFirmRoot();
  const [shown, setShown] = useState(false);
  const [hidden, setHidden] = useState(homeNoticeDone);
  const due = ready && firmRootPromptDue(kind, f);
  useEffect(() => {
    onDue?.(due);
    if (due && onHome && !hidden && !merged) setShown(true);
    // 提示过之后离开首页：这次启动不再出现
    if (!onHome && shown) {
      homeNoticeDone = true;
      setHidden(true);
    }
  }, [due, onHome, hidden, shown, merged, onDue]);
  if (!due || !onHome || hidden || merged) return null;
  const later = () => {
    homeNoticeDone = true;
    setHidden(true);
  };
  return (
    <div className="top-notice tone-orange firm-root-notice" role="status">
      <span className="top-notice-text">{firmRootNotice(cover)}</span>
      <button
        type="button"
        className="btn-link"
        onClick={() => {
          later();
          startRecoveryExport();
        }}
      >
        {FIRM_ROOT_ACTION}
      </button>
      <button type="button" className="btn-link banner-later" onClick={later}>
        稍后
      </button>
    </div>
  );
}

/** 设置 → 团队页顶的置顶条（持有律所根、还没导出过）。 */
export function FirmRootBanner() {
  const { f, cover, kind, ready } = useFirmRoot();
  if (!ready || !firmRootPromptDue(kind, f)) return null;
  return (
    <div className="banner banner-orange team-expiring firm-root-banner" role="status">
      <span>{firmRootLead(cover)}请导出一份整机恢复包，与恢复码分开保管。</span>
      <button type="button" className="btn-ghost btn-sm" onClick={startRecoveryExport}>
        {FIRM_ROOT_ACTION}
      </button>
    </div>
  );
}

/** 设置 → 团队里常显的一行（持有律所根的电脑上）：“律所根未备份 / 已于 x 备份”。 */
export function FirmRootRow() {
  const { f, otherAdmins, cover, kind, ready } = useFirmRoot();
  if (!ready || !f || !firmRootRelevant(kind, f)) return null;
  const st = firmRootStatusLine(f);
  const hint = secondAdminHint(otherAdmins, cover);
  return (
    <SettingRow label="律所根" hint={firmRootLead(cover)} id="row-firm-root">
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
