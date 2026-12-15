/**
 * 团队 · 风控与审计（管理员、合伙人、风控可看；设置只有管理员能改）：
 *   确认   风控任命（提名人 + 另一位合伙人或管理员确认，本人不能参与）；删除事项与解除保全的第二人确认；
 *          请中软运营重置副本、撤销删除（管理员提出、风控确认，运营才能动手）
 *   设置   使用统计、保留期、通用办公按人开通、事项成员核验
 *   导出   审计记录（操作记录、通用办公去向、对外版标识日志）
 * 接口：GET /v1/firm/governance；POST /v1/firm/risk/proposals[/{id}/confirm|reject|withdraw]、/v1/firm/matter-confirmations/{id}/confirm|reject、/v1/firm/relay-ops[/{id}/confirm|reject|withdraw]；
 *       PUT /v1/firm/usage-stats|retention|office-members|member-chain；GET /v1/firm/audit/export。
 */
import * as api from "../api.js";
import { ctx, pageHead, roleText } from "../domain.js";
import { badge, bjDay, btn, clear, confirmAction, dataTable, dayShift, emptyBlock, field, fmt, fold, h, icon, load, mono, note, panel, readForm, segmented, settingRow, stateCell, tabBar, toast } from "../ui.js";

const TABS = [["confirm", "风控与确认"], ["settings", "设置"], ["export", "审计导出"]];
const PROPOSAL = { pending: ["待确认", "warn"], confirmed: ["已生效", "ok"], rejected: ["未同意", "neutral"], withdrawn: ["已撤回", "neutral"], expired: ["已过期", "neutral"] };
const CONFIRM = { pending: ["待确认", "warn"], confirmed: ["已确认", "ok"], rejected: ["未同意", "neutral"], withdrawn: ["已撤回", "neutral"], expired: ["已过期", "neutral"] };
const ACTION = { delete: "删除事项", release_hold: "解除保全" };
const OP = { reset: "重置加密副本", restore: "撤销删除" };
const REASON = { early: "提前删除", due: "保留期已到", other: "其他" };
const KEEP = [["", "不设"], ["1095", "3 年"], ["1825", "5 年"], ["3650", "10 年"], ["5475", "15 年"], ["7300", "20 年"]];

export function render(page, r) {
  const tabs = h("div");
  const box = h("div", { class: "stack" });
  page.append(pageHead("风控与审计", "涉及两个人才能办的事，和全团队的安全设置。这里看不到事项名称与内容"), tabs, box);
  let tab = TABS.some(([id]) => id === r.params.tab) ? r.params.tab : "confirm";
  const reload = () => load(box, () => api.get("/v1/firm/governance"), (d) => draw(d), "正在读取…");
  const draw = (d) => {
    const waiting = (d.proposals ?? []).filter((p) => p.status === "pending").length + [...(d.confirmations ?? []), ...(d.relay_ops ?? [])].filter((c) => c.status === "pending").length;
    clear(tabs, tabBar(TABS.map(([id, label]) => ({ id, label, count: id === "confirm" && waiting ? waiting : undefined })), tab, (id) => ((tab = id), draw(d))));
    clear(box);
    if (tab === "confirm") box.append(riskPanel(d, reload), confirmPanel(d, reload), relayOpPanel(d, reload), offboardPanel(d));
    else if (tab === "settings") box.append(settingsPanel(d, reload));
    else box.append(exportPanel(d));
  };
  reload();
}

