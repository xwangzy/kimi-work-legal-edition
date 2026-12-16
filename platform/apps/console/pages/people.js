/**
 * 用户（第 72 批，D-306 第 3 条；原“账号”页）：一行 = 一个人（主账号），列出他的个人空间与加入的各团队。
 *   列表   GET /v1/ops/people?q=&page=（account.read）；?jump=1 且只命中一个人时直接进详情（顶栏搜索用）。
 *   详情   #/ops/people/<aid>：身份与登录诊断、工作空间（个人 / 各团队 + 角色、状态、席位）、按工作空间分组的电脑、会话、告警。
 *          传团队成员身份的编号也认：控制面回 primary_aid，地址就地换成这个人的主账号。
 *          旧 #/ops/accounts/<aid> 由 app.js 转到这里。代建成员不在这里：只在组织详情“成员与席位 → 邀请成员”。
 * 第 75 批（V49，A3 §4.4、§4.6）：客户活跃与留存——
 *   列表   “最近登录”换“最近使用”（有效使用；悬浮最近登录），缺省按最近使用倒序（服务端缺省 sort=last_effective_at）；
 *          新列“使用”（标签 + 一句话 + 4 周圆点 + “只用问答”）；“使用”筛选（?usage=，计数取 usage_counts）。
 *   详情   第 4 格“最近登录”改“最近使用”（副文写最近登录）；新段“使用”（标签与下一步、12 周点阵、里程碑含“约”、近 30 日任务数）；
 *          会话表“最近活动”改“最近在线”（客户端每 2 分钟核对一次，表示在线，不表示在用）。
 *   旧云端（行里没有 usage、应答没有 usage_counts）：照旧显示最近登录，不出使用列与筛选（不显示成 0）。
 * 接口：GET /v1/ops/people/{aid}；诊断所需的客户摘要、席位、待批准入组、本期用量逐工作空间取 GET /v1/ops/accounts/{aid}（第 71 批已有）；
 *       写操作沿用 /v1/ops/accounts/{aid}/reset-code|enable|disable|limits|sessions/revoke、
 *       POST /v1/ops/tenants/{tid}/seats/{aid}/assign（契约 §8，权限 device.revoke，C-9）与 …/seats/{uid}/revoke。
 */
import * as api from "../api.js";
import { alertList, can, canSupport, CREATED_VIA, customerName, daysAgoText, isNoAiPlan, LEAVE_ENABLE_TIP, DENOMINATOR, deviceLabel, deviceState, deviceTable, editionTag, go, internalTag, kindOf, lastUseCell, LIMIT_SOURCE, needs, pageHead, PAUSED, pendingRow, PERSON_USE_ACT, personUseBadge, personUseCell, personUseLine, personUseRank, platformText, qaOnlyTag, revokeDevice, roleText, SEAT_NOTE, SESSION_SEEN_TIP, setCrumbs, signoutDevice, sinceEvents, sinceLedger, UNSEATED_TIP, USE_DEF, wsChip, wsStatus, wsStatusCell } from "../domain.js";
import { add, badge, btn, clear, confirmAction, copyBtn, dataTable, errorBlock, facts, fmt, fold, h, icon, loadingBlock, meter, metaLine, mono, note, panel, rowMenu, searchInput, segmented, showSecret, stateCell, toast, weekGrid } from "../ui.js";

// 第 75 批：缺省排序等拿到数据再定——新云端按“最近使用”倒序（与服务端缺省一致），旧云端按“最近登录”
const st = { q: "", usage: "", state: "", table: { sort: null, asc: false } };
/** 第 75 批（A3 §4.4）：“使用”筛选（服务端 ?usage=；计数取 usage_counts，按搜索之后、筛选之前计） */
const USAGE_FILTERS = [
  ["", "全部", "all"],
  ["not_activated", "未激活"],
  ["new", "新激活"],
  ["habit", "习惯形成"],
  ["occasional", "偶尔使用"],
  ["declining", "下滑"],
  ["dormant", "沉睡"],
  ["qa_only", "只用问答"],
];
/**
 * 第 76 批（C-1，A9 L3）：状态筛选（服务端 ?state=；计数取 state_counts，按搜索与“使用”筛选之后、状态筛选之前计）。
 * 与“状态”列同一口径、同一叫法，按人算（控制台评分第一轮 P1-1：原来只看主账号，主账号在个人空间、被移出团队的人算成“正常”）：
 * 依次判已停用（平台停用）→ 已锁定 → 已离开（任一团队身份退出 / 被移出 / 团队停用）→ 正常。“正常”不叫“在用”——“在用”在本控制台是有效使用（见“使用”筛选）。
 */
const STATE_FILTERS = [
  ["", "全部", "all", "全部用户"],
  ["active", "正常", null, "能登录、没被锁定，所在团队的身份都在用"],
  ["locked", "已锁定", null, "输错密码次数过多，暂时锁定（约 15 分钟后自动解除；急用可在详情里解锁）"],
  ["disabled", "已停用", null, "平台停用，或个人空间已停用"],
  ["left", "已离开", null, "有团队身份现在是本人退出、被移出或被团队停用。还有别的工作空间的照常能登录，见状态列第二行"],
];
const isNum = (x) => x !== null && x !== undefined && Number.isFinite(Number(x));
// 评审 R10：个人版与客户页同一个显示名——“何文静（个人版）”；表格里写人名 + 个人版标签
const wsLabel = (w) => (kindOf(w) === "personal" ? `${customerName({ kind: "personal", name: w.name ?? w.tid })}（个人版）` : w.name ?? w.tid);

