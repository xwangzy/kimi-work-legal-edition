/**
 * 第 75 批（V49）S-3 方案 A 的客户端部分：持有律所根、还没导出过整机恢复包的电脑，开通“同事之间同步”的确认框先给必做的第一步“先导出整机恢复包”，
 * 主按钮换成“导出整机恢复包…”（复用设置 → 备份与安全的导出）；导出后（RECOVERY_CHANGED）重读，才出现“开通”。续期、关闭不拦。
 * 管理员启动后的续期 / 确认开通卡同理（确认另一位管理员发起的开通）。内核拒绝（firm_root_backup_required）时照内核原句说。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { teamFaultText } from "../src/lib/team-matters.ts";
import { FIRM_ROOT_ACTION, FIRM_ROOT_LEAD, ROOT_BACKUP_FIRST_TEXT, ROOT_BACKUP_FIRST_TITLE, enableNeedsRootBackup, firmRootOf } from "../src/lib/firm-root.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("纯函数：只有“持根且没导出过”才要先导出；不持根、已导出、读不到（旧内核）都不要", () => {
  assert.equal(enableNeedsRootBackup({ held: true, packaged_at: null }), true);
  assert.equal(enableNeedsRootBackup({ held: true, packaged_at: "2026-12-03T10:00:00Z" }), false);
  assert.equal(enableNeedsRootBackup({ held: false, packaged_at: null }), false);
  assert.equal(enableNeedsRootBackup(null), false);
  assert.equal(enableNeedsRootBackup(undefined), false);
  // 与内核 backup.status 的形态一起用（firmRootOf 把空串当没导出）
  assert.equal(enableNeedsRootBackup(firmRootOf({ firm_root: { held: true, packaged_at: "" } })), true);
  assert.equal(enableNeedsRootBackup(firmRootOf({})), false, "旧内核没有 firm_root：不拦");
});

test("说法：为什么、做什么、做完怎么办；不出现内部词", () => {
  assert.equal(ROOT_BACKUP_FIRST_TITLE, "第一步：先导出整机恢复包");
  assert.ok(ROOT_BACKUP_FIRST_TEXT.startsWith(FIRM_ROOT_LEAD), "与设置 → 团队“律所根”一行同一句");
  assert.equal(FIRM_ROOT_LEAD, "律所根只在这台电脑上；这台电脑丢失或损坏，全所将无法续期规则、无法确认新电脑。");
  assert.match(ROOT_BACKUP_FIRST_TEXT, /恢复码与恢复包分开保管/);
  assert.match(ROOT_BACKUP_FIRST_TEXT, /导出后回到这里再开通。$/);
  assert.equal(FIRM_ROOT_ACTION, "导出整机恢复包…", "按钮沿用设置 → 团队“律所根”一行的说法");
  assert.doesNotMatch(ROOT_BACKUP_FIRST_TEXT + ROOT_BACKUP_FIRST_TITLE, /中继|控制成员|纪元|私钥|签名/);
});

test("内核拒绝（409 firm_root_backup_required）：照内核原句说，不变成“请稍后重试”", () => {
  const msg = "开通同事之间同步前，请先在这台电脑上导出整机恢复包：律所根只在这台电脑上，这台电脑丢失或损坏后，全所将无法续期规则、无法确认新电脑。";
  assert.equal(teamFaultText({ code: "conflict", message: msg, detail: { reason: "firm_root_backup_required" } }), msg);
  assert.match(code("lib/team-matters.ts"), /"firm_root_backup_required",\s*\]\);/, "登记为律师层原句的原因");
  // 说法放在 lib/firm-root.ts（“律所根”是那一组的律师层说法）；同事之间同步那几个文件的文案门禁不放进“律所根”（b73-team-matters-ui）
  assert.doesNotMatch(src("lib/team-matters.ts") + src("components/ShareRelayRow.tsx"), /"[^"\n]*律所根[^"\n]*"/);
});

test("源码：开通确认框——先导出时出第一步、主按钮换成导出并跳到备份与安全；续期 / 关闭不受影响；导出后重读", () => {
  const c = code("components/ShareRelayRow.tsx");
  assert.match(c, /window\.addEventListener\(RECOVERY_CHANGED, load\);/, "导出后重读律所根状态");
  assert.match(c, /const backupFirst = asking === "enable" && enableNeedsRootBackup\(root\);/);
  assert.match(c, /\{backupFirst && <RootBackupFirst \/>\}\s*<ul className="relay-lines">/);
  assert.match(c, /\) : backupFirst \? \(\s*<button[\s\S]*?setAsking\(null\);\s*startRecoveryExport\(\);[\s\S]*?\{FIRM_ROOT_ACTION\}/);
  // 续期卡（确认另一位管理员发起的开通）同理；续期不拦
  assert.match(c, /const backupFirst = p\.kind !== "renew" && enableNeedsRootBackup\(root\);/);
  assert.match(c, /\{backupFirst \? \(\s*<button[\s\S]*?setOpen\(false\);\s*startRecoveryExport\(\);/);
  assert.equal((c.match(/startRecoveryExport\(\)/g) ?? []).length, 2);
});

test("样式：只用设计令牌（警示色与 .banner-orange 同一组，深浅色都有定义）", () => {
  const css = src("styles-team-matters.css");
  const rule = css.match(/\.relay-backup-first \{[^}]*\}/)?.[0] ?? "";
  assert.ok(rule, "有样式");
  assert.doesNotMatch(rule, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i, "不写死颜色");
  for (const t of ["--status-warning-border", "--risk-mid-bg", "--text-primary"]) assert.match(rule, new RegExp(`var\\(${t}\\)`));
  assert.match(css, /\.relay-backup-first strong \{[^}]*font-weight: var\(--fw-strong\)/, "字重用令牌");
  const tokens = readFileSync(fileURLToPath(new URL("../../../packages/design-tokens/src/tokens.css", import.meta.url)), "utf8");
  for (const t of ["--status-warning-border", "--status-warning-strong", "--text-primary"]) assert.ok((tokens.match(new RegExp(`${t}:`, "g")) ?? []).length >= 2, `${t} 浅色、深色都有`);
});
