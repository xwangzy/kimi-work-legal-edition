#!/usr/bin/env node
/**
 * 第 74 批（V48 D6）：“Windows 实机 + 线上云端”团队共享验收的 Mac 对侧脚本（团队负责人 / 管理员这一台）。
 * 方案与时序：research/2026-11-28-V48-团队协作闭环与离所交接/16-Windows线上团队共享实机方案.md。
 *
 * Mac 一侧每一步都是 scripts/e2e/ui.mjs 的一个阶段（与 Windows 实机同一个驱动、同一套界面约定），本脚本只负责：
 * 起应用（打包的安装包开调试端口，或开发形态）、按顺序调阶段、转交验证码与核对码、断点续跑。
 *
 * 用法（在桌面仓库根目录运行；monorepo 里是 platform/desktop-repo/template/）：
 *   1) 起应用（另开一个终端，保持运行）
 *      node scripts/e2e/mac-peer.mjs launch --app /Applications/KimiWorkLegal.app [--cdp 9333] [--profile ~/kwl-e2e-mac-profile]
 *        打包的安装包：Electron 的熔断关的是 Node 调试参数（--inspect），Chromium 的 --remote-debugging-port 照常可用（Windows 实机同一做法）。
 *        --profile 是独立的用户数据目录（macOS 上数据根随之放进去），不碰这台 Mac 上平时用的那份。
 *      node scripts/e2e/mac-peer.mjs launch --dev <client.env | release.json> [--web 5831 --bridge 7831 --cdp 9831 --data <目录> --platform darwin|win32]
 *        开发形态（vite + 开发桥 + 带调试端口的 Chromium，页面里接上与桌面外壳同形的 zrKernel）：
 *        给 client.env（本机演练栈）或线上的 release.json（地址与钉住值同安装包；即“开发形态 + 线上云端”）。
 *   2) 按顺序跑 Mac 一侧（可 --from / --to / --only 断点续跑；每步结论在 <out>/state.json 的 team.steps）
 *      KWL_TEAM_NAME=… node scripts/e2e/mac-peer.mjs run [--cdp 9333] [--out e2e-mac] [--entry register|login-sms|none]
 *        [--check-relay gh-release:<owner/repo>:<tag>:team-check-<运行编号>.txt | --check-relay file:<路径>] [--card scripts/e2e/cards/team-demand-T1.json]
 *      手机号：KWL_PHONE（没给就在终端里问，不回显、不落盘）；短信验证码在终端里输入，只经一个用完即删的临时文件交给驱动。
 *      注册的邮箱 / 密码：KWL_EMAIL / KWL_PASSWORD（没给就生成，密码只在终端显示一次，不写进任何文件）。
 *   3) 验收后清理（手动）：node scripts/e2e/mac-peer.mjs cleanup [--cdp 9333] [--out e2e-mac]
 *   本机自测：node scripts/e2e/mac-peer.mjs run --role windows-sim …（在 Mac 上按工作流里 Windows 的团队步骤顺序跑一遍，见方案 §6）
 *   node scripts/e2e/mac-peer.mjs steps [--role mac|windows-sim] 列出步骤
 *   同一账号两台电脑：KWL_TEAM_MODE=same_account（不发邀请、不加同事；复核交给本人，Windows 那台以同一人签发；工作流输入 team_mode=same_account）。
 *     Mac 这台必须是这个账号团队的律所根所在电脑——账号在这台 Mac 上首次登录 / 注册时开通的；账号的律所根若在别的电脑上（例如已销毁的运行器），
 *     升级后“开通同事之间同步”“电脑待确认”都做不了（team-relay-enable 会停在“这台电脑经团队确认后才能在这里开通或续期”）。
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const UI = join(HERE, "ui.mjs");
const ROOT = resolve(HERE, "..", "..");
const argv = process.argv.slice(2);
const cmd = argv[0] ?? "help";
const opt = (k, d = undefined) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const say = (...a) => console.log(`[mac-peer ${new Date().toISOString().slice(11, 19)}]`, ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 问一句（hidden：不回显，手机号与验证码用）。 */
function ask(q, hidden = false) {
  return new Promise((res) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const w = rl._writeToOutput.bind(rl);
      rl._writeToOutput = (s) => (s.startsWith(q) ? w(s) : w(s.replace(/[^\r\n]/g, "*")));
    }
    rl.question(q, (a) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      res(a.trim());
    });
  });
}