export function render(page, r) {
  if (r.arg) return renderDetail(page, r.arg, r.params);
  // 控制台评分第二轮 P3-1：地址里带了任一筛选，就按地址整套来（没写的回到缺省），不沿用上一次的；什么都没带（从侧栏进来）才保留上一次的筛选
  if (["q", "usage", "state"].some((k) => r.params[k] !== undefined)) {
    st.q = r.params.q ?? "";
    st.usage = USAGE_FILTERS.some(([id]) => id === r.params.usage) ? r.params.usage : "";
    st.state = STATE_FILTERS.some(([id]) => id === r.params.state) ? r.params.state : "";
  }
  const jump = r.params.jump === "1";
  const count = h("span", { class: "toolbar-count" });
  const tools = h("div", { class: "toolbar" });
  const box = h("div", { class: "stack" });
  page.append(pageHead("用户", "按人查找：手机号、邮箱或姓名。一个人的个人空间与所在团队都在这里"), tools, box);
  let rows = [];
  let pageNo = 1;
  let pages = 1;
  let total = 0;
  let seq = 0;
  let first = true;
  let counts = null;
  let stateCounts = null;
  let coverage = null;
  const fetchPage = async (append) => {
    const my = ++seq;
    if (!append) clear(box, loadingBlock("正在读取用户…"));
    try {
      const res = await api.get("/v1/ops/people", { q: st.q, usage: st.usage, state: st.state, page: append ? pageNo + 1 : 1 });
      if (my !== seq) return;
      rows = append ? rows.concat(res.people ?? []) : res.people ?? [];
      counts = res.usage_counts && typeof res.usage_counts === "object" ? res.usage_counts : null;
      // 旧云端（应答没有 state_counts）：不出状态筛选
      stateCounts = res.state_counts && typeof res.state_counts === "object" ? res.state_counts : null;
      coverage = res.coverage ?? null;
      pageNo = Number(res.page) || 1;
      pages = Number(res.pages) || 1;
      total = Number(res.total ?? rows.length);
      if (first && jump && st.q && rows.length === 1 && total === 1) return void location.replace(`#/ops/people/${encodeURIComponent(rows[0].aid)}`);
      first = false;
      draw();
    } catch (e) {
      if (my !== seq) return;
      clear(box, errorBlock(e, () => fetchPage(false)));
    }
  };
  const useBox = h("span", { class: "tool-field" });
  const stateBox = h("span", { class: "tool-field" });
  const draw = () => {
    count.textContent = `共 ${fmt.int(total)} 人`;
    // 第 75 批：新云端（应答有 usage_counts 或行里有 usage）才出使用列与筛选；旧云端照旧
    const usageAware = !!counts || rows.some((p) => p.usage && typeof p.usage === "object");
    if (st.table.sort === null) st.table.sort = usageAware ? "_last_use" : "last_login_at";
    if (!usageAware && st.table.sort === "_last_use") st.table.sort = "last_login_at";
    clear(
      useBox,
      counts
        ? [
            h("span", { class: "seg-label", title: USE_DEF }, "使用"),
            segmented(USAGE_FILTERS.map(([id, label, k]) => ({ id, label, count: Number.isFinite(Number(counts[k ?? id])) ? Number(counts[k ?? id]) : undefined })), st.usage, (v) => ((st.usage = v), syncUrl(), fetchPage(false)), "使用"),
          ]
        : null,
    );
    clear(
      stateBox,
      stateCounts
        ? [
            h("span", { class: "seg-label" }, "状态"),
            segmented(STATE_FILTERS.map(([id, label, k, tip]) => ({ id, label, title: tip, count: Number.isFinite(Number(stateCounts[k ?? id])) ? Number(stateCounts[k ?? id]) : undefined })), st.state, (v) => ((st.state = v), syncUrl(), fetchPage(false)), "状态"),
          ]
        : null,
    );
    const wsName = (p, tid) => ((w) => (w ? (kindOf(w) === "personal" ? "个人空间" : w.name ?? tid) : tid))((p.workspaces ?? []).find((w) => w.tid === tid));
    const byWs = (p) => ((list) => (list.length > 1 ? `按工作空间：${list.map((x) => `${wsName(p, x.tid)} 近 30 日 ${Number.isFinite(Number(x.days_30)) && x.days_30 !== null ? `${fmt.int(x.days_30)} 天` : "—"}`).join("；")}` : undefined))(p.usage?.by_workspace ?? []);
    clear(
      box,
      dataTable({
        state: st.table,
        rows,
        onRow: (p) => go(`people/${encodeURIComponent(p.aid)}`),
        empty: st.q ? `没有找到“${st.q}”。可以试试手机号后四位、邮箱前缀或团队名称` : st.state || st.usage ? "没有符合筛选的用户：可以换个筛选，或选“全部”" : "还没有用户：律师自助注册或接受团队邀请后出现在这里",
        rowClass: (p) => (p.status === "disabled" && (p.workspaces ?? []).every((w) => w.status === "disabled") ? "dim" : ""),
        caption: "用户",
        // 控制台评审 P1-4：≤ 1180 宽首列冻结、行尾“⋯”并进“用户”格；“注册于”收起（详情里有）
        foldActions: true,
        columns: [
          { key: "name", label: "用户", value: (p) => p.name ?? "", render: (p) => h("div", { class: "cell-2" }, h("b", {}, p.name || "—"), h("small", {}, [p.phone_masked, p.email_masked].filter(Boolean).join(" · ") || "未绑定手机号")) },
          { key: "workspaces", label: "工作空间", sortable: false, render: (p) => h("span", { class: "ws-chips" }, (p.workspaces ?? []).map((w) => wsChip(w))) },
          { key: "status", label: "状态", class: "person-state", value: (p) => (p.status === "disabled" ? 1 : 0), render: (p) => personState(p) },
          usageAware ? { key: "_use", label: "使用", title: `${USE_DEF}；圆点是近 4 周每周用没用过（最右是近 7 日）`, value: (p) => personUseRank(p.usage), render: (p) => personUseCell(p.usage, { title: byWs(p) }) } : null,
          usageAware
            ? { key: "_last_use", label: "最近使用", class: "nowrap", title: `${USE_DEF}；悬浮看最近登录`, value: (p) => p.usage?.last_effective_at ?? "", render: (p) => (p.usage ? lastUseCell(p.usage, { lastLogin: p.last_login_at ?? null, coverage }) : h("span", { class: "muted", title: "云端版本较旧：还没有使用统计" }, "—")) }
            : { key: "last_login_at", label: "最近登录", value: (p) => p.last_login_at ?? "", render: (p) => h("span", { title: fmt.full(p.last_login_at) }, p.last_login_at ? fmt.ago(p.last_login_at) : "从未登录") },
          { key: "created_at", label: "注册于", class: "nowrap opt", value: (p) => p.created_at ?? "", render: (p) => fmt.date(p.created_at) },
          {
            key: "_act",
            label: "",
            sortable: false,
            class: "act",
            render: (p) =>
              rowMenu([
                { label: "打开详情", onClick: () => go(`people/${encodeURIComponent(p.aid)}`) },
                { label: "查看电脑", onClick: () => go(`people/${encodeURIComponent(p.aid)}?section=devices`) },
                { label: "复制用户编号", onClick: () => navigator.clipboard?.writeText(p.aid).then(() => toast("已复制"), () => toast(p.aid, "info")) },
              ], { aria: `操作：${p.name ?? p.aid}` }),
          },
        ].filter(Boolean),
      }),
      pageNo < pages ? h("div", { class: "more" }, btn(`加载更多（已显示 ${rows.length} / ${total}）`, (ev) => ((ev.currentTarget.disabled = true), fetchPage(true)))) : rows.length ? h("p", { class: "muted small center" }, [`共 ${fmt.int(total)} 人`, usageAware ? sinceLedger(coverage) : null].filter(Boolean).join(" · ")) : null,
    );
  };
  const syncUrl = () => {
    const q = new URLSearchParams();
    if (st.q) q.set("q", st.q);
    if (st.usage) q.set("usage", st.usage);
    if (st.state) q.set("state", st.state);
    history.replaceState(null, "", `#/ops/people${q.size ? `?${q}` : ""}`);
  };
  tools.append(searchInput({ placeholder: "手机号、邮箱、姓名或团队名", value: st.q, onInput: (v) => ((st.q = v.trim()), fetchPage(false)), delay: 300 }), useBox, stateBox, h("span", { class: "spacer" }), count);
  fetchPage(false);
}

/** 一个人的状态：主账号（登录凭证所在）停用了，但团队身份还能用时照实写 */
/**
 * 一个人的状态（评审第二轮 S3）：主账号（凭证所在的那个工作空间）停用时按原因写——
 *   本人退出 / 被移出团队 → “已离开某团队（本人退出 / 被移出）”；平台停用 → “已停用”；团队停用 → “团队停用”。
 *   主账号不一定是个人空间（凭团队邀请注册的人，主账号就在团队里），不再一律叫“个人空间已停用”。
 */
export function personState(p) {
  const ws = p.workspaces ?? [];
  const live = ws.filter((w) => w.status !== "disabled").length;
  const pw = ws.find((w) => w.aid === p.aid) ?? null;
  const k = p.status !== "disabled" ? "active" : pw ? wsStatus(pw) : "disabled";
  const name = pw ? (kindOf(pw) === "personal" ? "个人空间" : `“${pw.name ?? pw.tid}”`) : "";
  const tail = live ? `还有 ${live} 个工作空间可用，照常能登录` : "没有可用的工作空间，登不上";
  // 第 76 批（C-1）：没停用但输错密码过多被锁定的，写“已锁定”（与状态筛选同一口径）
  if (k === "active" && p.locked === true) return stateCell("已锁定", "warn", "输错密码次数过多，暂时锁定：约 15 分钟后自动解除，急用可在详情里解锁");
  // 已离开按人算（评分第一轮 P1-1）：主账号以外的团队身份退出 / 被移出 / 团队停用的，也写“已离开”，与状态筛选一致
  if (k !== "platform") {
    const gone = ws.filter((w) => ((s) => s === "left" || s === "team")(wsStatus(w)));
    if (gone.length) {
      const g = gone.find((w) => w.aid === p.aid) ?? gone[0];
      const what = gone.length > 1 ? ` ${gone.length} 个团队` : kindOf(g) === "personal" ? "个人空间" : `“${g.name ?? g.tid}”`;
      // 控制台评分第二轮 P3-B：团队停用（不是移出）的写“被团队停用”；离开两个以上团队的分别计数，不笼统写“本人退出或被移出”
      const howOf = (w) => (wsStatus(w) === "left" ? "本人退出" : w.disabled_kind === "removed" ? "被移出" : "被团队停用");
      const how = gone.length > 1 ? ((c) => [...c].map(([k, n]) => `${k} ${n} 个`).join("、"))(gone.reduce((m, w) => m.set(howOf(w), (m.get(howOf(w)) ?? 0) + 1), new Map())) : howOf(g);
      return h("span", { class: "cell-2" }, stateCell(`已离开${what}`, "neutral", tail), h("small", {}, `${how} · ${tail}`));
    }
  }
  if (k === "active") return stateCell("正常", "ok");
  if (k === "platform") return h("span", { class: "cell-2" }, stateCell("已停用", "warn", "由中软平台停用"), live ? h("small", {}, `平台停用了${name} · ${tail}`) : null);
  return h("span", { class: "cell-2" }, stateCell(live ? `${name}已停用` : "已停用", "neutral", tail), live ? h("small", {}, tail) : null);
}