// ─── 风控 ──────────────────────────────────────────────────────────
function riskPanel(d, reload) {
  const me = d.me ?? {};
  const can = me.role === "admin" || me.role === "partner";
  const pending = (d.proposals ?? []).filter((p) => p.status === "pending");
  const propose = async (action, preset) => {
    const taken = new Set([...(d.risk ?? []).map((x) => x.uid), ...pending.map((x) => x.uid)]);
    const people = (d.members ?? []).filter((m) => m.role !== "admin" && m.uid !== me.uid && !taken.has(m.uid));
    if (action === "appoint" && !people.length) return void toast("没有可以任命的成员：管理员和你自己不能担任", "error");
    const v = await confirmAction({
      title: action === "appoint" ? "任命风控" : `解除${preset.name}的风控`,
      danger: action === "remove",
      fields: action === "appoint" ? [{ name: "uid", label: "成员", type: "select", options: people.map((m) => [m.uid, `${m.name}（${roleText(m.role)}）`]), value: people[0].uid }] : undefined,
      consequences: [
        "提交后须由另一位合伙人或管理员确认才生效，72 小时内没人确认即作废；",
        action === "appoint" ? "生效后，删除团队事项、解除保全要由他确认；新电脑登记、批量移出等情况会通知他；" : "解除后他不再能确认删除与解除保全；",
        action === "appoint" ? "他登录网页也需要两步验证。" : null,
      ].filter(Boolean),
      confirmLabel: "提交",
      run: (x) => api.post("/v1/firm/risk/proposals", { action, uid: action === "appoint" ? x.uid : preset.uid }),
    });
    if (v) (toast("已提交，等另一位合伙人或管理员确认"), reload());
  };
  const decide = async (p, what) => {
    const label = { confirm: "确认", reject: "不同意", withdraw: "撤回" }[what];
    const v = await confirmAction({
      title: `${label}：${p.action === "appoint" ? "任命" : "解除"}${p.name}${p.action === "appoint" ? "为风控" : "的风控"}`,
      danger: what !== "confirm",
      lead: h("p", { class: "muted" }, `${p.proposed_by_name} 于 ${fmt.full(p.proposed_at)} 提出`),
      consequences: [what === "confirm" ? "确认后立即生效，任命人与确认人都会记录在案。" : "这次提名作废，需要时可以重新提。"],
      confirmLabel: label,
      run: () => api.post(`/v1/firm/risk/proposals/${api.seg(p.id)}/${what}`),
    });
    if (v) (toast(`已${label}`), reload());
  };
  return panel(
    "风控",
    h(
      "div",
      { class: "stack-sm" },
      !(d.risk ?? []).length ? h("div", { class: "banner warn soft" }, icon("alert"), h("span", {}, h("b", {}, "还没有风控。"), "没有风控时，团队事项不能删除，也不能解除保全。")) : null,
      pending.map((p) =>
        h(
          "div",
          { class: "banner info soft" },
          icon("info"),
          h("span", { class: "spacer" }, h("b", {}, `${p.proposed_by_name}提名${p.action === "appoint" ? `${p.name}担任风控` : `解除${p.name}的风控`}`), `，${fmt.time(p.expires_at)} 前须另一人确认`),
          p.proposed_by === me.uid
            ? btn("撤回", () => decide(p, "withdraw"), { size: "sm" })
            : can && p.uid !== me.uid
              ? h("span", { class: "btn-row" }, btn("确认", () => decide(p, "confirm"), { size: "sm", kind: "primary" }), btn("不同意", () => decide(p, "reject"), { size: "sm" }))
              : null,
        ),
      ),
      dataTable({
        rows: d.risk ?? [],
        empty: "还没有风控",
        columns: [
          { key: "name", label: "姓名", render: (x) => h("b", {}, x.name) },
          { key: "appointed_by_name", label: "任命人" },
          { key: "confirmed_by_name", label: "确认人" },
          { key: "at", label: "生效于", value: (x) => x.at ?? "", render: (x) => fmt.full(x.at) },
          { key: "_act", label: "", sortable: false, class: "act", render: (x) => (can && x.uid !== me.uid ? btn("解除…", () => propose("remove", x), { size: "sm", disabled: pending.some((p) => p.uid === x.uid) }) : null) },
        ],
      }),
    ),
    { sub: "由两人任命；管理员不能担任", actions: can ? btn("任命风控", () => propose("appoint"), { size: "sm", icon: icon("plus") }) : null },
  );
}