/** apps/desktop 在哪（桌面仓库根下，或 monorepo 的 platform/ 下）。 */
function desktopDir() {
  for (let d = ROOT, i = 0; i < 6; i++, d = dirname(d)) {
    for (const c of [join(d, "apps", "desktop"), join(d, "platform", "apps", "desktop")]) if (existsSync(join(c, "dev", "bridge.ts"))) return c;
  }
  throw new Error("找不到 apps/desktop（开发形态要在桌面仓库或 monorepo 里运行）");
}
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const tries = [process.env.PW_CORE && join(process.env.PW_CORE, "node_modules", "playwright-core"), "playwright-core", "playwright", join(desktopDir(), "node_modules", "playwright-core")].filter(Boolean);
  for (const t of tries) {
    try {
      return require(t);
    } catch {}
  }
  throw new Error("没有 playwright-core：npm install --prefix <目录> playwright-core@1.63.0，再设 PW_CORE=<目录>");
}
/** client.env（KEY=VALUE 逐行）或 release.json（与安装包同一套地址与钉住值）→ 内核环境变量。 */
function cloudEnv(file) {
  if (/\.json$/i.test(file)) {
    const require = createRequire(import.meta.url);
    const { loadReleaseConfig } = require(join(desktopDir(), "electron", "release-config.cjs"));
    const r = loadReleaseConfig(resolve(file));
    if (r.problems?.length) throw new Error(`release.json 有问题：${r.problems.join("；")}`);
    // 开发形态用开发内容签名公钥载入方法模板（正式包的“拒载开发内容公钥”只在安装包形态生效）
    const env = { ...r.env };
    delete env.ZR_RELEASE_BUILD;
    return { ...env, ZR_REQUIRE_CONTROL_PLANE: "1", ZR_ONBOARDING: "1" };
  }
  const env = {};
  for (const l of readFileSync(file, "utf8").split("\n")) {
    const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l.trim());
    if (m) env[m[1]] = m[2];
  }
  return env;
}

