/**
 * 团队 · 风控与审计（管理员、合伙人、风控可看；设置只有管理员能改）：
 *   确认   风控任命（提名人 + 另一位合伙人或管理员确认，本人不能参与）；删除事项与解除保全的第二人确认；
 *          请中软运营重置副本、撤销删除（管理员提出、风控确认，运营才能动手）
 *   设置   使用统计、保留期、通用办公按人开通、事项成员核验
 *   隔离   只有名单里的人能接触的事项；风控设，撤销由负责人提出、风控确认
 *   知识库 本所知识库的批准人（须是执业律师；管理员提名，风控或另一位管理员确认）
 *   操作记录 谁、何时、做了什么（不含内容），可按类看
 *   导出   审计记录（操作记录、通用办公去向、对外版标识日志）
 * 接口：GET /v1/firm/governance；POST /v1/firm/risk/proposals[/{id}/confirm|reject|withdraw]、/v1/firm/matter-confirmations/{id}/confirm|reject、/v1/firm/relay-ops[/{id}/confirm|reject|withdraw]；
 *       PUT /v1/firm/usage-stats|retention|office-members|member-chain|switches/{key}|search-block|isolations|single-confirm|erase-removed；POST /v1/firm/changes/{id}/confirm|reject|withdraw、/v1/firm/knowledge-approvers[/{uid}/must|end]；GET /v1/firm/audit/records；GET /v1/firm/audit/export。
 */
import * as api from "../api.js";
import { ctx, pageHead, roleText } from "../domain.js";
import { badge, bjDay, btn, clear, confirmAction, dataTable, dayShift, emptyBlock, field, fmt, fold, h, icon, load, mono, note, panel, readForm, segmented, settingRow, stateCell, tabBar, toast } from "../ui.js";