// ─── 删除与解除保全 ──────────────────────────────────────────────────
function confirmPanel(d, reload) {
  const me = d.me ?? {};
  const decide = async (c, what) => {
    const v = await confirmAction({
      title: what === "confirm" ? `确认${ACTION[c.action]}` : `不同意${ACTION[c.action]}`,
      danger: what === "confirm",
      lead: h("p", {}, `${c.requested_by_name} 申请${ACTION[c.action]}（${REASON[c.reason] ?? "其他"}），负责人：${(c.owner_names ?? []).join("、") || "—"}`),
      fields: what === "confirm" ? [{ name: "checked", label: `已向申请人和负责人核实过这件事，确实要${ACTION[c.action]}`, type: "checkbox", hint: "核对事项编号后 8 位与申请人电脑上显示的一致" }] : undefined,
      validate: (x) => (what === "confirm" && !x.checked ? "请先核实并勾选" : null),
      consequences: what === "confirm" ? [c.action === "delete" ? "申请人的电脑随后即可删除这个事项，各成员电脑上的副本一并清除，不可恢复；" : "这个事项不再受保全限制，之后可以被清理；", "确认 14 天内有效，你的姓名会记录在案。"] : ["这次申请作废，申请人会收到通知。"],
      confirmLabel: what === "confirm" ? "确认" : "不同意",
      run: () => api.post(`/v1/firm/matter-confirmations/${api.seg(c.id)}/${what}`, what === "confirm" ? { checked: true } : {}),
    });
    if (v) (toast(what === "confirm" ? "已确认" : "已回复不同意"), reload());
  };
  const why = (c) => (c.requested_by === me.uid ? "申请人不能确认自己的申请" : (c.owners ?? []).includes(me.uid) ? "事项负责人不能确认" : null);
  return panel(
    "删除与解除保全",
    dataTable({
      rows: d.confirmations ?? [],
      state: { sort: "requested_at", asc: false },
      empty: "没有申请：团队事项要删除或解除保全时，申请会出现在这里",
      columns: [
        { key: "action", label: "申请", render: (c) => h("div", { class: "cell-2" }, h("b", {}, ACTION[c.action] ?? c.action), h("small", {}, REASON[c.reason] ?? "其他")) },
        { key: "matter_id", label: "事项编号", sortable: false, render: (c) => mono(`…${String(c.matter_id).slice(-8)}`, c.matter_id) },
        { key: "requested_by_name", label: "申请人" },
        { key: "owners", label: "负责人", sortable: false, render: (c) => (c.owner_names ?? []).join("、") || "—" },
        { key: "requested_at", label: "时间", render: (c) => h("span", { title: fmt.full(c.requested_at) }, fmt.ago(c.requested_at)) },
        { key: "status", label: "状态", render: (c) => h("div", { class: "cell-2" }, stateCell(...(c.executed_at ? ["已删除", "neutral"] : (CONFIRM[c.status] ?? [c.status, "neutral"]))), c.decided_by_name ? h("small", {}, c.decided_by_name) : null) },
        { key: "_act", label: "", sortable: false, class: "act", render: (c) => (c.status !== "pending" || !me.risk ? null : why(c) ? h("small", { class: "muted" }, why(c)) : h("span", { class: "btn-row nowrap" }, btn("确认…", () => decide(c, "confirm"), { size: "sm", kind: "primary" }), btn("不同意", () => decide(c, "reject"), { size: "sm" }))) },
      ],
    }),
    { flush: true, sub: me.risk ? "你是风控：请核实后确认" : "由风控确认；申请人和事项负责人不能确认" },
  );
}

