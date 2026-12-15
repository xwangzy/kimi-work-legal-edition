/**
 * 登录页（契约 §2、§3.1）：一个页面、五种视图——
 *   login     邮箱 + 密码（律师、团队管理员、中软平台人员同一入口）
 *   verify    V55 G0①：平台人员、团队管理员与风控再输一次动态码（或恢复码）
 *   enroll    第一次登录先绑定两步验证，恢复码只显示一次
 *   register  注册：开通码 / 邀请码（注册方式 code 时必填）；成功后若 onboarding 要在客户端完成开通或入组，给出下一步
 *   reset     设置或重置密码：邮箱验证码、管理员给的重置码、平台人员的设置码（首次设置也走这里）
 * 本模块只管登录卡片；拿到会话后交给 app.js 的 onAuthed。
 */
import * as api from "./api.js";
import { enrollFlow } from "./mfa.js";
import { $, btn, clear, errText, h, normCode, otpInput } from "./ui.js";

const st = { meta: null, email: "", onAuthed: null };

export function initAuth({ onAuthed, meta }) {
  st.onAuthed = onAuthed;
  st.meta = meta ?? null;
}
export const setMeta = (m) => (st.meta = m);

/** 密码本页预检（与控制面同一规则：≥10 位、字母与数字、不含邮箱前缀；以控制面结果为准） */
export function passwordHint(next, again, email) {
  if (String(next).length < 10) return "密码至少 10 位";
  if (!/[A-Za-z]/.test(next) || !/[0-9]/.test(next)) return "密码须同时包含字母和数字";
  const local = String(email ?? "").split("@")[0].toLowerCase();
  if (local.length >= 3 && String(next).toLowerCase().includes(local)) return "密码不要包含邮箱前缀";
  if (again !== undefined && next !== again) return "两次输入的密码不一致";
  return null;
}
const PW_RULE = "至少 10 位，同时包含字母和数字，不含邮箱前缀。";
/**
 * 注册页的码分三种，控制面按字段名区分（server.ts /v1/auth/register）：律所开通码 / 成员邀请码（20 位）与平台注册邀请码（12 位）走 code，
 * 团队邀请码走 team_invite_code（16 位，字母表无 0、1、I、L、O，与 server.ts 的 normalizeTeamCode 同一规则）。三种长度不同，不会认错。
 * 控制台评审第一轮（既有缺陷）：原先一律放进 code，团队邀请码在网页注册页报“邀请码或开通码不正确”。
 */
const TEAM_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/;
export const isTeamInviteCode = (v) => TEAM_CODE_RE.test(String(v ?? "").toUpperCase().replace(/[\s-]/g, ""));
/** 注册请求体里的码：团队邀请码放 team_invite_code，其余放 code（控制面再按格式区分开通码与平台注册邀请码） */
export const registerCodeField = (v) => ((c) => (!c ? {} : isTeamInviteCode(c) ? { team_invite_code: c } : { code: c }))(String(v ?? "").trim());

/** 官方 Logomark（取 index.html 的模板，避免在脚本里重复一份路径）。 */
function logomark() {
  const t = document.getElementById("tpl-logomark");
  return t ? t.content.firstElementChild.cloneNode(true) : null;
}

function shell(title, sub, ...body) {
  const cfg = api.config();
  const card = $("#auth-card");
  clear(
    card,
    // 品牌（第 51 批）：官方 Logomark（index.html 里的模板）+ 两行签名，与律师端登录页同一组合
    h("div", { class: "auth-brand" }, logomark(), h("div", { class: "brand-text" }, h("b", {}, "Kimi Work"), h("span", { class: "brand-edition" }, "法律版 · 云端控制台"), cfg ? h("small", {}, cfg.label || cfg.deployment) : null)),
    h("div", { class: "auth-titles" }, h("h1", {}, title), sub ? h("p", {}, sub) : null),
    ...body,
  );
  $("#auth").classList.remove("wide");
  $("#boot").hidden = true;
  $("#app").hidden = true;
  $("#auth").hidden = false;
  return card;
}
const fieldEl = (label, input, hint) => h("div", { class: "field" }, h("label", { for: input.id }, label), input, hint ? h("small", { class: "hint" }, hint) : null);
const input = (id, attrs) => h("input", { id, spellcheck: "false", autocapitalize: "off", ...attrs });
const submitting = async (button, label, fn) => {
  const keep = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = keep;
  }
};
const links = (...items) => h("div", { class: "auth-links" }, items.filter(Boolean));
const linkTo = (label, fn) => h("button", { type: "button", class: "link", onclick: fn }, label);
const registration = () => st.meta?.registration ?? null;

