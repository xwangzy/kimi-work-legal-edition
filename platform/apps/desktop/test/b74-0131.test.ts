/**
 * 0.13.1（第 74 批产品功能评分第二轮 13b 的两条，已逐条核实）：
 * - 问题 2：律所根一行“请第二位管理员也完成确认……这台电脑出问题时，他的电脑还能续期本所规则”说错了——门限 2、只有两位管理员时，
 *   律所根电脑丢了只剩 1 位，续不了期；对方已确认也照样请他确认。改为按“不靠这台电脑凑得齐几位管理员的确认”来说。
 * - 问题 3 / D16：Windows 打开弹层时，系统画的窗口控件浮层不在网页里、遮罩盖不到，留一块亮的实底。弹层开着时浮层换成叠了遮罩的颜色。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { firmRootCoverOf, firmRootLead, firmRootNotice, renewableWithoutThis, secondAdminHint, FIRM_ROOT_LEAD, FIRM_ROOT_NOTICE } from "../src/lib/firm-root.ts";
import { applyWindowChrome, overlayOpen, WINDOW_OVERLAY_SELECTOR } from "../src/lib/window-chrome.ts";

const src = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const TOKENS = readFileSync(new URL("../../../packages/design-tokens/src/tokens.css", import.meta.url), "utf8");
function tokenValue(name: string, theme: "light" | "dark" = "light"): string {
  const at = TOKENS.indexOf('\n:root[data-theme="dark"]');
  const block = theme === "dark" ? TOKENS.slice(at) : TOKENS.slice(0, at);
  const v = new RegExp(`${name}:\\s*([^;]+);`).exec(block)![1]!.trim();
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  return (ref ? tokenValue(ref[1]!, "light") : v).toLowerCase();
}
const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** 半透明遮罩 rgba(r,g,b,a) 叠在实色上的结果（与浏览器合成同法，四舍五入到整数）。 */
function blend(base: string, overlay: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(overlay)!;
  const o = [Number(m[1]), Number(m[2]), Number(m[3])];
  const a = Number(m[4]);
  return "#" + hex(base).map((c, i) => Math.round(c * (1 - a) + o[i]! * a).toString(16).padStart(2, "0")).join("");
}

// 设备清单：经律所根确认的电脑（内核 devices.list）；A 是我（创始人），B 管理员，C 律师
const dev = (device_id: string, member_id: string, role = "admin", status = "active") => ({ device_id, member_id, role, status });
const twoAdmins = { devices: [dev("dA", "uA"), dev("dB", "uB"), dev("dC", "uC", "lawyer")], my_device_id: "dA" };

test("律所根：按其他已确认管理员人数与门限算“这台电脑丢了还能不能续期”", () => {
  // 律所版门限 2、只有 A、B 两位管理员（10a 第二轮 ten_b74firm2 的真实形态）：丢了只剩 B 一位，续不了
  const c2 = firmRootCoverOf(twoAdmins, 2)!;
  assert.deepEqual(c2, { others: 1, mineElsewhere: false, threshold: 2 });
  assert.equal(renewableWithoutThis(c2), false);
  // 同一人两台只算一位；停用的电脑、律师的电脑不算
  const dup = { devices: [...twoAdmins.devices, dev("dB2", "uB"), dev("dD", "uD", "admin", "revoked")], my_device_id: "dA" };
  assert.equal(firmRootCoverOf(dup, 2)!.others, 1);
  // 三位管理员（B、D 都已确认）：门限 2 凑得齐
  const three = { devices: [...twoAdmins.devices, dev("dD", "uD")], my_device_id: "dA" };
  assert.equal(renewableWithoutThis(firmRootCoverOf(three, 2)), true);
  // 我本人另有一台已确认的管理员电脑 + B：凑得齐两位
  const mine = { devices: [...twoAdmins.devices, dev("dA2", "uA")], my_device_id: "dA" };
  assert.deepEqual(firmRootCoverOf(mine, 2), { others: 1, mineElsewhere: true, threshold: 2 });
  assert.equal(renewableWithoutThis(firmRootCoverOf(mine, 2)), true);
  // 团队版门限 1：B 一位就够
  assert.equal(renewableWithoutThis(firmRootCoverOf(twoAdmins, 1)), true);
  // 读不到门限按 2（宁可往“续不了”说）；读不到设备清单为 null、按续不了说
  assert.equal(firmRootCoverOf(twoAdmins, undefined)!.threshold, 2);
  assert.equal(firmRootCoverOf(null, 2), null);
  assert.equal(renewableWithoutThis(null), false);
});

