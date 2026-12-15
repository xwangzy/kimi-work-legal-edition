/**
 * 我的 · 通知（成员账号）：新电脑登录、风控任命、删除确认、批量移出、离职停用、模型服务变更。不含任何事项名称与内容。
 * 关于自己电脑的通知可以直接答“是我的 / 这不是我的电脑”；否认后那台电脑立即停用。
 * 接口：GET /v1/me/notices；POST /v1/me/notices/{id}/read、/v1/me/devices/{id}/receipt {answer}。
 */
import * as api from "../api.js";
import { ctx, go, isPersonalSpace, pageHead } from "../domain.js";
import { badge, btn, clear, confirmAction, emptyBlock, fmt, h, load, mono, toast } from "../ui.js";

const LEVEL = { info: ["通知", "neutral"], warn: ["留意", "warn"], critical: ["重要", "danger"] };
const GOV = new Set(["risk_proposed", "risk_changed", "confirm_requested", "confirm_decided", "risk_missing", "firm_change", "members_removed"]);

/** “这不是我的电脑”：确认后立即停用那台电脑；返回是否已停用 */
export async function denyDevice(deviceId, name) {
  const r = await confirmAction({
    title: "这不是我的电脑",
    danger: true,
    lead: h("p", {}, h("b", {}, name || "这台电脑"), h("span", { class: "muted mono" }, ` ${deviceId}`)),
    consequences: ["那台电脑立即停用，登录一并退出；", isPersonalSpace() ? "不可撤销：真是你的电脑，须重新登录登记。" : "团队管理员和风控会收到通知；", "建议马上改密码：能登记电脑的人知道你的密码或拿到过验证码。"],
    confirmLabel: "停用这台电脑",
    run: () => api.post(`/v1/me/devices/${api.seg(deviceId)}/receipt`, { answer: "not_mine" }),
  });
  if (r) toast("已停用那台电脑，请尽快改密码");
  return !!r;
}

export function render(page) {
  const box = h("div", { class: "stack" });
  page.append(pageHead("通知", "电脑、成员与风控方面的提醒"), box);
  const reload = () => load(box, () => api.get("/v1/me/notices"), (r) => (ctx.setNavBadge?.("me/notices", r.unread), draw(box, r.notices ?? [], reload)), "正在读取通知…");
  reload();
}

function draw(box, list, reload) {
  if (!list.length) return void clear(box, emptyBlock("没有通知", "有新电脑登录、成员变动等情况时会出现在这里"));
  const mark = async (n) => {
    try {
      await api.post(`/v1/me/notices/${api.seg(n.id)}/read`);
      reload();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  const mine = async (n) => {
    try {
      await api.post(`/v1/me/devices/${api.seg(n.refs.device_id)}/receipt`, { answer: "mine" });
      await api.post(`/v1/me/notices/${api.seg(n.id)}/read`);
      toast("已记下：这是你的电脑");
      reload();
    } catch (e) {
      toast(e.message, "error");
    }
  };
  const myUid = ctx.me?.member_uid ?? null;
  const unread = list.filter((n) => !n.read_at);
  clear(
    box,
    unread.length > 1
      ? h("div", { class: "toolbar" }, h("span", { class: "muted" }, `${unread.length} 条未读`), btn("全部标为已读", async (ev) => {
          ev.currentTarget.disabled = true;
          for (const n of unread) await api.post(`/v1/me/notices/${api.seg(n.id)}/read`).catch(() => {});
          reload();
        }, { size: "sm" }))
      : null,
    h(
      "ul",
      { class: "notice-list" },
      list.map((n) => {
        const own = n.kind === "device_added" && n.refs?.device_id && n.refs.member === myUid;
        return h(
          "li",
          { class: ["notice-item", !n.read_at && "unread", n.level === "critical" && "critical"] },
          h("div", { class: "notice-head" }, badge(...(LEVEL[n.level] ?? LEVEL.info)), h("b", {}, n.title), h("time", { class: "muted small", title: fmt.full(n.at) }, fmt.ago(n.at))),
          h("p", {}, n.text, n.refs?.device_id ? h("span", { class: "muted small" }, ` 电脑编号 `, mono(n.refs.device_id)) : null),
          h(
            "div",
            { class: "btn-row" },
            own && !n.read_at ? [btn("是我的", () => mine(n), { size: "sm" }), btn("这不是我的电脑", async () => (await denyDevice(n.refs.device_id)) && (await mark(n)), { size: "sm", kind: "danger" })] : null,
            GOV.has(n.kind) && ctx.governance ? btn("去处理", () => go("firm/governance"), { size: "sm" }) : null,
            !n.read_at && !own ? btn("标为已读", () => mark(n), { size: "sm" }) : null,
          ),
        );
      }),
    ),
  );
}