// ─── 用户详情 ────────────────────────────────────────────────────────
function renderDetail(page, aid, params) {
  const head = h("div");
  const body = h("div", { class: "stack" });
  page.append(head, body);
  const reload = async () => {
    clear(body, loadingBlock("正在读取用户…"));
    try {
      const d = await api.get(`/v1/ops/people/${api.seg(aid)}`);
      // 传的是团队成员身份：控制面回这个人的主账号（primary_aid），地址就地换成它
      if (d.primary_aid && d.primary_aid !== aid) history.replaceState(null, "", `#/ops/people/${encodeURIComponent(d.primary_aid)}${params?.section ? `?section=${params.section}` : ""}`);
      // 诊断要的客户摘要、席位、待批准入组、本期用量：逐工作空间读账号详情（读不到的照样画，只少这一块）
      const accs = await Promise.all((d.workspaces ?? []).map((w) => api.get(api.A(w.aid)).catch(() => null)));
      draw(head, body, d, accs, reload, params);
    } catch (e) {
      clear(head);
      clear(body, errorBlock(e, reload));
    }
  };
  reload();
}

function draw(head, body, d, accs, reload, params) {
  const p = d.person ?? {};
  const a = d.account ?? {};
  const ws = (d.workspaces ?? []).map((w, i) => ({ ...w, acc: w.account ?? accs[i]?.account ?? {}, dd: accs[i] ?? null }));
  const devsOf = (w) => (w.devices ?? []).map((x) => ({ ...x, aid: x.aid ?? w.aid, tid: x.tid ?? w.tid, email: x.email ?? a.email, member_name: x.member_name ?? p.name }));
  const all = ws.flatMap(devsOf);
  const live = all.filter((x) => deviceState(x) !== "revoked");
  const signedIn = live.filter((x) => deviceState(x) === "signed_in");
  const locked = !!a.locked && a.status !== "disabled";
  // 验收 Q-5：团队数只算有效身份；被移出 / 停用的另写一句
  const nTeam = ws.filter((w) => kindOf(w) === "team" && w.status !== "disabled").length;
  const nRemoved = ws.filter((w) => w.status === "disabled" && wsStatus(w) !== "platform" && wsStatus(w) !== "disabled").length;
  const nStopped = ws.filter((w) => w.status === "disabled").length - nRemoved;
  const nOff = ws.filter((w) => w.status === "disabled").length;
  const nPersonal = ws.filter((w) => kindOf(w) === "personal").length;
  const allOff = ws.length > 0 && ws.every((w) => w.status === "disabled");
  const sessions = ws.flatMap((w) => (w.sessions ?? []).map((s) => ({ ...s, ws: w })));
  setCrumbs([["用户", "ops/people"], [p.name || a.email || p.aid]]);

  const resetCode = async () => {
    const setup = a.has_password === false;
    const r = await confirmAction({ title: setup ? "生成设置码" : "生成重置码", lead: h("p", {}, [p.name, p.phone_masked ?? a.email].filter(Boolean).join(" · ")), consequences: setup ? ["生成一次性设置密码码（24 小时），只在这个屏幕上显示一次，不发短信；", "请当面或经电话交给本人，本人凭码设密码。"] : ["生成一次性重置码（30 分钟），只在这个屏幕上显示一次，不发短信；", "密码是这个人的（各工作空间共用）：设新密码后全部工作空间的登录都失效、须重新登录；同时解除登录锁定；", "这是危险操作：要你 10 分钟内复核过自己的密码（没复核过会先请你复核），并记入平台访问记录。"], confirmLabel: setup ? "生成设置码" : "生成重置码", run: () => api.post(`${api.A(a.aid)}/reset-code`) });
    if (r?.reset_code) await showSecret({ title: `${r.purpose === "setup" ? "设置密码码" : "重置码"} · ${p.name ?? a.email}`, secret: r.reset_code, expiresAt: r.expires_at, note: "请当面或经电话交给本人，在“忘记密码 → 重置码”里使用。" });
  };
  const enable = async (acc, unlock) => {
    const ok = await confirmAction({ title: unlock ? `解锁 ${p.name ?? ""}` : `启用 ${acc === a ? "个人空间" : acc.tenant_name ?? ""}`, consequences: unlock ? ["立即解除登录失败锁定，本人可以马上再试；", "不改密码、不影响已有登录。"] : ["本人可再次登录这个工作空间；之前失效的登录不恢复，须重新登录；", "同时解除登录失败锁定。"], confirmLabel: unlock ? "解锁" : "启用", run: () => api.post(`${api.A(acc.aid)}/enable`) });
    if (ok) (toast(unlock ? "已解锁" : "已启用"), reload());
  };
  const signoutAll = async () => {
    const r = await confirmAction({ title: "全部退出登录", lead: h("p", {}, `${p.name ?? ""} 在 ${ws.length} 个工作空间里共 ${fmt.int(sessions.length)} 个登录`), consequences: ["网页与客户端的登录全部失效（约 15 秒内生效）；", "本人重新登录即可继续用；电脑上的资料保留。"], confirmLabel: "全部退出登录", run: async () => { let n = 0; for (const w of ws) n += Number((await api.post(`${api.A(w.aid)}/sessions/revoke`)).revoked) || 0; return { n }; } });
    if (r) (toast(`已退出 ${fmt.int(r.n)} 个登录`), reload());
  };
  // V55 G0①：团队里没有另一位管理员时，由客服核验身份后重置（控制面有别的管理员会拒绝并写明找谁）
  const adminWs = ws.find((w) => kindOf(w) === "team" && w.status !== "disabled" && w.role === "admin");
  const resetMfa = async () => {
    const r = await confirmAction({ title: `重置${p.name ?? ""}的两步验证`, danger: true, lead: h("p", {}, [p.name, p.phone_masked ?? a.email, adminWs.tenant_name].filter(Boolean).join(" · ")), consequences: ["先按核验流程确认是本人要求的；", "他的网页登录全部退出，下次登录要重新绑定手机，旧恢复码作废；", "团队的管理员会收到通知，操作记入审计。"], confirmLabel: "重置", run: () => api.post(`/v1/ops/accounts/${api.seg(adminWs.aid)}/reset-mfa`) });
    if (r) (toast("已重置两步验证"), reload());
  };
  // V55：本人打开了“新电脑先确认”、已登录的电脑却都不在了——核验身份后替他关掉
  const ndWs = ws.find((w) => w.new_device_confirm);
  const resetNd = async () => {
    const r = await confirmAction({ title: `关掉${p.name ?? ""}的“新电脑先确认”`, danger: true, lead: h("p", {}, [p.name, p.phone_masked ?? a.email].filter(Boolean).join(" · ")), consequences: ["先按核验流程确认是本人要求的，并确认他已登录的电脑都不能用了；", "关掉之后，凭账号就能在新电脑上登录；", "他可以自己再打开，操作记入审计。"], confirmLabel: "关掉", run: () => api.post(`/v1/ops/accounts/${api.seg(ndWs.aid)}/reset-new-device-confirm`) });
    if (r) (toast("已关掉"), reload());
  };
  const primary = locked
    ? btn("解锁…", () => enable(a, true), { kind: "primary", disabled: !canSupport(), title: canSupport() ? undefined : needs("account.support") })
    : btn(a.has_password === false ? "生成设置码…" : "生成重置码…", resetCode, { kind: "primary", disabled: !canSupport(), title: canSupport() ? undefined : needs("account.support") });
  clear(
    head,
    h(
      "div",
      { class: "stack" },
      pageHead(
        h("span", { class: "title-row" }, p.name || a.email || "用户", locked ? badge("已锁定", "warn") : null, ws.length && ws.every((w) => w.status === "disabled") ? badge("已停用", "neutral") : null),
        metaLine(p.phone_masked ?? "未绑定手机号", a.email, `${ws.length} 个工作空间`, `${CREATED_VIA[a.created_via] ?? "注册"}于 ${fmt.date(a.created_at)}`),
        h("div", { class: "btn-row" }, primary, btn("全部退出登录…", signoutAll, { disabled: !canSupport() || !sessions.length, title: !canSupport() ? needs("account.support") : !sessions.length ? "没有登录会话" : undefined }), rowMenu([{ label: "复制用户编号", onClick: () => navigator.clipboard?.writeText(a.aid).then(() => toast("已复制"), () => toast(a.aid, "info")) }, adminWs && a.mfa_enrolled ? { label: "重置两步验证…", onClick: resetMfa, disabled: !canSupport(), title: canSupport() ? "团队里还有别的管理员时，应由他们重置" : needs("account.support") } : null, ndWs ? { label: "关掉“新电脑先确认”…", onClick: resetNd, disabled: !canSupport(), title: canSupport() ? undefined : needs("account.support") } : null], { label: "更多", aria: "更多操作" })),
      ),
      // 第 74 批（A9 §4.4）：四个关键数——能不能登录在第一格
      h(
        "div",
        { class: "head-stats" },
        ((login) => h("div", { class: ["head-stat", "stat", login[1] && `tone-${login[1]}`] }, h("span", { class: "stat-label" }, "登录"), h("span", { class: "stat-value num" }, login[0]), h("span", { class: "stat-sub" }, login[2])))(
          allOff ? ["登不上", "danger", "全部工作空间都已停用"] : locked ? ["已锁定", "warn", a.locked_s ? `约 ${Math.max(1, Math.ceil(a.locked_s / 60))} 分钟后自动解除` : "输错密码次数过多"] : ["可以登录", undefined, `${p.phone_masked ? "手机号验证码" : "邮箱"}${a.has_password === false ? "" : " · 密码"}`],
        ),
        h("div", { class: "head-stat stat" }, h("span", { class: "stat-label" }, "工作空间"), h("span", { class: "stat-value num" }, `${ws.length} 个`), h("span", { class: "stat-sub" }, [nPersonal ? "个人空间 1" : "没有个人空间", nTeam ? `团队 ${nTeam}` : null, nRemoved ? `已离开 ${nRemoved}` : null, nStopped ? `已停用 ${nStopped}` : null].filter(Boolean).join(" · "))),
        h("div", { class: "head-stat stat" }, h("span", { class: "stat-label" }, "电脑"), h("span", { class: "stat-value num" }, `${signedIn.length} 台在线`), h("span", { class: "stat-sub" }, `共登记 ${live.length} 台 · 各工作空间分别计上限`)),
        // 第 75 批（A3 §4.6）：第 4 格“最近登录”改“最近使用”（有效使用），副文写最近登录；旧云端没有 usage 时照旧
        d.usage
          ? h("div", { class: "head-stat stat", title: `${USE_DEF}${d.usage.last_effective_at ? `。最近使用 ${fmt.full(d.usage.last_effective_at)}` : ""}${p.last_login_at ? `；最近登录 ${fmt.full(p.last_login_at)}` : ""}` }, h("span", { class: "stat-label" }, "最近使用"), h("span", { class: "stat-value num" }, d.usage.last_effective_at ? daysAgoText(d.usage.days_idle, d.usage.last_effective_at) : "从未使用"), h("span", { class: "stat-sub" }, `最近登录 ${p.last_login_at ? fmt.ago(p.last_login_at) : "从未"}`))
          : h("div", { class: "head-stat stat" }, h("span", { class: "stat-label" }, "最近登录"), h("span", { class: "stat-value num" }, p.last_login_at ? fmt.ago(p.last_login_at) : "从未登录"), h("span", { class: "stat-sub" }, `${fmt.int(sessions.length)} 个登录会话（桌面 ${sessions.filter((s) => s.kind === "desktop").length} · 网页 ${sessions.filter((s) => s.kind !== "desktop").length}）`)),
      ),
    ),
  );
  const devBox = h("div", { class: "stack", id: "person-devices" });
  clear(
    body,
    diagnosis({ p, a, ws, locked, enable, reload }),
    personUsePanel(d.usage, ws, d.coverage ?? null),
    panel("工作空间", wsTable(ws, p, reload), { flush: true, sub: "个人空间与每个团队各是一个工作空间：角色、席位、电脑上限、用量分开算；点名称进客户详情" }),
    add(devBox, ...devicePanels(ws, devsOf, reload)),
    usagePanel(ws),
    h("div", { class: "grid-2" }, identityPanel(p, a), sessionsPanel(sessions, all)),
    loginsPanel(d.recent_logins ?? [], all),
    (d.alerts ?? []).length ? panel("告警", alertList(d.alerts ?? [], { onAck: reload })) : null,
  );
  if (params?.section === "devices") requestAnimationFrame(() => devBox.scrollIntoView({ block: "start" }));
}

