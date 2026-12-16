/**
 * 统一云端控制台 · 界面小件（第 44 批起；第 46 批加环形水位、额度卡、无权限空状态）。
 *
 * - h() / svg() 生成 DOM，**不拼 HTML 字符串**（不用 innerHTML 一类接口）：服务端回来的任何字段都只作为文本节点或属性值进入页面；
 * - CSP 为 style-src 'self'：不写 style 属性。动态宽度、位置一律经 cssVars() 写 el.style.cssText 的自定义属性（--w、--l），
 *   由 console.css 取用；值只收数字 + 单位，防止拼进别的样式；
 * - 确认框、抽屉、toast 都是自绘的 <dialog> / 区块，不用浏览器自带的确认、提示、输入框；
 * - 图表手写 SVG（不引外部库），颜色走 console.css 的类名（令牌），深浅主题随 tokens.css 的 data-theme 切换。
 */

const SVGNS = "http://www.w3.org/2000/svg";
const TZ = "Asia/Shanghai";

// ─── DOM ────────────────────────────────────────────────────────────
function setAttrs(el, attrs, isSvg) {
  let value;
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "style") throw new Error("不许 style 属性：动态样式用 cssVars()");
    if (/^on/i.test(k) && typeof v !== "function") throw new Error(`事件属性 ${k} 只收函数`);
    if (k === "class") el.setAttribute("class", Array.isArray(v) ? v.filter(Boolean).join(" ") : String(v));
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (!isSvg && k === "value") value = v;
    else if (!isSvg && (k === "checked" || k === "selected" || k === "indeterminate")) el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  return value;
}
function append(el, kids) {
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false || c === true) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
/** h("div", {class, onclick, …}, …子节点)：字符串一律当文本。 */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  const value = setAttrs(el, attrs, false);
  append(el, kids);
  if (value !== undefined) el.value = String(value);
  return el;
}
export function svg(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  setAttrs(el, attrs, true);
  append(el, kids);
  return el;
}
/** 只写自定义属性（--w: 42%），经 el.style.cssText；值必须是数字（可带 % / px）。 */
export function cssVars(el, vars) {
  const parts = [];
  for (const [k, v] of Object.entries(vars)) {
    const s = typeof v === "number" ? (Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : "0") : String(v);
    if (!/^--[a-z][a-z0-9-]*$/.test(k) || !/^-?[0-9.]+(%|px)?$/.test(s)) throw new Error(`cssVars 只收数字：${k}`);
    parts.push(`${k}:${s}`);
  }
  el.style.cssText = parts.join(";");
  return el;
}
export const $ = (s, el = document) => el.querySelector(s);
export const clear = (el, ...kids) => (el.replaceChildren(), append(el, kids), el);
/** 追加子节点：跳过 null / undefined / 布尔（原生 el.append(null) 会把“null”当文本写进页面） */
export const add = (el, ...kids) => (append(el, kids), el);

