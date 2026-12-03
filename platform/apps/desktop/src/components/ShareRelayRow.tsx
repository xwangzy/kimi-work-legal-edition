/**
 * 第 73 批（V47，D-309，契约 02 §2.6）：设置 → 团队 → 团队策略首行“同事之间同步”。
 * - 状态行只说一次（设计评分第一轮 T8）：“● 未开通 [开通…]”/“● 已开通 · 12 月 27 日前有效 [续期…] [关闭…]”；到期前 7 天“续期…”提为主按钮；
 *   需中软开通（服务没部署）如实说、不给按钮；另有待第二位管理员确认、已过期。结果用一次性轻提示（几秒后消失），不再常驻一句绿色正文。
 * - 开通：以当前生效的本所规则为底稿只改这一项（内核 firm_policy.share_relay_enable 一次完成起草、本机确认、达到人数即发布）；
 *   律所版要 2 位管理员时写明还需另一位确认；第二位管理员在自己电脑上这一行点“确认开通…”即确认同一份（内核找一致的待签草稿）。
 * - 续期：按当前生效规则原样重签；已过期时恢复那一份，确认框逐条列出一并恢复的放宽项（所见即所签）。
 * - 关闭：内核没有单独的方法——确认框写清后果（同步立即停止；中软上已保存的加密副本不会因此删除；需要时管理员可以重新开通），再打开下面的“起草律所策略”并预置“不允许同事之间同步”，走原有的确认与发布。
 *   关闭过的（内核 closed / closed_at）状态行写“已关闭 · 某月某日关闭 [重新开通…]”，重新开通与首次开通同一流程（D-311）。
 * 合伙人等不能管理的角色只读（can_manage 由内核按这台电脑判定）。旧内核没有这个方法时整行不出现。
 */
import { useEffect, useState } from "react";
import { api, recovery, teamMatters, type ShareRelayStatus } from "../api.ts";
import { carriedLine, dayOnly, relayExpiringText, renewPromptDue, renewPromptLines, renewPromptOf, shareRelayDoneText, shareRelayCloseLines, shareRelayEnableLines, shareRelayRenewLines, shareRelayRow, teamFaultText } from "../lib/team-matters.ts";
import { FIRM_ROOT_ACTION, RECOVERY_CHANGED, ROOT_BACKUP_FIRST_TEXT, ROOT_BACKUP_FIRST_TITLE, clearRelayResume, enableNeedsRootBackup, firmRootOf, markRelayExport, takeRelayBack, type FirmRootStatus } from "../lib/firm-root.ts";
import { startRecoveryExport } from "./FirmRootBackup.tsx";
import { Icon } from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import { SettingRow } from "./SettingRow.tsx";
import { notifyDataChanged } from "../lib/events.ts";
import { scopedKey } from "../lib/profile-scope.ts";
import { localDay } from "../lib/recovery-reminder.ts";
import { useRoster } from "./TeamMatter.tsx";
import "../styles-team-matters.css";

/** 状态变了（开通、续期）：团队页顶部提醒、下面的规则与草稿据此重读。 */
export const SHARE_RELAY_CHANGED = "kwl:share-relay-changed";
/** 下面“生效策略 / 待确认的规则草稿”里确认或发布了规则：只让这一行（与页顶到期提醒）重读，不重挂规则区（保留那边的结果句）。 */
export const SHARE_RELAY_RELOAD = "kwl:share-relay-reload";
/** 关闭同事之间同步：让“起草律所策略”预置“不允许同事之间同步”并滚到那里（Connections.tsx PolicyDraftForm 监听）。 */
export const POLICY_DRAFT_PRESET = "kwl:policy-draft-preset";

function useShareRelay(refreshOnOpen = false): [ShareRelayStatus | null | undefined, (s: ShareRelayStatus) => void] {
  const [s, setS] = useState<ShareRelayStatus | null | undefined>(undefined);
  useEffect(() => {
    const load = () => void teamMatters.shareRelayStatus().then(setS);
    load();
    // 第 74 批（10a F-6）：打开团队页时让内核向中软同步一次本所规则（内核单飞、至多每 60 秒一次）——另一位管理员刚发布的续期 / 关闭 / 开通即时可见；
    // 同步到了就重读这一行（页顶提醒与“协作与离开”那一行各自重读）
    if (refreshOnOpen)
      void teamMatters.refreshShareState(undefined, { policy: true }).then((r) => {
        if (r?.refreshed) window.dispatchEvent(new Event(SHARE_RELAY_RELOAD));
      });
    window.addEventListener(SHARE_RELAY_CHANGED, load);
    window.addEventListener(SHARE_RELAY_RELOAD, load);
    return () => {
      window.removeEventListener(SHARE_RELAY_CHANGED, load);
      window.removeEventListener(SHARE_RELAY_RELOAD, load);
    };
  }, []);
  return [s, setS];
}

