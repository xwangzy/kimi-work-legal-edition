#!/usr/bin/env node
/**
 * 引擎升级回归（V55 D6 与恢复范围第 11 项）：换 Kimi Code 版本之前，这几组要全过才算可以换。
 *
 *   node scripts/engine-regression.mjs [--only security,functional] [--out <报告.json>] [--list]
 *
 * - 只收“走到真实引擎、或直接依赖引擎行为”的用例文件；新加这类用例文件要登记到下面的表里（用例 v55-engine-license.test.ts 核对文件都在、没有重复）。
 * - 跳过的用例算“没有覆盖到”，不算过（退出码 3）；上游源码不在本机（third_party/kimi-code）直接判失败。
 * - 不调真实模型（上游是脚本化的桩）。真实模型的四条工作流另用 `scripts/upstream-acceptance.mjs`；
 *   方法触发与法律准确性另用 `eval/triggers`、`eval/accept`。升级的完整步骤见 docs/引擎升级跟随与回归.md。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const K = "packages/kernel/test/";
const H = "packages/kap-host/test/";
const G = "packages/egress-gate/test/";

export const SUITES = {
  drift: { title: "上游变化报警（启动种子、事件字段、工具入参、方法参数展开）", files: [`${H}embed-drift.test.ts`, `${H}static-surface.test.ts`, `${K}b56-skill-params.test.ts`] },
  security: {
    title: "安全：出站白名单、身份识别、注入样本、工具裁决",
    files: [
      `${H}host-egress.test.ts`, `${H}p1-kap-host.test.ts`, `${H}p2-w-domain.test.ts`, `${H}s2-regressions.test.ts`, `${H}exec-router.test.ts`, `${H}sealed-storage.test.ts`, `${H}search-diff.test.ts`,
      `${G}outbound-surface.test.ts`, `${G}egress-surfaces.test.ts`, `${G}screen.test.ts`, `${G}model-authored.test.ts`, `${G}b41-known-only.test.ts`, `${G}recheck.test.ts`, `${G}variants.test.ts`, `${G}url-guard.test.ts`,
      `${K}kap-gate.test.ts`, `${K}v55-purposes.test.ts`, "packages/exec-wasm/test/w-sealed.test.ts",
      "packages/exec-wasm/test/w-redteam.test.ts", "packages/exec-wasm/test/w-s3-regressions.test.ts",
    ],
  },
  functional: {
    title: "功能：任务全程、确认与提问、追问与续写、取消与恢复、分段与按节交付、写回",
    files: [
      `${H}progress.test.ts`, `${H}b79-subagent-deliverable.test.ts`,
      `${K}kap-a1.test.ts`, `${K}a1-lifecycle.test.ts`, `${K}kap-cancel.test.ts`, `${K}kap-compaction.test.ts`, `${K}kap-parity.test.ts`, `${K}skills-contract.test.ts`,
      `${K}b38-followup-restart.test.ts`, `${K}b38-independent-review.test.ts`, `${K}b41-redline-stage.test.ts`, `${K}b43-followup-review.test.ts`, `${K}b44-retry-supersede.test.ts`, `${K}b58-review-effort.test.ts`, `${K}b76-amend-revision-tool.test.ts`,
      `${K}v55-draft-parts.test.ts`, `${K}v55-write-back-stage.test.ts`, `${K}v55-learned.test.ts`, `${K}v55-intent.test.ts`,
    ],
  },
};

const EMBED = join(ROOT, "scripts/build-kap-embed.mjs");
/** 本次锁定的引擎版本与提交：从构建脚本的说明里读，与制品同一出处。 */
export function engineLock() {
  const m = /@moonshot-ai\/kimi-code@([\d.]+)` ([0-9a-f]{7,40})/.exec(readFileSync(EMBED, "utf8"));
  return m ? { version: m[1], commit: m[2] } : null;
}

// 从用例进程里起时不继承它的上下文，否则子进程不出汇总
const { NODE_TEST_CONTEXT: _ctx, ...cleanEnv } = { ...process.env, KWL_REQUIRE_FORK: "1" };

function run(suite) {
  const missing = suite.files.filter((f) => !existsSync(join(ROOT, f)));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--test", "--test-force-exit", "--test-timeout=300000", "--test-reporter=tap", ...suite.files.filter((f) => !missing.includes(f))], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28, env: cleanEnv });
  const n = (k) => Number(new RegExp(`^# ${k} (\\d+)$`, "m").exec(r.stdout)?.[1] ?? 0);
  const names = (re) => [...r.stdout.matchAll(re)].map((m) => m[1].trim()).slice(0, 50);
  return {
    title: suite.title, files: suite.files.length, missing, pass: n("pass"), fail: n("fail") + n("cancelled"), skipped: n("skipped") + n("todo"),
    failed: names(/^\s*not ok \d+ - (.+)$/gm), not_covered: names(/^\s*ok \d+ - (.+?) # SKIP/gm), minutes: Math.round((Date.now() - t0) / 6000) / 10, exit: r.status,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opt = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
  const only = opt("--only")?.split(",") ?? Object.keys(SUITES);
  if (process.argv.includes("--list")) {
    for (const k of only) console.log(`${k}  ${SUITES[k].title}\n${SUITES[k].files.map((f) => `  ${f}`).join("\n")}`);
    process.exit(0);
  }
  const report = { kind: "kwl-engine-regression", at: new Date().toISOString(), engine: engineLock(), node: process.version, suites: {} };
  for (const k of only) {
    if (!SUITES[k]) throw new Error(`没有这一组：${k}`);
    const s = (report.suites[k] = run(SUITES[k]));
    console.log(`${s.fail || s.missing.length || !s.pass ? "未过" : s.skipped ? "有没覆盖到的" : "通过"}  ${s.title}：${s.pass} 过、${s.fail} 败、${s.skipped} 跳过（${s.minutes} 分钟）`);
    for (const x of [...s.missing.map((f) => `文件不在：${f}`), ...s.failed.map((f) => `失败：${f}`), ...s.not_covered.map((f) => `没覆盖：${f}`)]) console.log(`  ${x}`);
  }
  const all = Object.values(report.suites);
  report.verdict = all.some((s) => s.fail || s.missing.length || !s.pass || (s.exit !== 0 && !s.fail)) ? "fail" : all.some((s) => s.skipped) ? "incomplete" : "pass";
  const out = opt("--out");
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(`引擎 ${report.engine ? `${report.engine.version}（${report.engine.commit}）` : "版本读不出来"}：${{ pass: "全部通过", incomplete: "有没覆盖到的，不能当作通过", fail: "未通过" }[report.verdict]}`);
  process.exit(report.verdict === "pass" ? 0 : report.verdict === "fail" ? 1 : 3);
}