// ─── 格式 ───────────────────────────────────────────────────────────
const isNum = (n) => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n));
export const clamp01 = (x) => Math.max(0, Math.min(1, Number(x) || 0));
const dtf = (o) => new Intl.DateTimeFormat("zh-CN", { timeZone: TZ, hour12: false, ...o });
const F_DATE = dtf({ year: "numeric", month: "2-digit", day: "2-digit" });
const F_TIME = dtf({ month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const F_FULL = dtf({ year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const F_CLOCK = dtf({ hour: "2-digit", minute: "2-digit", second: "2-digit" });
const parts = (f, t) => Object.fromEntries(f.formatToParts(t).map((p) => [p.type, p.value]));
const validTime = (iso) => {
  if (!iso) return null;
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

export const fmt = {
  /** 整数 / 带千分位；缺 = “—” */
  int: (n) => (isNum(n) ? Math.round(Number(n)).toLocaleString("zh-CN") : "—"),
  num: (n, d = 2) => (isNum(n) ? Number(n).toLocaleString("zh-CN", { maximumFractionDigits: d }) : "—"),
  /** token 数：万 / 亿缩写（精确值放在 title 里） */
  tokens(n) {
    if (!isNum(n)) return "—";
    const v = Number(n);
    const a = Math.abs(v);
    if (a >= 1e8) return `${(v / 1e8).toFixed(a >= 1e10 ? 0 : 2).replace(/\.?0+$/, "")} 亿`;
    if (a >= 1e4) return `${(v / 1e4).toFixed(a >= 1e6 ? 0 : 1).replace(/\.0$/, "")} 万`;
    return Math.round(v).toLocaleString("zh-CN");
  },
  /** 金额（元）：null = 未定价（契约：不显示 0）；undefined = 没给 */
  cny(v, d = 2) {
    if (v === null) return "未定价";
    if (!isNum(v)) return "—";
    return `¥${Number(v).toLocaleString("zh-CN", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  },
  /** 指标条主指标用的金额：10 万以上写“万 / 亿”（两位小数），精确值放 title；null = 未定价 */
  cnyCompact(v) {
    if (v === null) return "未定价";
    if (!isNum(v)) return "—";
    const n = Number(v);
    const a = Math.abs(n);
    if (a >= 1e8) return `¥${(n / 1e8).toFixed(2)} 亿`;
    if (a >= 1e5) return `¥${(n / 1e4).toFixed(2)} 万`;
    return fmt.cny(n);
  },
  /** 单价（元 / 百万 token） */
  // 第 62 批：至少两位小数（与金额同一精度，列里小数点对齐），必要时到四位
  price: (v) => (v === null ? "未定价" : isNum(v) ? `¥${Number(v).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}` : "—"),
  /**
   * 用量占比（控制台第二轮 P2-10）：服务端比例取到万分之一，用量很小时会成 0 → 写“0%”，而别处按金额现算写“<0.1%”。
   * 有用量（used > 0）比例却是 0 时一律写“<0.1%”，同一个人各处一致。
   */
  share(r, used) {
    return Number(used) > 0 && isNum(r) && !(Number(r) > 0) ? "<0.1%" : fmt.pct(r);
  },
  /** 额度条里的短金额（控制台第二轮 P2-10）：10 元以下保留到分（原来一律取整，¥0.2 写成“¥0”而比例写“0.2%”），10 元以上取整 */
  cnyShort(v) {
    if (!isNum(v)) return fmt.cny(v);
    const n = Number(v);
    return `¥${n.toLocaleString("zh-CN", { maximumFractionDigits: Math.abs(n) >= 10 ? 0 : 2 })}`;
  },
  /** 比例 → 百分比：<0.1% 不写 0；10% 以下一位小数 */
  pct(r) {
    if (!isNum(r)) return "—";
    const p = Number(r) * 100;
    if (p > 0 && p < 0.1) return "<0.1%";
    return `${p < 10 ? (Math.round(p * 10) / 10).toFixed(1).replace(/\.0$/, "") : Math.round(p)}%`;
  },
  /**
   * 剩余比例 → 百分比（第 47 批，与客户端 fmtLeft 同一规则）：往下取，已经用了一点就不写“剩余 100%”（原来 99.7% 四舍五入成 100%，与“已用 0.3%”自相矛盾）
   */
  left(r) {
    if (!isNum(r)) return "—";
    // 先按千分之一个百分点规整（0.58 × 100 = 57.999…，直接往下取会成 57%）
    const p = Math.round(Number(r) * 1e5) / 1e3;
    if (p >= 100) return "100%";
    if (p > 0 && p < 0.1) return "<0.1%";
    return `${p < 10 ? (Math.floor(p * 10) / 10).toFixed(1).replace(/\.0$/, "") : Math.floor(p)}%`;
  },
  /** 额度单位下的量：tokens = 整数 token；cny = 元 */
  amount(v, unit) {
    if (!isNum(v)) return "—";
    return unit === "cny" ? fmt.cny(v) : `${fmt.tokens(v)} token`;
  },
  unit: (u) => (u === "cny" ? "金额（元）" : u === "tokens" ? "token" : "—"),
  date(iso) {
    const t = validTime(iso);
    if (t === null) return "—";
    const p = parts(F_DATE, t);
    return `${p.year}-${p.month}-${p.day}`;
  },
  time(iso) {
    const t = validTime(iso);
    if (t === null) return "—";
    const p = parts(F_TIME, t);
    return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
  },
  full(iso) {
    const t = validTime(iso);
    if (t === null) return "—";
    const p = parts(F_FULL, t);
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
  },
  clock: (t) => F_CLOCK.format(t ?? Date.now()),
  /** 相对时间（最近报到、最近登录） */
  ago(iso, now = Date.now()) {
    // 只精确到日的字段（如设备“最近报到”为北京时间日期 2026-11-19）：按日说，不按零点折算成“几小时前”
    if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso)) {
      const today = parts(F_FULL, now);
      const d0 = Date.UTC(Number(today.year), Number(today.month) - 1, Number(today.day));
      const [y, m, d] = iso.split("-").map(Number);
      const days = Math.round((d0 - Date.UTC(y, m - 1, d)) / 86400000);
      return days <= 0 ? "今天" : days === 1 ? "昨天" : days < 45 ? `${days} 天前` : iso;
    }
    const t = validTime(iso);
    if (t === null) return "—";
    const s = Math.round((now - t) / 1000);
    if (s < 0) return fmt.time(iso);
    if (s < 60) return "刚刚";
    if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
    if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
    if (s < 86400 * 45) return `${Math.floor(s / 86400)} 天前`;
    return fmt.date(iso);
  },
  /** “12 月 1 日 0:00”（北京时间；时不补零，与客户端 firm-usage.ts 的 atLabel 同一写法） */
  resets(iso) {
    const t = validTime(iso);
    if (t === null) return null;
    const p = parts(F_TIME, t);
    return `${Number(p.month)} 月 ${Number(p.day)} 日 ${Number(p.hour) % 24}:${p.minute}`;
  },
  /** 周期 {key:"2026-11", start, resets_at} → “2026 年 11 月（11 月 1 日 – 11 月 30 日）”（客户端 periodLabel + periodRange 的写法） */
  period(p) {
    if (!p) return null;
    const m = /^(\d{4})-(\d{2})$/.exec(p.key ?? "");
    const label = m ? `${m[1]} 年 ${Number(m[2])} 月` : p.kind === "week" ? "本周" : "本期";
    const s = validTime(p.start);
    const e = validTime(p.resets_at);
    if (s === null || e === null) return label;
    const a = parts(F_DATE, s);
    const b = parts(F_DATE, e - 1);
    return `${label}（${Number(a.month)} 月 ${Number(a.day)} 日 – ${Number(b.month)} 月 ${Number(b.day)} 日）`;
  },
  /** 重置时刻 → “将于 12 月 1 日 0:00 重置”（客户端 resetLabel 的写法；缺 = “每期开始时重置”） */
  resetLine: (iso) => (validTime(iso) === null ? "每期开始时重置" : `将于 ${fmt.resets(iso)} 重置`),
  ms: (n) => (isNum(n) ? (Number(n) >= 1000 ? `${(Number(n) / 1000).toFixed(1)} s` : `${Math.round(Number(n))} ms`) : "—"),
};
/** 北京时间的“今天”“本月”等（YYYY-MM-DD / YYYY-MM） */
export function bjDay(t = Date.now()) {
  const p = parts(F_DATE, t);
  return `${p.year}-${p.month}-${p.day}`;
}
export const bjMonth = (t = Date.now()) => bjDay(t).slice(0, 7);
export function monthShift(key, n) {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// ─── 小件：徽标、按钮、提示块 ───────────────────────────────────────
/** tone: ok | warn | danger | info | neutral | accent */
/**
 * 数字与紧挨的字、单位不拆行（控制台第二轮 P2-7）：表格窄时“已用 1 天”“共 3 席”“01-01 重置”不再把数字和单位拆到两行。
 * 只把“前一个字 + 空格 + 数字 + 空格 + 后一个字”包进不换行的小段，其余照常折行；文字本身（textContent）不变，不用不换行空格。
 */
/**
 * 一行里用“·”隔开的几段（额度条副行、客户表席位行）：每段不从中间断开，分隔点由样式画在后一段前面（console.css .line-seg）——
 * 不折行时是“ · ”；在可折行的格子里折到行首的那一段，前面的点被裁掉。第 76 批控制台第二轮 P2-A / P3-7。
 */
export function lineSegs(parts) {
  return h("span", { class: "line-segs" }, parts.filter((x) => x !== null && x !== undefined && x !== false && x !== "").map((x) => h("span", { class: "line-seg" }, typeof x === "string" ? glue(x) : x)));
}

export function glue(s) {
  if (s === null || s === undefined) return s;
  const str = String(s);
  const out = [];
  let last = 0;
  for (const m of str.matchAll(/\S?[ ]?\d[\d,./:%-]*(?:[ ][^\s\d·/]|[^\s\d·/])?/g)) {
    if (!/[ -]/.test(m[0])) continue;
    if (m.index > last) out.push(str.slice(last, m.index));
    out.push(h("span", { class: "nowrap" }, m[0]));
    last = m.index + m[0].length;
  }
  if (!out.length) return str;
  if (last < str.length) out.push(str.slice(last));
  return out;
}
export const badge = (text, tone = "neutral", title) => h("span", { class: `badge tone-${tone}`, title }, text);
export const dot = (tone) => h("span", { class: `dot tone-${tone}`, "aria-hidden": "true" });
export function btn(label, onclick, o = {}) {
  const b = h("button", { type: o.type ?? "button", class: ["btn", o.kind, o.size, o.class], title: o.title, disabled: o.disabled, onclick, "aria-label": o.aria }, o.icon ?? null, label);
  return b;
}
/** 点击时禁用按钮直到完成；出错弹 toast。 */
export async function busy(b, fn) {
  if (b) b.disabled = true;
  try {
    return await fn();
  } catch (e) {
    toast(errText(e), "error");
    return undefined;
  } finally {
    if (b) b.disabled = false;
  }
}
// 5xx 带上控制面的错误码便于报障；没有错误码（本页按 HTTP 状态合成的 http_500）时不再重复写一遍
export const errText = (e) => (e?.code && !["network", "not_ready", "reauth_cancelled"].includes(e.code) && !/^http_\d+$/.test(e.code) && e.status >= 500 ? `${e.message}（${e.code}）` : String(e?.message ?? e));
export const mono = (text, title) => h("span", { class: "mono", title: title ?? (typeof text === "string" ? text : undefined) }, text ?? "—");

export function loadingBlock(text = "正在读取…") {
  return h("div", { class: "state state-loading", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), text);
}
export function emptyBlock(text, hint) {
  return h("div", { class: "state state-empty" }, h("b", {}, text), hint ? h("p", {}, hint) : null);
}
/**
 * 第 72 批评审第二轮：读取失败不把原始异常（前端代码错误、浏览器报错）给客户看——只有控制面给了中文说明的（带 status 或 code）才原样显示；
 * 其余写人话 + 错误编号，原始错误连同编号写进浏览器控制台日志，便于报障时对上。
 */
const fromServer = (e) => !!e && (Number.isInteger(e.status) || (typeof e.code === "string" && e.code !== "")) && !(e instanceof TypeError || e instanceof ReferenceError || e instanceof SyntaxError || e instanceof RangeError);
export function errorRef(e) {
  if (e && typeof e === "object" && e.__ref) return e.__ref;
  const ref = `W${Date.now().toString(36).slice(-5).toUpperCase()}${Math.floor(Math.random() * 36 * 36).toString(36).toUpperCase().padStart(2, "0")}`;
  try {
    if (e && typeof e === "object") Object.defineProperty(e, "__ref", { value: ref });
  } catch {
    /* 冻结对象：不记编号也照常显示 */
  }
  console.error(`[控制台错误 ${ref}]`, e);
  return ref;
}
/** 错误块：404 + not_found = 接口未就绪；403 = 没有权限（空状态，不是报错）；其余如实显示服务端说明。 */
export function errorBlock(e, retry) {
  const notReady = e?.code === "not_ready";
  if (e?.status === 403)
    return h(
      "div",
      { class: "state state-noperm", role: "status" },
      h("span", { class: "state-icon", "aria-hidden": "true" }, icon("lock")),
      h("b", {}, "没有权限查看"),
      // 控制面的说明已经指了去找谁（“请联系系统管理员”“只有本所管理员…”）时不再重复补一句
      h("p", {}, ((m) => (/管理员/.test(m) ? `${m}。` : `${m}。需要的话请找系统管理员调整角色。`))(String(e.message || "你的角色没有这项权限").replace(/[。.]+$/, ""))),
    );
  const title = notReady ? "接口未就绪" : e?.code === "network" ? "连不上控制面" : "暂时读不出来";
  const mark = notReady ? h("span", { class: "state-icon", "aria-hidden": "true" }, icon("clock")) : null;
  const detail = notReady
    ? `控制面还没有提供 ${e.method ?? "GET"} ${e.pathOnly ?? ""}（HTTP 404）。服务端接口就绪后点“重试”；本页不显示任何替代数据。`
    : fromServer(e)
      ? errText(e)
      : `这一块暂时读不出来，请稍后重试；仍不行请联系平台（错误编号 ${errorRef(e)}）。`;
  return h(
    "div",
    { class: ["state", notReady ? "state-notready" : "state-error"], role: "alert" },
    mark,
    h("b", {}, title),
    h("p", {}, detail),
    retry ? btn("重试", retry, { size: "sm" }) : null,
  );
}
/**
 * 读数据并渲染到容器：先显示“正在读取”，成功调 render(data)，失败显示错误块（带重试）。
 * 返回 render 的结果（或 undefined）。
 */
export async function load(box, fetcher, render, text) {
  clear(box, loadingBlock(text));
  try {
    const data = await fetcher();
    if (!box.isConnected && box.dataset.detached !== "keep") return undefined;
    clear(box);
    return render(data);
  } catch (e) {
    clear(box, errorBlock(e, () => load(box, fetcher, render, text)));
    return undefined;
  }
}

// ─── toast ─────────────────────────────────────────────────────────
export function toast(msg, tone = "ok") {
  const region = $("#toasts");
  if (!region) return;
  const t = h("div", { class: `toast tone-${tone}`, role: tone === "error" ? "alert" : "status" }, msg);
  region.append(t);
  setTimeout(() => t.classList.add("leaving"), tone === "error" ? 6000 : 3200);
  setTimeout(() => t.remove(), tone === "error" ? 6400 : 3600);
}

/**
 * 本页生成的 CSV（如刚生成的邀请码）：UTF-8 BOM，逗号与引号转义，= + - @ 开头的格加单引号防公式注入；只在本机存成文件，不经第三方。
 */
export function saveCsv(rows, filename) {
  const cell = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([`﻿${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function copyBtn(text, label = "复制") {
  return btn(label, async (ev) => {
    try {
      await navigator.clipboard.writeText(String(text));
      toast("已复制");
    } catch {
      toast("浏览器不允许写剪贴板：请手动选中复制", "error");
    }
    ev.stopPropagation();
  }, { size: "sm" });
}

// ─── 进度条（百分比四件套：进度条 + 已用/剩余 + 单位 + 重置时间） ────────
/**
 * @param {{ratio?:number|null, used?:number|null, total?:number|null, unit?:string, resetsAt?:string|null, inflight?:number|null,
 *          capPct?:number|null, paused?:string|null, compact?:boolean, label?:string, denominator?:string}} o
 */
/**
 * 已用比例（控制台第三轮 P2-C）：服务端比例取到万分之一，用量很小时是 0；有用量（used > 0）就按用量 / 总额现算，
 * 不写“0%”“剩余 100%”。没有服务端比例时也按用量 / 总额算。
 */
export function usedRatio(o) {
  const exact = isNum(o.used) && isNum(o.total) && Number(o.total) > 0 ? Number(o.used) / Number(o.total) : null;
  if (!isNum(o.ratio)) return exact;
  return Number(o.ratio) === 0 && exact !== null && exact > 0 ? exact : Number(o.ratio);
}
export function meter(o) {
  const r = usedRatio(o);
  const limit = isNum(o.capPct) && o.capPct > 0 ? o.capPct / 100 : 1;
  const tone = r === null ? "none" : o.paused || r >= limit ? "full" : r >= limit * 0.8 ? "high" : "ok";
  const bar = h("div", { class: `meter-bar tone-${tone}`, role: "meter", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": r === null ? undefined : String(Math.round(r * 100)), "aria-label": o.label ?? "已用比例" });
  if (r !== null) bar.append(cssVars(h("span", { class: "meter-fill" }), { "--w": `${clamp01(r) * 100}%` }));
  if (r !== null && isNum(o.inflight) && o.inflight > 0) bar.append(cssVars(h("span", { class: "meter-flight", title: `网关在途 ${fmt.pct(o.inflight)}` }), { "--l": `${clamp01(r) * 100}%`, "--w": `${clamp01(o.inflight) * 100}%` }));
  if (isNum(o.capPct) && o.capPct > 0 && o.capPct < 100) bar.append(cssVars(h("span", { class: "meter-cap", title: `上限 ${o.capPct}%` }), { "--l": `${o.capPct}%` }));
  const unit = o.unit === "cny" ? "元" : o.unit === "tokens" ? "token" : "";
  const amounts = isNum(o.used) ? (isNum(o.total) ? `${fmt.amount(o.used, o.unit)} / ${fmt.amount(o.total, o.unit)}` : `${fmt.amount(o.used, o.unit)} · 不设上限`) : unit ? `单位 ${unit}` : null;
  const resets = o.resetText ? null : fmt.resets(o.resetsAt);
  const remain = r === null ? null : Math.max(0, 1 - r);
  const pausedText = o.paused ? { cap: "已到上限", allowance: "额度用完", burst: "任意 5 小时窗口已满", seat: "个人额度用完" }[o.paused] ?? "已暂停" : null;
  if (o.compact) {
    const short = isNum(o.used) && isNum(o.total) ? `${o.unit === "cny" ? fmt.cnyShort(o.used) : fmt.tokens(o.used)} / ${o.unit === "cny" ? fmt.cnyShort(o.total) : `${fmt.tokens(o.total)} token`}` : amounts;
    const rs = validTime(o.resetsAt) === null ? null : `${fmt.date(o.resetsAt).slice(5)} 重置`;
    return h(
      "div",
      { class: "meter compact", title: [amounts, resets ? fmt.resetLine(o.resetsAt) : null].filter(Boolean).join(" · ") },
      h("div", { class: "meter-line" }, h("b", { class: `meter-pct tone-${tone}` }, r === null ? "—" : fmt.pct(r)), bar),
      // 控制台第二轮 P2-7：窄宽折行只在“ · ”处折，每段（“¥8 / ¥84”“01-01 重置”）不从中间断开。
      // 第四轮 P3-3（第 76 批）：分隔符“·”并进后一段（“· 01-01 重置”），可折点只在它前面的空格——折行时行尾不再挂一个“·”；只有一段时不加
      // 第 76 批控制台第二轮 P2-A / P3-7：分段原用类名 seg，套上了分段按钮的样式（字间 6px 空隙、缩进、表格变宽）——改用 line-seg；
      // 分隔点改由样式画在后一段前面（lineSegs），折到行首的那一段前面不再有“·”
      h("div", { class: "meter-sub" }, lineSegs([pausedText ?? (remain === null || o.noRemain ? null : `剩 ${fmt.left(remain)}`), short, rs])),
    );
  }
  return h(
    "div",
    { class: "meter" },
    h("div", { class: "meter-head" }, h("span", {}, o.label ?? "已用"), h("b", { class: `meter-pct tone-${tone}` }, r === null ? "—" : fmt.pct(r)), pausedText ? badge(pausedText, "danger") : null, h("span", { class: "meter-remain" }, remain === null ? "" : `剩余 ${fmt.left(remain)}`)),
    bar,
    h("div", { class: "meter-sub" }, [amounts, o.denominator ?? null, o.resetText ?? fmt.resetLine(o.resetsAt)].filter(Boolean).join(" · ")),
  );
}

// ─── 表格：13 号字、数字等宽右对齐、可排序 ─────────────────────────────
/**
 * 窄屏（≤ 1180，与 .opt 隐藏列同一断点）：宽表在容器内横向滚动时，首列冻结、行尾“⋯”（与行首选择框）并进首列（控制台评审第一轮 P0-2、P1-4）。
 * 用 matchMedia 判断（没有 matchMedia 的环境——用例的 DOM 垫片——按宽屏画）；跨过断点时重画。
 */
export const NARROW_TABLE_MQ = "(max-width: 1180px)";
const narrowMq = () => (typeof matchMedia === "function" ? matchMedia(NARROW_TABLE_MQ) : null);
/**
 * @param {{columns: {key:string,label:string,num?:boolean,value?:(r:any)=>any,render?:(r:any)=>any,sortable?:boolean,title?:string,class?:string}[],
 *          rows:any[], state?:{sort?:string,asc?:boolean}, onRow?:(r:any)=>void, empty?:string, footer?:any, rowClass?:(r:any)=>string, caption?:string,
 *          stickyFirst?:boolean, foldActions?:boolean, limit?:number}} o
 *   limit：排序之后只画前 limit 行（分页显示用）
 *   stickyFirst：首列冻结（容器横向滚动时首列不动）；foldActions：窄屏时把行尾操作列（key = "_act"）与行首选择列（key = "_sel"）并进首列，并隐含 stickyFirst
 */
export function dataTable(o) {
  const st = o.state ?? {};
  const wrap = h("div", { class: "table-wrap" });
  const val = (c, r) => (c.value ? c.value(r) : r?.[c.key]);
  const mq = o.foldActions ? narrowMq() : null;
  if (mq) {
    const onChange = () => (wrap.isConnected ? draw() : mq.removeEventListener?.("change", onChange));
    mq.addEventListener?.("change", onChange);
  }
  const draw = () => {
    // 窄屏：操作列不单列，放进首列右侧；选择框放进首列左侧（首列冻结，滚动时也看得见）
    const fold = !!(mq?.matches && o.columns.some((c) => c.key === "_act" || c.key === "_sel"));
    const actCol = fold ? o.columns.find((c) => c.key === "_act") ?? null : null;
    const selCol = fold ? o.columns.find((c) => c.key === "_sel") ?? null : null;
    const columns = fold ? o.columns.filter((c) => c !== actCol && c !== selCol) : o.columns;
    const col = columns.find((c) => c.key === st.sort);
    let rows = [...(o.rows ?? [])];
    if (col) {
      const dir = st.asc ? 1 : -1;
      rows.sort((a, b) => {
        const x = val(col, a);
        const y = val(col, b);
        if (x === y) return 0;
        if (x === null || x === undefined || x === "") return 1;
        if (y === null || y === undefined || y === "") return -1;
        return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "zh-CN")) * dir;
      });
    }
    // 控制台第四轮 P2-E：分页的表先按当前列排好再截（不是只在已显示的几十行里排）
    if (Number.isFinite(o.limit) && o.limit >= 0) rows = rows.slice(0, o.limit);
    const head = h(
      "tr",
      {},
      columns.map((c) => {
        const sortable = c.sortable !== false && !!(c.value || c.key);
        const active = st.sort === c.key;
        const th = h("th", { class: [c.num && "num", c.class], scope: "col", title: c.title, "aria-sort": active ? (st.asc ? "ascending" : "descending") : undefined });
        if (!sortable) th.append(c.label);
        else
          th.append(
            h("button", {
              type: "button",
              class: ["th-sort", active && "active"],
              onclick: () => {
                if (st.sort === c.key) st.asc = !st.asc;
                else Object.assign(st, { sort: c.key, asc: !c.num });
                draw();
              },
            }, c.label, h("span", { class: "sort-mark", "aria-hidden": "true" }, active ? (st.asc ? "↑" : "↓") : "")),
          );
        // 窄屏并列：表头的“全选”放进首列表头
        if (selCol && c === columns[0] && selCol.label instanceof Node) th.prepend(h("span", { class: "fold-sel" }, selCol.label));
        return th;
      }),
    );
    const body = h("tbody");
    if (!rows.length) body.append(h("tr", { class: "empty-row" }, h("td", { colspan: String(columns.length) }, o.empty ?? "没有记录")));
    for (const r of rows) {
      const tr = h("tr", { class: [o.rowClass?.(r), o.onRow && "clickable"], tabindex: o.onRow ? "0" : undefined });
      if (o.onRow) {
        tr.addEventListener("click", (ev) => {
          if (ev.target instanceof Element && ev.target.closest("button, a, input, select, label")) return;
          o.onRow(r);
        });
        tr.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" && ev.target === tr) o.onRow(r);
        });
      }
      columns.forEach((c, i) => {
        let v = c.render ? c.render(r) : val(c, r);
        // 操作列没有可做的事时留空（不写“—”，免得像一列缺数据）
        if (v === null || v === undefined || v === "") v = c.key === "_act" || c.key === "_sel" ? "" : "—";
        if (i === 0 && fold) {
          const act = actCol?.render ? actCol.render(r) : null;
          const sel = selCol?.render ? selCol.render(r) : null;
          if (act || sel) v = h("div", { class: "fold-first" }, sel ? h("div", { class: "fold-sel" }, sel) : null, h("div", { class: "fold-main" }, v), act ? h("div", { class: "fold-act" }, act) : null);
        }
        tr.append(h("td", { class: [c.num && "num", c.class] }, v));
      });
      body.append(tr);
    }
    const foot = o.footer ? h("tfoot", {}, h("tr", {}, columns.map((c, i) => h("td", { class: [c.num && "num", c.class] }, o.footer[c.key] ?? (i === 0 ? "合计" : ""))))) : null;
    wrap.replaceChildren(h("table", { class: ["tbl", (o.stickyFirst || o.foldActions) && "sticky-first", fold && "folded"] }, o.caption ? h("caption", { class: "sr-only" }, o.caption) : null, h("thead", {}, head), body, foot));
  };
  draw();
  return wrap;
}

/** 过滤：按若干字段做包含匹配（不区分大小写） */
export function matches(q, ...fields) {
  const s = String(q ?? "").trim().toLowerCase();
  if (!s) return true;
  return fields.some((f) => f !== null && f !== undefined && String(f).toLowerCase().includes(s));
}

// ─── 工具条与表单件 ─────────────────────────────────────────────────
export function searchInput({ placeholder, value = "", onInput, delay = 180, aria, class: cls }) {
  let t = 0;
  const i = h("input", { type: "search", class: ["search", cls], placeholder, value, "aria-label": aria ?? placeholder, autocomplete: "off", spellcheck: "false" });
  i.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(() => onInput(i.value), delay);
  });
  return i;
}
/** 胶囊式分段选择 */
export function segmented(items, active, onChange, aria) {
  const box = h("div", { class: "segmented", role: "radiogroup", "aria-label": aria });
  for (const it of items) {
    box.append(
      h("button", {
        type: "button",
        role: "radio",
        "aria-checked": it.id === active ? "true" : "false",
        class: ["seg", it.id === active && "active"],
        title: it.title,
        // 第 76 批：带悬停说明的分段，读屏名仍用看得见的字（WCAG 2.5.3），说明放进 aria-description（Chrome 把 role=radio 的 title 当名称）。
        // 控制台评分第一轮 P3-6：带计数的分段一律给“字 + 计数”的读屏名，同一排几组读法一致
        ...(it.title || (it.count !== undefined && it.count !== null) ? { "aria-label": `${it.label}${it.count !== undefined && it.count !== null ? ` ${it.count}` : ""}`, ...(it.title ? { "aria-description": it.title } : {}) } : {}),
        onclick: () => onChange(it.id),
      }, it.label, it.count !== undefined && it.count !== null ? h("span", { class: "seg-count" }, String(it.count)) : null),
    );
  }
  return box;
}
export function selectEl(options, value, onChange, attrs = {}) {
  const s = h("select", { ...attrs, onchange: onChange ? () => onChange(s.value) : undefined }, options.map(([v, label]) => h("option", { value: v }, label)));
  s.value = value ?? "";
  return s;
}
/** 页内分页签（详情页、模型与路由） */
export function tabBar(items, active, onChange) {
  return h(
    "div",
    { class: "tabbar", role: "tablist" },
    items.map((it) => h("button", { type: "button", role: "tab", class: ["tab", it.id === active && "active"], "aria-selected": it.id === active ? "true" : "false", onclick: () => onChange(it.id) }, it.label, it.count ? h("span", { class: "tab-count" }, String(it.count)) : null)),
  );
}

/**
 * 字段：{name, label, type: text|number|select|textarea|checkbox|password|radio|date, value, options, required, min, max, step,
 *        placeholder, hint, pattern, disabled, autocomplete, maxlength}
 */
export function field(f) {
  const id = `f-${f.name}-${Math.random().toString(36).slice(2, 7)}`;
  let input;
  if (f.type === "select") input = selectEl(f.options ?? [], f.value, null, { id, name: f.name, required: f.required, disabled: f.disabled });
  else if (f.type === "textarea") input = h("textarea", { id, name: f.name, rows: f.rows ?? 3, required: f.required, placeholder: f.placeholder, maxlength: f.maxlength, disabled: f.disabled, value: f.value ?? "" });
  else if (f.type === "checkbox")
    return h("label", { class: ["field", "field-check", f.class] }, h("input", { type: "checkbox", name: f.name, checked: !!f.value, disabled: f.disabled }), h("span", {}, f.label, f.hint ? h("small", {}, f.hint) : null));
  else if (f.type === "radio")
    return h(
      "fieldset",
      { class: ["field", "field-radio", f.class] },
      h("legend", {}, f.label),
      (f.options ?? []).map(([v, label, note]) => h("label", { class: "radio" }, h("input", { type: "radio", name: f.name, value: v, checked: String(f.value) === String(v), disabled: f.disabled }), h("span", {}, label, note ? h("small", {}, note) : null))),
      f.hint ? h("small", { class: "hint" }, f.hint) : null,
    );
  else
    input = h("input", {
      id,
      name: f.name,
      type: f.type ?? "text",
      value: f.value ?? "",
      required: f.required,
      min: f.min,
      max: f.max,
      step: f.step,
      placeholder: f.placeholder,
      pattern: f.pattern,
      disabled: f.disabled,
      maxlength: f.maxlength,
      inputmode: f.inputmode,
      autocomplete: f.autocomplete ?? "off",
      spellcheck: "false",
    });
  return h("div", { class: ["field", f.class] }, h("label", { for: id }, f.label, f.suffix ? h("span", { class: "field-suffix" }, f.suffix) : null), input, f.hint ? h("small", { class: "hint" }, f.hint) : null);
}
/** 读表单里的字段值（number → 数字或 null；checkbox → 布尔） */
export function readForm(form, specs) {
  const out = {};
  for (const f of specs) {
    if (f.type === "radio") {
      out[f.name] = form.querySelector(`input[name="${f.name}"]:checked`)?.value ?? null;
      continue;
    }
    const el = form.elements.namedItem(f.name);
    if (!el) continue;
    if (f.type === "checkbox") out[f.name] = !!el.checked;
    else if (f.type === "number") out[f.name] = el.value.trim() === "" ? null : Number(el.value);
    else out[f.name] = el.value.trim();
  }
  return out;
}

// ─── 抽屉（右侧详情） ───────────────────────────────────────────────
let drawerClose = null;
export function openDrawer({ title, subtitle, body, actions, wide, onClose }) {
  const d = $("#drawer");
  const content = h("div", { class: "drawer-body" });
  const close = () => d.open && d.close();
  d.className = ["drawer", wide && "wide"].filter(Boolean).join(" ");
  clear(
    d,
    h(
      "header",
      { class: "drawer-head" },
      h("div", { class: "drawer-titles" }, h("h2", {}, title), subtitle ? h("div", { class: "drawer-sub" }, subtitle) : null),
      h("div", { class: "drawer-actions" }, actions ?? null, h("button", { type: "button", class: "icon-btn", "aria-label": "关闭", title: "关闭（Esc）", onclick: close }, icon("close"))),
    ),
    content,
  );
  if (body) append(content, [body]);
  drawerClose?.();
  drawerClose = onClose ?? null;
  d.onclose = () => {
    const f = drawerClose;
    drawerClose = null;
    f?.();
  };
  if (!d.open) d.showModal();
  return { el: d, body: content, close, setTitle: (t) => (d.querySelector(".drawer-titles h2").textContent = t) };
}
export const closeDrawer = () => $("#drawer")?.open && $("#drawer").close();

// ─── 确认框（危险操作写清后果；需要时再输入一次目标名） ──────────────────
/**
 * @param {{title:string, lead?:any, consequences?:string[], confirmLabel?:string, danger?:boolean, typeToConfirm?:string, typeLabel?:string,
 *          fields?:any[], note?:string, validate?:(v:any)=>string|null, run?:(v:any)=>Promise<any>, cancelLabel?:string, wide?:boolean}} o
 * @returns {Promise<any>} run 的结果（无 run 时为字段值）；取消为 null
 */
export function confirmAction(o) {
  const d = $("#modal");
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
      if (d.open) d.close();
    };
    const err = h("p", { class: "form-error", role: "alert" });
    const typeInput = o.typeToConfirm
      ? h("input", { type: "text", class: "type-confirm", autocomplete: "off", spellcheck: "false", "aria-label": `输入 ${o.typeToConfirm} 以确认` })
      : null;
    const ok = h("button", { type: "submit", class: ["btn", o.danger ? "danger-solid" : "primary"] }, o.confirmLabel ?? "确认");
    const cancel = h("button", { type: "button", class: "btn", onclick: () => finish(null) }, o.cancelLabel ?? "取消");
    const form = h(
      "form",
      { class: "modal-form", method: "dialog", novalidate: true },
      h("h2", { class: ["modal-title", o.danger && "danger"] }, o.danger ? icon("alert") : null, o.title),
      o.lead ? h("div", { class: "modal-lead" }, o.lead) : null,
      o.consequences?.length ? h("div", { class: ["consequences", o.danger && "danger"] }, h("b", {}, o.danger ? "执行后：" : "将会："), h("ul", {}, o.consequences.map((c) => h("li", {}, c)))) : null,
      o.fields?.length ? h("div", { class: "modal-fields" }, o.fields.map(field)) : null,
      typeInput ? h("label", { class: "type-confirm-label" }, h("span", {}, o.typeLabel ?? "再输入一次目标以确认：", h("code", {}, o.typeToConfirm)), typeInput) : null,
      o.note ? h("p", { class: "modal-note" }, o.note) : null,
      err,
      h("div", { class: "modal-actions" }, cancel, ok),
    );
    const sync = () => (ok.disabled = !!typeInput && typeInput.value.trim() !== o.typeToConfirm);
    typeInput?.addEventListener("input", sync);
    sync();
    // 第 74 批（控制台评审 R8）：逐字段报错——出错的字段标红、字段下写原因、焦点落到第一个；改动这个字段时撤掉它的报错
    const fieldBox = (name) => form.querySelector(`[name="${name}"]`)?.closest(".field") ?? null;
    const clearFieldErr = (box) => {
      if (!box) return;
      box.classList.remove("invalid");
      for (const x of box.querySelectorAll("[aria-invalid]")) x.removeAttribute("aria-invalid");
      box.querySelector(".field-error")?.remove();
    };
    const markFieldErr = (name, message) => {
      const box = fieldBox(name);
      if (!box) return null;
      box.classList.add("invalid");
      const input = box.querySelector("input, select, textarea");
      input?.setAttribute("aria-invalid", "true");
      box.append(h("small", { class: "field-error", role: "alert" }, message));
      return input;
    };
    form.addEventListener("input", (ev) => clearFieldErr(ev.target instanceof Element ? ev.target.closest(".field") : null));
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.textContent = "";
      for (const box of form.querySelectorAll(".field.invalid")) clearFieldErr(box);
      if (typeInput && typeInput.value.trim() !== o.typeToConfirm) return;
      const values = o.fields?.length ? readForm(form, o.fields) : {};
      // validate 可返回一句话（整体报错），或 {field, message} / 其数组（逐字段报错）
      const raw = o.validate?.(values);
      const fieldErrs = [
        ...(o.fields ?? []).filter((f) => f.required && (values[f.name] === null || values[f.name] === "")).map((f) => ({ field: f.name, message: `请填写“${f.label}”` })),
        ...(Array.isArray(raw) ? raw : raw && typeof raw === "object" ? [raw] : []).filter((x) => x && x.field),
      ].filter((x, i, all) => all.findIndex((y) => y.field === x.field) === i);
      if (fieldErrs.length) {
        const first = fieldErrs.map((x) => markFieldErr(x.field, x.message)).find(Boolean);
        first?.focus();
        err.textContent = fieldErrs.length > 1 ? `有 ${fieldErrs.length} 处要改，见标红的字段` : fieldErrs[0].message;
        return;
      }
      const bad = typeof raw === "string" ? raw : null;
      if (bad) return void (err.textContent = bad);
      if (!o.run) return finish(values);
      ok.disabled = true;
      cancel.disabled = true;
      try {
        const r = await o.run(values);
        finish(r ?? true);
      } catch (e) {
        err.textContent = errText(e);
        ok.disabled = false;
        cancel.disabled = false;
        sync();
      }
    });
    d.className = ["modal", o.wide && "wide"].filter(Boolean).join(" ");
    clear(d, form);
    // close 事件晚一个任务才到：接连弹两个框时，前一个的 close 会落到这里——框还开着就不是关的这一个
    d.onclose = () => d.open || finish(null);
    d.oncancel = (ev) => {
      if (cancel.disabled) ev.preventDefault();
    };
    d.showModal();
    (typeInput && o.fields?.length === undefined ? typeInput : form.querySelector("input:not([type=checkbox]):not([type=radio]), select, textarea") ?? cancel)?.focus();
  });
}