test("律所根第二位管理员提示：按实际情况说，不再笼统说“他的电脑还能续期”", () => {
  const c2 = firmRootCoverOf(twoAdmins, 2);
  // 对方已确认、门限 2、两位管理员：如实说续不了（13b 复现的情形，原来还在请他确认）
  const h = secondAdminHint(1, c2)!;
  assert.match(h, /^另一位管理员已在自己的电脑上确认。本所规则要 2 位管理员确认才能续期：这台电脑丢失后只剩 1 位，续不了期，也确认不了新电脑——整机恢复包是唯一的恢复办法。$/);
  assert.doesNotMatch(h, /请.*完成确认/);
  // 名单上有管理员、还没人确认
  const none = firmRootCoverOf({ devices: [dev("dA", "uA"), dev("dC", "uC", "lawyer")], my_device_id: "dA" }, 2);
  assert.match(secondAdminHint(1, none)!, /^请其他管理员也在自己的电脑上完成确认（在“设置 → 团队”申请接收团队共享事项，由你在这台电脑上确认）。本所规则要 2 位管理员确认才能续期；现在还没有其他管理员确认，这台电脑丢失后续不了期/);
  // 三位管理员、两位已确认：凑得齐
  const three = firmRootCoverOf({ devices: [...twoAdmins.devices, dev("dD", "uD")], my_device_id: "dA" }, 2);
  assert.equal(secondAdminHint(2, three), "这台电脑出问题时，已确认的其他管理员（2 位）仍能续期本所规则；但新电脑都要律所根确认，仍请保管好整机恢复包。");
  // 没有其他管理员：不提示（同 FX9）
  assert.equal(secondAdminHint(0, firmRootCoverOf({ devices: [dev("dA", "uA")], my_device_id: "dA" }, 2)), null);
  // 名单读不到（0）但设备清单里有已确认的管理员：照实说
  assert.match(secondAdminHint(0, c2)!, /^另一位管理员已在自己的电脑上确认/);
  // 任何一种说法里都不出现“他的电脑还能续期”，也不出现密钥、证书
  for (const t of [secondAdminHint(1, c2), secondAdminHint(1, none), secondAdminHint(2, three), secondAdminHint(1)]) {
    assert.doesNotMatch(t!, /他的电脑还能续期|密钥|证书|私钥/, t!);
  }
});

test("律所根置顶条与首页提示：凑得齐时不再说“无法续期规则”，否则保持原话", () => {
  const c2 = firmRootCoverOf(twoAdmins, 2);
  const three = firmRootCoverOf({ devices: [...twoAdmins.devices, dev("dD", "uD")], my_device_id: "dA" }, 2);
  assert.equal(firmRootLead(c2), FIRM_ROOT_LEAD);
  assert.equal(firmRootLead(null), FIRM_ROOT_LEAD);
  assert.equal(firmRootNotice(c2), FIRM_ROOT_NOTICE);
  assert.doesNotMatch(firmRootLead(three), /无法续期/);
  assert.match(firmRootLead(three), /无法确认新电脑/);
  assert.doesNotMatch(firmRootNotice(three), /无法续期/);
  // 接线：三处都用按情况说的版本，提示行带 cover
  const fr = src("src/components/FirmRootBackup.tsx");
  assert.match(fr, /\{firmRootNotice\(cover\)\}/);
  assert.match(fr, /\{firmRootLead\(cover\)\}请导出一份整机恢复包/);
  assert.match(fr, /hint=\{firmRootLead\(cover\)\}/);
  assert.match(fr, /secondAdminHint\(otherAdmins, cover\)/);
  assert.match(fr, /Promise\.all\(\[api\.devices\(\)\.catch\(\(\) => null\), teamMatters\.shareRelayStatus\(\)\]\)/);
  assert.doesNotMatch(fr, /FIRM_ROOT_LEAD|FIRM_ROOT_NOTICE/, "不再直接用写死的原话");
});