/** 工作空间表：个人在前；团队行可分配 / 收回席位、停用这个身份；行点开组织详情（个人空间点开它的订阅与用量） */
function wsTable(ws, p, reload) {
  const signedOf = (w) => (w.devices ?? []).filter((x) => deviceState(x) === "signed_in").length;
  return dataTable({
    state: {},
    rows: ws,
    onRow: (w) => can("tenant.read") && go(`tenants/${encodeURIComponent(w.tid)}`),
    empty: "没有工作空间",
    rowClass: (w) => (w.status === "disabled" ? "dim" : ""),
    caption: "工作空间",
    columns: [
      // 评审（K9）：编号不进主列；胶囊与用户列表同款；团队身份名与本人不同时写出“团队内名”
      // 评审第二轮（K9）：表格里不用列表页的整段胶囊——只放“名称 + 类型小标”，角色与状态只在各自列
      // 第 74 批（A9 §4.4）：名称可点到客户详情；类型小标改为客户版本（个人版 / 团队版 / 律所版），与客户页同一个说法
      { key: "name", label: "工作空间", sortable: false, render: (w) => h("div", { class: "cell-2" }, h("span", { class: "name-line" }, can("tenant.read") ? h("button", { type: "button", class: "link ws-link", title: `打开客户详情（客户编号 ${w.tid}）`, onclick: () => go(`tenants/${encodeURIComponent(w.tid)}`) }, kindOf(w) === "personal" ? customerName({ kind: "personal", name: w.name }) : wsLabel(w), icon("chevron")) : h("b", { title: `客户编号 ${w.tid}` }, kindOf(w) === "personal" ? customerName({ kind: "personal", name: w.name }) : wsLabel(w)), editionTag({ kind: kindOf(w), edition: w.dd?.tenant?.edition })), kindOf(w) === "team" && w.acc.name && w.acc.name !== p.name ? h("small", {}, `团队内名：${w.acc.name}`) : null) },
      { key: "role", label: "角色", sortable: false, render: (w) => (kindOf(w) === "personal" ? h("span", { class: "muted" }, "本人") : roleText(w.role)) },
      // 控制台评审 P1-5（随 P0-1）：个人空间还没在电脑上登录过叫“待首次登录”（与客户状态同名）；“未激活”只指从没有效使用（“使用”段）
      { key: "status", label: "状态", sortable: false, render: (w) => (w.status !== "disabled" && isNoAiPlan(w.dd?.tenant?.plan) ? stateCell("无 AI 额度", "neutral", "内置“无 AI 额度”套餐（离开团队后开的个人工作室没领到试用）：要用 AI 须改为付费套餐") : w.status !== "disabled" && w.dd?.tenant?.status === "pending" ? (kindOf(w) === "team" ? stateCell("待开通", "info", "团队还没完成开通：负责人在客户端登录一次即可") : stateCell("待首次登录", "neutral", "还没在电脑上登录过：在电脑上用这个账号登录一次即可开通")) : wsStatusCell(w)) },
      { key: "seat", label: "席位", title: SEAT_NOTE, sortable: false, render: (w) => (kindOf(w) === "personal" ? h("span", { class: "muted", title: "个人空间不占席位" }, "—") : w.status === "disabled" ? h("span", { class: "muted" }, "—") : w.seat ? stateCell("已占席", "ok") : stateCell("未占席", "neutral", UNSEATED_TIP)) },
      { key: "devices", label: "电脑", sortable: false, render: (w) => ((on, lim) => h("span", { class: lim && on >= lim ? "tone-text-warn" : "", title: `同时登录上限 ${fmt.int(lim)} 台（${LIMIT_SOURCE[w.acc.device_limit_source] ?? "上限"}）` }, `${on} 台在线 · 上限 ${fmt.int(lim)}${lim && on >= lim ? "（已满）" : ""}`))(signedOf(w), Number(w.acc.device_limit) || 0) },
      { key: "used", label: "本期用量", num: true, sortable: false, title: "个人上限或每人额度的已用比例", render: (w) => (w.acc.used_ratio === null || w.acc.used_ratio === undefined ? h("span", { class: "muted" }, "—") : fmt.pct(w.acc.used_ratio)) },
      { key: "joined", label: "加入", class: "nowrap", sortable: false, render: (w) => h("div", { class: "cell-2" }, fmt.date(w.acc.created_at), h("small", {}, CREATED_VIA[w.acc.created_via] ?? (w.acc.created_via === "team_invite" ? "团队邀请" : "—"))) },
      { key: "_act", label: "", sortable: false, class: "act", render: (w) => rowMenu(wsActions(w, p, reload), { aria: `操作：${wsLabel(w)}` }) },
    ],
  });
}
export function wsActions(w, p, reload) {
  const team = kindOf(w) === "team";
  const off = w.status === "disabled";
  const seatRec = w.dd?.seat;
  return [
    { label: "打开客户详情", onClick: () => go(`tenants/${encodeURIComponent(w.tid)}`), disabled: !can("tenant.read"), title: needs("tenant.read") },
    team && !off && !w.seat ? { label: "分配席位…", onClick: () => assignSeat(w, p, reload), disabled: !can("device.revoke"), title: needs("device.revoke") } : null,
    team && w.seat ? { label: "释放席位…", danger: true, onClick: () => revokeSeatOf(w, p, seatRec, reload), disabled: !can("device.revoke") || !seatRec, title: needs("device.revoke") } : null,
    off ? null : { label: "电脑数上限…", onClick: () => limitsOf(w, p, reload), disabled: !can("account.manage"), title: needs("account.manage") },
    off
      ? { label: "启用这个身份…", onClick: () => enableWs(w, p, reload), disabled: !canSupport() || wsStatus(w) === "team" || wsStatus(w) === "left", title: LEAVE_ENABLE_TIP[wsStatus(w)] ?? (canSupport() ? undefined : needs("account.support")) }
      : { label: team ? "停用这个团队身份…" : "停用个人空间…", danger: true, onClick: () => disableWs(w, p, reload), disabled: !can("account.manage"), title: needs("account.manage") },
  ];
}
async function assignSeat(w, p, reload) {
  const t = w.dd?.tenant;
  const ok = await confirmAction({
    title: "分配席位",
    lead: h("p", {}, `${p.name ?? ""} · ${w.name ?? w.tid}${t ? `（已用 ${fmt.int(t.seats_used)} / 共 ${fmt.int(t.seats)} 席）` : ""}`),
    consequences: ["这名成员立即可以用 AI（席位 = 能用 AI 的名额）；", "不超过席位数：席位已满时会被拒绝，请先改套餐或席位。"],
    confirmLabel: "分配",
    run: () => api.post(`${api.T(w.tid)}/seats/${api.seg(w.aid)}/assign`),
  });
  if (ok) (toast("已分配席位"), reload());
}
async function revokeSeatOf(w, p, seatRec, reload) {
  const ok = await confirmAction({
    title: "释放席位",
    danger: true,
    lead: h("p", {}, `${p.name ?? ""} · ${w.name ?? w.tid}`),
    consequences: ["这名成员不能再用 AI（本机功能照常）；", "席位空出可分给别人；用量记录保留。"],
    confirmLabel: "释放",
    run: () => api.post(`${api.T(w.tid)}/seats/${api.seg(w.dd?.uid ?? seatRec.sid)}/revoke`),
  });
  if (ok) (toast("已释放席位"), reload());
}
async function limitsOf(w, p, reload) {
  const acc = w.acc;
  const custom = acc.device_limit_custom === undefined ? null : acc.device_limit_custom;
  const r = await confirmAction({
    title: "电脑数上限",
    lead: h("p", {}, `${p.name ?? ""} · ${wsLabel(w)} · 现在同时登录 ${fmt.int(acc.device_limit)} 台（${LIMIT_SOURCE[acc.device_limit_source] ?? "生效值"}）`),
    fields: [{ name: "device_limit", label: "同时登录的电脑数上限", type: "number", min: 1, max: 9, value: custom ?? "", hint: "1–9；留空 = 按套餐。登录中、未移除的电脑才占名额；每个工作空间分别计" }],
    validate: (v) => (v.device_limit !== null && !(Number.isInteger(v.device_limit) && v.device_limit >= 1 && v.device_limit <= 9) ? "填 1–9 的整数，或留空" : null),
    consequences: ["只影响新登录的电脑；已登录的电脑不会被强制退出。"],
    confirmLabel: "保存",
    run: (v) => (v.device_limit !== custom ? api.post(`${api.A(w.aid)}/limits`, { device_limit: v.device_limit }) : { ok: true, unchanged: true }),
  });
  if (r) (toast(r.unchanged ? "没有改动" : "已保存"), reload());
}
async function enableWs(w, p, reload) {
  const ok = await confirmAction({ title: `启用 ${p.name ?? ""} · ${wsLabel(w)}`, consequences: ["本人可再次登录这个工作空间；之前失效的登录不恢复，须重新登录；", "同时解除登录失败锁定。"], confirmLabel: "启用", run: () => api.post(`${api.A(w.aid)}/enable`) });
  if (ok) (toast("已启用"), reload());
}
async function disableWs(w, p, reload) {
  const team = kindOf(w) === "team";
  const devs = (w.devices ?? []).filter((x) => deviceState(x) !== "revoked");
  const seatRec = w.dd?.seat && !w.dd.seat.revoked_at ? w.dd.seat : null;
  const canRevoke = can("device.revoke");
  const r = await confirmAction({
    title: `停用 ${p.name ?? ""} · ${wsLabel(w)}`,
    danger: true,
    consequences: [
      "这个工作空间的全部登录立即失效：名下电脑约 15 秒内暂停 AI（本机功能照常）；",
      "记为“平台停用”：团队管理员不能自行启用，只有平台人员能启用；",
      team ? "这个人的其他工作空间（个人空间、别的团队）不受影响；" : "这个人加入的团队不受影响；",
      // 第 74 批（D-325 拍板）：平台停用只锁定、不清除
      ...(team ? ["他电脑上的团队资料会锁定；恢复后可继续使用；"] : []),
      "用量与审计记录保留。",
    ],
    fields: [
      { name: "reason", label: "停用原因（记入审计，本人可见）", type: "textarea", required: true, maxlength: 100 },
      seatRec && canRevoke ? { name: "seat", label: "同时释放席位", type: "checkbox", value: true, hint: "离职时勾上：席位空出可分给别人" } : null,
      devs.length && canRevoke ? { name: "devices", label: `同时移除这个工作空间里的 ${devs.length} 台电脑`, type: "checkbox", value: false, hint: "停用后这些电脑已不能用 AI；只有电脑丢失或要回收时才需要移除" } : null,
    ].filter(Boolean),
    typeToConfirm: w.name && team ? w.name : (p.name ?? w.aid),
    typeLabel: team ? "再输入一次团队名称以确认：" : "再输入一次姓名以确认：",
    confirmLabel: "停用",
    run: async (v) => {
      await api.post(`${api.A(w.aid)}/disable`, { reason: v.reason });
      const done = ["已停用"];
      const bad = [];
      if (v.seat && seatRec) await api.post(`${api.T(w.tid)}/seats/${api.seg(w.dd?.uid ?? seatRec.sid)}/revoke`).then(() => done.push("已释放席位"), (e) => bad.push(`释放席位：${e.message}`));
      if (v.devices) for (const x of devs) await api.post(`${api.T(w.tid)}/devices/${api.seg(x.device_id)}/revoke`).then(() => {}, (e) => bad.push(`${x.name ?? x.device_id}：${e.message}`));
      if (v.devices && bad.length < devs.length) done.push("已移除电脑");
      return { done, bad };
    },
  });
  if (r) (toast(`${r.done.join("，")}${r.bad.length ? `；未完成：${r.bad.join("；")}` : ""}`, r.bad.length ? "error" : "ok"), reload());
}