// ─── 请中软运营重置副本 / 撤销删除 ───────────────────────────────────────
function relayOpPanel(d, reload) {
  const me = d.me ?? {};
  const admin = me.role === "admin";
  // 合伙人不是风控：看不到也用不着
  if (!d.team || (!admin && !me.risk)) return "";
  const submit = async () => {
    const v = await confirmAction({
      title: "请中软运营处理一个事项",
      fields: [
        { name: "what", label: "要做什么", type: "select", options: [["reset", "重置这个事项的加密副本（同步卡住时）"], ["restore", "撤销删除（7 天内）"]], value: "reset" },
        { name: "matter_id", label: "事项编号", type: "text", hint: "mat_ 开头，可以向事项负责人或中软运营要" },
      ],
      validate: (x) => (/^mat_[0-9a-f-]{36}$/.test(String(x.matter_id ?? "").trim()) ? null : "请粘贴完整的事项编号（mat_ 开头）"),
      consequences: ["提交后由风控确认，14 天内有效，只能用一次；中软运营没有这份确认就动不了；", "重置后，负责人的电脑会把这个事项重新上传一遍；成员电脑上的内容不受影响。"],
      confirmLabel: "提交",
      run: (x) => api.post("/v1/firm/relay-ops", { what: x.what, matter_id: String(x.matter_id).trim() }),
    });
    if (v) (toast("已提交，等风控确认"), reload());
  };
  const decide = async (c, what) => {
    const label = { confirm: "确认", reject: "不同意", withdraw: "撤回" }[what];
    const v = await confirmAction({
      title: `${label}：${OP[c.what]}`,
      danger: what !== "withdraw",
      lead: h("p", {}, `${c.requested_by_name} 申请，事项 …${c.matter_id.slice(-8)}`),
      fields: what === "confirm" ? [{ name: "checked", label: "已向管理员和事项负责人核实", type: "checkbox" }] : undefined,
      validate: (x) => (what === "confirm" && !x.checked ? "请先核实并勾选" : null),
      consequences: [what === "confirm" ? "确认后中软运营可以动手一次，动过之后会通知你和管理员。" : "这份申请作废，需要时可以重新提。"],
      confirmLabel: label,
      run: () => api.post(`/v1/firm/relay-ops/${api.seg(c.id)}/${what}`, what === "confirm" ? { checked: true } : {}),
    });
    if (v) (toast(`已${label}`), reload());
  };
  const used = (c) => Object.values(c.used ?? {})[0];
  return panel(
    "请中软运营处理",
    dataTable({
      rows: d.relay_ops ?? [],
      state: { sort: "requested_at", asc: false },
      empty: "没有申请：事项同步卡住、或误删要撤销时，从这里提出",
      columns: [
        { key: "what", label: "申请", render: (c) => h("b", {}, OP[c.what] ?? c.what) },
        { key: "matter_id", label: "事项编号", sortable: false, render: (c) => mono(`…${c.matter_id.slice(-8)}`, c.matter_id) },
        { key: "requested_by_name", label: "申请人" },
        { key: "requested_at", label: "时间", render: (c) => h("span", { title: fmt.full(c.requested_at) }, fmt.ago(c.requested_at)) },
        { key: "status", label: "状态", render: (c) => h("div", { class: "cell-2" }, stateCell(...(used(c) ? ["已执行", "ok"] : (CONFIRM[c.status] ?? [c.status, "neutral"]))), used(c) ? h("small", { title: fmt.full(used(c).at) }, `${used(c).operator}，${fmt.ago(used(c).at)}`) : c.decided_by_name ? h("small", {}, c.decided_by_name) : null) },
        {
          key: "_act",
          label: "",
          sortable: false,
          class: "act",
          render: (c) =>
            c.requested_by === me.uid
              ? (c.status === "pending" || c.status === "confirmed") && !used(c)
                ? btn("撤回", () => decide(c, "withdraw"), { size: "sm" })
                : null
              : c.status === "pending" && me.risk
                ? h("span", { class: "btn-row nowrap" }, btn("确认…", () => decide(c, "confirm"), { size: "sm", kind: "primary" }), btn("不同意", () => decide(c, "reject"), { size: "sm" }))
                : null,
        },
      ],
    }),
    { flush: true, sub: "中软运营不能自己动团队事项的加密副本：要管理员提出、风控确认", actions: admin ? btn("提出申请", submit, { size: "sm", icon: icon("plus") }) : null },
  );
}

function offboardPanel(d) {
  const rows = d.offboarded ?? [];
  return rows.length ? fold("离职停用记录", `${rows.length} 人`, dataTable({ rows, empty: "", columns: [{ key: "name", label: "姓名" }, { key: "at", label: "停用于", render: (x) => fmt.full(x.at) }] })) : "";
}