/** 第 75 批（S-3 方案 A）：这台电脑的律所根备份状态（内核 backup.status.firm_root；导出恢复包后重读）。旧内核或读不到为 null。 */
function useFirmRootStatus(): FirmRootStatus | null {
  const [f, setF] = useState<FirmRootStatus | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      void recovery
        .backupStatus()
        .then((st: unknown) => live && setF(firmRootOf(st)))
        .catch(() => undefined);
    load();
    window.addEventListener(RECOVERY_CHANGED, load);
    return () => {
      live = false;
      window.removeEventListener(RECOVERY_CHANGED, load);
    };
  }, []);
  return f;
}

/** 开通确认框里的“先导出整机恢复包”（必做的第一步；做完才出现“开通”按钮）。 */
function RootBackupFirst() {
  return (
    <div className="relay-backup-first" role="note">
      <strong>{ROOT_BACKUP_FIRST_TITLE}</strong>
      <span>{ROOT_BACKUP_FIRST_TEXT}</span>
    </div>
  );
}

export function ShareRelayRow() {
  const [s, setS] = useShareRelay(true);
  const root = useFirmRootStatus();
  // 云端还没有同事名单能力（team.roster 回 not_supported）时这一行只说“需要中软把云端升级后才能使用”（不说“暂时连不上”、不给按钮）
  const roster = useRoster(true);
  const [asking, setAsking] = useState<"enable" | "renew" | "close" | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // 成功的轻提示几秒后消失；失败的留着（要让管理员看见原因）
  useEffect(() => {
    if (!msg?.ok) return;
    // 开通的结果句较长（带“几分钟内开始收到”），多留一会儿
    const t = setTimeout(() => setMsg(null), msg.text.length > 12 ? 9000 : 4000);
    return () => clearTimeout(t);
  }, [msg]);
  // 第 75 批（评审 §4 第 18 条）：从开通确认框去导出整机恢复包、在备份页点了“回去开通同事之间同步”——读到状态后重新打开开通确认框
  // （第一步已解锁，主按钮回到“开通”）；状态已变（别人开通了等）没有“开通”按钮时不弹，只清掉这一笔
  useEffect(() => {
    if (s === undefined || !takeRelayBack()) return;
    if (shareRelayRow(s, Date.now(), roster).actions.some((a) => a.kind === "enable")) {
      setAsking("enable");
      document.getElementById("row-share-relay")?.scrollIntoView({ block: "center" });
    }
  }, [s, roster]);
  if (s === null && roster?.reason !== "not_supported") return null;
  const row = shareRelayRow(s ?? null, Date.now(), roster);
  const run = async (kind: "enable" | "renew") => {
    setBusy(true);
    setMsg(null);
    try {
      // 第 74 批（10a F-4）：确认别人发起的那一份时带上它的编号——内核只签界面上看到的那一份（含有效期）
      const draftId = s?.pending && !s.pending.signed_by_me && s.pending.kind === kind ? s.pending.draft_id : undefined;
      const r = kind === "renew" ? await teamMatters.shareRelayRenew(undefined, draftId) : await teamMatters.shareRelayEnable(undefined, draftId);
      setS(r);
      setAsking(null);
      clearRelayResume();
      setMsg({ text: shareRelayDoneText(r, kind === "renew"), ok: true });
      window.dispatchEvent(new Event(SHARE_RELAY_CHANGED));
      // 11c T8（20b）：续期 / 开通后侧栏底部“同事之间同步 n 天后到期”跟着重读（原来要换页才消失）
      notifyDataChanged();
    } catch (e) {
      setMsg({ text: teamFaultText(e), ok: false });
    } finally {
      setBusy(false);
    }
  };
  // 我是第二位管理员：确认的是别人发起的那一份，确认后即生效
  const second = !!s?.pending && !s.pending.signed_by_me;
  const expired = s?.state === "expired";
  // 第 74 批（10a F-4）：确认别人发起的那一份时，有效期按那一份写；会把到期日提前时明说
  const lines =
    asking === "close"
      ? shareRelayCloseLines()
      : asking === "renew"
        ? shareRelayRenewLines(s?.threshold ?? 1, second, expired, second ? s?.pending : null)
        : shareRelayEnableLines(s?.threshold ?? 1, second, second ? s?.pending : null);
  // 过期续期写明一并恢复的放宽项（内核 carry_relaxations.renew）；开通写明同时仍允许的（carry_relaxations.enable）
  const carried = asking === "renew" ? carriedLine(s?.carry_relaxations?.renew, expired ? "restore" : "renew") : asking === "enable" ? carriedLine(s?.carry_relaxations?.enable) : null;
  const title = asking === "close" ? "关闭同事之间同步" : asking === "renew" ? "续期同事之间同步" : "开通同事之间同步";
  // 第 75 批（S-3 方案 A）：持根、没导出过整机恢复包——开通前先导出（主按钮换成“导出整机恢复包…”）
  const backupFirst = asking === "enable" && enableNeedsRootBackup(root);
  return (
    <SettingRow label="同事之间同步" id="row-share-relay" hint="团队共享事项在同事电脑之间加密同步。">
      {s === undefined && row.state !== "upgrade" ? (
        <p className="muted team-empty">正在读取…</p>
      ) : (
        <div className="relay-row">
          <span className={`relay-state${row.warn ? " is-warn" : ""}`} role="status">
            <span className={`sdot ${row.warn ? "sdot-warn" : row.state === "on" ? "sdot-ok" : "sdot-idle"}`} aria-hidden="true" />
            {row.text}
          </span>
          {row.actions.length > 0 && (
            <span className="relay-acts">
              {row.actions.map((a) => (
                <button
                  key={a.kind}
                  type="button"
                  className={a.primary ? "btn-primary btn-sm" : "btn-ghost btn-sm"}
                  disabled={busy}
                  onClick={() => {
                    if (a.kind === "review") document.getElementById("sec-policy-drafts")?.scrollIntoView({ behavior: "smooth", block: "start" });
                    else setAsking(a.kind);
                  }}
                >
                  {a.label}
                </button>
              ))}
            </span>
          )}
          {msg && (
            <span className={msg.ok ? "lite-toast" : "activate-error relay-err"} role={msg.ok ? "status" : "alert"}>
              {msg.ok && <Icon.check />}
              {msg.text}
            </span>
          )}
        </div>
      )}
      {asking && s && (
        <Modal title={title} onClose={() => !busy && setAsking(null)}>
          {backupFirst && <RootBackupFirst />}
          <ul className="relay-lines">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {carried && <p className="relay-carried">{carried}</p>}
          <div className="modal-actions modal-actions-sticky">
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setAsking(null)}>
              取消
            </button>
            {asking === "close" ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setAsking(null);
                  window.dispatchEvent(new CustomEvent(POLICY_DRAFT_PRESET, { detail: { share_relay: false } }));
                }}
              >
                去起草规则
              </button>
            ) : backupFirst ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  // 记一笔：导出并收起恢复码后，备份页给“回去开通同事之间同步”（第 75 批，评审 §4 第 18 条）
                  markRelayExport();
                  setAsking(null);
                  startRecoveryExport();
                }}
              >
                {FIRM_ROOT_ACTION}
              </button>
            ) : (
              <button type="button" className="btn-primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void run(asking)}>
                {busy ? "正在确认…" : asking === "renew" ? "确认续期" : second ? "确认开通" : s.threshold > 1 ? "确认并发起" : "开通"}
              </button>
            )}
          </div>
        </Modal>
      )}
    </SettingRow>
  );
}