/** 电脑按工作空间分组（D-306 第 3 条）：每个工作空间一张表；没有电脑的工作空间收成一行说明 */
function devicePanels(ws, devsOf, reload) {
  const withDevs = ws.filter((w) => devsOf(w).length || (w.dd?.join_requests_pending ?? []).length);
  const none = ws.filter((w) => !withDevs.includes(w));
  const out = withDevs.map((w) =>
    panel(
      `电脑 · ${wsLabel(w)}`,
      deviceTable([...devsOf(w), ...(w.dd?.join_requests_pending ?? []).map((j) => pendingRow({ ...j, aid: w.aid, member_name: w.acc.name }, { tid: w.tid, tenant_name: w.name }))], { state: { sort: "state", asc: true }, after: reload, showTenant: false, showMember: false, onRow: false, team: kindOf(w) === "team", confirmHint: "由团队管理员在管理员电脑上确认" }),
      { flush: true, sub: "“让它退出登录”可逆，“移除这台电脑”不可逆" },
    ),
  );
  if (!withDevs.length) out.push(panel("电脑", note("还没有登记电脑：在客户端用这个账号登录后出现在这里（按工作空间分组）。")));
  else if (none.length) out.push(note(`${none.map(wsLabel).join("、")}：还没有登记电脑。`));
  return out;
}

