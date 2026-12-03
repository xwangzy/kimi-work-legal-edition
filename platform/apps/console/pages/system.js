/**
 * 系统：部署信息、身份与安全策略（注册方式、客户端最低版本）、平台访问记录、客户端版本分布、邮件通道状态。
 * 接口：GET /v1/ops/system（system.read）、GET /v1/ops/settings（mail、clients.min_version）。
 * 第 46 批：运营名册不再用于控制台登录（统一账号，契约 §2.4），本页不再列名册；人员在“人员与权限”管理。
 * 第 75 批（V49，A3）：“部署”里加“使用统计 → 重建索引”（POST /v1/ops/activity/rebuild，settings.manage，复核）——从用量账本重算每人每日的有效使用。
 */
import * as api from "../api.js";
import { can, go, isMe, pageHead } from "../domain.js";
import { badge, btn, clear, confirmAction, dataTable, facts, fmt, h, hbars, load, matches, mono, note, panel, searchInput, segmented, toast } from "../ui.js";

/** 控制台第三轮 P1-A′ / P2-B：访问记录按结果筛（全部 / 被拒 / 改动），一页 50 条、往下“再显示 50 条” */
const LOG_PAGE = 50;
const st = { q: "", kind: "all", shown: LOG_PAGE, log: { sort: "at", asc: false } };
const LOG_KINDS = { all: () => true, rejected: (x) => typeof x.result === "string" && x.result.startsWith("rejected:"), write: (x) => x.write === true };

export function render(page) {
  const box = h("div", { class: "stack" });
  page.append(pageHead("系统", "部署信息、身份与安全策略、平台访问记录（只读）"), box);
  load(
    box,
    async () => {
      const [s, set, mig] = await Promise.allSettled([api.get("/v1/ops/system"), api.get("/v1/ops/settings"), can("billing.read") ? api.pricing.migrations() : Promise.reject(null)]);
      if (s.status === "rejected") throw s.reason;
      return { s: { ...s.value, b62: mig.status === "fulfilled" ? mig.value.b62_billing ?? null : undefined }, set: set.status === "fulfilled" ? set.value : undefined, mail: set.status === "fulfilled" ? set.value.mail ?? null : undefined };
    },
    ({ s, set, mail }) => draw(box, s, mail, set),
    "正在读取系统信息…",
  );
}