async function launch() {
  const cdp = opt("cdp", "9333");
  const kids = [];
  const stop = () => {
    for (const k of kids) try { k.kill("SIGTERM"); } catch {}
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (opt("app") || !opt("dev")) {
    const app = resolve(opt("app", "/Applications/KimiWorkLegal.app"));
    const plist = join(app, "Contents", "Info.plist");
    if (!existsSync(plist)) throw new Error(`不是应用包：${app}`);
    const read = (k) => spawnSync("plutil", ["-extract", k, "raw", plist], { encoding: "utf8" }).stdout.trim();
    const exe = join(app, "Contents", "MacOS", read("CFBundleExecutable"));
    const ver = read("CFBundleShortVersionString");
    const want = opt("expect-version", "0.16.0");
    say(`安装包：${app}，版本 ${ver}${ver !== want ? `（::warning:: 不是 ${want}；本批验收要 ${want} 的 DMG）` : ""}`);
    const profile = resolve(opt("profile", join(homedir(), "kwl-e2e-mac-profile")));
    mkdirSync(profile, { recursive: true });
    say(`独立用户数据目录：${profile}；调试端口 ${cdp}`);
    const k = spawn(exe, [`--remote-debugging-port=${cdp}`, `--user-data-dir=${profile}`], { stdio: ["ignore", "inherit", "inherit"] });
    kids.push(k);
    k.on("exit", (c) => { say("应用已退出", c ?? ""); process.exit(0); });
    return;
  }
  // 开发形态
  const D = desktopDir();
  const web = opt("web", "5831");
  const bridge = opt("bridge", "7831");
  const plat = opt("platform", "darwin");
  const data = resolve(opt("data", join(tmpdir(), `kwl-e2e-dev-${web}`)));
  mkdirSync(data, { recursive: true });
  const token = randomBytes(24).toString("base64url");
  const env = { ...process.env, ...cloudEnv(resolve(opt("dev"))), ZR_KERNEL_DATA_DIR: data, ZR_MODEL_PROVIDER: "upstream", ZR_INTERNAL_SECRET: randomBytes(24).toString("base64url"), ZR_BACKUP_TIMER: "off", ZR_DEMO_SAMPLES: "0", KWL_DEV_WEB_PORT: web, ZR_DEV_BRIDGE_PORT: bridge, ZR_DEV_BRIDGE_TOKEN: token };
  for (const k of ["KWL_MOONSHOT_API_KEY", "ZR_FIRM_SLUG", "ZR_USER_SLUG"]) delete env[k];
  say(`开发形态：${D}；数据目录 ${data}；网页 ${web}、开发桥 ${bridge}、调试端口 ${cdp}、外壳平台 ${plat}`);
  const tag = (name) => (k) => {
    k.stdout?.on("data", (b) => process.stdout.write(`[${name}] ${b}`));
    k.stderr?.on("data", (b) => process.stderr.write(`[${name}] ${b}`));
    k.on("exit", (c) => { say(`${name} 退出`, c ?? ""); stop(); });
    kids.push(k);
  };
  tag("vite")(spawn("npx", ["vite", "--port", web, "--strictPort", "--host", "127.0.0.1"], { cwd: D, env, stdio: ["ignore", "pipe", "pipe"] }));
  tag("bridge")(spawn(process.execPath, ["dev/bridge.ts"], { cwd: D, env, stdio: ["ignore", "pipe", "pipe"] }));
  const base = `http://127.0.0.1:${web}/`;
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(base).then((r) => r.ok, () => false);
    const okB = await fetch(`http://127.0.0.1:${bridge}/invoke`, { method: "OPTIONS", headers: { origin: base.slice(0, -1) } }).then((r) => r.status < 500, () => false);
    if (ok && okB) break;
    await sleep(1000);
  }
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({ headless: !flag("headed"), ...(plat === "win32" ? { ignoreDefaultArgs: ["--hide-scrollbars"] } : {}), args: [`--remote-debugging-port=${cdp}`] });
  const [w, h] = opt("size", "1440x888").split("x").map(Number);
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: Number(opt("dpr", "2")), acceptDownloads: true });
  // 与桌面外壳同形的 zrKernel（invoke 转给本页开发桥）：ui.mjs 的只读核对（window.zrKernel.invoke）在开发形态照常可用
  await ctx.addInitScript(([bp, tok, plat]) => {
    window.zrKernel = {
      frameless: true,
      platform: plat,
      invoke: async (method, params) => {
        const r = await fetch(`http://127.0.0.1:${bp}/invoke`, { method: "POST", headers: { "content-type": "application/json", "x-kwl-token": tok }, body: JSON.stringify({ method, params: params ?? {} }) });
        const d = await r.json().catch(() => ({}));
        if (!d.ok) throw Object.assign(new Error(d.error?.message ?? "失败"), { code: d.error?.code ?? "internal", detail: d.error?.detail });
        return d.result;
      },
    };
  }, [bridge, token, plat]);
  const page = await ctx.newPage();
  await page.goto(base);
  say(`就绪：${base}（ui.mjs 用 KWL_CDP_PORT=${cdp} 连接）`);
  kids.push({ kill: () => void browser.close() });
}