// ─── 登录 ──────────────────────────────────────────────────────────
export function showLogin(message, tone = "error") {
  const email = input("lg-email", { type: "email", name: "email", autocomplete: "username", value: st.email, placeholder: "name@example.com" });
  const pw = input("lg-pw", { type: "password", name: "password", autocomplete: "current-password" });
  const err = h("p", { class: tone === "error" ? "form-error" : "form-note", role: tone === "error" ? "alert" : "status" }, message ?? "");
  const submit = h("button", { type: "submit", class: "btn primary block" }, "登录");
  const form = h("form", { class: "auth-form", novalidate: true }, fieldEl("邮箱", email), h("div", { class: "field" }, h("div", { class: "label-row" }, h("label", { for: "lg-pw" }, "密码"), linkTo("忘记密码？", () => showReset({ email: email.value.trim() }))), pw), err, submit);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.className = "form-error";
    err.textContent = "";
    const e = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return void ((err.textContent = "请输入邮箱"), email.focus());
    if (!pw.value) return void ((err.textContent = "请输入密码"), pw.focus());
    st.email = e;
    await submitting(submit, "正在登录…", async () => {
      try {
        const r = await api.auth.login(e, pw.value);
        pw.value = "";
        await st.onAuthed(r);
      } catch (x) {
        err.textContent = errText(x);
        pw.select();
      }
    });
  });
  const reg = registration();
  shell(
    "登录",
    "律师、律所管理员与中软平台人员用同一个账号登录。",
    form,
    links(reg === "closed" ? null : linkTo("注册账号", () => showRegister()), linkTo("首次设置密码 / 我有设置码", () => showReset({ email: email.value.trim(), setup: true }))),
    h("p", { class: "auth-foot" }, "关闭标签页即退出；平台人员闲置 30 分钟或登录满 12 小时需重新登录。"),
  );
  (email.value ? pw : email).focus();
}

// ─── 两步验证（V55 G0①） ─────────────────────────────────────────────
/** 密码已对：再输动态码。onDone 完成；onLogout 退出换账号 */
export function showVerify(me, { onDone, onLogout }) {
  let recovery = false;
  let code;
  const err = h("p", { class: "form-error", role: "alert" });
  const submit = h("button", { type: "submit", class: "btn primary block" }, "验证");
  const slot = h("div", { class: "field" });
  const draw = () => {
    code = otpInput({ recovery, onFull: () => form.requestSubmit() });
    code.id = "mfa-code";
    clear(slot, h("label", { for: "mfa-code" }, recovery ? "恢复码" : "手机上的 6 位码"), code, recovery ? h("small", { class: "hint" }, "每个恢复码只能用一次；登录后可在“账号与安全”里换一批新的。") : null);
    code.focus();
  };
  const toggle = linkTo("手机不在身边？用恢复码", () => ((recovery = !recovery), (toggle.textContent = recovery ? "改用 6 位码" : "手机不在身边？用恢复码"), draw()));
  const form = h("form", { class: "auth-form", novalidate: true }, slot, err, submit);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (submit.disabled) return;
    err.textContent = "";
    const c = normCode(code.value, recovery);
    if (c.length < (recovery ? 8 : 6)) return void ((err.textContent = recovery ? "请输入完整的恢复码" : "请输入 6 位数字"), code.focus());
    await submitting(submit, "正在验证…", async () => {
      try {
        await api.auth.mfaVerify(c);
        await onDone();
      } catch (x) {
        if (api.isSessionLost(x)) return;
        err.textContent = errText(x);
        code.select();
      }
    });
  });
  shell("两步验证", `${me?.account?.email ?? me?.account?.name ?? st.email} · 打开手机上的动态码应用，输入当前显示的 6 位码。`, form, links(toggle, linkTo("换个账号登录", onLogout)), h("p", { class: "auth-foot" }, "手机和恢复码都不在了：请另一位管理员在控制台里为你重置两步验证。"));
  draw();
}
/** 第一次登录：先绑定两步验证 */
export function showEnroll(me, { onDone, onLogout }) {
  const box = h("div", { class: "enroll-box" });
  shell("绑定两步验证", `${me?.account?.email ?? me?.account?.name ?? st.email} · 管理账号登录控制台，除了密码还要手机上的动态码。绑定一次，以后每次登录输 6 位码。`, box, links(linkTo("退出登录", onLogout)));
  $("#auth").classList.add("wide");
  enrollFlow(box, { onDone });
}