test("D16：Windows 窗口控件浮层在弹层开着时换成叠了遮罩的颜色（按令牌重算核对）", () => {
  const main = src("electron/main.cjs");
  const m = /const WINDOW_CHROME_DIM = \{ light: \{ color: "(#[0-9a-f]{6})", symbolColor: "(#[0-9a-f]{6})" \}, dark: \{ color: "(#[0-9a-f]{6})", symbolColor: "(#[0-9a-f]{6})" \} \};/i.exec(main);
  assert.ok(m, "叠遮罩的浮层颜色常量写法变了，请同步本用例");
  const want = [
    blend(tokenValue("--bg-sidebar"), tokenValue("--bg-overlay")),
    blend(tokenValue("--text-primary"), tokenValue("--bg-overlay")),
    blend(tokenValue("--bg-sidebar", "dark"), tokenValue("--bg-overlay", "dark")),
    blend(tokenValue("--text-primary", "dark"), tokenValue("--bg-overlay", "dark")),
  ];
  assert.deepEqual(m!.slice(1).map((x) => x.toLowerCase()), want);
  assert.match(main, /win\.setTitleBarOverlay\(\{ \.\.\.\(dim === true \? WINDOW_CHROME_DIM : WINDOW_CHROME\)\[theme\], height: TITLEBAR_HEIGHT \}\)/, "只认 true");
  // 遮罩清单与样式一致：这几类都是盖住整个窗口的 --bg-overlay
  const css = ["src/styles.css", "src/styles-composer.css", "src/styles-team.css"].map(src).join("\n");
  assert.match(css, /\.modal-mask \{ position: fixed; inset: 0; background: var\(--bg-overlay\);/);
  assert.match(css, /\.place-mask \{ position: fixed; inset: 0; z-index: 60; background: var\(--bg-overlay\); \}/);
  assert.match(css, /\.ws-switching \{ position: fixed; inset: 0; z-index: 70;[^}]*background: var\(--bg-overlay\); \}/);
  assert.match(css, /\.guide-layer \{ position: fixed; inset: 0; z-index: 90; \}/);
  assert.match(css, /\.guide-dim \{ position: absolute; inset: 0; background: var\(--bg-overlay\); \}/);
  assert.equal(WINDOW_OVERLAY_SELECTOR, ".modal-mask, .place-mask, .ws-switching, .guide-layer");
});

test("D16：界面在弹层挂上 / 卸下时通知主进程（只在 Windows；一帧合并一次；同态不重发）", () => {
  const g = globalThis as { MutationObserver?: unknown; requestAnimationFrame?: unknown };
  const prev = { mo: g.MutationObserver, raf: g.requestAnimationFrame };
  const observers: { cb: () => void; target: unknown }[] = [];
  g.MutationObserver = class {
    cb: () => void;
    constructor(cb: () => void) {
      this.cb = cb;
    }
    observe(target: unknown) {
      observers.push({ cb: this.cb, target });
    }
  };
  const frames: (() => void)[] = [];
  g.requestAnimationFrame = (f: () => void) => frames.push(f);
  try {
    let open = false;
    const body = {};
    const mk = (theme: string) =>
      ({ documentElement: { classList: { add() {} }, dataset: { theme } }, body, querySelector: (s: string) => (s === WINDOW_OVERLAY_SELECTOR && open ? {} : null) }) as unknown as Document;
    const sent: [string, boolean | undefined][] = [];
    const doc = mk("light");
    applyWindowChrome({ zrKernel: { frameless: true, platform: "win32", setWindowTheme: (t, d) => sent.push([t, d]) } }, doc);
    assert.deepEqual(sent, [["light", undefined]]);
    const bodyObs = observers.find((o) => o.target === body)!;
    assert.ok(bodyObs, "Windows 上看 body 子树");
    open = true;
    bodyObs.cb();
    bodyObs.cb();
    assert.equal(frames.length, 1, "一帧内合并");
    frames.shift()!();
    assert.deepEqual(sent.at(-1), ["light", true]);
    bodyObs.cb();
    frames.shift()!();
    assert.equal(sent.length, 2, "同态不重发");
    open = false;
    bodyObs.cb();
    frames.shift()!();
    assert.deepEqual(sent.at(-1), ["light", undefined], "弹层关了回原色");
    assert.equal(overlayOpen(doc), false);
    // macOS 不看 body（红绿灯是系统画的、不受影响）
    observers.length = 0;
    const macSent: unknown[] = [];
    applyWindowChrome({ zrKernel: { frameless: true, platform: "darwin", setWindowTheme: (t, d) => macSent.push([t, d]) } }, mk("dark"));
    assert.equal(observers.some((o) => o.target === body), false);
    assert.deepEqual(macSent, [["dark", undefined]]);
  } finally {
    g.MutationObserver = prev.mo;
    g.requestAnimationFrame = prev.raf;
  }
});