/** 只显示一次的码（开通码、设置密码码、重置码） */
export function showSecret(o) {
  const { title, secret, note, expiresAt } = o;
  const d = $("#modal");
  return new Promise((resolve) => {
    const close = () => d.open && d.close();
    d.className = "modal";
    clear(
      d,
      h(
        "div",
        { class: "modal-form" },
        h("h2", { class: "modal-title" }, title),
        h("div", { class: "secret-box" }, h("code", { class: "secret" }, secret), copyBtn(secret)),
        h("p", { class: "modal-note warn" }, o.warn ?? "只显示这一次：关掉后无法再查看。请当面或经安全渠道交给本人。"),
        note ? h("p", { class: "modal-note" }, note) : null,
        expiresAt ? h("p", { class: "modal-note" }, `有效期至 ${fmt.time(expiresAt)}（北京时间）`) : null,
        h("div", { class: "modal-actions" }, h("button", { type: "button", class: "btn primary", onclick: close }, "我已记下")),
      ),
    );
    d.onclose = () => d.open || resolve(true);
    d.oncancel = null;
    d.showModal();
  });
}

// ─── 图表（手写 SVG） ───────────────────────────────────────────────
/** 随容器宽度重画（不拉伸文字） */
function responsive(draw, cls = "chart") {
  const box = h("div", { class: cls });
  let w = 0;
  const ro = new ResizeObserver((ents) => {
    if (!box.isConnected) return;
    const nw = Math.floor(ents[0].contentRect.width);
    if (nw > 0 && Math.abs(nw - w) > 2) {
      w = nw;
      box.replaceChildren(draw(nw));
    }
  });
  ro.observe(box);
  return box;
}
const niceMax = (v) => {
  if (!(v > 0)) return 1;
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  const m = v / e;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * e;
};
/**
 * 趋势图：若干柱 + 若干折线共用 y 轴。柱的 stack: true 时叠放（输入 / 输出），否则并排。
 * 悬停一列出自绘提示框（日期 + 各系列数值），不靠浏览器原生 title 的延迟提示；整图另有 aria-label。
 * @param {{labels:string[], series:{name:string, values:(number|null)[], kind:"bar"|"line", cls?:string, stack?:boolean}[], format:(v:number)=>string, height?:number, tick?:(label:string)=>string, aria?:string, empty?:string}} o
 */