// ─── 注册 ──────────────────────────────────────────────────────────
export function showRegister() {
  const reg = registration();
  const email = input("rg-email", { type: "email", autocomplete: "username", value: st.email });
  const name = input("rg-name", { type: "text", autocomplete: "name", maxlength: 40 });
  const code = input("rg-code", { type: "text", autocomplete: "off", placeholder: reg === "code" ? "必填" : "选填：团队邀请码、律所开通码或邀请码" });
  const org = input("rg-org", { type: "text", maxlength: 40, placeholder: "选填：不填则为“你的姓名的工作室”" });
  const pw = input("rg-pw", { type: "password", autocomplete: "new-password" });
  const again = input("rg-again", { type: "password", autocomplete: "new-password" });
  const err = h("p", { class: "form-error", role: "alert" });
  const submit = h("button", { type: "submit", class: "btn primary block" }, "注册");
  const orgField = fieldEl("工作室名称", org, "不带码注册会开一个个人版试用工作室");
  const syncOrg = () => (orgField.hidden = reg === "code" || code.value.trim() !== "");
  code.addEventListener("input", syncOrg);
  const form = h(
    "form",
    { class: "auth-form", novalidate: true },
    fieldEl("邮箱", email),
    fieldEl("姓名", name),
    fieldEl("开通码或邀请码", code, reg === "code" ? "向中软客户经理（开通码）或律所、团队管理员（邀请码）索取" : "团队或律所发的码会把你加入；不填即开个人版试用"),
    orgField,
    fieldEl("密码", pw, PW_RULE),
    fieldEl("再输入一次密码", again),
    err,
    submit,
  );
  syncOrg();
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const e = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return void ((err.textContent = "请输入邮箱"), email.focus());
    if (!name.value.trim()) return void ((err.textContent = "请填写姓名"), name.focus());
    if (reg === "code" && !code.value.trim()) return void ((err.textContent = "请输入开通码或邀请码"), code.focus());
    const bad = passwordHint(pw.value, again.value, e);
    if (bad) return void ((err.textContent = bad), pw.focus());
    st.email = e;
    await submitting(submit, "正在注册…", async () => {
      try {
        const body = { email: e, name: name.value.trim(), password: pw.value, ...registerCodeField(code.value) };
        if (!code.value.trim() && org.value.trim()) body.org_name = org.value.trim();
        const r = await api.auth.register(body);
        pw.value = again.value = "";
        const state = r.onboarding?.state;
        if (state === "needs_founder_setup" || state === "needs_device_join") return showNextStep(r);
        await st.onAuthed(r);
      } catch (x) {
        err.textContent = errText(x);
      }
    });
  });
  shell("注册账号", reg === "code" ? "凭律所、团队或中软发的码注册。" : "注册后可在网页查看用量；律师工作在客户端里完成。", form, links(linkTo("已有账号，去登录", () => showLogin())));
  (email.value ? name : email).focus();
}

/**
 * 注册成功但还要在客户端完成开通 / 入组：讲清下一步。
 * 控制台评审第一轮（既有缺陷）：自助注册开的是个人版工作室（workspace.kind = personal）——第一次在客户端登录即开通，不用开通码；
 * 下一步不写“律所开通 / 律所密钥”（那是凭开通码开通的团队、律所版负责人的步骤）。
 */