/** 本期用量（逐工作空间：分母是个人上限或套餐每人额度，与成员端同一说法） */
function usagePanel(ws) {
  const list = ws.filter((w) => w.dd?.usage && w.status !== "disabled");
  if (!list.length) return null;
  return panel(
    "本期用量",
    // 评审（K9）：只作参考、不限制的额度不画进度条，直接写已用与参考额度
    h("div", { class: "stack-sm" }, list.map((w) => ((u) => (kindOf(w) === "team" && (u.enforced === false || u.denominator === "seat_quota") ? h("p", { class: "usage-line" }, h("b", {}, wsLabel(w)), `　本期已用 ${fmt.amount(u.used, u.unit)}`, h("span", { class: "muted" }, isNum(u.total) ? `（团队给每人的参考额度 ${fmt.amount(u.total, u.unit)}，不限制）` : "")) : kindOf(w) === "personal" ? h("p", { class: "usage-line" }, h("b", {}, wsLabel(w)), `　本期已用 ${fmt.amount(u.used, u.unit)}`, h("span", { class: "muted" }, `（占个人版本期额度 ${fmt.pct(w.dd?.tenant?.used_ratio ?? u.used_ratio)}；额度、加量见客户详情）`)) : meter({ label: wsLabel(w), ratio: u.used_ratio, used: u.used, total: u.total, unit: u.unit, denominator: DENOMINATOR[u.denominator] ?? (u.total === null ? "不单设上限" : null), resetsAt: u.period?.resets_at ?? null })))(w.dd.usage))),
    { sub: "按工作空间分别计；个人空间与团队的额度互不相通" },
  );
}
function identityPanel(p, a) {
  return panel(
    "身份",
    facts([
      ["用户编号", h("span", {}, mono(a.aid), copyBtn(a.aid, "复制"))],
      ["手机号", p.phone_masked ?? "未绑定"],
      ["邮箱", a.email ?? "—"],
      ["已设密码", a.has_password === true ? "是" : a.has_password === false ? badge("未设（待本人凭设置密码码设置）", "warn") : "—"],
      ["注册方式", `${CREATED_VIA[a.created_via] ?? (a.created_via === "team_invite" ? "团队邀请" : a.created_via ?? "—")}${a.invite_id ? `（邀请码 ${a.invite_id}）` : ""}`],
      ["注册于", fmt.full(a.created_at)],
    ]),
    { sub: "手机号、邮箱、密码只在这个人身上，各工作空间共用" },
  );
}
function sessionsPanel(sessions, devs) {
  return panel(
    "登录会话",
    dataTable({
      stickyFirst: true,
      state: { sort: "last_seen_at", asc: false },
      rows: sessions,
      empty: "没有登录会话",
      columns: [
        { key: "ws", label: "工作空间", value: (s) => wsLabel(s.ws) },
        { key: "kind", label: "类型", value: (s) => ({ desktop: "桌面端", web: "网页" })[s.kind] ?? s.kind },
        { key: "device_id", label: "电脑", value: (s) => s.device_id ?? "", render: (s) => ((x) => (s.device_id ? (x ? deviceLabel(x) : "已移除的电脑") : h("span", { class: "muted" }, "—")))(devs.find((y) => y.device_id === s.device_id)) },
        // 第 75 批（A3 §4.7）：“最近活动”改“最近在线”——会话的 last_seen_at 是客户端每 2 分钟核对登录时刷新的，表示在线，不表示在用
        { key: "last_seen_at", label: "最近在线", title: SESSION_SEEN_TIP, value: (s) => s.last_seen_at ?? "", render: (s) => h("span", { title: `${SESSION_SEEN_TIP}。登录于 ${fmt.full(s.created_at)}` }, fmt.ago(s.last_seen_at)) },
      ],
    }),
    { flush: true, sub: `一台电脑同一时间只有一个登录；最近在线：${SESSION_SEEN_TIP}` },
  );
}

/**
 * 第 75 批（A3 §4.6）：用户详情的“使用”段——标签与下一步、近 12 周每周有效使用天数点阵、里程碑（“约”字标近似）、近 30 日任务数、各工作空间。
 * 没有 usage（旧云端）不出；任务与交付数来自客户端上报，没收到写“—”（不写 0）。
 */
