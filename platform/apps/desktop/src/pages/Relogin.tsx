/**
 * 重新登录（第 64 批）：已激活的电脑上退出登录、会话失效或账号停用之后，整窗显示这一页，不再在工作区顶部嵌一条带登录框的横幅。
 * - 工作区（侧栏与各页）在这期间整个不渲染：卸载比遮挡更能保证别人坐到这台电脑前看不到事项与成果；
 * - 第 68 批（V42，D-294）：任何合法账号都可以在这里登录——刚才那个账号回到原来的工作空间；别的账号打开它自己的工作空间
 *   （这台电脑上第一次登录的按云端设备策略登记），各账号的资料互不可见。这里没有“注册”；忘记密码（含重置码、设置码）照常可用；
 * - 第 69 批（V43）：与开通页同一张卡、同一套节奏。缺省是“回到刚才的账号”（显示头像、姓名与邮箱，邮箱已填好）；
 *   标题行右侧“换个账号”进入另一个账号的登录（清空预填，页脚此时才说明“各账号分开保存、互不可见”——说明出现在用到它的时候）。
 *   原来的两行说明（“请重新登录，或换一个账号登录。这台电脑上的事项、材料和成果都还在；登录后 AI 恢复可用。”）与三行页脚删去；
 * - 登录成功后回到退出前的那一页（地址栏的页面不变，各页重新挂载、重新取数据）；
 * - 本机的事项、材料、成果都不删；“要重新登录”记在本机（内核 keys/account-login-required.json），重启应用、断网时也停在这一页。
 * 可见文字保留“你已退出登录”（验收脚本据此判断退出成功）。
 */
import { useEffect, useState } from "react";
import { account } from "../api.ts";
import { AuthCard, AuthPage, AuthPrivacy } from "../components/AuthShell.tsx";
import { LoginBox, notifyAccountChanged } from "../components/AccountPanel.tsx";
import { maskPhoneTight, reloginView, type LeaveContext } from "../lib/account.ts";
import { rememberLeftNotice } from "../lib/workspace.ts";

