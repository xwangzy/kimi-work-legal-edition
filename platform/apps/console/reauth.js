/**
 * 复核框（契约 §2.3；V55 G0① 起绑定了两步验证的再加 6 位动态码）：危险操作遇 401 reauth_required 时弹出。
 *
 * 复核：POST /v1/auth/reauth {password, code?}；成功后 api.js 自动重试原请求，10 分钟内其他危险操作也不再询问（放行按会话，不按操作类别）。
 *   复核框用单独的 <dialog id="reauth">，叠在确认框之上（确认框里的操作正在等它）。
 */
import * as api from "./api.js";
import { $, clear, errText, h, icon, normCode, otpInput, toast } from "./ui.js";

/**
 * 复核框：密码 + 动态码（没绑定两步验证的只要密码；用手机号登录、没设过密码的只要动态码）。返回 Promise<boolean>。
 * @param {{reason?:string, email?:string, mfa?:boolean, hasPassword?:boolean}} o
 */
export function reauthDialog(o = {}) {
  const d = $("#reauth");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
      if (d.open) d.close();
    };
    const err = h("p", { class: "form-error", role: "alert" });
    const pw = h("input", { type: "password", name: "password", autocomplete: "current-password", id: "ra-pw" });
    const withPw = !(o.mfa && o.hasPassword === false);
    let recovery = false;
    let code = null;
    const codeWrap = h("div", { class: "field" });
    const drawCode = () => {
      code = otpInput({ recovery, onFull: () => f.requestSubmit() });
      code.id = "ra-code";
      clear(codeWrap, h("div", { class: "label-row" }, h("label", { for: "ra-code" }, recovery ? "恢复码" : "手机上的 6 位码"), h("button", { type: "button", class: "link", onclick: () => ((recovery = !recovery), drawCode(), code.focus()) }, recovery ? "改用 6 位码" : "用恢复码")), code);
    };
    if (o.mfa) drawCode();
    const ok = h("button", { type: "submit", class: "btn primary" }, "复核并继续");
    const cancel = h("button", { type: "button", class: "btn", onclick: () => finish(false) }, "取消");
    const f = h(
      "form",
      { class: "modal-form", novalidate: true },
      h("h2", { class: "modal-title" }, icon("shield"), "复核身份"),
      h("p", { class: "modal-lead" }, o.reason ?? `这是一项危险操作：请再输一次${!withPw ? "动态码" : o.mfa ? "密码和动态码" : "密码"}。复核后 10 分钟内，其他危险操作也不再询问。`),
      h("input", { type: "text", name: "username", autocomplete: "username", value: o.email ?? "", hidden: true }),
      withPw ? h("div", { class: "field" }, h("label", { for: "ra-pw" }, "密码"), pw) : null,
      o.mfa ? codeWrap : null,
      err,
      h("div", { class: "modal-actions" }, cancel, ok),
    );
    f.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      if (withPw && !pw.value) return void ((err.textContent = "请输入密码"), pw.focus());
      const c = code ? normCode(code.value, recovery) : "";
      if (code && c.length < (recovery ? 8 : 6)) return void ((err.textContent = recovery ? "请输入完整的恢复码" : "请输入 6 位数字"), code.focus());
      ok.disabled = cancel.disabled = true;
      try {
        await api.auth.reauth(withPw ? pw.value : "", c || undefined);
        pw.value = "";
        toast("已复核");
        finish(true);
      } catch (e) {
        if (api.isSessionLost(e)) return finish(false);
        err.textContent = errText(e);
        ok.disabled = cancel.disabled = false;
        (e.code === "mfa_code_invalid" && code ? code : withPw ? pw : code).select();
      }
    });
    d.className = "modal";
    clear(d, f);
    d.onclose = () => finish(false);
    d.oncancel = (ev) => {
      if (cancel.disabled) ev.preventDefault();
    };
    d.showModal();
    (withPw ? pw : code).focus();
  });
}