/** 团队页顶部（管理员）：同事之间同步 7 天内到期或已过期时一行提醒，点“去续期”到团队策略那一行。 */
export function ShareRelayExpiring() {
  const [s] = useShareRelay();
  const text = s && s.can_manage && s.relay_configured && (s.state === "allowed" || s.state === "expired") ? (s.state === "expired" ? "同事之间同步已过期，已暂停" : relayExpiringText(s.days_left)) : null;
  if (!text) return null;
  return (
    <div className="banner banner-orange team-expiring" role="status">
      <span>
        {text}
        {s?.expires_at && s.state !== "expired" ? `（${dayOnly(s.expires_at)}前有效）` : ""}：{s?.state === "expired" ? "续期后恢复" : "到期后，团队共享事项暂停同步"}，各人电脑上的内容不受影响。
      </span>
      <button type="button" className="btn-ghost btn-sm" onClick={() => document.getElementById("row-share-relay")?.scrollIntoView({ behavior: "smooth", block: "center" })}>
        去续期 →
      </button>
    </div>
  );
}

/**
 * 这次启动里已经弹过续期卡的身份（租户:成员）。只记在内存里（渲染存储门禁不收会话存储）：重新打开应用、换账号登录（内核重启、界面重载）即算新的一次启动 / 登录。
 */
const promptedThisRun = new Set<string>();
/** 第 74 批 FX9（M3）：续期卡上次自动弹出的本机日期（登记在 docs/privacy/residency.json）。 */
const RENEW_PROMPT_DAY_KEY = "kwl.relay.renew-prompted";
/** 上次自动弹出续期卡的本机日期（按账号档案分键；读写失败时只按这次启动记）。 */
function readPromptDay(): string | null {
  try {
    return localStorage.getItem(scopedKey(RENEW_PROMPT_DAY_KEY));
  } catch {
    return null;
  }
}
function writePromptDay(day: string): void {
  try {
    localStorage.setItem(scopedKey(RENEW_PROMPT_DAY_KEY), day);
  } catch {
    // 存不下：只按这次启动记
  }
}
function promptSeen(key: string): boolean {
  return promptedThisRun.has(key);
}
function markPromptSeen(key: string): void {
  promptedThisRun.add(key);
}