const MILESTONES = [
  ["registered_at", "注册"],
  ["desktop_first_at", "首次在电脑上登录"],
  ["effective_first_at", "首次有效使用"],
  ["task_done_first_at", "首次任务完成", true],
  ["delivery_first_at", "首次成果交付", true],
];
function personUsePanel(u, ws, coverage) {
  if (!u || typeof u !== "object" || !u.label) return null;
  const approx = new Set(Array.isArray(u.milestones?.approx) ? u.milestones.approx : []);
  const ms = u.milestones ?? {};
  const evTip = sinceEvents(u.events_since ?? null);
  const msVal = (k, ev) => {
    const at = ms[k];
    if (at) return h("span", { title: approx.has(k) ? "约：早于统计起点，取的是能查到的最早记录" : fmt.full(at) }, `${approx.has(k) ? "约 " : ""}${fmt.date(at)}`);
    if (ev && !u.events_since) return h("span", { class: "muted", title: evTip }, "—");
    return h("span", { class: "muted" }, "还没有");
  };
  const c = u.counts_30d;
  const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? fmt.int(v) : "—");
  const counts = c && typeof c === "object"
    ? facts([
        ["任务发起", num(c.started)],
        ["任务完成", h("span", { title: Number(c.done_other) > 0 ? `另有 ${fmt.int(c.done_other)} 个没完成好（失败、取消或中止）` : undefined }, num(c.done_ok), Number(c.done_other) > 0 ? h("small", { class: "muted" }, ` · 另 ${fmt.int(c.done_other)} 个未完成`) : null)],
        ["成果交付", `复核通过 ${num(c.approved)} · 导出 ${num(c.exported)}`],
        ["新开事项", num(c.matters_first)],
      ])
    : null;
  // 控制台评审 P2-5：有数时“近 30 日”是下面四个数的小标题；没数时不留空标题，并成一行
  const countsBlock = counts ? [h("span", { class: "muted small" }, "近 30 日"), counts] : [h("p", { class: "muted small", title: evTip }, "近 30 日任务与交付：—（还没收到这个人电脑上报的使用统计）")];
  const act = PERSON_USE_ACT[u.label];
  const multi = (u.by_workspace ?? []).length > 1;
  return panel(
    "使用",
    h(
      "div",
      { class: "stack-sm" },
      h("div", { class: "use-hero" }, h("span", { class: "use-line" }, personUseBadge(u), qaOnlyTag(u), internalTag(u)), h("span", {}, personUseLine(u, { weekly: u.weekly_days }) ?? "")),
      act && u.label !== "habit" ? h("p", { class: "small" }, h("b", {}, "下一步："), act) : null,
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "stack-sm" }, h("span", { class: "muted small" }, "近 12 周每周用了几天"), weekGrid(u.weekly_days) ?? h("span", { class: "muted" }, "—"), ...countsBlock),
        h("div", { class: "stack-sm" }, h("span", { class: "muted small" }, "里程碑"), h("ul", { class: "milestones" }, MILESTONES.map(([k, label, ev]) => h("li", {}, h("span", {}, label), msVal(k, ev))))),
      ),
      multi
        ? dataTable({
            state: {},
            rows: u.by_workspace,
            caption: "各工作空间的使用",
            columns: [
              { key: "name", label: "工作空间", sortable: false, render: (x) => ((w) => (w && kindOf(w) === "personal" ? "个人空间" : x.name ?? w?.name ?? x.tid))(ws.find((w) => w.tid === x.tid)) },
              { key: "label", label: "使用", sortable: false, render: (x) => personUseBadge({ label: x.label }) ?? "—" },
              { key: "days_30", label: "近 30 日", num: true, sortable: false, render: (x) => (x.days_30 === null || x.days_30 === undefined ? "—" : `${fmt.int(x.days_30)} 天`) },
              { key: "last", label: "最近使用", sortable: false, render: (x) => lastUseCell(x) },
            ],
          })
        : null,
      h("p", { class: "use-def" }, [USE_DEF, sinceLedger(coverage), u.events_since ? evTip : null].filter(Boolean).join("。")),
    ),
    { sub: multi ? "人的标签按全部工作空间合计" : undefined },
  );
}

/** 最近登录（第 74 批，A9 §3.1：接口一直给 recent_logins，页面没用上）：时间、方式、电脑、系统与版本、网段（粗粒度） */
const LOGIN_KIND = { login: "登录", enroll: "新电脑登记" };
function loginsPanel(list, devs) {
  if (!list.length) return null;
  return panel(
    "最近登录",
    dataTable({
      stickyFirst: true,
      state: { sort: "at", asc: false },
      rows: list,
      columns: [
        { key: "at", label: "时间", value: (x) => x.at ?? "", render: (x) => h("span", { title: fmt.full(x.at) }, fmt.time(x.at)) },
        { key: "kind", label: "方式", value: (x) => LOGIN_KIND[x.kind] ?? x.kind ?? "" },
        { key: "device_id", label: "电脑", value: (x) => x.device_id ?? "", render: (x) => (x.device_id ? ((d) => (d ? deviceLabel(d) : h("span", { class: "muted", title: x.device_id }, "已移除的电脑")))(devs.find((y) => y.device_id === x.device_id)) : h("span", { class: "muted", title: "这次登录没有带电脑编号" }, x.platform && x.platform !== "web" ? "客户端（电脑未登记）" : "网页")) },
        { key: "platform", label: "系统与版本", value: (x) => `${x.platform ?? ""} ${x.version ?? ""}`, render: (x) => [x.platform && x.platform !== "web" ? platformText(x.platform) : x.platform === "web" ? "浏览器" : null, x.version && x.version !== "dev" ? x.version : null].filter(Boolean).join(" · ") || "—" },
        { key: "net", label: "网段", value: (x) => x.net ?? "", render: (x) => (x.net ? mono(x.net) : "—") },
      ],
    }),
    { flush: true, sub: "最近 10 次；只记系统、版本、电脑与粗粒度网段" },
  );
}

/**
 * 登录诊断（第 71 批起；第 72 批按“人 + 工作空间”）：身份（锁定、密码）一条，之后逐工作空间列阻止登录或用 AI 的原因——
 * 工作空间停用（平台 / 团队）、同时登录已满、席位、客户状态与暂停、个人额度、待批准的新电脑。有问题时排在最前并展开；都正常时收成一行。
 */
