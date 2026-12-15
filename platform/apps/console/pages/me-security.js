/**
 * 我的 · 账号与安全（成员与平台人员都有）：资料、改密码、两步验证（V55 G0①）、登录记录与下线、外观。
 * 接口：GET /v1/auth/me；POST /v1/auth/password、/sessions/{sid}/revoke、/mfa/totp/setup|enable、/mfa/recovery（契约 §3.1）。
 */
import * as api from "../api.js";
import { passwordHint } from "../auth.js";
import { enrollFlow, showRecovery } from "../mfa.js";
import { CREATED_VIA, ctx, isPersonalSpace, pageHead, platformText, roleLabel, roleText, SESSION_SEEN_TIP, versionText } from "../domain.js";
import { badge, btn, clear, closeDrawer, confirmAction, dataTable, errText, facts, fmt, h, load, mono, openDrawer, panel, segmented, toast } from "../ui.js";

const KIND = { web: "网页", desktop: "客户端" };
/** 控制台评审 P2-7：客户端按上报的系统写“客户端（macOS）/（Windows）”（原先一律写“Windows 客户端”，Mac 上显示成“Windows 客户端 darwin 0.13.1”）；没上报系统的只写“客户端” */
const kindText = (s) => (s.kind === "desktop" && s.client?.platform ? `客户端（${platformText(s.client.platform)}）` : KIND[s.kind] ?? s.kind ?? "—");

export function render(page) {
  page.append(pageHead("账号与安全", "资料、密码、登录验证与登录记录"));
  const box = h("div", { class: "stack" });
  page.append(box);
  load(box, () => api.auth.me(), (me) => {
    ctx.me = { ...ctx.me, ...me };
    draw(box, ctx.me);
  }, "正在读取账号…");
}

function draw(box, me) {
  const a = me.account ?? {};
  const staff = ctx.kind === "staff";
  clear(
    box,
    h(
      "div",
      { class: "grid-2" },
      panel(
        "资料",
        facts([
          ["姓名", a.name],
          ["邮箱", a.email],
          staff ? ["角色", h("span", { class: "badges" }, (a.roles ?? []).map((r) => badge(roleLabel(r), "neutral")))] : isPersonalSpace() ? ["工作空间", "个人空间"] : ["团队", me.workspace?.name ?? me.firm?.name ?? a.org?.name ?? a.tid],
          staff || isPersonalSpace() ? null : ["团队角色", roleText(ctx.firmRole)],
          // 评审第三轮 U1：离所工作室（关联账号的个人空间——一个人至多一个个人空间，关联的那个只会是离开团队时开的）写明来历
          staff ? null : ["加入方式", CREATED_VIA[a.created_via] ?? (a.person && isPersonalSpace() ? CREATED_VIA.team_exit : a.created_via) ?? "—"],
          ["注册于", fmt.full(a.created_at)],
          ["上次登录", fmt.full(a.last_login_at)],
        ]),
        { sub: staff ? "中软平台人员" : isPersonalSpace() ? "个人空间" : "团队成员" },
      ),
      passwordPanel(a),
    ),
    h("div", { class: "grid-2" }, mfaPanel(me, () => render.reloadBox?.()), appearancePanel()),
    sessionsPanel(me, () => render.reloadBox?.()),
  );
  render.reloadBox = () => load(box, () => api.auth.me(), (m) => ((ctx.me = { ...ctx.me, ...m }), draw(box, ctx.me)), "正在读取账号…");
}

function passwordPanel(a) {
  const err = h("p", { class: "form-error", role: "alert" });
  const inp = (name, label, auto, hint) => h("div", { class: "field" }, h("label", { for: `pw-${name}` }, label), h("input", { id: `pw-${name}`, name, type: "password", autocomplete: auto }), hint ? h("small", { class: "hint" }, hint) : null);
  const ok = h("button", { type: "submit", class: "btn primary" }, "保存新密码");
  const f = h("form", { class: "settings-form", novalidate: true }, h("input", { type: "text", name: "username", autocomplete: "username", value: a.email ?? "", hidden: true }), inp("current", "当前密码", "current-password"), inp("next", "新密码", "new-password", "至少 10 位，同时包含字母和数字，不含邮箱前缀。"), inp("again", "再输入一次新密码", "new-password"), err, h("div", { class: "btn-row" }, ok));
  f.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const current = f.current.value;
    const next = f.next.value;
    if (!current) return void (err.textContent = "请输入当前密码");
    const bad = passwordHint(next, f.again.value, a.email);
    if (bad) return void (err.textContent = bad);
    if (next === current) return void (err.textContent = "新密码不能与当前密码相同");
    ok.disabled = true;
    try {
      const r = await api.auth.password(current, next);
      f.reset();
      toast(r.other_sessions_revoked ? `密码已更新，另有 ${r.other_sessions_revoked} 处登录已退出` : "密码已更新");
    } catch (e) {
      err.textContent = errText(e);
    } finally {
      ok.disabled = false;
    }
  });
  return panel("修改密码", f, { sub: "保存后，你在其他地方的登录会全部退出" });
}