function draw(box, s, mail, set) {
  const cfg = api.config();
  const versions = Object.entries(s.client_versions ?? {}).sort((a, b) => b[1] - a[1]);
  const logBox = h("div");
  const all = s.access_log ?? [];
  const keep = s.access_log_keep ?? { routine: 500, notable: 1000 };
  const drawLog = () => {
    // 第三轮复核：按页面上看到的字（“被拒 · 没有权限”“成功”“复核放行”）也能筛，不只认结果代码
    const rows = all.filter((x) => LOG_KINDS[st.kind](x) && matches(st.q, x.action, x.operator, x.email, x.tid, x.tenant_name, x.target, x.target_name, x.result, resultLabel(x.result), x.sod && x.result === "ok" ? "复核放行" : null));
    const filtered = st.kind !== "all" || st.q.trim() !== "";
    const count = (k) => all.filter(LOG_KINDS[k]).length;
    const more = rows.length - st.shown;
    clear(
      logBox,
      h(
        "div",
        { class: "log-tools" },
        segmented(
          [
            { id: "all", label: "全部", count: all.length },
            { id: "rejected", label: "被拒", count: count("rejected") },
            { id: "write", label: "改动", count: count("write") },
          ],
          st.kind,
          (k) => ((st.kind = k), (st.shown = LOG_PAGE), drawLog()),
          "按结果筛选访问记录",
        ),
      ),
      dataTable({
        state: st.log,
        stickyFirst: true,
        rows,
        limit: st.shown,
        empty: all.length === 0 ? "还没有访问记录" : filtered ? `最近的记录里没有符合的（常规读取只留最近 ${fmt.int(keep.routine)} 条，被拒与改动留最近 ${fmt.int(keep.notable)} 条；更早的在服务器的访问审计文件）` : "没有访问记录",
        columns: [
          { key: "at", label: "时间", render: (x) => fmt.full(x.at) },
          // 控制台第四轮 P2-B′：“结果”放第二列——1024 宽“被拒 / 改动”视图横向滚动时也一眼看到
          { key: "result", label: "结果", render: (x) => h("span", { class: "sub-row" }, resultBadge(x.result), x.sod && x.result === "ok" ? badge("复核放行", "warn", "系统管理员同时持有“开通”与“发码”两项权限：这次要求了复核身份") : null) },
          { key: "operator", label: "人员", render: (x) => h("span", { class: "cell-2" }, h("span", {}, x.operator_email ?? x.email ?? mono(x.operator), isMe(x.operator) || isMe(x.operator_email) ? badge("我", "accent") : null), x.operator_email || x.email ? mono(x.operator) : null) },
          // 控制台第三轮 P2-B：1024 宽表格不横向溢出太多——“对象”（多数是“—”）≤ 1180 宽收起，对象编号放在动作的悬停里
          { key: "action", label: "动作", render: (x) => h("span", { title: x.target ? `对象：${x.target_name ? `${x.target_name}（${x.target}）` : x.target}` : undefined }, mono(x.action)) },
          // 第 76 批（C-1）：律所、对象写客户名 / 人名（控制面按类型只读反查，按查看人权限给），编号放悬停；没给名字的照旧写编号
          { key: "tid", label: "律所", class: "trunc", value: (x) => x.tenant_name ?? x.tid ?? "", render: (x) => named(x.tenant_name, x.tid) },
          { key: "target", label: "对象", class: "opt", value: (x) => x.target_name ?? x.target ?? "", render: (x) => named(x.target_name, x.target) },
        ],
      }),
      more > 0 ? h("div", { class: "log-more" }, btn(`再显示 ${fmt.int(Math.min(LOG_PAGE, more))} 条`, () => ((st.shown += LOG_PAGE), drawLog()), { size: "sm" }), h("span", { class: "muted small" }, `已显示 ${fmt.int(st.shown)} / ${fmt.int(rows.length)} 条`)) : null,
    );
  };
  // 控制台第三轮 P2-A：访问记录列出平台人员的邮箱与操作轨迹，要“人员与权限”才能看（接口对只读员回 null）
  if (s.access_log === null) clear(logBox, note("平台访问记录列出平台人员的邮箱与操作轨迹，要有“人员与权限”权限才能看；请联系系统管理员。"));
  else drawLog();
  clear(
    box,
    h(
      "div",
      { class: "grid-3" },
      panel(
        "部署",
        facts([
          ["部署标识", mono(s.deployment ?? "—")],
          ["控制面版本", mono(s.server_version ?? "—")],
          ["启动于", fmt.full(s.started_at)],
          ["控制面地址", mono(cfg.control_plane_base)],
          ["控制台配置", `${cfg.label || "—"} · ${cfg.deployment}`],
          ["账本", s.usage_book ? `已载入 ${fmt.int(s.usage_book.rows_loaded)} 行${s.usage_book.load_errors ? `，${fmt.int(s.usage_book.load_errors)} 行读不出` : ""}` : "—"],
          // 第 62 批计费迁移状态（详情与还原在“计费”页底部）
          s.b62 === undefined ? null : ["计费口径", h("span", { class: "sub-row" }, { native: "新部署（金额额度、按型号价目）", applied: `已迁移 ${fmt.date(s.b62?.at)}`, reverted: "迁移已还原" }[s.b62?.status] ?? "没有记录", h("button", { type: "button", class: "link small", onclick: () => go("ops/billing") }, "详情"))],
          can("settings.manage") ? ["使用统计", h("span", { class: "sub-row" }, h("span", { class: "muted small" }, "由用量账本算出（客户活跃与留存）"), btn("重建索引…", rebuildActivity, { size: "sm" }))] : null,
          ["网关路由公钥", can("route.read") ? h("button", { type: "button", class: "link", onclick: () => go("ops/routing") }, "在“模型与路由”核对指纹") : "由控制面下发（需查看路由权限）"],
        ]),
      ),
      panel(
        "身份与安全",
        set === undefined
          ? h("p", { class: "muted small" }, "设置接口未就绪或无权查看，读不到策略。")
          : facts([
              ["注册方式", { open: badge("开放自助注册", "warn"), code: badge("凭码注册", "ok"), closed: badge("关闭", "neutral") }[set.registration] ?? "—"],
              ["客户端最低版本", mono(set.clients?.min_version ?? set.min_client_version ?? "不限")],
            ]),
        { sub: "改动在“注册管理 → 注册策略”", actions: h("div", { class: "btn-row" }, btn("注册策略", () => go("ops/registration/policy"), { size: "sm" }), can("staff.manage") ? btn("人员与权限", () => go("ops/staff"), { size: "sm" }) : null) },
      ),
      panel(
        "邮件通道",
        mail === undefined
          ? h("p", { class: "muted small" }, "注册设置接口未就绪，读不到邮件通道状态。")
          : facts([["状态", mail?.configured ? badge("已配置", "ok") : badge("未配置", "warn")], ["发件地址", mail?.from ?? "—"]]),
        { sub: "未配置时忘记密码不真发码" },
      ),
    ),
    h(
      "div",
      { class: "grid-2" },
      panel("客户端版本分布", hbars(versions.map(([v, n]) => ({ label: v, value: n })), { format: (v) => `${fmt.int(v)} 台`, empty: "还没有设备报到" })),
      s.quota_counters ? panel("额度计数", hbars(Object.entries(s.quota_counters).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, n]) => ({ label: k, value: n })), { format: (v) => fmt.int(v), empty: "还没有计数" }), { sub: "进程启动以来的租约与回报次数" }) : null,
    ),
    panel("平台访问记录", logBox, {
      flush: true,
      sub: s.access_log === null ? "仅“人员与权限”可看" : `常规读取留最近 ${fmt.int(keep.routine)} 条，被拒与改动留最近 ${fmt.int(keep.notable)} 条（重启后从审计文件末尾补回）；先记审计再执行，完整记录在服务器的访问审计文件`,
      actions: s.access_log === null ? null : searchInput({ class: "search-wide", placeholder: "筛选动作、人员、律所、对象", value: st.q, onInput: (v) => ((st.q = v), (st.shown = LOG_PAGE), drawLog()) }),
    }),
  );
}