// ── 步骤 ──
const CARD = () => resolve(ROOT, opt("card", "scripts/e2e/cards/team-demand-T1.json"));
const cardJson = () => JSON.parse(readFileSync(CARD(), "utf8"));
const OUT = () => resolve(ROOT, opt("out", process.env.KWL_E2E_OUT || (opt("role", "mac") === "mac" ? "e2e-mac" : "e2e-winsim")));
const SAME_ACCOUNT = process.env.KWL_TEAM_MODE === "same_account";
const stateOf = () => {
  const f = join(OUT(), "state.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : {};
};
const ghToken = () => process.env.GITHUB_TOKEN || spawnSync("gh", ["auth", "token"], { encoding: "utf8" }).stdout?.trim() || "";

/** mac：负责人 / 管理员这一台；windows-sim：只用于本机自测（工作流里 Windows 的团队步骤顺序）。 */
function stepsOf(role) {
  const card = cardJson();
  const entry = opt("entry", role === "mac" ? "register" : "login-sms");
  const wait = opt("wait-min", "60");
  if (role === "windows-sim")
    return [
      ...(entry === "none" ? [] : [{ id: entry, phase: entry, sms: true }]),
      { id: "team-join", phase: "team-join", env: () => ({ KWL_TEAM_INVITE: process.env.KWL_TEAM_INVITE || readIfExists(opt("invite-file")) }) },
      { id: "team-share-request", phase: "team-share-request", after: () => copyCheckCode() },
      { id: "team-share-await", phase: "team-share-await", args: [wait] },
      { id: "team-await-matter", phase: "team-await-matter", args: [wait] },
      { id: "team-verify", phase: "team-verify", args: [wait], soft: true, env: () => ({ KWL_EXPECT_PARTY_NAME: process.env.KWL_EXPECT_PARTY_NAME || (card.expect_party_names ?? []).join("、") }) },
      { id: "team-sign", phase: "team-sign", soft: true },
      { id: "team-add-material", phase: "team-add-material", args: [join("scripts/e2e/fixtures/T1", card.peer_material ?? "")], soft: true },
      { id: "team-shots", phase: "team-shots", args: ["win"], soft: true },
      { id: "gallery", phase: "gallery", args: [opt("gallery-tag", "winsim")], soft: true },
      { id: "team-report", phase: "team-report" },
    ];
  return [
    ...(entry === "none" ? [] : [{ id: entry, phase: entry, sms: true }]),
    { id: "team-upgrade", phase: "team-upgrade" },
    { id: "team-relay-enable", phase: "team-relay-enable" },
    { id: "team-invite", phase: "team-invite", after: () => inviteNotice(), ...(SAME_ACCOUNT ? { note: "same_account：记跳过" } : {}) },
    // 等 Windows 上传核对码：构建 + 安装 + 登录约 30～50 分钟，缺省等 120 分钟；没给 --run 时只认 3 小时内上传的最新一份 team-check-*.txt
    { id: "team-confirm-share", phase: "team-confirm-share", args: [opt("confirm-wait-min", "120")], env: () => ({ KWL_TEAM_CHECK_RELAY: checkRelay(), GITHUB_TOKEN: ghToken(), ...(opt("run") || opt("check-relay") ? {} : { KWL_TEAM_CHECK_SINCE: String(Date.now() - 3 * 3600_000) }) }) },
    { id: "team-matter-create", phase: "team-matter-create", args: [CARD()] },
    { id: "task", phase: "task", args: [CARD()], env: () => ({ KWL_MATTER_ID: stateOf().team?.matter_id ?? "" }) },
    { id: "team-submit-review", phase: "team-submit-review" },
    { id: "team-await-signed", phase: "team-await-signed", args: [wait], soft: true },
    { id: "team-await-material", phase: "team-await-material", args: [wait], soft: true, env: () => ({ KWL_TEAM_PEER_MATERIAL: process.env.KWL_TEAM_PEER_MATERIAL || (card.peer_material ?? "").replace(/\.[^.]+$/, "") }) },
    { id: "team-shots", phase: "team-shots", args: ["mac"], soft: true },
    { id: "gallery", phase: "gallery", args: [opt("gallery-tag", "mac")], soft: true },
    { id: "team-report", phase: "team-report", env: () => ({ KWL_TEAM_REQUIRED: "upgrade,relay_enable,invite,confirm_share,matter_create,submit_review,signed_seen,material_seen" }) },
  ];
}
const readIfExists = (f) => (f && existsSync(f) ? readFileSync(f, "utf8").trim() : "");
function checkRelay() {
  const r = opt("check-relay") || process.env.KWL_TEAM_CHECK_RELAY || "";
  if (r) return r;
  const repo = opt("repo"), tag = opt("tag"), run = opt("run");
  if (repo && tag) return `gh-release:${repo}:${tag}:team-check-${run ?? "*"}.txt`;
  throw new Error("要给核对码的来路：--check-relay file:<路径> 或 --repo <owner/repo> --tag <预发布标签> [--run <运行编号>]");
}
/** windows-sim：把核对码复制到 Mac 一侧读取的位置（工作流里这一步是 gh release upload）。 */
function copyCheckCode() {
  const to = opt("check-out");
  if (!to) return;
  writeFileSync(to, readFileSync(join(OUT(), "team-check-code.txt")), { mode: 0o600 });
  say(`核对码已转交到 ${to}（模拟工作流上传预发布附件）`);
}
function inviteNotice() {
  if (SAME_ACCOUNT) {
    say("──────────────────────────────────────────────");
    say("same_account：不发邀请。下一步由你发起 Windows 实机运行（windows-e2e，entry=login-sms、team_mode=same_account、phone=同一个手机号），");
    say("运行开始后，脚本接着等 Windows 上传核对码附件（team-check-<运行编号>.txt）。");
    say("──────────────────────────────────────────────");
    return;
  }
  const f = join(OUT(), "team-invite.txt");
  if (!existsSync(f)) return;
  say("──────────────────────────────────────────────");
  say(`团队邀请码在 ${f}（只能用一次、7 天有效）。下一步由你发起 Windows 实机运行（windows-e2e，entry=login-sms），输入：`);
  say("  team_invite_code = 这个文件里的码；team_matter_title / expect_party_name 按方案 16 §3；phone = Windows 那位律师的手机号");
  say("运行开始后，脚本接着等 Windows 上传核对码附件（team-check-<运行编号>.txt）。");
  say("──────────────────────────────────────────────");
}

async function runSteps(role) {
  const cdp = opt("cdp", role === "mac" ? "9333" : "9832");
  const out = OUT();
  mkdirSync(out, { recursive: true });
  const list = stepsOf(role);
  const only = opt("only")?.split(",");
  const from = opt("from");
  const to = opt("to");
  let on = !from;
  const card = cardJson();
  const baseEnv = {
    ...process.env,
    KWL_CDP_PORT: cdp,
    KWL_E2E_OUT: out,
    KWL_TEAM_NAME: process.env.KWL_TEAM_NAME || (role === "mac" ? "验收律师团队" : ""),
    KWL_TEAM_MEMBER_NAME: process.env.KWL_TEAM_MEMBER_NAME || "Windows验收律师",
    KWL_TEAM_MATTER_TITLE: process.env.KWL_TEAM_MATTER_TITLE || card.matter.title,
  };
  const results = [];
  for (const s of list) {
    if (from && s.id === from) on = true;
    if (!on || (only && !only.includes(s.id))) continue;
    const env = { ...baseEnv, ...(s.env ? s.env() : {}) };
    let tmp = null;
    if (s.sms) Object.assign(env, await smsEnv(s.phase, role, (f) => (tmp = f)));
    say(`▶ ${s.id}`);
    const t0 = Date.now();
    const code = await new Promise((res) => {
      const k = spawn(process.execPath, [UI, s.phase, ...(s.args ?? [])], { cwd: ROOT, env, stdio: ["ignore", "inherit", "inherit"] });
      k.on("exit", (c) => res(c ?? 1));
    });
    if (tmp) rmSync(tmp, { force: true });
    if (code === 0 && s.after) s.after();
    results.push({ step: s.id, ok: code === 0, seconds: Math.round((Date.now() - t0) / 1000) });
    say(`${code === 0 ? "✔" : "✖"} ${s.id}（${Math.round((Date.now() - t0) / 1000)} 秒）`);
    if (code !== 0 && !s.soft && !flag("keep-going")) {
      say(`停在 ${s.id}。修好后续跑：node scripts/e2e/mac-peer.mjs run --role ${role} --from ${s.id} …（state.json 里的进度保留）`);
      break;
    }
    if (to && s.id === to) break;
  }
  writeFileSync(join(out, `mac-peer-${role}.json`), JSON.stringify({ at: new Date().toISOString(), role, results }, null, 1));
  say("小结：", results.map((r) => `${r.step}${r.ok ? "✔" : "✖"}`).join(" "));
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

/** 注册 / 验证码登录要的环境：手机号（KWL_PHONE 或终端里问）、邮箱密码（register）、短信验证码转交（终端输入 → 用完即删的临时文件）。 */
async function smsEnv(phase, role, onTmp) {
  const env = {};
  if (!process.env.KWL_PHONE) env.KWL_PHONE = await ask("手机号（不回显，不落盘）：", true);
  if (phase === "register") {
    env.KWL_NAME = process.env.KWL_NAME || (role === "mac" ? "Mac验收负责人" : "Windows验收律师");
    env.KWL_EMAIL = process.env.KWL_EMAIL || `kwl-mac-${Date.now()}@kwl-e2e.example`;
    if (!process.env.KWL_PASSWORD) {
      env.KWL_PASSWORD = `Kwl${randomBytes(9).toString("base64url")}a9`;
      say(`注册用的密码（只显示这一次，请存进密码管理器；不写进任何文件）：${env.KWL_PASSWORD}`);
    }
  }
  if (process.env.KWL_SMS_RELAY) return env;
  // 本机演练栈会在界面上直接显示“测试环境：验证码是 …”，驱动自己读；线上要人转交：在终端输入，脚本写进临时文件（0600），阶段结束即删
  const f = join(tmpdir(), `kwl-sms-${randomBytes(6).toString("hex")}.txt`);
  onTmp(f);
  env.KWL_SMS_RELAY = `file:${f}`;
  env.KWL_SMS_RELAY_LOGIN = `file:${f}`;
  if (!flag("no-sms-prompt"))
    void (async () => {
      await sleep(4000);
      const c = await ask("收到短信验证码后在这里输入（本机演练栈不用输，直接回车）：", true);
      if (/^\d{4,8}$/.test(c)) writeFileSync(f, `${c}\n`, { mode: 0o600 });
    })();
  return env;
}

async function cleanup() {
  const cdp = opt("cdp", "9333");
  const out = OUT();
  const k = spawn(process.execPath, [UI, "team-cleanup"], { cwd: ROOT, env: { ...process.env, KWL_CDP_PORT: cdp, KWL_E2E_OUT: out }, stdio: "inherit" });
  k.on("exit", (c) => process.exit(c ?? 1));
}

try {
  if (cmd === "launch") await launch();
  else if (cmd === "run") await runSteps(opt("role", "mac"));
  else if (cmd === "cleanup") await cleanup();
  else if (cmd === "steps") for (const s of stepsOf(opt("role", "mac"))) console.log(`${s.id}${s.soft ? "（失败不停）" : ""}${s.note ? `（${s.note}）` : ""}`);
  else {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0]);
    process.exit(cmd === "help" ? 0 : 2);
  }
} catch (e) {
  say("失败：", e.message);
  process.exit(1);
}