/** 两步验证：平台人员、团队管理员与风控登录网页必须过；别的成员不需要，不出这块 */
function mfaPanel(me, reload) {
  const m = me.mfa ?? me.account?.mfa;
  if (!m?.required) return null;
  const change = async () => {
    const ok = await confirmAction({ title: "换一部手机", consequences: ["用新手机扫码并输入动态码后，旧手机上的动态码立即失效；", "恢复码换成新的一批；", "你在别处的网页登录会全部退出。"], confirmLabel: "继续" });
    if (!ok) return;
    const box = h("div");
    const dr = openDrawer({ title: "换一部手机", subtitle: "用新手机重新绑定两步验证", body: box });
    enrollFlow(box, { onCancel: () => dr.close(), onDone: () => (dr.close(), toast("已换成新手机"), reload()) });
  };
  const renew = async () => {
    const r = await confirmAction({ title: "换一批恢复码", consequences: ["旧的恢复码全部作废；", "新的恢复码只显示一次，请当场保存。"], confirmLabel: "生成", run: () => api.auth.newRecovery() });
    if (!r?.recovery_codes) return;
    const box = h("div");
    const dr = openDrawer({ title: "新的恢复码", body: box, onClose: reload });
    showRecovery(box, r.recovery_codes, () => dr.close(), "恢复码已更换");
  };
  return panel(
    "两步验证",
    h(
      "div",
      { class: "stack-sm" },
      facts([["状态", m.enrolled ? badge("已绑定", "ok") : badge("未绑定", "warn")], m.enrolled ? ["绑定于", fmt.full(m.enrolled_at)] : null, m.enrolled ? ["剩余恢复码", h("span", { class: Number(m.recovery_left) <= 2 ? "tone-text-warn" : "" }, `${fmt.int(m.recovery_left)} 个`)] : null]),
      h("div", { class: "btn-row" }, btn("换一部手机…", change), btn("换一批恢复码…", renew)),
    ),
    { sub: "登录控制台除密码外还要手机上的动态码" },
  );
}

function appearancePanel() {
  const box = h("div");
  const draw = () => clear(box, segmented([{ id: "system", label: "跟随系统" }, { id: "light", label: "浅色" }, { id: "dark", label: "深色" }], ctx.themePref?.() ?? "system", (v) => (ctx.setTheme?.(v), draw()), "主题"));
  draw();
  return panel("外观", h("div", { class: "stack-sm" }, box, h("p", { class: "muted small" }, "只记在这台电脑的浏览器里。")));
}

function sessionsPanel(me, reload) {
  const rows = me.sessions ?? [];
  const others = rows.filter((s) => !s.current);
  const revoke = async (s) => {
    const r = await confirmAction({ title: "让这处登录退出", consequences: [`${kindText(s)} · ${fmt.full(s.created_at)} 登录的会话立即失效；`, "对方要再用须重新输入密码。"], confirmLabel: "下线", run: () => api.auth.revokeSession(s.sid) });
    if (r) (toast("已退出"), reload());
  };
  const revokeOthers = async () => {
    const r = await confirmAction({
      title: "其他登录全部退出",
      danger: true,
      consequences: [`除本页外的 ${others.length} 处登录立即失效（含客户端）；`, "客户端要再用须重新登录；正在进行的任务会在下一次调用 AI 时失败。"],
      confirmLabel: "全部退出登录",
      run: async () => {
        for (const s of others) await api.auth.revokeSession(s.sid);
        return true;
      },
    });
    if (r) (toast("其他登录已全部退出"), reload());
  };
  return panel(
    "登录记录",
    dataTable({
      rows,
      state: { sort: "last_seen_at", asc: false },
      empty: "没有未过期的登录",
      columns: [
        { key: "kind", label: "位置", render: (s) => h("span", { class: "cell-2" }, h("b", {}, kindText(s)), s.kind === "desktop" && s.client ? h("small", {}, versionText(s.client.version)) : null) },
        { key: "device_id", label: "电脑", render: (s) => (s.device_id ? mono(s.device_id) : "—") },
        { key: "created_at", label: "登录于", render: (s) => fmt.full(s.created_at) },
        // 第 75 批（A3 §4.7）：“最近活动”改“最近在线”——登录会话的最近时刻是客户端核对登录（或网页打开）时刷新的，表示在线，不表示在用
        { key: "last_seen_at", label: "最近在线", title: `${SESSION_SEEN_TIP}（网页登录在页面打开时刷新）`, render: (s) => h("span", { title: fmt.full(s.last_seen_at) }, fmt.ago(s.last_seen_at)) },
        { key: "idle_expires_at", label: "闲置到期", render: (s) => fmt.time(s.idle_expires_at) },
        { key: "_act", label: "", sortable: false, class: "act", render: (s) => (s.current ? badge("本页", "accent") : btn("退出登录", () => revoke(s), { size: "sm" })) },
      ],
    }),
    { sub: "不认识的登录请立即让它退出并修改密码", actions: others.length ? btn("其他全部退出登录", revokeOthers, { size: "sm", kind: "danger" }) : null },
  );
}