export function trendChart(o) {
  const height = o.height ?? 180;
  if (!o.series.some((s) => s.values.some((v) => Number.isFinite(v) && v !== 0))) return emptyBlock(o.empty ?? "这段时间没有用量", `${o.labels[0] ?? ""} 至 ${o.labels.at(-1) ?? ""} 全为 0`);
  const clsOf = (s) => s.cls ?? `s${o.series.indexOf(s) + 1}`;
  const legend = h("div", { class: "legend" }, o.series.map((s) => h("span", { class: "legend-item" }, h("span", { class: `swatch ${clsOf(s)} ${s.kind}` }), s.name)));
  const chart = responsive((W) => {
    const padL = 52;
    const padR = 8;
    const padT = 8;
    const padB = 22;
    const n = o.labels.length;
    const bars = o.series.filter((s) => s.kind === "bar");
    const stacked = bars.length > 1 && bars.every((s) => s.stack);
    const sumAt = (i) => bars.reduce((t, s) => t + (Number.isFinite(s.values[i]) ? Math.max(0, s.values[i]) : 0), 0);
    const all = [
      ...o.series.filter((s) => !(stacked && s.kind === "bar")).flatMap((s) => s.values.filter((v) => Number.isFinite(v))),
      ...(stacked ? o.labels.map((_, i) => sumAt(i)) : []),
    ];
    const max = niceMax(Math.max(0, ...all));
    const iw = Math.max(10, W - padL - padR);
    const ih = height - padT - padB;
    const x0 = (i) => padL + (iw * i) / Math.max(1, n);
    const bw = iw / Math.max(1, n);
    const y = (v) => padT + ih - (ih * Math.max(0, v)) / max;
    const root = svg("svg", { width: W, height, viewBox: `0 0 ${W} ${height}`, role: "img", "aria-label": o.aria ?? `${o.series.map((s) => s.name).join("、")}：${o.labels[0] ?? ""} 至 ${o.labels.at(-1) ?? ""}` });
    const seen = new Set();
    for (const f of [0, 0.5, 1]) {
      const gy = padT + ih - ih * f;
      root.append(svg("line", { class: f === 0 ? "grid base" : "grid", x1: padL, x2: W - padR, y1: gy, y2: gy }));
      const label = o.format(max * f);
      if (!seen.has(label)) root.append(svg("text", { class: "axis", x: padL - 8, y: gy + 4, "text-anchor": "end" }, label));
      seen.add(label);
    }
    const gap = Math.max(1, Math.min(6, bw * 0.28));
    if (stacked) {
      const w = Math.max(1, bw - gap);
      o.labels.forEach((_, i) => {
        let acc = 0;
        bars.forEach((s, si) => {
          const v = Number.isFinite(s.values[i]) ? Math.max(0, s.values[i]) : 0;
          if (v <= 0) return;
          const top = y(acc + v);
          const bottom = y(acc);
          acc += v;
          const last = bars.slice(si + 1).every((b) => !(Number(b.values[i]) > 0));
          root.append(svg("rect", { class: `bar ${clsOf(s)}`, x: x0(i) + gap / 2, y: top, width: w, height: Math.max(1, bottom - top), rx: last ? Math.min(2, w / 3) : 0 }));
        });
      });
    } else {
      bars.forEach((s, si) => {
        const w = Math.max(1, (bw - gap) / bars.length);
        s.values.forEach((v, i) => {
          if (!Number.isFinite(v) || v <= 0) return;
          const yy = y(v);
          root.append(svg("rect", { class: `bar ${clsOf(s)}`, x: x0(i) + gap / 2 + si * w, y: yy, width: Math.max(1, w - (bars.length > 1 ? 1 : 0)), height: Math.max(1, padT + ih - yy), rx: Math.min(2, w / 3) }));
        });
      });
    }
    for (const s of o.series.filter((x) => x.kind === "line")) {
      const pts = s.values.map((v, i) => (Number.isFinite(v) ? `${(x0(i) + bw / 2).toFixed(1)},${y(v).toFixed(1)}` : null)).filter(Boolean);
      if (pts.length > 1) root.append(svg("polyline", { class: `line ${clsOf(s)}`, points: pts.join(" ") }));
      if (pts.length === 1) {
        const [cx, cy] = pts[0].split(",");
        root.append(svg("circle", { class: `line-dot ${s.cls ?? ""}`, cx, cy, r: 2.5 }));
      }
    }
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));
    o.labels.forEach((l, i) => {
      if (i % every !== 0 && i !== n - 1) return;
      if (i !== n - 1 && n - 1 - i < every && i % every === 0 && i !== 0) return;
      root.append(svg("text", { class: "axis", x: x0(i) + bw / 2, y: height - 6, "text-anchor": "middle" }, o.tick ? o.tick(l) : l));
    });
    // 悬停：每列一个透明热区；提示框在图内绝对定位（--l 左偏移，CSP 下只写自定义属性）
    const tip = h("div", { class: "chart-tip", hidden: true, "aria-hidden": "true" });
    const tipW = 200;
    let on = null;
    const show = (i, hot) => {
      on?.classList.remove("on");
      on = hot;
      hot.classList.add("on");
      const rows = o.series.map((s) => h("div", {}, h("span", { class: `swatch ${clsOf(s)} ${s.kind}` }), h("span", {}, s.name), h("b", { class: "num" }, Number.isFinite(s.values[i]) ? o.format(s.values[i]) : "—")));
      if (stacked) rows.push(h("div", {}, h("span", {}), h("span", {}, "合计"), h("b", { class: "num" }, o.format(sumAt(i)))));
      clear(tip, h("b", {}, o.labels[i]), rows);
      const cx = x0(i) + bw / 2;
      const left = cx + 12 + tipW > W ? Math.max(0, cx - 12 - tipW) : cx + 12;
      cssVars(tip, { "--l": `${Math.round(left)}px` });
      tip.hidden = false;
    };
    o.labels.forEach((_, i) => {
      const hot = svg("rect", { class: "hot", x: x0(i), y: padT, width: bw, height: ih });
      hot.addEventListener("mouseenter", () => show(i, hot));
      root.append(hot);
    });
    root.addEventListener("mouseleave", () => {
      tip.hidden = true;
      on?.classList.remove("on");
      on = null;
    });
    const frag = document.createDocumentFragment();
    frag.append(root, tip);
    return frag;
  });
  return h("div", { class: "trend" }, chart, legend);
}
/** 横向占比条（按模型、按律所） */
export function hbars(rows, { format = (v) => String(v), empty = "暂无数据", max: fixedMax } = {}) {
  if (!rows.length) return emptyBlock(empty);
  // max：按给定的满格画（如占本期额度按 100% 画，评审 O5）；不给则以最大的一条为满格
  const max = Number(fixedMax) > 0 ? Number(fixedMax) : Math.max(...rows.map((r) => Number(r.value) || 0), 0) || 1;
  return h(
    "div",
    { class: "hbars" },
    rows.map((r) =>
      h(
        "div",
        { class: "hbar", title: r.title },
        h("span", { class: "hbar-label" }, r.label),
        h("span", { class: "hbar-track" }, cssVars(h("span", { class: `hbar-fill ${r.cls ?? ""}` }), { "--w": `${clamp01((Number(r.value) || 0) / max) * 100}%` })),
        h("span", { class: "hbar-value num" }, format(r.value, r)),
        r.note ? h("span", { class: "hbar-note" }, r.note) : null,
      ),
    ),
  );
}
/** 迷你折线（表格里的走势） */
export function sparkline(values, { width = 88, height = 24, cls = "" } = {}) {
  // 第 75 批：开头的 null 是“那时还没有数据”（账本启用之前），不画成 0——从第一个有数的点画起
  const known = (x) => x !== null && x !== undefined && Number.isFinite(Number(x));
  const start = values.findIndex(known);
  const v = (start < 0 ? [] : values.slice(start)).map((x) => (known(x) ? Number(x) : 0));
  const root = svg("svg", { class: `spark ${cls}`, width, height, viewBox: `0 0 ${width} ${height}`, "aria-hidden": "true" });
  if (v.length < 2) return root;
  const max = Math.max(...v, 1e-9);
  const pts = v.map((x, i) => `${((width - 2) * i) / (v.length - 1) + 1},${(height - 2 - ((height - 4) * x) / max).toFixed(1)}`);
  root.append(svg("polyline", { class: "spark-line", points: pts.join(" ") }));
  return root;
}
/** 北京时间日期串（YYYY-MM-DD）前后挪 n 天；不是日期串时原样返回 null */
export function dayShift(day, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day ?? ""));
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}
/** 两个北京时间日之间隔几天（b − a）；a 可以是时刻（按北京时间取日）；缺 = null */
export function dayDiff(a, b = bjDay()) {
  const da = typeof a === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a) ? a : validTime(a) === null ? null : bjDay(validTime(a));
  if (!da || !/^\d{4}-\d{2}-\d{2}$/.test(String(b))) return null;
  const ms = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)) - 1, Number(s.slice(8, 10)));
  return Math.round((ms(b) - ms(da)) / 86400000);
}
/**
 * 第 75 批（V49，A3 §4.4）：近 4 周每周是否用过的 4 个小圆点。weeks 是接口的 weeks4（下标 0 = 最早，3 = 含今天的近 7 日），
 * 实心 = 那 7 天里至少有一天有效使用。缺数据（旧云端）不画，不画成 4 个空心（那会被读成“4 周都没用”）。
 */