/**
 * 第 74 批（D-319，A7 U-3）：管理员电脑启动 / 登录后弹一次续期卡——同事之间同步 ≤ 3 天到期或已过期；律所版另一位管理员已发起、等本人确认。
 * 卡上就是续期弹窗那几条与一并带上的放宽项（所见即所签）；点“确认续期 / 确认开通”才在本机确认（签名），“以后再说”只关掉，不自动签。
 * 管理员不进团队页也能看到（原来只有侧栏一行与团队页顶部提醒，A7 §2.4）。只在团队管理员电脑上取一次本所规则状态，旧内核没有这个方法时不弹。
 */
export function ShareRelayRenewPrompt() {
  const [s, setS] = useState<ShareRelayStatus | null>(null);
  const root = useFirmRootStatus();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let live = true;
    void api
      .kernelStatus()
      .then(async (k: any) => {
        if (!live || k?.member_role !== "firm_admin" || k?.workspace_kind === "personal") return;
        const key = `${k?.tenant_id ?? ""}:${k?.user_id ?? ""}`;
        if (promptSeen(key)) return;
        // 第 74 批 FX9（M3）：每天最多自动弹一次（按本机日期记住；侧栏与团队页的提醒照旧）
        if (!renewPromptDue(readPromptDay(), localDay())) return;
        const st = await teamMatters.shareRelayStatus();
        if (!live || !renewPromptOf(st)) return;
        markPromptSeen(key);
        writePromptDay(localDay());
        setS(st);
        setOpen(true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const p = renewPromptOf(s);
  if (!open || !s || !p) return null;
  // 设计评分 P7-2：卡头已写“到期后暂停同步……”，列表里不再重复这一句
  const lines = renewPromptLines(p.lead, p.kind === "renew" ? shareRelayRenewLines(s.threshold ?? 1, p.second, p.expired, p.second ? s.pending : null) : shareRelayEnableLines(s.threshold ?? 1, p.second, p.second ? s.pending : null));
  const carried = p.kind === "renew" ? carriedLine(s.carry_relaxations?.renew, p.expired ? "restore" : "renew") : carriedLine(s.carry_relaxations?.enable);
  const what = p.kind === "renew" ? "续期" : "开通";
  // 第 75 批（S-3 方案 A）：确认另一位管理员发起的开通，而这台电脑持根、没导出过整机恢复包——先导出
  const backupFirst = p.kind !== "renew" && enableNeedsRootBackup(root);
  const go = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const draftId = p.second ? s.pending?.draft_id : undefined;
      const r = p.kind === "renew" ? await teamMatters.shareRelayRenew(undefined, draftId) : await teamMatters.shareRelayEnable(undefined, draftId);
      setMsg({ text: shareRelayDoneText(r, p.kind === "renew"), ok: true });
      window.dispatchEvent(new Event(SHARE_RELAY_CHANGED));
      notifyDataChanged();
    } catch (e) {
      setMsg({ text: teamFaultText(e), ok: false });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={p.title} onClose={() => !busy && setOpen(false)}>
      <p className="relay-carried">{p.lead}</p>
      {backupFirst && !msg?.ok && <RootBackupFirst />}
      <ul className="relay-lines">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
      {carried && <p className="relay-carried">{carried}</p>}
      {msg && (
        <p className={msg.ok ? "lite-toast" : "activate-error relay-err"} role={msg.ok ? "status" : "alert"}>
          {msg.ok && <Icon.check />}
          {msg.text}
        </p>
      )}
      <div className="modal-actions modal-actions-sticky">
        {msg?.ok ? (
          <button type="button" className="btn-primary" onClick={() => setOpen(false)}>
            知道了
          </button>
        ) : (
          <>
            <button type="button" className="btn-ghost" disabled={busy} onClick={() => setOpen(false)}>
              以后再说
            </button>
            {backupFirst ? (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  // 第 75 批（评审 §4 第 18 条）：导出并收起恢复码后，备份页给“回去开通同事之间同步”（回到团队页那一行确认）
                  markRelayExport();
                  setOpen(false);
                  startRecoveryExport();
                }}
              >
                {FIRM_ROOT_ACTION}
              </button>
            ) : (
              <button type="button" className="btn-primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void go()}>
                {busy ? "正在确认…" : `确认${what}`}
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