// ─── 设置 ──────────────────────────────────────────────────────────
function settingsPanel(d, reload) {
  const admin = d.me?.role === "admin";
  const save = async (path, body, msg = "已保存") => {
    try {
      await api.put(`/v1/firm/${path}`, body);
      toast(msg);
    } catch (e) {
      toast(e.message, "error");
    }
    reload();
  };
  const guard = (fn) => (v) => (admin ? fn(v) : toast("只有团队管理员能改", "error"));
  const stats = async (on) => {
    if (on === !!d.usage_stats?.enabled) return;
    if (on) return save("usage-stats", { enabled: true }, "已打开使用统计");
    const ok = await confirmAction({ title: "关闭使用统计", consequences: ["成员电脑不再上报“何时用过、完成了几份文件”这类次数；云端收到的也不再保存；", "“最近使用”“在用”这些列之后不再更新；", "用量与账单不受影响。"], confirmLabel: "关闭", run: () => api.put("/v1/firm/usage-stats", { enabled: false }) });
    if (ok) toast("已关闭使用统计");
    reload();
  };
  const office = async () => {
    const cur = d.office?.members ?? null;
    const set = new Set(cur ?? []);
    const people = d.members ?? [];
    const boxes = h("fieldset", { class: "field check-list" }, h("legend", {}, "可以使用的成员"), people.map((m) => h("label", { class: "radio" }, h("input", { type: "checkbox", name: "u", value: m.uid, checked: cur === null || set.has(m.uid) }), h("span", {}, m.name, h("small", {}, roleText(m.role))))));
    const ok = await confirmAction({
      title: "按人开通通用办公",
      lead: boxes,
      consequences: ["通用办公的要求和附件会原样发给月之暗面的托管智能体，只给确实要用的人开；", "没勾选的成员不能再发起通用办公任务，正在进行的不受影响；以后新加入的成员要另外勾选。"],
      confirmLabel: "保存",
      run: () => {
        const picked = [...boxes.querySelectorAll("input:checked")].map((i) => i.value);
        return api.put("/v1/firm/office-members", { members: picked });
      },
    });
    if (ok) (toast("已保存"), reload());
  };
  const chain = d.member_chain ?? {};
  const setChain = async (mode) => {
    if (mode === chain.mode) return;
    if (mode === "transition") return save("member-chain", { mode });
    const ok = await confirmAction({
      title: "要求全部核验成员身份",
      danger: (chain.old_count ?? 0) > 0,
      consequences: ["同步团队事项时，云端逐次核对写入的人现在还是不是这个事项的成员；旧版本客户端给不出凭据，写不进去；", chain.old_count ? `还有 ${chain.old_count} 台电脑版本过旧：升级之前不能同步团队事项（本机照常能用）；` : "团队里的电脑都已升级；", "可以随时改回来。"],
      confirmLabel: "打开",
      run: () => api.put("/v1/firm/member-chain", { mode }),
    });
    if (ok) toast("已打开");
    reload();
  };
  const keep = h("select", { "aria-label": "保留期", disabled: !admin, onchange: (e) => save("retention", { days: e.target.value === "" ? null : Number(e.target.value) }) }, (KEEP.some(([v]) => v === String(d.retention_default_days ?? "")) ? KEEP : [...KEEP, [String(d.retention_default_days), `${d.retention_default_days} 天`]]).map(([v, l]) => h("option", { value: v, selected: v === String(d.retention_default_days ?? "") }, l)));
  const office_ = d.office ?? {};
  return panel(
    "全团队设置",
    h(
      "div",
      { class: "stack-sm" },
      office_.enabled && office_.members === null ? h("div", { class: "banner warn soft" }, icon("alert"), h("span", { class: "spacer" }, h("b", {}, "通用办公还是全员可用。"), "新团队已改为逐个开通；你的团队保留了原来的设置，请尽快改成名单。"), admin ? btn("改成名单…", office, { size: "sm" }) : null) : null,
      h(
        "div",
        { class: "settings wide-desc" },
        settingRow("使用统计", "成员电脑上报使用次数，用来看谁在用、用得顺不顺；不含事项、文件与对话。", segmented([{ id: "on", label: "打开" }, { id: "off", label: "关闭" }], d.usage_stats?.enabled === false ? "off" : "on", guard((v) => stats(v === "on")), "使用统计")),
        settingRow("通用办公", office_.enabled ? (office_.members === null ? "现在全部成员都能用：这是升级前的设置。请改成按人开通，只勾选确实要用的人。" : !office_.members.length ? "还没有人能用：在这里逐个开通。" : `只有 ${office_.members.length} 位成员能用：${(d.members ?? []).filter((m) => office_.members.includes(m.uid)).map((m) => m.name).join("、")}。`) : "你的团队还没有开通通用办公，名单可以先设好。", btn("选择成员…", office, { size: "sm", disabled: !admin })),
        settingRow("结案后保留多久", "新事项结案时缺省按这个年限保留；单个事项可以另设。改了不影响已经结案的事项。", keep),
        settingRow(
          "事项成员核验",
          chain.mode === "required" ? "已要求：只有事项的现任成员能写入，旧版本客户端不能同步。" : `过渡中：新版本客户端的事项已核验成员身份；旧版本的事项照常同步。${chain.old_count ? `还有 ${chain.old_count} 台电脑未升级到 ${chain.client_version}。` : "所有电脑都已升级，可以打开。"}`,
          h("div", { class: "stack-sm" }, segmented([{ id: "transition", label: "过渡" }, { id: "required", label: "全部要求" }], chain.mode ?? "transition", guard(setChain), "事项成员核验"), (chain.old_devices ?? []).length ? fold("未升级的电脑", `${chain.old_count} 台`, h("ul", { class: "plain-list" }, chain.old_devices.map((x) => h("li", {}, `${x.member} · ${x.name ?? "未命名"} · ${x.version ?? "未上报版本"}`)))) : null),
        ),
      ),
    ),
    { sub: admin ? undefined : "只有团队管理员能改" },
  );
}

