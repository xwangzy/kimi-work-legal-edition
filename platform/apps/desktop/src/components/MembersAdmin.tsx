/**
 * 设置 → 管理 → 成员（第 13 批开通与成员入组；只有管理员能用，控制面同样核对）。
 * 邀请：填姓名与角色 → 生成一次性邀请码（只显示这一次）→ 经微信或当面交给同事。
 * 批准：同事在新装的客户端输入邀请码后，这里出现待批准申请；当面看或回拨电话听他念屏幕上的 12 位数字，输进来由内核逐位核对（V55 G0⑧：界面拿不到本机算出的那串）。
 */
import { useEffect, useRef, useState } from "react";
import { api, members, type RosterMember } from "../api.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { dayTime, fmtTime } from "../lib/labels.ts";
import { memberLabel, memberStatusText, removalLines } from "../lib/offboarding.ts";
import { Select } from "./Select.tsx";
import { CODE_LOCKED_TEXT, codeLeftText, joinFoot, roleMismatchText, twelveDigits, upgradeErrorText, VERIFIED_HOW, type VerifiedHow } from "../lib/team-admin.ts";
import { shareReadyText } from "../lib/workspace.ts";
import { relayAfterConfirm, relayReady } from "../lib/team-matters.ts";
import { SHARE_RELAY_CHANGED, SHARE_RELAY_RELOAD } from "./ShareRelayRow.tsx";
import { Icon } from "./Icons.tsx";
import { notifyDataChanged } from "../lib/events.ts";

/** 行内操作：成功写一句结果并刷新（侧栏“有 n 台电脑等你确认”随即重取，复测 N1）；失败时有 onErr 的写在出错那一行（复测 N6），否则写在表下。 */
type RowAct = (fn: () => Promise<unknown>, ok: string | (() => Promise<string>), onErr?: (error: unknown) => void) => Promise<void>;
/** 结果句：给的是函数（确认成员电脑时要按此刻的状态写）就在操作成功之后再算。 */
const okText = (ok: string | (() => Promise<string>)): Promise<string> => (typeof ok === "string" ? Promise.resolve(ok) : ok());

const ROLES: [string, string][] = [
  ["lawyer", "律师"],
  ["partner", "合伙人"],
  ["assistant", "助理"],
  ["admin", "管理员"],
];
const ROLE_LABEL = Object.fromEntries(ROLES);
const STATUS_LABEL: Record<string, string> = { open: "未使用", claimed: "对方已输入，等你批准", consumed: "已加入", revoked: "已作废", expired: "已过期" };