function diagnosis({ p, a, ws, locked, enable, reload }) {
  const rows = [];
  const row = (tone, text, ...acts) => rows.push({ tone, text, acts: acts.filter(Boolean) });
  if (locked) row("warn", `登录已锁定：登录失败次数过多${a.locked_s ? `，约 ${Math.max(1, Math.ceil(a.locked_s / 60))} 分钟后自动解除` : ""}`, btn("解锁…", () => enable(a, true), { size: "sm", disabled: !canSupport() }));
  else row("ok", `身份正常：${p.phone_masked ? "已绑手机号" : "未绑手机号"}${a.has_password === false ? "" : "，已设密码"}`);
  if (a.has_password === false) row("warn", "还没设密码：只能用手机号验证码登录，或用设置密码码设置");
  if (ws.length && ws.every((w) => w.status === "disabled")) row("bad", "全部工作空间都已停用：这个人现在登不上");
  const liveWs = ws.filter((w) => w.status !== "disabled");
  const liveNoAiOnly = liveWs.length > 0 && liveWs.every((w) => isNoAiPlan(w.dd?.tenant?.plan));
  for (const w of ws) {
    const L = `${wsLabel(w)} · `;
    const team = kindOf(w) === "team";
    const t = w.dd?.tenant ?? null;
    if (w.status === "disabled") {
      const k = wsStatus(w);
      // 评审第二轮 S4：本人退出（离所）与被移出的团队身份不给“启用”——控制面的启用会把这个身份直接恢复成有效成员（绕过团队管理员与重新邀请）；
      // 重新加入走团队邀请（与 D-330 收紧一致）。平台停用 / 团队停用的才可启用
      row(k === "platform" ? "warn" : "info", `${L}${k === "platform" ? "平台停用" : k === "team" ? "已移出团队" : k === "left" ? "已退出团队（离所）" : "已停用"}${w.acc.disabled_reason ? `（${w.acc.disabled_reason}）` : ""}${k === "left" ? "；要再加入请团队重新邀请" : k === "team" ? "；团队管理员可在 30 天内启用恢复，或重新邀请" : ""}`, k !== "team" && k !== "left" ? btn("启用…", () => enableWs(w, p, reload), { size: "sm", disabled: !canSupport() }) : null);
      continue;
    }
    const on = (w.devices ?? []).filter((x) => deviceState(x) === "signed_in");
    const lim = Number(w.acc.device_limit) || 0;
    // 验收 Q-6（D-298 / D-303）：满额不是故障——新电脑登录时会出选择页，本人可选一台退出；这里是中性提示，运营也可代为让一台退出
    if (lim && on.length >= lim)
      row(
        "info",
        `${L}已达同时登录上限（${on.length} / ${lim} 台）—— 在新电脑登录时可选一台退出`,
        btn("让一台退出登录…", () => pickOne(on, "让哪台电脑退出登录？", "可逆：那台电脑上的资料保留，之后可以再登录").then((x) => x && signoutDevice({ ...x, aid: x.aid ?? w.aid, tid: x.tid ?? w.tid }, reload)), { size: "sm", disabled: !canSupport() }),
        btn("改电脑数上限", () => limitsOf(w, p, reload), { size: "sm", disabled: !can("account.manage") }),
        btn("移除一台…", () => pickOne(on, "移除哪台电脑？", "不可逆：那台电脑不能再用这个账号").then((x) => x && revokeDevice({ ...x, tid: x.tid ?? w.tid }, reload)), { size: "sm", kind: "danger", disabled: !can("device.revoke") }),
      );
    else row("ok", `${L}电脑 ${on.length} 台在线（同时登录上限 ${lim} 台），还能再登录 ${Math.max(0, lim - on.length)} 台`);
    // 评审（K9 第 1 条）：待开通是正常的前置状态，不是阻止原因——中性提示 + 怎么做
    // 第 74 批：团队还没完成开通时，普通成员的电脑登录不了（第 72 批实测），这一条对他是阻止原因；负责人本人与个人空间只是提示
    if (t?.status === "pending") (team && w.role !== "admin" ? row("warn", `${L}负责人还没在电脑上完成开通：他在这个团队的电脑暂时登录不了，请负责人先在电脑上登录一次`) : row("info", `${L}还没在客户端登录过 —— 在电脑上用这个账号登录一次即可开通`));
    if (team && !w.seat && t) {
      const free = Math.max(0, Number(t.seats) - Number(t.seats_used));
      if (free > 0) row("info", `${L}未占席：第一次在电脑上用 AI 时自动占用（还有 ${free} 个空席）`, btn("分配席位…", () => assignSeat(w, p, reload), { size: "sm", disabled: !can("device.revoke"), title: needs("device.revoke") }));
      else row("warn", `${L}席位已满：用不了 AI，请改套餐或席位`, btn("去组织详情", () => go(`tenants/${encodeURIComponent(w.tid)}?tab=subscription`), { size: "sm" }));
    }
    // 评审第二轮 S4：内置“无 AI 额度”套餐（离所工作室没领到试用）——写明用不了 AI；名下全是这种空间时算阻止使用 AI 的原因
    const noAi = isNoAiPlan(t?.plan);
    if (noAi) row(liveNoAiOnly ? "warn" : "info", `${L}没有 AI 额度（${w.dd?.tenant?.created_via === "team_exit" || /工作室$/.test(String(w.name ?? "")) ? "离开团队后开的个人工作室" : "无 AI 额度套餐"}）—— 要用 AI 须改为付费套餐`, btn("去改套餐", () => go(`tenants/${encodeURIComponent(w.tid)}?tab=subscription`), { size: "sm" }));
    if (t && !noAi) {
      if (t.status === "pending") {
        /* 已在上面给了中性提示 */
      } else if (t.status !== "active") row("bad", `${L}${({ pending: "待开通", expired: "已到期", terminated: "已终止" })[t.status] ?? t.status}：${t.status === "pending" ? "还没有在电脑上完成开通（第一次在客户端登录即完成）" : "不签发用 AI 的凭证"}`, btn("去看订阅", () => go(`tenants/${encodeURIComponent(w.tid)}?tab=subscription`), { size: "sm" }));
      else if (t.paused) row("bad", `${L}已暂停（${PAUSED[t.paused] ?? t.paused}），这里的 AI 全部暂停`, btn("去加量", () => go(`tenants/${encodeURIComponent(w.tid)}?tab=subscription`), { size: "sm" }));
      else row("ok", `${L}订阅正常，到 ${fmt.date(t.subscription_until)}，没有暂停`);
    }
    const u = w.dd?.usage;
    if (u?.enforced && Number(u.used_ratio) >= 1) row("bad", `${L}${PAUSED.seat}：这个工作空间的 AI 已暂停`, btn("改个人上限", () => go(`tenants/${encodeURIComponent(w.tid)}?tab=members`), { size: "sm" }));
    const joins = w.dd?.join_requests_pending ?? [];
    const admins = w.dd?.firm_admins ?? [];
    if (joins.length) row("warn", `${L}有 ${joins.length} 台新电脑待团队管理员批准${admins.length ? `：请联系 ${admins.map((x) => [x.name, x.phone ?? x.email].filter(Boolean).join(" ")).join("、")}` : ""}`);
  }
  const ICON = { bad: ["✕", "danger"], warn: ["!", "warn"], ok: ["✓", "ok"], info: ["i", "info"] };
  const order = ["bad", "warn", "info", "ok"];
  const item = (r) => h("li", { class: `diag-row tone-${ICON[r.tone][1]}` }, h("span", { class: "diag-icon", "aria-hidden": "true" }, ICON[r.tone][0]), h("span", { class: "diag-text" }, r.text), r.acts.length ? h("span", { class: "btn-row" }, r.acts) : null);
  const sorted = rows.sort((x, y) => order.indexOf(x.tone) - order.indexOf(y.tone));
  const list = h("ul", { class: "diag" }, sorted.map(item));
  const problems = rows.filter((r) => r.tone === "bad" || r.tone === "warn").length;
  const tips = rows.filter((r) => r.tone === "info").length;
  // 第 74 批（A9 §4.4）：问题与提示先列；正常的检查收成一行“其余 n 项检查正常”，展开可看（原先 ✓ 行与问题混排）
  const okRows = sorted.filter((r) => r.tone === "ok");
  const issues = h("ul", { class: "diag" }, sorted.filter((r) => r.tone !== "ok").map(item));
  const okFold = okRows.length ? h("details", { class: "diag-ok" }, h("summary", {}, icon("chevron"), `其余 ${okRows.length} 项检查正常`), h("ul", { class: "diag" }, okRows.map(item))) : null;
  // 有问题 → 琥珀色面板；只有提示（如已达同时登录上限，验收 Q-6）→ 普通面板；都正常 → 收成一行
  if (problems) return panel("登录诊断", h("div", {}, issues, okFold), { tone: "warn", sub: `发现 ${problems} 个可能阻止登录或使用 AI 的原因${tips ? `，另有 ${tips} 条提示` : ""}` });
  if (tips) return panel("登录诊断", h("div", {}, issues, okFold), { sub: `没有阻止登录的原因；${tips} 条提示` });
  return h("div", { class: "panel flush diag-fold" }, fold("登录诊断", `没有发现阻止登录或使用 AI 的原因（${rows.length} 项检查）`, list));
}
/** 在几台电脑里点选一台（按名字认，编号放后面） */
async function pickOne(list, title, lead) {
  if (list.length === 1) return list[0];
  const v = await confirmAction({
    title,
    lead: h("p", { class: "muted" }, lead),
    fields: [{ name: "id", label: "电脑", type: "radio", options: list.map((x) => [x.device_id, x.name || "未命名的电脑", `${x.device_id} · 客户端 ${x.client_version ?? "—"} · 最近报到 ${x.last_seen_on ? fmt.ago(x.last_seen_on) : "从未"}`]), value: list[0].device_id }],
    confirmLabel: "下一步",
  });
  return v ? list.find((x) => x.device_id === v.id) ?? null : null;
}