function showNextStep(r) {
  const founder = r.onboarding.state === "needs_founder_setup";
  const personal = r.workspace?.kind === "personal";
  const firm = r.onboarding.firm?.name ?? r.account?.org?.name ?? "";
  shell(
    "账号已注册",
    `${r.account?.email ?? st.email}${firm ? ` · ${firm}` : ""}`,
    h(
      "div",
      { class: "next-step" },
      h("b", {}, personal && founder ? "下一步：在客户端登录一次即开通" : founder ? "下一步：在客户端完成律所开通" : "下一步：在客户端完成入组"),
      h(
        "ol",
        {},
        h("li", {}, personal ? "在你的电脑上安装并打开 Kimi Work 法律版客户端；" : "在你的办公电脑上安装并打开 Kimi Work 法律版客户端；"),
        h("li", {}, "用刚注册的邮箱和密码登录；"),
        personal && founder
          ? h("li", {}, "第一次登录即在这台电脑上开通你的个人工作室，不用开通码。")
          : founder
            ? h("li", {}, "按提示生成本所密钥并完成开通（律所密钥只在这台管理员电脑上生成与保管）。")
            : h("li", {}, "客户端会提交入组申请，请律所管理员在其电脑上批准；批准后即可使用。"),
      ),
      h("p", { class: "muted small" }, "网页控制台可以查看你的用量、管理登录与电脑；律师工作在客户端里完成。"),
    ),
    h("div", { class: "btn-row" }, btn("进入控制台", (ev) => submitting(ev.currentTarget, "正在进入…", () => st.onAuthed(r)), { kind: "primary" }), btn("退出", async () => (api.saveSession(r.session_token), await api.logout(), showLogin("已退出", "note")))),
  );
}

// ─── 设置 / 重置密码 ────────────────────────────────────────────────
export function showReset(o = {}) {
  const email = input("rs-email", { type: "email", autocomplete: "username", value: o.email ?? st.email });
  const code = input("rs-code", { type: "text", autocomplete: "one-time-code", placeholder: o.setup ? "设置码" : "验证码或重置码", value: o.code ?? "" });
  const pw = input("rs-pw", { type: "password", autocomplete: "new-password" });
  const again = input("rs-again", { type: "password", autocomplete: "new-password" });
  const err = h("p", { class: "form-error", role: "alert" });
  const note = h("p", { class: "form-note", role: "status" });
  const submit = h("button", { type: "submit", class: "btn primary block" }, "保存密码");
  const sendBtn = btn("发送验证码到邮箱", async (ev) => {
    err.textContent = note.textContent = "";
    const e = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return void ((err.textContent = "请先输入邮箱"), email.focus());
    await submitting(ev.currentTarget, "正在发送…", async () => {
      try {
        const r = await api.auth.resetRequest(e);
        note.textContent = r.message ?? (r.channel === "email" ? "如果这个邮箱已注册，验证码已发到邮箱（15 分钟内有效）" : "请联系律所管理员或中软客服获取重置码");
        code.focus();
      } catch (x) {
        err.textContent = errText(x);
      }
    });
  }, { size: "sm" });
  const form = h(
    "form",
    { class: "auth-form", novalidate: true },
    fieldEl("邮箱", email),
    h("div", { class: "field" }, h("div", { class: "label-row" }, h("label", { for: "rs-code" }, o.setup ? "设置码" : "验证码 / 重置码 / 设置码"), o.setup ? null : sendBtn), code, h("small", { class: "hint" }, o.setup ? "系统管理员新建人员或律所管理员重置后给你的一次性码；平台首位系统管理员的设置码在服务器的 bootstrap-admin.txt 里。" : "邮箱收到的 6 位验证码，或管理员给你的一次性重置码。")),
    fieldEl("新密码", pw, PW_RULE),
    fieldEl("再输入一次新密码", again),
    note,
    err,
    submit,
  );
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const e = email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return void ((err.textContent = "请输入邮箱"), email.focus());
    if (!code.value.trim()) return void ((err.textContent = "请输入码"), code.focus());
    const bad = passwordHint(pw.value, again.value, e);
    if (bad) return void ((err.textContent = bad), pw.focus());
    await submitting(submit, "正在保存…", async () => {
      try {
        await api.auth.resetConfirm(e, code.value.trim(), pw.value);
        st.email = e;
        pw.value = again.value = "";
        showLogin("密码已设置：请用新密码登录。该账号在其他地方的登录已全部退出。", "note");
      } catch (x) {
        err.textContent = errText(x);
      }
    });
  });
  shell(o.setup ? "首次设置密码" : "设置或重置密码", o.setup ? "用一次性设置码为你的账号设置密码。" : "用邮箱验证码或管理员给的重置码设置新密码。", form, links(o.setup ? linkTo("忘记密码？用邮箱验证码", () => showReset({ email: email.value.trim() })) : linkTo("我有设置码", () => showReset({ email: email.value.trim(), setup: true })), linkTo("返回登录", () => showLogin())));
  (email.value ? code : email).focus();
}