export function MembersAdmin() {
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState("lawyer");
  const [issued, setIssued] = useState<{ code: string; name: string; expires_at: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = () =>
    members
      .list()
      .then((d) => {
        setData(d);
        setErr("");
      })
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, []);
  const invite = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setMsg("");
    try {
      const r = await members.invite(name.trim(), role);
      setIssued({ code: r.code, name: r.member?.name ?? name.trim(), expires_at: r.expires_at });
      setName("");
      void load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const act: RowAct = async (fn, ok, onErr) => {
    setMsg("");
    try {
      await fn();
      setMsg(await okText(ok));
      notifyDataChanged();
      void load();
    } catch (e) {
      if (onErr) onErr(e);
      else setMsg((e as Error).message);
    }
  };
  if (err && !data) {
    return (
      <div className="panel">
        <p className="muted">{err}</p>
      </div>
    );
  }
  const requests: any[] = data?.join_requests ?? [];
  const invitations: any[] = data?.invitations ?? [];
  return (
    <div className="device">
      {/* 第 56 批：没有申请时不占一张空卡；有申请时排在最前（管理员来这页最急的事） */}
      {requests.length > 0 && (
        <div className="panel">
          <div className="section-title">等你批准（{requests.length}）</div>
          <JoinRequestTable requests={requests} act={act} />
        </div>
      )}

      <div className="panel">
        <div className="section-title">邀请同事</div>
        <p className="muted">对方在新装的 Kimi Work 里输入邀请码；你在下面核对他屏幕上的数字后批准，他就能开始使用。</p>
        <form
          className="settings-choice"
          onSubmit={(e) => {
            e.preventDefault();
            void invite();
          }}
        >
          <label className="field">
            <span>姓名</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：张律师" maxLength={40} />
          </label>
          <label className="field">
            <span>角色</span>
            <Select aria-label="角色" value={role} onChange={setRole} options={ROLES.map(([k, l]) => ({ value: k, label: l }))} />
          </label>
          <button type="submit" className="btn-primary" disabled={!name.trim() || busy}>
            {busy ? "正在生成…" : "生成邀请码"}
          </button>
        </form>
        {issued && (
          <div className="card" role="status">
            <div>
              给 {issued.name} 的邀请码（只显示这一次）：
            </div>
            <div className="members-code">{issued.code}</div>
            <div className="card-actions">
              <button className="btn-ghost btn-sm" onClick={() => void navigator.clipboard?.writeText(issued.code).then(() => setMsg("已复制"))}>
                复制
              </button>
            </div>
            <p className="muted">{fmtTime(issued.expires_at)} 前有效，只能用一次。请发给对方：他在自己的电脑上安装 Kimi Work 后输入这个码，然后会打电话把屏幕上的入组核对码读给你，你在“等你批准”里核对后批准。</p>
          </div>
        )}
        {msg && <p className="muted">{msg}</p>}
      </div>

      <MemberRoster />

      <div className="panel">
        <div className="section-title">发出的邀请</div>
        {invitations.length === 0 ? (
          <p className="muted">还没有发出邀请。</p>
        ) : (
          <table className="members-table">
            <thead>
              <tr>
                <th>姓名</th>
                <th>角色</th>
                <th>状态</th>
                <th>有效期至</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invitations.map((x) => (
                <tr key={x.activation_id}>
                  <td>{x.name ?? "—"}</td>
                  <td>{ROLE_LABEL[x.role] ?? x.role}</td>
                  <td>{STATUS_LABEL[x.status] ?? x.status}</td>
                  <td>{fmtTime(x.expires_at)}</td>
                  <td>{(x.status === "open" || x.status === "claimed") && <ConfirmButton label="作废" question="作废后这串邀请码不能再用。" onConfirm={() => act(() => members.revokeInvitation(x.activation_id), "已作废")} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data?.firm_check_code && <p className="muted">团队识别码：{data.firm_check_code}（同事加入后，他的“设置 → 团队”里应显示同一串数字）</p>}
      </div>
    </div>
  );
}

/**
 * 入组申请表（第 13 批起）：输入对方屏幕上的 12 位核对码再批准（V55 起三种申请同一做法）。
 * 第 72 批（D-304）：团队设置“电脑待确认”与旧云端的完整成员页共用。设计评分第三轮 C19：列宽固定（三种状态不左右跳）；“申请人”两行
 * （姓名 + 灰字电脑名）；核对说明只在列头与表下一句；填进本行由内核逐位核对。
 */
export function JoinRequestTable({ requests, act, relay = null }: { requests: any[]; act: RowAct; relay?: boolean | (() => Promise<boolean | null>) | null }) {
  // 第 76 批第三轮评分 N1-2：批准 / 拒绝成功即移除这一行（原来要等重新读取，约 3 秒内“已批准”与仍可点的按钮同屏）
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const settle = (id: string, fn: () => Promise<unknown>) => async () => {
    const out = await fn();
    setGone((g) => new Set(g).add(id));
    return out;
  };
  const rows = requests.filter((r) => !gone.has(r.id));
  // 第 76 批第四轮评分 N1-6：最后一行处理完、重新读取之前不留一张空表头
  if (rows.length === 0) return <p className="muted team-empty">没有待确认的电脑。</p>;
  return (
    <>
      <table className="members-table join-table">
        <colgroup>
          <col className="join-col-who" />
          <col className="join-col-role" />
          <col className="join-col-time" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th>申请人</th>
            <th>角色</th>
            <th>申请时间</th>
            <th>怎么核对的、对方屏幕上的入组核对码</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="join-who">
                <div className="join-name">{r.name ?? (r.via === "account" ? (r.account_email ?? "本所成员") : "（不是在这台电脑上邀请的）")}</div>
                {/* 第 44 批（D-186）：同一账号的新电脑；第 72 批：接收共享的申请写电脑名 */}
                {r.kind === "upgrade" ? <div className="muted join-sub">{r.device_name ?? "电脑"}</div> : r.via === "account" ? <div className="muted join-sub">同一账号的新电脑{r.account_email && r.name ? ` · ${r.account_email}` : ""}</div> : null}
              </td>
              <td className="members-nowrap">{ROLE_LABEL[r.role] ?? r.role}</td>
              <td className="members-nowrap">{dayTime(r.requested_at)}</td>
              <td>
                {r.kind === "upgrade" ? (
                  r.verified === false ? (
                    <span className="settings-choice">
                      <span className="activate-error">这份申请的电脑编号或角色与成员对不上，不要确认；请拒绝，并联系 Kimi Work 客服</span>
                      <ConfirmButton label="拒绝" danger={false} className="btn-ghost btn-sm" question="拒绝这份申请？对方可以重新申请。" confirmLabel="拒绝" onConfirm={() => act(settle(r.id, () => members.reject(r.id)), rejectedText(r))} />
                    </span>
                  ) : (
                    <CodeCheck r={r} button="确认" rejectQuestion="拒绝这份申请？对方可以重新申请。" act={(fn, ok, onErr) => act(settle(r.id, fn), ok, onErr)} okText={async () => confirmedText(r, typeof relay === "function" ? await relay() : relay)} rejectedText={() => rejectedText(r)} />
                  )
                ) : r.role_mismatch ? (
                  ((t) => (
                    <span className="join-legacy">
                      {/* 第 76 批第二轮评分 N1：只是角色与本机记录不一致——如实写，核对后可按申请的角色批准（不再报“被改动过”）；第三轮 N1-3：提醒色，红色留给真篡改 */}
                      <span className="join-warn">{t.line}</span>
                      <CodeCheck r={r} button={t.button} acceptRole={r.role_mismatch.requested} rejectQuestion="拒绝这台新电脑的申请？对方可以重新登录后再申请。" act={(fn, ok, onErr) => act(settle(r.id, fn), ok, onErr)} okText={() => `已批准${r.name ?? ""}`} rejectedText={() => "已拒绝"} />
                    </span>
                  ))(roleMismatchText(r.role_mismatch.requested, r.role_mismatch.local))
                ) : r.local_invite && r.verified === false ? (
                  <span className="settings-choice join-legacy">
                    <span className="activate-error">这份申请在传送中被改动过，不要批准；请拒绝并重新发邀请，同时告知 Kimi Work 客服</span>
                    {/* 第 54 批真实联调：原来只有这句提示、没有“拒绝”按钮，管理员照提示做不了 */}
                    <ConfirmButton label="拒绝" danger={false} className="btn-ghost btn-sm" question={`拒绝${r.name ? ` ${r.name} ` : ""}的这份申请？他需要新的邀请码才能再次申请。`} confirmLabel="拒绝" onConfirm={() => act(settle(r.id, () => members.reject(r.id)), "已拒绝")} />
                  </span>
                ) : r.local_invite ? (
                  <CodeCheck r={r} button="批准" rejectQuestion={r.via === "account" ? "拒绝这台新电脑的申请？对方可以重新登录后再申请。" : `拒绝${r.name ? ` ${r.name} ` : ""}的申请？他需要新的邀请码才能再次申请。`} act={(fn, ok, onErr) => act(settle(r.id, fn), ok, onErr)} okText={() => `已批准${r.name ?? ""}`} rejectedText={() => "已拒绝"} />
                ) : (
                  <span className="muted">请在发出邀请的电脑上处理</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted join-foot">{joinFoot(rows.map((r) => r.name))}</p>
    </>
  );
}

/** 电脑名接在“的”后面：以字母数字开头（“Mac 电脑 · 第 1 台”）时中西文之间留一个空格，中文开头不留。 */
function deviceWord(r: any): string {
  const dev = String(r.device_name ?? "电脑");
  return /^[A-Za-z0-9]/.test(dev) ? ` ${dev}` : dev;
}

/** 拒绝之后的一行结果（对象写全：谁的哪台电脑；名字两侧不留空格）。 */
function rejectedText(r: any): string {
  // 设计评分第四轮：与确认那一行同款——带时刻（图标在结果行上）
  return `已拒绝${r.name ?? "这位成员"}的${deviceWord(r)}的申请（${dayTime(new Date().toISOString()).slice(-5)}），对方可以重新申请`;
}

/**
 * V55 G0⑧：批准任何一台新电脑（新成员、同一账号的新电脑、接收团队共享）都走这一套——输入对方屏幕上的 12 位核对码、写明是怎么核对的。
 * 界面拿不到本机算出的那串（显示了就能照抄），比对在内核；不一致、连续三次自动拒绝的话都用内核原文。
 */
function CodeCheck({ r, button, acceptRole, rejectQuestion, act, okText, rejectedText }: { r: any; button: string; acceptRole?: string; rejectQuestion: string; act: RowAct; okText: () => string | Promise<string>; rejectedText: () => string }) {
  const [typed, setTyped] = useState("");
  const [how, setHow] = useState<VerifiedHow | null>(null);
  // 复测 N6：错误写在这一行（多行待确认时不串）
  const [rowErr, setRowErr] = useState("");
  const [locked, setLocked] = useState(false);
  const [missed, setMissed] = useState(0);
  const typedDigits = typed.replace(/[\s-]/g, "");
  const ready = twelveDigits(typed) && how !== null;
  const onErr = (e: unknown) => {
    setRowErr(upgradeErrorText(e));
    const d = (e as { detail?: { reason?: unknown; mismatches?: unknown } })?.detail;
    if (d?.reason === "check_code_locked") setLocked(true);
    if (d?.reason === "check_code_mismatch") setMissed(Number(d.mismatches) || 0);
  };
  const reject = <ConfirmButton label="拒绝" danger={false} className="btn-ghost btn-sm" question={rejectQuestion} confirmLabel="拒绝" onConfirm={() => act(() => members.reject(r.id), async () => rejectedText(), onErr)} />;
  if (locked || r.code_locked) {
    return (
      <span className="join-check">
        <span className="activate-error" role="alert">{rowErr || CODE_LOCKED_TEXT}</span>
        {/* 刚锁定的已经自动拒绝；重新打开还列着的（拒绝没送到），才要再点一次 */}
        {!locked && <span className="join-actions">{reject}</span>}
      </span>
    );
  }
  const left = codeLeftText(Math.max(missed, Number(r.code_mismatches) || 0));
  return (
    <span className="join-check">
      <span className="join-check-how" role="radiogroup" aria-label="你是怎么核对的">
        {VERIFIED_HOW.map(([k, label]) => (
          <label key={k}>
            <input type="radio" name={`how-${r.id}`} checked={how === k} onChange={() => setHow(k)} />
            {label}
          </label>
        ))}
      </span>
      <span className="members-upgrade">
        {/* 复测 N4：占位写号码的样子（000 000 000 000），按 15 个等宽字符留宽；窄屏可缩 */}
        <input
          className="members-code-input"
          inputMode="numeric"
          autoComplete="off"
          maxLength={17}
          placeholder="000 000 000 000"
          aria-label="对方读出的入组核对码"
          aria-invalid={rowErr ? true : undefined}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setRowErr("");
          }}
        />
        <span className="join-actions">
          <button type="button" className="btn-primary btn-sm" disabled={!ready} onClick={() => void act(() => members.approve(r.id, typedDigits, how!, acceptRole), async () => okText(), onErr)}>
            {button}
          </button>
          {reject}
        </span>
      </span>
      {rowErr ? (
        <span className="activate-error members-row-error" role="alert">
          {rowErr}
        </span>
      ) : null}
      {left && <span className="muted members-row-error">{left}</span>}
    </span>
  );
}

/** 确认之后的一行结果：“已确认许二安的 Mac 电脑 · 第 1 台（15:31）”，再按所内是否已开通同事之间同步补半句（与成员团队页同一口径）。 */
function confirmedText(r: any, relay: boolean | null): string {
  // 设计评分第四轮：与成员团队页同一口径（lib/workspace.ts shareReadyText）——不再写含糊的“同步后即可接收”
  return shareReadyText({ kind: "result", confirmed: true, relay, subject: `${r.name ?? "这位成员"}的${deviceWord(r)}` });
}

/**
 * 第 72 批（D-304）：设置 → 团队 → 电脑待确认（管理员）。成员的新电脑登录后就能正常工作（用 AI、办自己的事项）；
 * 要接收团队共享事项，才需要管理员在这里确认一次。设计评分第三轮 C19：处理结果（带图标、时刻与对象）放在列表 / 空态句之前。
 */
export function PendingDevices() {
  const [data, setData] = useState<any | null>(null);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<{ tone: "ok" | "rejected" | "error"; text: string } | null>(null);
  // 第 76 批第三轮评分 N1-5：处理完那一行随即移除，焦点不能落到 body——放到结果句上（读屏也读到）
  const doneRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    if (done) doneRef.current?.focus();
  }, [done]);
  // 设计评分第四轮：确认结果按“所内是否已开通同事之间同步”写（与成员团队页同一口径）
  const [relay, setRelay] = useState<boolean | null>(null);
  useEffect(() => {
    // 第 73 批（D-309）：本所规则没允许也如实算“没开通”（原来映射成“不知道”）
    const read = () => void api.relayStatus().then((r) => setRelay(relayReady(r))).catch(() => setRelay(null));
    read();
    // 第 74 批（D9，D6 对跑问题 3）：原来只在挂载时读一次——团队页上方“团队策略 · 同事之间同步”刚开通（同一页、不重挂），这里仍按开通前的“没开通”写结果句。
    // 那一行开通 / 续期 / 关闭、或打开团队页时同步到了别的管理员发布的规则，都会发出这两个事件：跟着重读
    window.addEventListener(SHARE_RELAY_CHANGED, read);
    window.addEventListener(SHARE_RELAY_RELOAD, read);
    return () => {
      window.removeEventListener(SHARE_RELAY_CHANGED, read);
      window.removeEventListener(SHARE_RELAY_RELOAD, read);
    };
  }, []);
  // 确认成员电脑之后的结果句按那一刻的状态写（再读一次；读不到用上面那份）
  const relayNow = async (): Promise<boolean | null> => {
    const v = relayAfterConfirm(await api.relayStatus().catch(() => undefined), relay);
    setRelay(v);
    return v;
  };
  const load = () =>
    members
      .list()
      .then((d) => {
        setData(d);
        setErr("");
      })
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, []);
  const act: RowAct = async (fn, ok, onErr) => {
    setDone(null);
    try {
      await fn();
      const text = await okText(ok);
      setDone({ tone: text.startsWith("已拒绝") ? "rejected" : "ok", text });
      notifyDataChanged();
      void load();
    } catch (e) {
      if (onErr) onErr(e);
      else setDone({ tone: "error", text: (e as Error).message });
    }
  };
  const requests: any[] = data?.join_requests ?? [];
  return (
    <div className="team-pending">
      <p className="team-pending-lead">成员申请接收团队共享事项后，在这里确认他的电脑。</p>
      {done && (
        <p ref={doneRef} tabIndex={-1} className={`join-done is-${done.tone}`} role="status">
          {done.tone === "ok" ? <span className="join-done-icon">{Icon.check()}</span> : done.tone === "rejected" ? <span className="join-done-icon is-rejected">{Icon.x()}</span> : null}
          {done.text}
        </p>
      )}
      {requests.length > 0 ? (
        <JoinRequestTable requests={requests} act={act} relay={relayNow} />
      ) : (
        <p className="muted team-empty">{err ? "要在团队开通时用的那台电脑上确认；这台电脑上看不到待确认的电脑。" : data ? "没有待确认的电脑。" : "正在读取…"}</p>
      )}
    </div>
  );
}

/**
 * 成员（B-10）：按中软签名的设备目录列出本所成员与他们的电脑。管理员可以停用某一台电脑（丢失、换机），或把人移出律所
 * （停用他的全部电脑、释放席位）。移出前提醒对方先在自己电脑上做“离所交接”——这台电脑看不到他自己的事项。
 */
function MemberRoster() {
  const [data, setData] = useState<{ members: RosterMember[]; can_remove: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [asking, setAsking] = useState<{ member: RosterMember; lines: string[]; ack: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    members
      .roster()
      .then((d) => {
        setData(d);
        setErr("");
      })
      .catch((e: Error) => setErr(e.message));
  useEffect(() => {
    void load();
  }, []);
  const ask = async (m: RosterMember) => {
    setMsg("");
    try {
      const p = await members.removalPreview(m.member_id);
      setAsking({ member: m, lines: removalLines({ ...p, name: memberLabel(m) }), ack: false });
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const run = async (fn: () => Promise<{ note: string }>) => {
    setBusy(true);
    setMsg("");
    try {
      setMsg((await fn()).note);
      setAsking(null);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      void load();
    }
  };
  if (err && !data) return null;
  const list = data?.members ?? [];
  const active = list.filter((m) => m.status === "active");
  const removed = list.filter((m) => m.status === "removed");
  const row = (m: RosterMember) => {
    const devices = m.devices.filter((d) => d.status === "active");
    return (
      <tr key={m.member_id}>
        <td>{memberLabel(m)}</td>
        <td>{ROLE_LABEL[m.role] ?? m.role}</td>
        <td>{fmtTime(m.joined_at)}</td>
        <td>
          {devices.length === 0 ? "—" : `${devices.length} 台`}
          {devices.length > 0 && (
            <details className="muted">
              <summary>电脑</summary>
              {devices.map((d) => (
                <div key={d.device_id}>
                  {fmtTime(d.created_at)} 加入{d.this_device ? "（这台）" : ""}{" "}
                  {!d.this_device && (
                    <ConfirmButton
                      label="停用这台电脑"
                      className="btn-ghost btn-danger btn-sm"
                      question={`停用后，${m.is_me ? "你的" : `${memberLabel(m)} 的`}这台电脑不能再同步、用 AI、签发或导出（上面已有的内容无法远程删除）；换新电脑需要重新申请加入。`}
                      confirmLabel="停用"
                      disabled={busy}
                      onConfirm={() => run(() => members.revokeDevice(d.device_id))}
                    />
                  )}
                </div>
              ))}
            </details>
          )}
        </td>
        <td>{memberStatusText(m)}</td>
        <td>
          {data?.can_remove && !m.is_me && m.status !== "removed" && (
            <button className="btn-ghost btn-danger btn-sm" disabled={busy} onClick={() => void ask(m)}>
              移出律所…
            </button>
          )}
          {data?.can_remove && m.status === "removed" && m.removal && !m.removal.seat_released && (
            <button className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(() => members.remove(m.member_id))}>
              现在再试一次
            </button>
          )}
        </td>
      </tr>
    );
  };
  return (
    <div className="panel">
      <div className="section-title">成员（{active.length}）</div>
      {list.length === 0 ? (
        <p className="muted">还没有取到本所的成员名单（连上中软后自动更新）。</p>
      ) : (
        <table className="members-table">
          <thead>
            <tr>
              <th>姓名</th>
              <th>角色</th>
              <th>加入时间</th>
              <th>在用电脑</th>
              <th>状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {active.map(row)}
            {removed.map(row)}
          </tbody>
        </table>
      )}
      {asking && (
        <div className="card" role="alertdialog" aria-label={`移出 ${memberLabel(asking.member)}`}>
          <div className="section-title">移出 {memberLabel(asking.member)}？</div>
          {asking.lines.map((l, i) => (
            <p key={i} className={i === 0 ? "" : "muted"}>
              {l}
            </p>
          ))}
          <label>
            <input type="checkbox" checked={asking.ack} onChange={(e) => setAsking({ ...asking, ack: e.target.checked })} /> {memberLabel(asking.member)} 已交接完，或律所决定不再等
          </label>
          <div className="card-actions">
            <button className="btn-ghost btn-danger" disabled={!asking.ack || busy} onClick={() => void run(() => members.remove(asking.member.member_id))}>
              {busy ? "正在移出…" : "移出律所"}
            </button>
            <button className="btn-ghost" onClick={() => setAsking(null)}>
              取消
            </button>
          </div>
        </div>
      )}
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      {!data?.can_remove && list.length > 0 && <p className="muted">移出成员要在开通律所的那台电脑上操作（和批准新成员是同一台）；停用某一台电脑可以在任一管理员或合伙人的电脑上做。</p>}
    </div>
  );
}

