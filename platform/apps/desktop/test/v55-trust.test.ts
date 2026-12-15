/** V55 G0⑤～⑧、G1a：恢复份额、风控确认、本人名下电脑、本所治理的显示规则与工具窗口的边界。 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { toolAddress } from "../../../packages/kernel/src/services/escrow-tool-host.ts";
import type { Confirmation, GovernanceNotice, SecondPerson } from "../src/api-trust.ts";
import { auditRange, codeLeft, daysText, EMPTY_TRUST, escrowHomeLine, escrowView, gateView, governanceFresh, isEscrowNotReady, isolationLines, latestOf, matterCall, retentionOptions, trustMust, trustQuiet } from "../src/lib/trust.ts";

const require = createRequire(import.meta.url);
const win = require("../electron/escrow-window.cjs");
const link = require("../electron/escrow-link.cjs");
const tool = await import("../electron/escrow-tool/tool.js" as string);
const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");

const conf = (p: Partial<Confirmation> = {}): Confirmation => ({
  id: "mcf_00000001", action: "delete", action_text: "删除", matter_id: "mat_12345678-aaaa", title: null, reason: "early", status: "pending", requested_by: "u1", requested_by_name: "王律师",
  requested_at: "2026-12-15T02:00:00Z", owners: [], decided_by_name: null, decided_at: null, expires_at: "2026-12-29T02:00:00Z", can_decide: false, can_withdraw: true, why_not: null, ...p,
});
const sp = (g: object, names = ["李律师"]): SecondPerson => ({ needed: true, risk_names: names, delete: g as never, release_hold: { ok: false, reason: "no_confirmation" } });

test("恢复份额：四种现状各说清为什么、要几个人、多久；做完的不再催；首页只在要处理时说一句", () => {
  for (const needs of ["distribute", "adopt", "redistribute"] as const) {
    const v = escrowView({ needs, total: 5, threshold: 3 });
    assert.equal(v.tone, "warn");
    assert.match(v.why!, /不能建团队事项/);
    assert.match(v.how!, /约 20 分钟，至少两人在场/);
    assert.ok(escrowHomeLine({ needs }));
  }
  assert.match(escrowView({ needs: "distribute", total: 5, threshold: 3 }).how!, /一个人最多 2 份/);
  assert.deepEqual(escrowView({ needs: null }), { tone: "ok", state: "已交给保管人", why: null, how: null });
  assert.equal(escrowHomeLine({ needs: null }), null);
  assert.equal(escrowHomeLine({}), null, "非管理员、别的电脑拿不到 needs：首页不提");
  assert.equal(isEscrowNotReady({ code: "escrow_not_ready" }), true);
  assert.equal(isEscrowNotReady(new Error("x")), false);
});

test("连接码剩余时间：分秒走表，到时为空", () => {
  const t = Date.parse("2026-12-16T01:00:00Z");
  assert.equal(codeLeft("2026-12-16T01:29:05Z", t), "29 分 05 秒");
  assert.equal(codeLeft("2026-12-16T01:00:09Z", t), "9 秒");
  assert.equal(codeLeft("2026-12-16T01:00:00Z", t), null);
});

test("风控确认：没请、等待、已确认、没同意、过期、没有风控、设置太旧，各有一句话；只有已确认才放行", () => {
  const none = { ok: false, reason: "no_confirmation" };
  assert.equal(gateView({ needed: false }, "delete", null).go, true, "个人事项不受影响");
  const v = (g: object, c: Confirmation | null = null, names?: string[]) => gateView(sp(g, names), "delete", c);
  assert.deepEqual([v(none).kind, v(none).ask, v(none).go], ["none", true, false]);
  assert.deepEqual([v(none, conf()).kind, v(none, conf()).ask], ["pending", false]);
  assert.match(v(none, conf()).text, /等李律师处理（王律师 12 月 15 日 10:00 发起）/);
  assert.deepEqual([v(none, conf({ status: "rejected", decided_by_name: "李律师", decided_at: "2026-12-15T03:00:00Z" })).kind, v(none, conf({ status: "expired" })).kind], ["rejected", "expired"]);
  assert.equal(v(none, null, []).kind, "no_risk");
  assert.match(v(none, null, []).text, /还没有任命风控/);
  for (const reason of ["governance_stale", "governance_missing"]) assert.deepEqual([v({ ok: false, reason }).kind, v({ ok: false, reason }).ask, v({ ok: false, reason }).go], ["stale", false, false]);
  const ok = v({ ok: true, confirmed_by_name: "李律师", until: "2026-12-29T02:00:00Z" });
  assert.deepEqual([ok.kind, ok.go, ok.ask], ["ok", true, false]);
  assert.match(ok.text, /李律师已确认，12 月 29 日 10:00 前可以删除/);
  // 云端已确认、本机的设置还没同步到：不放行
  const at = Date.parse("2026-12-16T02:00:00Z");
  const done = conf({ status: "confirmed", decided_by_name: "李律师", decided_at: "2026-12-16T02:00:00Z" });
  const fresh = gateView(sp(none), "release_hold", done, at + 60_000);
  assert.deepEqual([fresh.kind, fresh.go, fresh.ask], ["stale", false, false], "刚确认的等它同步过来，不催着再请一次");
  // 过了一阵还不能动手（解除保全那份已经用过）：要能重新请
  const used = gateView(sp(none), "release_hold", done, at + 6 * 60_000);
  assert.deepEqual([used.go, used.ask], [false, true]);
  assert.match(used.text, /要重新请风控确认/);
});

test("取哪一份申请：同一事项同一动作里最近的，撤回的不算；风控看不到事项时只写编号", () => {
  const a = conf({ id: "a", requested_at: "2026-12-01T00:00:00Z", status: "expired" });
  const b = conf({ id: "b", requested_at: "2026-12-10T00:00:00Z" });
  const w = conf({ id: "w", requested_at: "2026-12-12T00:00:00Z", status: "withdrawn" });
  assert.equal(latestOf([a, w, b, conf({ id: "x", action: "release_hold" })], a.matter_id, "delete")?.id, "b");
  assert.equal(latestOf([w], w.matter_id, "delete"), null);
  assert.equal(matterCall(conf()), "编号 12345678");
  assert.equal(matterCall(conf({ title: "甲公司诉乙公司" })), "甲公司诉乙公司");
});

test("保留期：本所定了的是第一项且为缺省，比它短的不给选；没定时照旧", () => {
  assert.deepEqual(retentionOptions(3650, [5, 10, 15]), [{ value: "", label: "按本所规定（10 年）" }, { value: "15", label: "15 年" }]);
  assert.deepEqual(retentionOptions(400, [1, 3])[0], { value: "", label: "按本所规定（400 天）" });
  assert.deepEqual(retentionOptions(400, [1, 3]).length, 2);
  assert.deepEqual(retentionOptions(null, [1, 3]).map((o) => o.value), ["1", "3"]);
  assert.equal(daysText(365), "1 年");
});

test("首页：要本人点的计数；安静行只说恢复份额与没看过的要紧通知，与专门的行不重复", () => {
  const n = (p: Partial<GovernanceNotice>): GovernanceNotice => ({ id: "n", kind: "members_removed", level: "critical", title: "两位成员被移出", text: "", at: "", matter_title: null, read_at: null, ...p });
  const t = { ...EMPTY_TRUST, devices: [{ device_id: "d", kind: "new" as const, seen_at: "", receives_team_matters: true, text: "" }], decide: [conf()], escrow: "恢复份额还没有交给保管人", notices: [n({}), n({ id: "n2", level: "warn" }), n({ id: "n3", read_at: "x" }), n({ id: "n4", level: "info" }), n({ id: "n5", kind: "confirm_requested" })] };
  assert.equal(trustMust(t), 2);
  assert.deepEqual(trustQuiet(t).map((x) => x.text), ["恢复份额还没有交给保管人", "两位成员被移出，另有 1 条本所通知没看"]);
  assert.deepEqual(trustQuiet(EMPTY_TRUST), []);
});

test("本所设置的新旧、审计导出的缺省日期（北京时间最近 90 天）", () => {
  const g = { available: true, supported: true, last_error: null, pending_reports: 0 };
  assert.equal(governanceFresh(g).text, "");
  assert.match(governanceFresh({ ...g, stale: true }).text, /7 天/);
  assert.match(governanceFresh({ ...g, available: false, supported: false }).text, /没有升级/);
  assert.deepEqual(auditRange(Date.parse("2026-12-15T17:00:00Z")), { from: "2026-09-18", to: "2026-12-16" });
});

test("工具窗口的边界：主界面只拿得到现状与连接码；份额只从工具里走；页面只有四个随包文件、没有网络", () => {
  for (const m of ["escrow.status", "escrow.tool_open", "escrow.tool_close"]) assert.equal(win.rendererEscrowBlocked(m, {}), false);
  for (const m of ["escrow.begin", "escrow.export_share", "escrow.verify_share", "escrow.acknowledge", "escrow.finish", "escrow.adopt", "escrow.cancel", "escrow.collect", "escrow.restore", "escrow.anything"]) assert.equal(win.rendererEscrowBlocked(m, {}), true, m);
  assert.equal(win.rendererEscrowBlocked("recovery.restore_matter", { matter_id: "m", from_collected: true }), true);
  assert.equal(win.rendererEscrowBlocked("recovery.restore_matter", { matter_id: "m" }), false);
  assert.equal(win.toolFile("/../main.cjs", () => true), null);
  assert.deepEqual(Object.keys(win.FILES).sort(), ["/index.html", "/tokens.css", "/tool.css", "/tool.js"]);
  for (const f of Object.keys(win.FILES)) assert.ok(existsSync(win.toolFile(f, existsSync)), f);
  assert.match(read("../electron/escrow-tool/index.html"), /default-src 'none'; script-src 'self'; style-src 'self'/);
  // 主进程传给内核的参数只取认得的字段
  assert.deepEqual(win.PLAIN_OPS.begin({ holders: ["甲", "乙", "丙", "丁", "戊", "己"], redistribute: "yes", dir: "/tmp" }), ["escrow.begin", { holders: ["甲", "乙", "丙", "丁", "戊"], redistribute: false }]);
  const w = read("../electron/escrow-window.cjs");
  for (const s of ["sandbox: true", "contextIsolation: true", "devTools: false", "setContentProtection(true)", '"kwl-escrow"']) assert.ok(w.includes(s), s);
  assert.doesNotMatch(w, /fromPartition\("persist:/, "会话只在内存里");
  // 主进程在转给内核之前拦（开发桥 dev/bridge.ts 只在本机调试用，不拦，便于脚本铺状态）
  assert.match(read("../electron/main.cjs"), /if \(rendererEscrowBlocked\(method, params\)\)/);
});

test("命令行工具与窗口共用一份连接代码，地址与内核一致；工具文件进安装包", () => {
  for (const code of ["0123456789AB", "ZYXWVTSRQPNM"]) assert.equal(link.addressOf(code), toolAddress(code).path);
  assert.equal(link.normalizeCode(" 0123-4567-89ab "), "0123456789AB");
  assert.equal(link.normalizeCode("0123-4567-89aI"), null);
  assert.match(read("../../../scripts/escrow-tool.mjs"), /from "\.\.\/apps\/desktop\/electron\/escrow-link\.cjs"/);
  const pkg = read("../../../scripts/package-desktop.mjs");
  for (const f of ["escrow-preload.cjs", "escrow-tool", "tokens.css"]) assert.ok(pkg.includes(f), f);
});

test("工具走到哪一步看内核的状态：中途停下、重开接着做；一个人拿 3 份拦下", () => {
  const sh = (n: number, ack = false) => Array.from({ length: n }, (_, i) => ({ share_no: String(i + 1), holder: "甲", medium: "", exported_at: "x", verified_at: null, acknowledged_at: ack ? "x" : null }));
  const st = (d: object | null) => ({ total: 5, distribution: d });
  assert.equal(tool.stepOf(st(null)), null);
  assert.equal(tool.stepOf(st({ shares: sh(2), verified_at: null, deleted_at: null })), 1);
  assert.equal(tool.stepOf(st({ shares: sh(5), verified_at: null, deleted_at: null })), 2);
  assert.equal(tool.stepOf(st({ shares: sh(5), verified_at: "x", deleted_at: null })), 3);
  assert.equal(tool.stepOf(st({ shares: sh(5, true), verified_at: "x", deleted_at: null })), 4);
  assert.equal(tool.stepOf(st({ shares: sh(5, true), verified_at: "x", deleted_at: "x" })), null);
  assert.match(tool.holdersProblem(["甲", "甲", "甲", "乙", "丙"]), /甲拿了 3 份/);
  assert.match(tool.holdersProblem(["甲", "", "乙", "乙", "丙"]), /每一份都要写明/);
  assert.equal(tool.holdersProblem(["甲", "甲", "乙", "乙", "丙"]), null);
});

test("接线：建团队事项三处被拒都给去处理的入口；删除与解除保全没有风控确认时按钮不能点；导出审计走系统保存框", () => {
  for (const f of ["NewMatter", "MatterPlace", "TeamMatter"]) {
    const s = read(`../src/components/${f}.tsx`);
    assert.match(s, /setEscrowBlocked\(isEscrowNotReady\(e\)\);/, f);
    assert.match(s, /\{escrowBlocked && <EscrowGo onGo=/, f);
  }
  const lc = read("../src/components/MatterLifecycle.tsx");
  assert.match(lc, /!gateView\(sp, "release_hold", null\)\.go/);
  assert.match(lc, /!gateView\(sp, "delete", null\)\.go \|\| confirmTitle/);
  assert.match(read("../src/components/SecondPerson.tsx"), /disabled=\{busy \|\| !checked\} onClick=\{\(\) => void decide\("confirm"\)\}/);
  const { SAVE_METHODS } = require("../electron/file-dialogs.cjs");
  assert.equal(SAVE_METHODS.get("governance.audit_export"), "save_path");
});

test("隔离说明：写清谁能接触、谁要移出；已申请撤销就不再给按钮；非负责人只看说明", () => {
  const v = { at: "2026-12-15T02:00:00Z", set_by: "丁律师", allowed: [{ user_id: "a", name: "甲律师" }, { user_id: "b", name: "乙律师" }], outside: [{ user_id: "c", name: "丙律师" }], bad_release: null, is_owner: true };
  const own = isolationLines(v, null);
  assert.match(own.main, /丁律师.*只有甲律师、乙律师可以接触/);
  assert.equal(own.outside, "丙律师还在事项里但不在名单上，请移出。");
  assert.equal(own.ask, true);
  const asked = isolationLines(v, conf({ action: "release_isolation" }));
  assert.deepEqual([asked.ask, /等风控确认/.test(asked.release)], [false, true]);
  assert.deepEqual([isolationLines({ ...v, is_owner: false }, null).ask, /要由负责人移出/.test(isolationLines({ ...v, is_owner: false }, null).outside)], [false, true]);
  assert.match(isolationLines({ ...v, bad_release: "甲律师" }, null).release, /不算数/);
});