// ─── 审计导出 ───────────────────────────────────────────────────────
function exportPanel(d) {
  const specs = [
    { name: "from", label: "起", type: "date", value: dayShift(bjDay(), -30) },
    { name: "to", label: "止", type: "date", value: bjDay() },
    { name: "format", label: "格式", type: "select", options: [["xlsx", "Excel"], ["csv", "CSV"], ["json", "核对用（JSON）"]], value: "xlsx" },
  ];
  const err = h("p", { class: "form-error", role: "alert" });
  const ok = h("button", { type: "submit", class: "btn primary" }, icon("download"), "导出");
  const form = h("form", { class: "filters", novalidate: true }, specs.map(field), h("div", { class: "filter-actions" }, ok));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    err.textContent = "";
    const v = readForm(form, specs);
    if (!v.from || !v.to || v.from > v.to) return void (err.textContent = "请选好起止日期，起始日期不能晚于结束日期");
    ok.disabled = true;
    try {
      await api.downloadFile("/v1/firm/audit/export", v, `审计记录-${v.from}-${v.to}.${v.format}`);
      toast("已导出");
    } catch (e) {
      err.textContent = e.message;
    } finally {
      ok.disabled = false;
    }
  });
  const head = d.audit_head;
  return panel(
    "审计记录",
    h(
      "div",
      { class: "stack-sm" },
      h("p", {}, "包括：成员、电脑、设置的操作记录；每次通用办公发出和取回了哪些文件（文件名、大小、校验值）；对外版文件的标识日志。都不含文件内容。"),
      form,
      err,
      head ? note(`记录每天封存一次，最近一次 ${head.date}（共 ${fmt.int(head.seq)} 条）。成员电脑会自动保存每天的封存值；怀疑记录被改动时，导出“核对用”格式逐条核对。`) : note("记录每天封存一次；今天的记录会在明天封存。"),
    ),
  );
}