/** 有可读名写名字、编号放悬停；没有名字写编号（等宽）；都没有写“—” */
function named(name, id) {
  // 控制台评分第二轮 P3-G：律所格限宽省略，悬停给全名与编号
  if (name) return h("span", { title: id ? `${name}（${id}）` : name }, name);
  return id ? mono(id) : "—";
}
/** 访问结果：ok = 成功；rejected:<代码> = 被拒（权限不够、要复核、接口报错等），代码原样留着便于对照审计文件 */
function resultLabel(r) {
  if (r === "ok") return "成功";
  if (typeof r === "string" && r.startsWith("rejected:")) return { perm_denied: "被拒 · 没有权限", reauth_required: "被拒 · 要先复核" }[r.slice("rejected:".length)] ?? "被拒";
  return String(r ?? "—");
}
function resultBadge(r) {
  const label = resultLabel(r);
  if (r === "ok") return badge(label, "ok");
  if (typeof r === "string" && r.startsWith("rejected:")) return badge(label, "danger", r.slice("rejected:".length));
  return badge(label, "warn");
}

/** 第 75 批：重建使用统计索引（只重算“有效使用”的按人按日索引，不改账本、不改计费）；复核由 api.js 遇 reauth_required 自动弹出 */
async function rebuildActivity() {
  const r = await confirmAction({
    title: "重建使用统计索引",
    lead: h("p", {}, "从用量账本重算每人每日的有效使用（首页“使用与留存”、客户与用户的使用标签都从这里来）。"),
    consequences: ["不改用量账本、不改计费；", "数据多时要几十秒，期间使用统计可能短暂不全；", "需要复核身份，并记入操作记录。"],
    confirmLabel: "重建",
    run: () => api.post("/v1/ops/activity/rebuild"),
  });
  if (r?.ok) toast(`已重建：扫描 ${fmt.int(r.rows_scanned)} 行账本，得 ${fmt.int(r.member_days)} 个人日${r.ledger_since ? `（自 ${r.ledger_since} 起）` : ""}`);
}