export function ReloginPage(p: { reason: string | null; email: string; firm?: string | null; member?: string | null; notice?: string; onDone: () => void }) {
  // 第 72 批（评分 C16）：被移出 / 自己退出团队——标题写团队名；账号卡不再把刚离开的团队当身份；只填验证码（云端按这台电脑找到这个人的手机号）
  const teamGone = p.reason === "session_team_removed" || p.reason === "session_team_left";
  // 第 74 批（D-317，U-5）：去处按事实写（还有别的工作空间 / 已开好个人工作室 / 旧云端进不去），取自 account.status
  const [leave, setLeave] = useState<LeaveContext>({});
  const v = reloginView(p.reason, teamGone ? p.firm : null, leave);
  const who = (p.member ?? "").trim();
  const known = !!(who || p.email);
  // 这台电脑已从账号移除：原账号不能再在这里登录——直接给“登录其他账号”，标题与说明仍讲清原因
  const revoked = p.reason === "device_revoked";
  const pendingDevice = p.reason === "device_credential_pending" || p.reason === "device_recovery_sms_required" || p.reason === "device_recovery_unavailable";
  // 这台电脑已从账号移除：原账号不能再在这里登录——直接给“登录其他账号”，标题与说明仍讲清原因
  const [other, setOther] = useState(false);
  // 第 71 批第二轮（V45）：内核 account.status 给的打码手机号（last_account.phone，只有云端给过时才有）与这台电脑上别的账号个数（other_profiles，不含姓名）——
  // 身份卡副标题写打码手机号（没有时写邮箱），“只填验证码”一行发码前就显示号码；有别的账号时页脚说一句“这台电脑上还有 N 个账号”
  const [acct, setAcct] = useState<{ phone: string | null; others: number } | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    account
      .status()
      .then((s) => {
        const x = s as unknown as { last_account?: { email?: string; phone?: unknown } | null; account?: { email?: string; phone?: unknown } | null; other_profiles?: unknown; other_workspaces?: unknown; exit_studio?: unknown; exit_studio_trial?: unknown; departed_lock?: unknown };
        // 第 74 批（D-325）：团队空间已锁定（内核 departed_lock）时说明写“已锁定、30 天后清除”；FX2（D-329）：离所工作室有没有试用额度
        if (alive) setLeave({ other: typeof x.other_workspaces === "number" ? x.other_workspaces : null, studio: typeof x.exit_studio === "boolean" ? x.exit_studio : null, trial: typeof x.exit_studio_trial === "boolean" ? x.exit_studio_trial : null, locked: !!x.departed_lock });
        const la = x.last_account && (!p.email || x.last_account.email === p.email) ? x.last_account : x.account && (!p.email || x.account.email === p.email) ? x.account : null;
        if (alive) setAcct({ phone: typeof la?.phone === "string" && la.phone.trim() ? maskPhoneTight(la.phone) : null, others: typeof x.other_profiles === "number" && x.other_profiles > 0 ? x.other_profiles : 0 });
      })
      .catch(() => alive && setAcct({ phone: null, others: 0 }));
    return () => {
      alive = false;
    };
  }, [p.email]);
  const others = acct?.others ?? 0;
  return (
    <AuthPage kind="relogin">
      <AuthCard foot={<AuthPrivacy>{(other || revoked) && "各账号的事项、材料和成果分开保存，互不可见。"}</AuthPrivacy>}>
        {p.notice && (
          <p className="activate-error" role="alert">
            {p.notice}
          </p>
        )}
        <div className="auth-title-row">
          <h1 className="auth-title">{other ? "登录其他账号" : v.title}</h1>
          {known && !revoked && (
            <button type="button" className="btn-link" onClick={() => setOther((x) => !x)}>
              {other ? "返回" : "换个账号"}
            </button>
          )}
        </div>
        {/* 第 74 批 FX9（设计评分 P16）：离开团队时分两行写——谁做的一句，下面“你的去处”“团队资料”各一行 */}
        {!other && v.lead && !v.lines && <p className="auth-lead">{v.lead}</p>}
        {!other && v.lines && (
          <div className="auth-lead auth-leave">
            <p>{v.lead.split("。")[0]}。</p>
            {v.lines.map((l) => (
              <p key={l}>{l}</p>
            ))}
          </div>
        )}
        {/* 第三轮（独立评分区域 7）：本机还有别的账号——不列姓名（b68 隐私决定）；第 72 批评分 C16：入口只留标题行的“换个账号”一个，个数在进去之后说 */}
        {(other || revoked) && others > 0 && <p className="auth-lead">这台电脑上还有 {others} 个账号，登录对应账号即可打开。</p>}
        {!other && known && !revoked && (
          <div className="auth-reloginwho">
            <span className="user-avatar" aria-hidden="true">
              {[...(who || p.email || "律")][0]}
            </span>
            <span className="auth-reloginwho-text">
              <b>{who || p.email}</b>
              <small>{[teamGone ? "" : p.firm ? p.firm : "", acct?.phone ?? (who && p.email && !teamGone ? p.email : "")].filter(Boolean).join(" · ") || (teamGone ? (leave.other === 0 && leave.studio === true ? "用验证码登录，进入为你开好的个人工作室" : "用验证码登录") : "这台电脑登记的成员")}</small>
            </span>
          </div>
        )}
        {/* 第 75 批（V49，A1）：这台电脑要重新验证时不走“只填验证码”（knownPhone = null）——那条要靠设备签名反查手机号，而签名正是云端验不过的那一项 */}
        <LoginBox
          key={other || revoked ? "other" : "me"}
          page
          subtle
          email={other || revoked ? "" : p.email}
          // 团队成员身份本身没有手机号（只在这个人的主账号上）：本机没记到打码号时仍先按“只填验证码”显示，发码时云端按这台电脑找到这个人的手机号
          knownPhone={pendingDevice || p.reason === "device_reverify_required" ? null : acct === undefined || (teamGone && acct.phone === null) ? undefined : acct.phone}
          onDone={p.onDone}
          preferPhone={pendingDevice || p.reason === "device_reverify_required"}
          onSwitch={(profileId, email) => {
            // 只通知离队本人，且目标档案必须来自本次认证成功后的切换结果。
            if (teamGone && p.firm && p.email && email?.toLowerCase() === p.email.toLowerCase()) {
              rememberLeftNotice(profileId, p.firm, p.reason === "session_team_left" ? "left" : "removed");
            }
          }}
        />
        {pendingDevice && !other && (
          <button type="button" className="btn-link" onClick={() => void account.logout().then(notifyAccountChanged).catch(() => undefined)}>
            退出当前账号
          </button>
        )}
        {/* 第三轮（独立评审 R2-3）：“不是本人移除的？”在标题下的说明里（reloginView），不放在登录按钮下面——那里像登录报错 */}
      </AuthCard>
    </AuthPage>
  );
}