export function weekDots(weeks) {
  if (!Array.isArray(weeks) || !weeks.length) return null;
  const n = weeks.length;
  const name = (i) => (i === n - 1 ? "近 7 日" : i === n - 2 ? "再往前 7 天" : `${n - 1 - i} 周前`);
  // null = 那 7 天在账本启用之前（无数据）：画成虚线圈、悬浮写“无数据”，不当成“没用”
  const title = `近 ${n} 周（每 7 天一格，最右是含今天的近 7 日）：${weeks.map((b, i) => `${name(i)}${b === null || b === undefined ? "无数据（统计起算日之前）" : b ? "用过" : "没用"}`).join(" · ")}`;
  return h("span", { class: "wdots", title, role: "img", "aria-label": title }, weeks.map((b) => h("span", { class: ["wdot", b === null || b === undefined ? "na" : b && "on"] })));
}
/**
 * 近 12 周每周有效使用天数的点阵（A3 §4.6）：一格 = 一个滚动 7 日块（下标 n−1 = 含今天），颜色深浅 = 那 7 天用了几天。
 * today（YYYY-MM-DD，接口给的北京时间“今天”）用来在悬浮里写每格的日期；没有就写“n 周前”。
 */
export function weekGrid(days, { today } = {}) {
  if (!Array.isArray(days) || !days.length) return null;
  const n = days.length;
  const range = (i) => {
    const end = today ? dayShift(today, -(n - 1 - i) * 7) : null;
    return end ? `${dayShift(end, -6).slice(5)}～${end.slice(5)}` : i === n - 1 ? "近 7 日" : `${n - 1 - i} 周前`;
  };
  const lv = (d) => (!(d > 0) ? 0 : d === 1 ? 1 : d <= 3 ? 2 : d <= 5 ? 3 : 4);
  return h(
    "div",
    { class: "wgrid", role: "img", "aria-label": `近 ${n} 周每周有效使用天数（从早到近）：${days.map((d) => (d === null || d === undefined ? "无数据" : fmt.int(d))).join("、")}` },
    // null = 统计起算日（账本启用日）之前，无数据：另一种格子，不当成“没用”
    h("div", { class: "wgrid-cells" }, days.map((d, i) => (d === null || d === undefined ? h("span", { class: "wcell na", title: `${range(i)}：无数据（统计起算日之前）` }) : h("span", { class: `wcell lv-${lv(Number(d))}`, title: `${range(i)}：${Number(d) > 0 ? `用了 ${fmt.int(d)} 天` : "没用"}` })))),
    h("div", { class: "wgrid-axis" }, h("span", {}, `${n - 1} 周前`), h("span", {}, "近 7 日")),
  );
}
/** 历史比例柱（每期一根，旧计量另标） */
export function periodBars(history) {
  if (!history?.length) return emptyBlock("还没有历史周期");
  return h(
    "div",
    { class: "period-bars" },
    history.map((p) =>
      h(
        "div",
        { class: ["pb", p.legacy && "legacy"], title: `${p.period}：${fmt.pct(p.used_ratio)}${p.legacy ? "（旧计量，只保留比例）" : ""}` },
        h("span", { class: "pb-track" }, cssVars(h("span", { class: `pb-fill ${Number(p.used_ratio) >= 1 ? "full" : Number(p.used_ratio) >= 0.8 ? "high" : ""}` }), { "--h": `${clamp01(p.used_ratio) * 100}%` })),
        h("span", { class: "pb-val num" }, fmt.pct(p.used_ratio)),
        h("span", { class: "pb-label" }, String(p.period ?? "").slice(2)),
      ),
    ),
  );
}