const TABS = [["confirm", "风控与确认"], ["settings", "设置"], ["isolation", "隔离"], ["knowledge", "知识库"], ["records", "操作记录"], ["export", "审计导出"]];
const PROPOSAL = { pending: ["待确认", "warn"], confirmed: ["已生效", "ok"], rejected: ["未同意", "neutral"], withdrawn: ["已撤回", "neutral"], expired: ["已过期", "neutral"] };
const CONFIRM = { pending: ["待确认", "warn"], confirmed: ["已确认", "ok"], rejected: ["未同意", "neutral"], withdrawn: ["已撤回", "neutral"], expired: ["已过期", "neutral"] };
const ACTION = { delete: "删除事项", release_hold: "解除保全", release_isolation: "撤销隔离" };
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
    const waiting = (d.proposals ?? []).filter((p) => p.status === "pending").length + [...(d.confirmations ?? []), ...(d.relay_ops ?? []), ...(d.changes ?? [])].filter((c) => c.status === "pending").length;
    clear(tabs, tabBar(TABS.map(([id, label]) => ({ id, label, count: id === "confirm" && waiting ? waiting : undefined })), tab, (id) => ((tab = id), draw(d))));
    clear(box);
    if (tab === "confirm") box.append(riskPanel(d, reload), changePanel(d, reload), confirmPanel(d, reload), removalPanel(d, reload), relayOpPanel(d, reload), wipePanel(d), offboardPanel(d));
    else if (tab === "settings") box.append(settingsPanel(d, reload), rulesPanel(d, reload), deadlinePanel(d, reload), searchPanel(d, reload));
    else if (tab === "isolation") box.append(isolationPanel(d, reload));
    else if (tab === "knowledge") box.append(knowledgePanel(d, reload));
    else if (tab === "records") box.append(recordsPanel());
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
      lead: h("p", {}, `${c.requested_by_name} 申请${ACTION[c.action]}${c.action === "release_isolation" ? "" : `（${REASON[c.reason] ?? "其他"}）`}，负责人：${(c.owner_names ?? []).join("、") || "—"}`),
      fields: what === "confirm" ? [{ name: "checked", label: `已向申请人和负责人核实过这件事，确实要${ACTION[c.action]}`, type: "checkbox", hint: "核对事项编号后 8 位与申请人电脑上显示的一致" }] : undefined,
      validate: (x) => (what === "confirm" && !x.checked ? "请先核实并勾选" : null),
      consequences: what === "confirm" ? c.action === "release_isolation" ? ["确认后立刻撤销：名单外的成员可以再被加进这个事项，也能看到和同步它；", "由它整理的写法、要点和方法，之后可以提交到团队或本所；", "你的姓名会记录在案。"] : [c.action === "delete" ? "申请人的电脑随后即可删除这个事项，各成员电脑上的副本一并清除，不可恢复；" : "这个事项不再受保全限制，之后可以被清理；", "确认 14 天内有效，你的姓名会记录在案。"] : ["这次申请作废，申请人会收到通知。"],
      confirmLabel: what === "confirm" ? "确认" : "不同意",
      run: () => api.post(`/v1/firm/matter-confirmations/${api.seg(c.id)}/${what}`, what === "confirm" ? { checked: true } : {}),
    });
    if (v) (toast(what === "confirm" ? "已确认" : "已回复不同意"), reload());
  };
  const why = (c) => (c.requested_by === me.uid ? "申请人不能确认自己的申请" : (c.owners ?? []).includes(me.uid) ? "事项负责人不能确认" : null);
  return panel(
    "删除、解除保全与撤销隔离",
    dataTable({
      rows: d.confirmations ?? [],
      state: { sort: "requested_at", asc: false },
      empty: "没有申请：团队事项要删除、解除保全或撤销隔离时，申请会出现在这里",
      columns: [
        { key: "action", label: "申请", render: (c) => h("div", { class: "cell-2" }, h("b", {}, ACTION[c.action] ?? c.action), c.action === "release_isolation" ? null : h("small", {}, REASON[c.reason] ?? "其他")) },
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

/** 停用、移出的人的电脑：本机的团队事项密钥删了没有。没回执的按还没删对待。 */
function wipePanel(d) {
  const rows = d.key_wipes ?? [];
  if (!rows.length) return "";
  const waiting = rows.filter((x) => !x.at).length;
  return panel(
    "离职、移出成员的电脑",
    dataTable({
      rows,
      empty: "",
      columns: [
        { key: "member", label: "谁" },
        { key: "name", label: "电脑", render: (x) => x.name ?? mono(`…${x.device_id.slice(-8)}`, x.device_id) },
        { key: "since", label: "停用于", render: (x) => fmt.full(x.since) },
        { key: "at", label: "团队事项密钥", value: (x) => (x.at ? 1 : 0), render: (x) => (x.at ? h("div", { class: "cell-2" }, stateCell("已删除", "ok"), h("small", {}, fmt.full(x.at))) : stateCell("还没有回执", "warn")) },
      ],
    }),
    { flush: true, sub: waiting ? `${waiting} 台还没有回执：电脑关机、没联网或已经丢失时收不到指令，按还没删对待，尽快收回电脑。已经拷到别处的文件删不到` : "都已回执。已经拷到别处的文件、自己做的备份删不到" },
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
      h("p", {}, "包括：成员、电脑、设置的操作记录；每次通用办公发出和取回了哪些文件（文件名、大小、校验值）；对外版文件的标识日志。另附本所成员的个人事项数量，只有一个合计。都不含文件内容。"), h("p", { class: "muted small" }, "不包括稿子里的修改、意见和带理由的放行：这些只在各位成员自己的电脑上，要在那台电脑的 Kimi Work 里导出审计记录。"),
      form,
      err,
      head ? note(`记录每天封存一次，最近一次 ${head.date}（共 ${fmt.int(head.seq)} 条）。成员电脑会自动保存每天的封存值；怀疑记录被改动时，导出“核对用”格式逐条核对。`) : note("记录每天封存一次；今天的记录会在明天封存。"),
    ),
  );
}

// ─── V55 04 §9.3：移出只封存，清除要风控允许 ──────────────────────────────
function removalPanel(d, reload) {
  const me = d.me ?? {};
  const rows = d.removals ?? [];
  if (!rows.length) return "";
  // 没有在任风控的所，律所电脑不封存：报到后照旧清除
  const sealed = (d.risk ?? []).length > 0;
  const allow = async (x) => {
    const v = await confirmAction({
      title: `允许清除${x.name}电脑上的工作文件`,
      danger: true,
      lead: h("p", {}, `${x.name}于 ${fmt.full(x.at)} 被移出事项 …${x.matter_id.slice(-8)}`),
      consequences: ["清的是他电脑上这个事项的 AI 工作文件；", "他的电脑下次联网后清除，清掉后不能恢复；", "你的姓名会记录在案。"],
      confirmLabel: "允许清除",
      run: () => api.put("/v1/firm/erase-removed", { matter_id: x.matter_id, uid: x.uid }),
    });
    if (v) (toast("已允许"), reload());
  };
  return panel(
    "移出团队事项的成员",
    dataTable({
      rows,
      state: { sort: "at", asc: false },
      columns: [
        { key: "matter_id", label: "事项编号", render: (x) => mono(`…${x.matter_id.slice(-8)}`, x.matter_id) },
        { key: "name", label: "谁" },
        { key: "at", label: "何时移出", render: (x) => fmt.full(x.at) },
        { key: "remaining", label: "当时剩下", num: true, render: (x) => `${fmt.int(x.remaining)} 人` },
        { key: "erase", label: "他电脑上的文件", value: (x) => (x.erase ? 1 : 0), render: (x) => (x.erase ? h("div", { class: "cell-2" }, stateCell("已允许清除", "neutral"), h("small", {}, `${x.erase.by_name}，${fmt.full(x.erase.at)}`)) : sealed ? stateCell("封存着，未允许清除", "ok") : stateCell("不封存，联网后清除", "warn")) },
        { key: "_act", label: "", sortable: false, class: "act", render: (x) => (me.risk && !x.erase && x.uid !== me.uid ? btn("允许清除…", () => allow(x), { size: "sm" }) : null) },
      ],
    }),
    { flush: true, sub: sealed ? "清的是他电脑上这个事项的 AI 工作文件；清掉后不能恢复。只有风控能允许" : "本所还没有风控：他电脑上的 AI 工作文件不封存，联网后就清除。任命风控后才先封存" },
  );
}

// ─── V55 第 8 项：放宽要另一个人确认 ────────────────────────────────────
async function decideChange(x, what, reload) {
  const label = { confirm: "确认", reject: "不同意", withdraw: "撤回" }[what];
  const kb = x.kind === "kb_appoint" || x.kind === "kb_must";
  const v = await confirmAction({
    title: `${label}：${x.text}`,
    danger: what === "reject",
    lead: h("p", { class: "muted" }, `${x.requested_by_name} 于 ${fmt.full(x.requested_at)} 提出`),
    consequences: [what !== "confirm" ? "这次申请作废，需要时可以重新提。" : kb ? (x.licensed ? `${x.requested_by_name}声明此人是执业律师：请核对后再确认；` : "确认后立即生效；") : "确认后本所电脑会放宽这项限制；", what === "confirm" ? "你的姓名会记录在案。" : null].filter(Boolean),
    confirmLabel: label,
    run: () => api.post(`/v1/firm/changes/${api.seg(x.id)}/${what}`),
  });
  if (v) (toast(`已${label}`), reload());
}
const changeRow = (x, reload) =>
  h(
    "div",
    { class: "banner info soft" },
    icon("info"),
    h("span", { class: "spacer" }, h("b", {}, `${x.requested_by_name}提出${x.text}`), `，${fmt.time(x.expires_at)} 前须另一人确认`),
    x.mine ? btn("撤回", () => decideChange(x, "withdraw", reload), { size: "sm" }) : x.can_decide ? h("span", { class: "btn-row" }, btn("确认", () => decideChange(x, "confirm", reload), { size: "sm", kind: "primary" }), btn("不同意", () => decideChange(x, "reject", reload), { size: "sm" })) : null,
  );
function changePanel(d, reload) {
  const rows = (d.changes ?? []).filter((x) => x.status === "pending");
  return rows.length ? panel("等另一个人确认", h("div", { class: "stack-sm" }, rows.map((x) => changeRow(x, reload))), { sub: "放宽限制、指定知识库批准人，都要两个人" }) : "";
}

// ─── 律所规则开关 ──────────────────────────────────────────────────
const SWITCHES = [
  ["team_matters_only", "新建事项一律为团队事项", "打开后，成员新建的事项都归团队，风控与管理规则都适用；已有的个人事项不受影响。"],
  ["no_shared_folder_sync", "团队事项不用共享文件夹同步", "打开后，团队事项只经中软的加密中继同步，不再写到共享文件夹。"],
];
function rulesPanel(d, reload) {
  const admin = d.me?.role === "admin";
  const waiting = (key) => (d.changes ?? []).find((x) => x.status === "pending" && x.switch === key);
  const set = async (key, label, on) => {
    const cur = d.switches?.[key]?.on === true;
    if (on === cur || (!on && waiting(key))) return void reload();
    const v = await confirmAction({
      title: on ? `打开“${label}”` : `关掉“${label}”`,
      consequences: on ? ["立刻生效，成员电脑下次联网后执行；", "以后要关掉，须另一位管理员、合伙人或风控确认。"] : ["这是放宽：提交后须另一位管理员、合伙人或风控确认才生效。"],
      confirmLabel: on ? "打开" : "提交",
      run: () => api.put(`/v1/firm/switches/${key}`, { on }),
    });
    if (v) toast(v.applied === false || v.change ? "已提交，等另一个人确认" : "已保存");
    reload();
  };
  const n = d.counts?.shared_folder_devices;
  return panel(
    "律所规则",
    h(
      "div",
      { class: "settings wide-desc" },
      SWITCHES.map(([key, label, desc]) => {
        const s = d.switches?.[key];
        const w = waiting(key);
        return settingRow(
          label,
          [desc, key === "no_shared_folder_sync" && n ? `现在还有 ${fmt.int(n)} 台电脑在用共享文件夹。` : null, w ? `${w.requested_by_name}已提出关掉，等另一个人确认。` : s?.on ? `${s.by_name}于 ${fmt.date(s.at)} 打开。` : null].filter(Boolean).join(""),
          segmented([{ id: "on", label: "打开" }, { id: "off", label: "关闭" }], s?.on ? "on" : "off", (v) => (admin ? set(key, label, v === "on") : toast("只有团队管理员能改", "error")), label),
        );
      }),
    ),
    { sub: "打开立刻生效；关掉要另一个人确认" },
  );
}

// ─── 按事项关闭外部检索 ──────────────────────────────────────────────
function searchPanel(d, reload) {
  const admin = d.me?.role === "admin";
  const waiting = (anon) => (d.changes ?? []).find((x) => x.status === "pending" && x.anon === anon);
  const block = async () => {
    const v = await confirmAction({
      title: "关闭一个事项的外部检索",
      fields: [{ name: "matter_id", label: "事项编号", type: "text", required: true, hint: "mat_ 开头，向事项负责人要" }],
      validate: (x) => (/^mat_[0-9a-f-]{36}$/.test(String(x.matter_id ?? "")) ? null : { field: "matter_id", message: "请粘贴完整的事项编号（mat_ 开头）" }),
      consequences: ["立刻生效：这个事项不再向任何外部检索服务发出查询；本机资料与法规库照常能查；", "要恢复，须另一位管理员、合伙人或风控确认。"],
      confirmLabel: "关闭检索",
      run: (x) => api.put("/v1/firm/search-block", { matter_id: x.matter_id, blocked: true }),
    });
    if (v) (toast("已关闭"), reload());
  };
  const open = async (x) => {
    const v = await confirmAction({ title: `恢复事项 …${x.anon.slice(-6)} 的外部检索`, consequences: ["这是放宽：提交后须另一位管理员、合伙人或风控确认才生效。"], confirmLabel: "提交", run: () => api.put("/v1/firm/search-block", { anon: x.anon, blocked: false }) });
    if (v) (toast("已提交，等另一个人确认"), reload());
  };
  return panel(
    "关了外部检索的事项",
    dataTable({
      rows: d.search_blocked ?? [],
      empty: "没有：对保密要求高的事项，可以在这里关掉外部检索",
      columns: [
        { key: "anon", label: "事项", render: (x) => mono(`…${x.anon.slice(-6)}`, x.anon) },
        { key: "by_name", label: "谁关的" },
        { key: "at", label: "时间", render: (x) => fmt.full(x.at) },
        { key: "_act", label: "", sortable: false, class: "act", render: (x) => (waiting(x.anon) ? h("small", { class: "muted" }, "恢复待确认") : admin ? btn("恢复…", () => open(x), { size: "sm" }) : null) },
      ],
    }),
    { flush: true, sub: "云端只记匿名编号，不知道是哪个事项", actions: admin ? btn("关闭一个事项…", block, { size: "sm", icon: icon("plus") }) : null },
  );
}

// ─── 知识库批准人 ────────────────────────────────────────────────────
function knowledgePanel(d, reload) {
  const me = d.me ?? {};
  const admin = me.role === "admin";
  const all = d.knowledge?.approvers ?? [];
  const live = all.filter((x) => !x.ended_at);
  const past = all.filter((x) => x.ended_at);
  const pending = (d.changes ?? []).filter((x) => x.status === "pending" && (x.kind === "kb_appoint" || x.kind === "kb_must"));
  const act = async (o, msg) => {
    const v = await confirmAction(o);
    if (v) (toast(v.change ? "已提交，等风控或另一位管理员确认" : msg), reload());
  };
  const propose = () => {
    const taken = new Set([...live, ...pending].map((x) => x.uid));
    const people = (d.members ?? []).filter((m) => m.role !== "assistant" && !taken.has(m.uid));
    if (!people.length) return void toast("没有可以指定的成员：助理不能担任", "error");
    return act({
      title: "指定知识库批准人",
      fields: [
        { name: "uid", label: "成员", type: "select", options: people.map((m) => [m.uid, `${m.name}（${roleText(m.role)}）`]), value: people[0].uid },
        { name: "must", label: "可以批准“必须”的规则", type: "checkbox", hint: "只能给合伙人或管理员" },
        { name: "licensed", label: "此人是执业律师", type: "checkbox", hint: "由你声明，会记录在案；信息部门的人员不能批准内容" },
      ],
      validate: (x) => (!x.licensed ? "批准人必须是执业律师：请核实后勾选" : null),
      consequences: ["提交后由风控或另一位管理员确认才生效，你和本人都不能确认；", "生效后，写进本所知识库的内容由他批准。"],
      confirmLabel: "提交",
      run: (x) => api.post("/v1/firm/knowledge-approvers", { uid: x.uid, must: x.must, licensed: x.licensed }),
    }, "已提交");
  };
  const must = (x) => act({ title: x.must ? `收回${x.name}批准“必须”的权限` : `让${x.name}可以批准“必须”的规则`, consequences: [x.must ? "立刻生效；以前批准过的仍然算数。" : "提交后由风控或另一位管理员确认才生效。"], confirmLabel: x.must ? "收回" : "提交", run: () => api.post(`/v1/firm/knowledge-approvers/${api.seg(x.uid)}/must`, { must: !x.must }) }, "已收回");
  const end = (x) => act({ title: `停任${x.name}`, danger: true, consequences: ["立刻生效：他不能再批准本所知识库的内容；", "在任时批准过的仍然算数。"], confirmLabel: "停任", run: () => api.post(`/v1/firm/knowledge-approvers/${api.seg(x.uid)}/end`) }, "已停任");
  return panel(
    "知识库批准人",
    h(
      "div",
      { class: "stack-sm" },
      !live.length ? h("div", { class: "banner warn soft" }, icon("alert"), h("span", {}, h("b", {}, "还没有批准人。"), "指定之前，本所知识库收不了新内容。")) : null,
      pending.map((x) => changeRow(x, reload)),
      dataTable({
        rows: live,
        empty: "还没有批准人",
        columns: [
          { key: "name", label: "姓名", render: (x) => h("b", {}, x.name) },
          { key: "must", label: "“必须”的规则", render: (x) => (x.must ? "可以批准" : h("span", { class: "muted" }, "不可以")) },
          { key: "licensed_by_name", label: "执业律师由谁声明" },
          { key: "confirmed_by_name", label: "确认人" },
          { key: "at", label: "生效于", render: (x) => fmt.full(x.at) },
          { key: "_act", label: "", sortable: false, class: "act", render: (x) => (admin ? h("span", { class: "btn-row nowrap" }, btn(x.must ? "收回“必须”…" : "给“必须”…", () => must(x), { size: "sm" }), btn("停任…", () => end(x), { size: "sm" })) : null) },
        ],
      }),
      past.length ? fold("以前的批准人", `${past.length} 条`, dataTable({ rows: past, empty: "", columns: [{ key: "name", label: "姓名" }, { key: "at", label: "任期", render: (x) => `${fmt.date(x.at)} 至 ${fmt.date(x.ended_at)}` }, { key: "ended_why", label: "原因", render: (x) => ({ removed: "停任", left: "停用或离所", must_changed: "改了“必须”权限" })[x.ended_why] ?? "—" }] })) : null,
    ),
    { sub: "必须是执业律师；由管理员提名，风控或另一位管理员确认", actions: admin ? btn("指定批准人", propose, { size: "sm", icon: icon("plus") }) : null },
  );
}

// ─── 操作记录 ──────────────────────────────────────────────────────
const GROUPS = [["all", "全部"], ["member", "成员"], ["device", "电脑"], ["matter", "事项"], ["policy", "规则与确认"], ["billing", "额度与账单"]];
function recordsPanel() {
  let group = "all";
  const box = h("div");
  const bar = h("div");
  let rows = [];
  const more = h("div", { class: "more" });
  const table = h("div");
  const page = async (before) => {
    if (!before) (clear(box), box.append(table, more), (rows = []));
    try {
      const d = await api.get("/v1/firm/audit/records", { group, ...(before ? { before } : {}) });
      rows = [...rows, ...d.records];
      clear(
        table,
        dataTable({
          rows,
          empty: "没有记录",
          columns: [
            { key: "at", label: "时间", sortable: false, render: (r) => fmt.full(r.at) },
            { key: "who", label: "谁", sortable: false },
            { key: "text", label: "做了什么", sortable: false, render: (r) => h("div", { class: "cell-2" }, h("b", {}, r.text), r.target && r.target !== r.who ? h("small", {}, r.target) : null) },
            { key: "ok", label: "结果", sortable: false, render: (r) => (r.ok ? stateCell("成功", "ok") : r.result === "reauth_required" ? stateCell("先要求复核身份", "neutral") : stateCell("没有成功", "warn", r.result)) },
          ],
        }),
      );
      clear(more, d.next ? btn("加载更早的", () => page(d.next), { size: "sm" }) : rows.length ? h("small", { class: "muted" }, "已到最早") : null);
    } catch (e) {
      clear(more, h("p", { class: "form-error", role: "alert" }, e.message));
    }
  };
  const drawBar = () => clear(bar, segmented(GROUPS.map(([id, label]) => ({ id, label })), group, (id) => ((group = id), drawBar(), page()), "类别"));
  drawBar();
  page();
  return panel("操作记录", h("div", { class: "stack-sm" }, bar, box), { sub: "成员、电脑、规则与额度的改动；不含事项名称与内容" });
}

// ─── V55 04 §6.5：事项隔离 ───────────────────────────────────────────
const MATTER_RE = /^mat_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** 批量导入：一行一个“事项编号,成员,成员…”；成员写姓名、登录邮箱或成员编号。认不出、重名的指明行号，整批不收 */
export function parseIsolationLines(text, members) {
  const items = [];
  const problems = [];
  const norm = (x) => String(x).trim().toLowerCase();
  String(text ?? "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const [id, ...who] = line.split(/[,，、;；\t]+/).map((x) => x.trim()).filter(Boolean);
    const at = `第 ${i + 1} 行`;
    if (!MATTER_RE.test(id ?? "")) return void problems.push(`${at}：开头要是完整的事项编号（mat_ 开头）`);
    if (items.some((x) => x.matter_id === id)) return void problems.push(`${at}：这个事项前面已经有一行`);
    if (!who.length) return void problems.push(`${at}：没有写成员`);
    const allowed = [];
    for (const w of who) {
      // 登录邮箱原样交给云端对：这里拿不到成员的完整邮箱
      if (w.includes("@")) {
        if (!allowed.includes(w)) allowed.push(w);
        continue;
      }
      const hit = members.filter((m) => m.uid === w || norm(m.name) === norm(w));
      if (hit.length !== 1) problems.push(`${at}：${hit.length ? `有 ${hit.length} 位成员叫“${w}”，请改用登录邮箱` : `没有成员“${w}”`}`);
      else if (!allowed.includes(hit[0].uid)) allowed.push(hit[0].uid);
    }
    items.push({ matter_id: id, allowed });
  });
  return { items, problems };
}
function isolationPanel(d, reload) {
  const me = d.me ?? {};
  const members = d.members ?? [];
  const rows = d.isolations ?? [];
  const put = (items) => api.put("/v1/firm/isolations", { items });
  const edit = async (x) => {
    const boxes = h("fieldset", { class: "field check-list" }, h("legend", {}, "名单：只有勾选的人能接触"), members.map((m) => h("label", { class: "radio" }, h("input", { type: "checkbox", name: "u", value: m.uid, checked: !!x?.allowed.includes(m.uid) }), h("span", {}, m.name, h("small", {}, roleText(m.role))))));
    const picked = () => [...boxes.querySelectorAll("input")].filter((i) => i.checked).map((i) => i.value);
    const v = await confirmAction({
      title: x ? `改名单：事项 …${x.matter_id.slice(-8)}` : "给一个事项设隔离",
      fields: x ? undefined : [{ name: "matter_id", label: "事项编号", type: "text", required: true, hint: "mat_ 开头，向事项负责人要；只对团队事项有效" }],
      lead: boxes,
      validate: (f) => (!x && !MATTER_RE.test(String(f.matter_id ?? "")) ? { field: "matter_id", message: "请粘贴完整的事项编号（mat_ 开头）" } : !picked().length ? "名单至少要有 1 人，通常包括事项负责人" : null),
      consequences: ["立刻生效：名单外的成员不能再看到和同步这个事项；", ...(x ? ["往名单里加人也是立刻生效，你一个人就能做：会写明加了谁，通知全部合伙人并记进操作记录；不能把全所的人都加进来，那要走撤销；"] : []), "由它整理的写法、要点和方法不能提交到团队或本所；", "要撤销，须事项负责人提出、风控确认。"],
      confirmLabel: "保存",
      run: (f) => put([{ matter_id: x?.matter_id ?? String(f.matter_id).trim(), allowed: picked() }]),
    });
    if (v) (toast("已保存"), reload());
  };
  const bulk = async () => {
    const v = await confirmAction({
      title: "批量设隔离",
      wide: true,
      fields: [{ name: "lines", label: "一行一个：事项编号，成员，成员…", type: "textarea", rows: 8, required: true, placeholder: "mat_…，王律师，li@example.com", hint: "成员写姓名或登录邮箱；已经设过的事项会换成新名单" }],
      validate: (f) => {
        const { items, problems } = parseIsolationLines(f.lines, members);
        return problems.length ? problems.slice(0, 5).join("；") + (problems.length > 5 ? `；另有 ${problems.length - 5} 处` : "") : !items.length ? "还没有填" : null;
      },
      consequences: ["有一行不对就整批不保存；", "立刻生效，名单外的成员不能再看到和同步这些事项。"],
      confirmLabel: "导入",
      run: (f) => put(parseIsolationLines(f.lines, members).items),
    });
    if (v) (toast(`已保存 ${v.changed ?? 0} 个事项`), reload());
  };
  return panel(
    "设了隔离的事项",
    dataTable({
      rows,
      state: { sort: "at", asc: false },
      empty: "没有：有利益冲突或保密要求高的事项，可以只让名单里的人接触",
      columns: [
        { key: "matter_id", label: "事项编号", render: (x) => mono(`…${x.matter_id.slice(-8)}`, x.matter_id) },
        { key: "allowed", label: "名单", value: (x) => x.allowed.length, render: (x) => h("div", { class: "cell-2" }, h("b", {}, `${x.allowed.length} 人`), h("small", { title: x.allowed_names.join("、") }, x.allowed_names.slice(0, 4).join("、") + (x.allowed_names.length > 4 ? "…" : ""))) },
        { key: "by_name", label: "谁设的" },
        { key: "at", label: "时间", render: (x) => fmt.full(x.at) },
        { key: "release", label: "状态", value: (x) => (x.release ? 1 : 0), render: (x) => (x.release ? h("div", { class: "cell-2" }, stateCell("已撤销", "neutral", fmt.full(x.release.at)), h("small", {}, `${x.release.requested_by_name}提出，${x.release.confirmed_by_name}确认`)) : stateCell("隔离中", "warn")) },
        { key: "_act", label: "", sortable: false, class: "act", render: (x) => (me.risk ? btn(x.release ? "重新隔离…" : "改名单…", () => edit(x), { size: "sm" }) : null) },
      ],
    }),
    { flush: true, sub: me.risk ? "名单外的人看不到、同步不了" : "由风控设；撤销要事项负责人提出、风控确认", actions: me.risk ? h("span", { class: "btn-row" }, btn("批量导入…", bulk, { size: "sm" }), btn("设一个…", () => edit(null), { size: "sm", icon: icon("plus") })) : null },
  );
}

// ─── V55 §13 第 11b 项：普通关键期限一个人确认 ────────────────────────────
function deadlinePanel(d, reload) {
  const on = new Set((d.single_confirm ?? []).map((x) => x.type));
  const risk = !!d.me?.risk;
  const boxes = [["litigation", "诉讼"], ["arbitration", "仲裁"], ["labor", "劳动仲裁"]].map(([v, l]) => h("label", { class: "field field-check" }, h("input", { type: "checkbox", value: v, checked: on.has(v), disabled: !risk }), h("span", {}, l, ((x) => (x ? h("small", {}, `${x.by_name}于 ${fmt.date(x.at)} 放宽`) : null))((d.single_confirm ?? []).find((x) => x.type === v)))));
  const save = async () => {
    const types = boxes.map((b) => b.querySelector("input")).filter((i) => i.checked).map((i) => i.value);
    const v = await confirmAction({ title: "改关键期限的确认人数", consequences: [types.length ? "勾选的事项类型，普通关键期限一个人确认即可；" : "所有关键期限都要两个人确认；", "合伙人会收到通知，你的姓名会记录在案。"], confirmLabel: "保存", run: () => api.put("/v1/firm/single-confirm", { types }) });
    if (v) toast("已保存");
    reload();
  };
  return panel("关键期限的确认人数", h("div", { class: "stack-sm" }, h("p", {}, "勾选后，这类事项的普通关键期限一个人确认即可。上诉期、不服劳动仲裁裁决的起诉期限和申请撤销仲裁裁决的期限始终要两个人。"), h("div", { class: "role-checks" }, boxes), risk ? h("div", {}, btn("保存", save, { size: "sm", kind: "primary" })) : null), { sub: risk ? undefined : "只有风控能改" });
}