// ─── 图标（线性，24 网格） ──────────────────────────────────────────
const ICONS = {
  home: ["M4 11l8-7 8 7", "M6 10v10h12V10", "M10 20v-5h4v5"],
  shield: ["M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z", "M9 12l2 2 4-4"],
  members: ["M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", "M2.5 20c1-3.5 3.6-5 6.5-5s5.5 1.5 6.5 5", "M16 4.5a3.5 3.5 0 0 1 0 6.5", "M18 15c2 .6 3.2 2.2 3.5 5"],
  staff: ["M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 21c1.2-3.6 4.3-5.5 8-5.5", "M17 14l1.2 2.4 2.6.4-1.9 1.8.5 2.6-2.4-1.3-2.4 1.3.5-2.6-1.9-1.8 2.6-.4z"],
  lock: ["M6 11h12v9H6z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"],
  menu: ["M4 7h16", "M4 12h16", "M4 17h16"],
  check: ["M5 12.5l4.5 4.5L19 7.5"],
  copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
  chevron: ["M9 6l6 6-6 6"],
  sun: ["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M12 2v2", "M12 20v2", "M4.9 4.9l1.4 1.4", "M17.7 17.7l1.4 1.4", "M2 12h2", "M20 12h2", "M4.9 19.1l1.4-1.4", "M17.7 6.3l1.4-1.4"],
  monitor: ["M3 5h18v11H3z", "M8 20h8", "M12 16v4"],
  laptop: ["M5 6h14v9H5z", "M3 18h18"],
  building: ["M5 21V4h9v17", "M14 9h5v12", "M8 8h3", "M8 12h3", "M8 16h3", "M3 21h18"],
  overview: ["M4 13h6V4H4z", "M14 20h6v-9h-6z", "M4 20h6v-3H4z", "M14 7h6V4h-6z"],
  tenants: ["M4 20V8l8-4 8 4v12", "M9 20v-6h6v6", "M3 20h18"],
  accounts: ["M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5"],
  devices: ["M4 5h16v10H4z", "M9 19h6", "M12 15v4"],
  routing: ["M5 6h4l6 12h4", "M5 18h4l2-4", "M15 6h4", "M13 10l2-4"],
  usage: ["M4 20V10", "M10 20V4", "M16 20v-7", "M22 20H2"],
  plans: ["M5 4h14v16H5z", "M9 8h6", "M9 12h6", "M9 16h3"],
  billing: ["M4 6h16v12H4z", "M4 10h16", "M8 15h3"],
  system: ["M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M19 12l2-1-1-3-2 .2-1.3-1.5.4-2-3-1-1 1.8h-2L9.1 3.7l-3 1 .4 2L5 8.2 3 8l-1 3 2 1v1l-2 1 1 3 2-.2 1.3 1.5-.4 2 3 1 1-1.8h2l1 1.8 3-1-.4-2 1.5-1.3 2 .2 1-3-2-1z"],
  search: ["M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z", "M20 20l-4-4"],
  refresh: ["M20 11a8 8 0 0 0-14.5-4.5L4 8", "M4 4v4h4", "M4 13a8 8 0 0 0 14.5 4.5L20 16", "M20 20v-4h-4"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  alert: ["M12 4l9 16H3z", "M12 10v4", "M12 17v.5"],
  theme: ["M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z"],
  logout: ["M15 4h4v16h-4", "M10 8l-4 4 4 4", "M6 12h10"],
  key: ["M8 15a4 4 0 1 1 3.5-6", "M11 11h9v3", "M17 11v3"],
  plus: ["M12 5v14", "M5 12h14"],
  download: ["M12 4v11", "M7 10l5 5 5-5", "M5 20h14"],
  back: ["M15 6l-6 6 6 6"],
  file: ["M6 3h8l4 4v14H6z", "M14 3v4h4"],
  bell: ["M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z", "M10 20.5a2 2 0 0 0 4 0"],
  info: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 11v5", "M12 7.5v.5"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  tag: ["M3 12V4h8l10 10-8 8z", "M7.5 8.5h.01"],
  register: ["M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M2 21c1.2-3.6 3.8-5.5 7-5.5 1.3 0 2.5.3 3.5.9", "M18 14v6", "M15 17h6"],
  external: ["M14 4h6v6", "M20 4l-9 9", "M18 14v6H4V6h6"],
};
export function icon(name, cls = "icon") {
  return svg("svg", { class: cls, viewBox: "0 0 24 24", width: 16, height: 16, "aria-hidden": "true" }, (ICONS[name] ?? []).map((d) => svg("path", { d })));
}

// ─── 定义列表（详情里的“键：值”） ─────────────────────────────────────
export function facts(pairs) {
  return h(
    "dl",
    { class: "facts" },
    pairs.filter(Boolean).map(([k, v, title]) => [h("dt", {}, k), h("dd", { title }, v === null || v === undefined || v === "" ? "—" : v)]),
  );
}
/**
 * 指标格（放在 .kpis 指标条里）：o.hero = 主指标（大一号）；o.onClick = 整格可点（跳到明细）；o.extra = 数字下的小件（如毛利条）。
 */
export function stat(label, value, sub, o = {}) {
  const kids = [h("div", { class: "stat-label" }, label, o.badge ?? null), h("div", { class: "stat-value num" }, value), sub ? h("div", { class: "stat-sub" }, sub) : null, o.extra ? h("div", { class: "stat-bar" }, o.extra) : null];
  const cls = ["stat", o.tone && `tone-${o.tone}`, o.hero && "hero", o.onClick && "clickable"];
  return o.onClick ? h("button", { type: "button", class: cls, title: o.title, onclick: o.onClick }, kids) : h("div", { class: cls, title: o.title }, kids);
}
/** 卡片：o.flush = 表格贴边（标题栏下一条分隔线，表头与卡片同宽）；o.tone = warn 时描边变橙 */
export function panel(title, body, o = {}) {
  return h(
    "section",
    { class: ["panel", o.flush && "flush", o.tone && `tone-${o.tone}`, o.class], "aria-label": typeof title === "string" ? title : undefined },
    title ? h("header", { class: "panel-head" }, h("h3", {}, title), o.sub ? h("span", { class: "panel-sub" }, o.sub) : null, o.actions ? h("div", { class: "panel-actions" }, o.actions) : null) : null,
    body,
  );
}
/** 说明行：解释性文字收成一行次级色（信息图标），不与数据抢视线 */
export const note = (...text) => h("p", { class: "note" }, icon("info"), h("span", {}, ...text));
/** 页头下的元信息行（周期、版本、更新人……）：点号分隔，空项跳过 */
export const metaLine = (...items) => h("div", { class: "meta-line" }, items.flat().filter((x) => x !== null && x !== undefined && x !== false && x !== "").map((x) => (x instanceof Node ? x : h("span", {}, x))));
/**
 * 信号：页首集中出现的异常与待办。items: {label, count, tone: danger|warn|info, hint?, onClick?}；count 为 0 时退成灰色（“正常”）。
 * count 为 null 表示读不到（不显示成 0）。
 */
export function signals(items) {
  const list = items.filter(Boolean);
  return h(
    "div",
    { class: "signals", role: "list" },
    list.map((it) => {
      const zero = it.count === 0;
      const tone = it.count === null || it.count === undefined ? "unknown" : zero ? "zero" : it.tone ?? "info";
      const kids = [
        h("span", { class: "signal-top" }, h("span", { class: "signal-count num" }, it.count === null || it.count === undefined ? "—" : fmt.int(it.count)), h("span", { class: `dot tone-${zero ? "ok" : it.tone ?? "info"}`, "aria-hidden": "true" })),
        h("span", { class: "signal-label" }, it.label),
        h("span", { class: "signal-hint" }, zero ? it.zeroHint ?? "正常" : it.hint ?? ""),
      ];
      const aria = `${it.label}：${it.count ?? "未知"}`;
      return it.onClick
        ? h("button", { type: "button", role: "listitem", class: ["signal", `tone-${tone}`], onclick: it.onClick, "aria-label": aria, title: it.title }, kids)
        : h("div", { role: "listitem", class: ["signal", `tone-${tone}`], "aria-label": aria, title: it.title }, kids);
    }),
  );
}
/** 危险操作区：rows = [{title, desc, action}]；集中放在详情页最后，红色描边 */
export function dangerZone(title, rows) {
  const list = rows.filter(Boolean);
  if (!list.length) return null;
  return h("section", { class: "danger-zone", "aria-label": title }, h("h3", {}, icon("alert"), title), list.map((r) => h("div", { class: "dz-row" }, h("div", { class: "dz-text" }, h("b", {}, r.title), r.desc ? h("small", {}, r.desc) : null), r.action)));
}
/** 设置行：左边是名称与说明，右边是控件 */
export const settingRow = (label, desc, ...control) => h("div", { class: "setting-row" }, h("div", { class: "setting-label" }, h("b", {}, label), desc ? h("small", {}, desc) : null), h("div", { class: "setting-control" }, ...control));
/** 毛利条：rate = 毛利 ÷ 售价（0–1；负数画红） */
export function marginBar(rate) {
  if (!isNum(rate)) return h("span", { class: "margin-bar", "aria-hidden": "true" });
  const r = Number(rate);
  return h("span", { class: ["margin-bar", r < 0 && "neg"], "aria-hidden": "true", title: `毛利率 ${fmt.pct(r)}` }, cssVars(h("span"), { "--w": `${clamp01(Math.abs(r)) * 100}%` }));
}
/** 可折叠的次要信息（角色说明、只在客户端做的事） */
export const fold = (title, sub, body, open = false) => h("details", { class: "fold", open }, h("summary", {}, icon("chevron"), title, sub ? h("small", {}, sub) : null), h("div", { class: "fold-body" }, body));

// ─── 第 46 批：环形水位、额度卡（百分比四件套） ───────────────
/** 环形进度：ratio 0–1；tone 随阈值（≥80% 注意，≥100% 或暂停 = 满） */
export function ring(o) {
  const size = o.size ?? 88;
  const sw = o.stroke ?? 8;
  const r = (size - sw) / 2;
  const c = 2 * Math.PI * r;
  const ratio = isNum(o.ratio) ? clamp01(o.ratio) : null;
  const limit = isNum(o.capPct) && o.capPct > 0 ? o.capPct / 100 : 1;
  const tone = ratio === null ? "none" : o.paused || ratio >= limit ? "full" : ratio >= limit * 0.8 ? "high" : "ok";
  const root = svg("svg", { class: `ring tone-${tone}`, width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": `${o.label ?? "已用"} ${ratio === null ? "未知" : fmt.pct(ratio)}` });
  root.append(svg("circle", { class: "ring-track", cx: size / 2, cy: size / 2, r, "stroke-width": sw }));
  if (ratio !== null && ratio > 0)
    root.append(svg("circle", { class: "ring-fill", cx: size / 2, cy: size / 2, r, "stroke-width": sw, "stroke-dasharray": `${(c * ratio).toFixed(2)} ${c.toFixed(2)}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }));
  if (isNum(o.capPct) && o.capPct > 0 && o.capPct < 100) {
    const a = (o.capPct / 100) * 2 * Math.PI - Math.PI / 2;
    const x1 = size / 2 + (r - sw / 2 - 1) * Math.cos(a);
    const y1 = size / 2 + (r - sw / 2 - 1) * Math.sin(a);
    const x2 = size / 2 + (r + sw / 2 + 1) * Math.cos(a);
    const y2 = size / 2 + (r + sw / 2 + 1) * Math.sin(a);
    root.append(svg("line", { class: "ring-cap", x1: x1.toFixed(2), y1: y1.toFixed(2), x2: x2.toFixed(2), y2: y2.toFixed(2) }, svg("title", {}, `上限 ${o.capPct}%`)));
  }
  root.append(svg("text", { class: "ring-pct", x: size / 2, y: size / 2 + 5, "text-anchor": "middle" }, ratio === null ? "—" : fmt.pct(ratio)));
  return root;
}

/**
 * 额度卡：环 + 四件套（剩余、已用/总量与单位、重置时间、说明）。数字类型不互相换算：
 * 配额百分比（ratio）、实际消耗（token）、计费金额（元）各写各的。
 * @param {{title:string, ratio?:number|null, used?:number|null, total?:number|null, unit?:string, resetsAt?:string|null, capPct?:number|null,
 *          paused?:string|null, note?:any, extra?:any, compact?:boolean}} o
 */
export function quotaCard(o) {
  const r = usedRatio(o);
  const remain = r === null ? null : Math.max(0, 1 - r);
  const unitText = o.unit === "cny" ? "元" : o.unit === "tokens" ? "token" : o.unit ? String(o.unit) : "—";
  const pausedText = o.paused ? { cap: "已到团队上限", allowance: "本期额度用完", burst: "任意 5 小时窗口已满", seat: "个人额度用完" }[o.paused] ?? "已暂停" : null;
  return h(
    "div",
    { class: ["quota", o.compact && "compact"] },
    ring({ ratio: r, capPct: o.capPct, paused: o.paused, size: o.compact ? 64 : 88, stroke: o.compact ? 6 : 8, label: o.title }),
    h(
      "div",
      { class: "quota-body" },
      h("div", { class: "quota-title" }, h("b", {}, o.title), pausedText ? badge(pausedText, "danger") : null),
      h(
        "dl",
        { class: "quota-facts" },
        h("dt", {}, "剩余"),
        h("dd", { class: "num" }, remain === null ? "—" : fmt.left(remain)),
        h("dt", {}, "已用"),
        h("dd", { class: "num" }, isNum(o.used) ? (isNum(o.total) ? `${fmt.amount(o.used, o.unit)} / ${fmt.amount(o.total, o.unit)}` : `${fmt.amount(o.used, o.unit)}（不设上限）`) : r === null ? "—" : fmt.pct(r)),
        h("dt", {}, "本期"),
        h("dd", {}, fmt.resetLine(o.resetsAt)),
        // 第 72 批评审（跨页 2）：金额已带“¥”，不再单列“单位”；设了上限才写上限
        o.capPct && o.capPct < 100 ? h("dt", {}, "上限") : null,
        o.capPct && o.capPct < 100 ? h("dd", {}, `${o.capPct}%（用到即暂停）`) : null,
      ),
      o.note ? h("p", { class: "quota-note" }, o.note) : null,
      o.extra ?? null,
    ),
  );
}

/** 小节标题（页面内分组） */
export const sectionTitle = (t, sub) => h("div", { class: "section-title" }, h("h2", {}, t), sub ? h("p", {}, sub) : null);
/** “在管理员电脑上完成”的事项清单 */
export function clientOnlyList(items) {
  return h("ul", { class: "client-only" }, items.map(([t, d]) => h("li", {}, h("span", { class: "co-icon", "aria-hidden": "true" }, icon("laptop")), h("div", {}, h("b", {}, t), d ? h("small", {}, d) : null))));
}

/**
 * 行尾“…”菜单（第 71 批；第三轮改为浮层）：菜单渲染到 body（触发按钮在对话框里时渲染到那个对话框，免得被顶层遮住），
 * 按触发按钮的位置定位，不再被表格卡片的 overflow 裁掉；靠近视口底部时向上展开；滚动、缩放、换页时收起。
 * items: [{label, onClick, danger?, disabled?, title?}]，空项跳过；没有可做的事返回 null。o.label = 带字的按钮（如“更多”）。
 */
let openMenu = null;
const closeMenu = () => {
  if (!openMenu) return;
  const m = openMenu;
  openMenu = null;
  m.pop.remove();
  m.btn.setAttribute("aria-expanded", "false");
  m.btn.classList.remove("open");
};
let menuWatch = false;
export function rowMenu(items, o = {}) {
  const list = items.filter(Boolean);
  if (!list.length) return null;
  const trigger = h("button", { type: "button", class: ["row-menu-btn", o.label && "labeled"], "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": o.aria ?? "更多操作", title: o.aria ?? "更多操作" }, o.label ?? "⋯");
  const wrap = h("span", { class: ["row-menu", o.align === "start" && "start"] }, trigger);
  const open = () => {
    const pop = h(
      "div",
      { class: "menu-pop floating", role: "menu" },
      list.map((it) =>
        h("button", {
          type: "button",
          role: "menuitem",
          class: ["menu-item", it.danger && "danger"],
          disabled: it.disabled,
          title: it.title,
          onclick: (ev) => {
            ev.stopPropagation();
            closeMenu();
            it.onClick?.();
          },
        }, it.label),
      ),
    );
    pop.addEventListener("click", (ev) => ev.stopPropagation());
    (trigger.closest("dialog[open]") ?? document.body).append(pop);
    const r = trigger.getBoundingClientRect();
    const pw = pop.offsetWidth;
    const ph = pop.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let left = o.align === "start" ? r.left : r.right - pw;
    left = Math.max(8, Math.min(left, vw - pw - 8));
    let top = r.bottom + 4;
    if (top + ph > vh - 8) top = Math.max(8, r.top - ph - 4); // 靠近底部：向上展开
    cssVars(pop, { "--console-x": `${Math.round(left)}px`, "--console-y": `${Math.round(top)}px` });
    pop.classList.add(top < r.top ? "up" : "down");
    openMenu = { pop, btn: trigger };
    trigger.setAttribute("aria-expanded", "true");
    trigger.classList.add("open");
    pop.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
  };
  trigger.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const mine = openMenu?.btn === trigger;
    closeMenu();
    if (!mine) open();
  });
  wrap.addEventListener("click", (ev) => ev.stopPropagation());
  if (!menuWatch) {
    menuWatch = true;
    document.addEventListener("click", closeMenu);
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && openMenu) (openMenu.btn.focus(), closeMenu());
    });
    window.addEventListener("scroll", closeMenu, true);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("hashchange", closeMenu);
  }
  return wrap;
}

/** 状态格：圆点 + 文字（常态不用底色徽标，例外才用 badge） */
export const stateCell = (text, tone = "neutral", title) => h("span", { class: "state-cell", title }, dot(tone), text);

// ─── V55 G0①：二维码、动态码输入 ───────────────────────────────────────
/** 二维码（DOM 构造 SVG，不拼 HTML）；固定浅底深码（纸面令牌，深色模式也不反色） */
export function qrElement(qr, { border = 4, label = "二维码" } = {}, pathOf) {
  const n = qr.size + border * 2;
  return svg("svg", { class: "qr", viewBox: `0 0 ${n} ${n}`, "shape-rendering": "crispEdges", role: "img", "aria-label": label }, svg("rect", { class: "qr-bg", width: n, height: n }), svg("path", { class: "qr-dots", d: pathOf(qr, border) }));
}
/** 6 位动态码输入（或恢复码）：数字键盘、一次性码自动填充、满 6 位回调 */
export function otpInput({ name = "code", recovery = false, onFull } = {}) {
  const i = h("input", {
    name,
    class: ["otp", recovery && "otp-recovery"],
    type: "text",
    inputmode: recovery ? "text" : "numeric",
    autocomplete: recovery ? "off" : "one-time-code",
    maxlength: recovery ? 24 : 6,
    placeholder: recovery ? "XXXX-XXXX-XXXX" : "000000",
    spellcheck: "false",
    autocapitalize: "off",
    "aria-label": recovery ? "恢复码" : "6 位动态码",
  });
  i.addEventListener("input", () => {
    if (!recovery) i.value = i.value.replace(/\D+/g, "").slice(0, 6);
    if (!recovery && i.value.length === 6) onFull?.(i.value);
  });
  return i;
}
/** 归一：6 位码只留数字；恢复码去空白与连字符、转大写 */
export const normCode = (v, recovery) => (recovery ? String(v).replace(/[\s-]+/g, "").toUpperCase() : String(v).replace(/\D+/g, ""));
