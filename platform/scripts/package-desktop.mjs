/**
 * 桌面安装包构建（W4）：暂存应用目录 → 主进程打包 → electron-builder（Windows NSIS，按用户安装；macOS DMG，Apple 芯片）。
 *
 * 为什么暂存：内核、前端与 Agent 宿主都是单文件制品，安装包里只需要一个原生模块（better-sqlite3-multiple-ciphers，
 * N-API 预编译）；直接让 electron-builder 分析 npm 工作区会把整个仓库的依赖树打进去。暂存目录只放运行所需文件，
 * 依赖清单只有那一个原生模块，并且只保留目标平台的预编译二进制。
 *
 * 步骤：
 *   1. 内容构建（法规库、Agent 配置、工具清单、方法模板）与内核制品、前端（vite）
 *   2. 随包运行时 scripts/build-runtime.mjs --target <目标>（Windows 先运行 scripts/fetch-win-runtime.mjs，macOS 先运行 scripts/fetch-mac-runtime.mjs）
 *   3. 暂存 apps/desktop/.stage/app：package.json（只列原生模块）、dist/、electron/（主进程经 esbuild 打包含 electron-updater）
 *   4. electron-builder（配置 apps/desktop/electron-builder.yml，directories.app 指向暂存目录）
 *
 * 签名（--sign）：
 *   dev  用 scripts/dev-codesign.mjs 生成的**仅供测试**的自签名证书（.cache/dev-codesign/，不入库）；
 *   env  用 CSC_LINK / CSC_KEY_PASSWORD（正式证书，由发布流程注入）；
 *   none 不签名（缺省；SmartScreen 会拦截，只用于本机检查）。macOS 上为 ad-hoc 签名（codesign 身份 "-"），Gatekeeper 会拦截下载来的 DMG。
 *   macOS 暂只支持 none：Developer ID 签名与公证未接入（scripts/lib/package-targets.mjs、docs/部署-云端控制台与桌面端对接.md §7.3b）。
 *
 * 用法：node scripts/package-desktop.mjs [--target win32-x64|darwin-arm64] [--sign dev|env|none] [--skip-build] [--dir] [--trial]
 *   --target darwin-arm64 在 Apple 芯片的 Mac 上出 DMG（release/KimiWorkLegal-<版本>-arm64.dmg）；只能在 macOS 上构建。
 *   --dir 只产出未打包目录（release/win-unpacked 或 release/mac-arm64），便于检查内容。
 *   --dev-build 开发 / 内部测试包：允许不带 electron/release.json（安装包只有本机能力）。不加此项时，用正式代码签名（--sign env）
 *           且随包生产内容公钥的构建视为正式构建，缺 release.json 直接失败（第 46 批，主文 §5-6）
 *   --prebuilt-content 不在本机构建内容包（法规库、方法模板、工具清单、Agent 配置），直接用 content/<类>/dist 里现成的——
 *           Windows CI 用 Mac 上以生产内容签名密钥签好的内容包（scripts/pack-signed-content.mjs 打包、预发布按摘要分发），
 *           私钥不上传 CI（第 60 批 H2）。须同时给 KWL_CONTENT_SIGNING_PUB_FILE。
 *   --unsigned-release 过渡开关（第 60 批）：正式发布（release.json 未标 test_build、随包生产内容公钥）在**还没有** Windows OV/EV 证书与
 *           Apple Developer ID 时，允许 --sign none 出包；其余正式门禁照旧（不得带开发内容公钥）。打包日志与 SHA256SUMS 签名清单都写明
 *           “未经操作系统代码签名”。证书到位后去掉此开关、改 --sign env。
 *   生产内容签名：设 KWL_CONTENT_SIGNING_KEY_FILE（私钥，离线保管）时内容包用它签名；未设 KWL_CONTENT_SIGNING_PUB_FILE 时由私钥文件导出公钥。
 *   --trial 试用构建（偏离 D-160，apps/desktop/electron/trial-mode.cjs）：安装包内置本机法律模型网关与封装的中软 MaaS 密钥，
 *           不接云端控制面；与 release.json 互斥。密钥从 KWL_TRIAL_KEY_FILE 指向的文件读取（只含密钥一行，不入库），
 *           上游 KWL_TRIAL_BASE（缺省 https://maas.jointpilot.com/v1）、型号 KWL_TRIAL_MODEL（缺省 kimi-k3.1-pro）、
 *           可选到期日 KWL_TRIAL_EXPIRES（YYYY-MM-DD，过期后 AI 功能停用）。产物名 KimiWorkLegal-Trial-Setup-<版本>.exe。
 *           **封装只防明文被直接搜到：拿到安装包的人可以还原密钥**。
 *   Apple 芯片的 Mac 上出 NSIS 安装包：electron-builder 自带的 makensis 是 x86_64，设 ELECTRON_BUILDER_NSIS_DIR 指向
 *   scripts/mac-nsis-shim.mjs 生成的目录（改用 Homebrew 的原生 makensis）。
 */
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { electronBuilderArgs, packageTargetProblem } from "./lib/package-targets.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const desktop = join(root, "apps/desktop");
const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : dflt;
};
const target = arg("--target", "win32-x64");
const sign = arg("--sign", "none");
const skipBuild = argv.includes("--skip-build");
const dirOnly = argv.includes("--dir");
const trialBuild = argv.includes("--trial");
const devBuild = argv.includes("--dev-build");
const prebuiltContent = argv.includes("--prebuilt-content");
const unsignedRelease = argv.includes("--unsigned-release");
const [platform] = target.split("-");
const log = (m) => console.log(`[package-desktop] ${m}`);
// node 直接以本进程的可执行文件运行（不经 shell）；只有 npm/npx 在 Windows 上是 .cmd，须经 shell——此时逐个参数加引号，
// 路径含空格（例如仓库根目录 “Kimi Work Legal”）时不被拆开（复核 B4-A18；DEP0190）
const quoteWin = (a) => (/[\s"&|<>^]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : a);
const run = (cmd, args, opts = {}) => {
  if (cmd === "node") return execFileSync(process.execPath, args, { stdio: "inherit", cwd: root, ...opts });
  if (process.platform === "win32") return execFileSync([cmd, ...args.map(quoteWin)].join(" "), [], { stdio: "inherit", cwd: root, shell: true, ...opts });
  return execFileSync(cmd, args, { stdio: "inherit", cwd: root, ...opts });
};

// 试用构建的输入先核对（构建要几分钟，别到最后才失败）；密钥只读进内存，不打印
let trial = null;
if (trialBuild) {
  // 独立桌面仓库（desktop-repo/export.mjs）不带试用网关：它要把云端网关代码与 MaaS 密钥打进安装包，只在 monorepo 做（偏离 D-160、D-214）
  if (!existsSync(join(desktop, "electron/trial-gateway.mjs"))) throw new Error("--trial 试用构建只能在 monorepo 里做（独立桌面仓库不含试用网关）；演示请用 release.json 接云端");
  if (existsSync(join(desktop, "electron/release.json"))) throw new Error("--trial 与 electron/release.json 互斥：试用构建不接云端，先移走 release.json");
  const keyFile = process.env.KWL_TRIAL_KEY_FILE;
  if (!keyFile || !existsSync(keyFile)) throw new Error("--trial 需要 KWL_TRIAL_KEY_FILE（只含中软 MaaS 密钥一行的文件）");
  const apiKey = readFileSync(keyFile, "utf8").trim();
  if (!/^[\x21-\x7e]{16,256}$/.test(apiKey)) throw new Error("KWL_TRIAL_KEY_FILE 的内容不像一把 API 密钥（须为 16～256 个可见 ASCII 字符、单行）");
  const upstreamBase = process.env.KWL_TRIAL_BASE ?? "https://maas.jointpilot.com/v1";
  if (!/^https:\/\/[^\s/@]+(\/[^\s]*)?$/.test(upstreamBase)) throw new Error("KWL_TRIAL_BASE 必须是 https 地址");
  const model = process.env.KWL_TRIAL_MODEL ?? "kimi-k3.1-pro";
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(model)) throw new Error("KWL_TRIAL_MODEL 格式不对");
  const expires = process.env.KWL_TRIAL_EXPIRES;
  if (expires !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new Error("KWL_TRIAL_EXPIRES 须为 YYYY-MM-DD");
  trial = { apiKey, upstreamBase, model, expires };
}

// 只支持 win32-x64（复核 B4-A02：Windows 锁文件只有 x64 的 Node 与原生包）与 darwin-arm64（DMG，只能在 macOS 上以 ad-hoc 签名构建）
{
  const problem = packageTargetProblem({ target, sign, hostPlatform: process.platform });
  if (problem) throw new Error(problem);
}

// ── 1. 内容与制品 ───────────────────────────────────────────────────────
// 安装包里的 JS 制品一律压缩（第 60 批安全加固 H1；build-kernel / build-runtime 读 KWL_MINIFY）。--no-minify 只用于排错包
const minify = !argv.includes("--no-minify");
if (minify) process.env.KWL_MINIFY = "1";
else log("提示：--no-minify——制品不压缩，只用于排错，不得对外分发");
// 生产内容签名（第 60 批 H2）：给了私钥文件而没给公钥文件时，由私钥文件导出公钥（build-kernel 只读公钥文件、随包内置）
if (process.env.KWL_CONTENT_SIGNING_KEY_FILE && !process.env.KWL_CONTENT_SIGNING_PUB_FILE) {
  const { releaseContentSigningKey } = await import("./lib/dev-content-keys.mjs");
  const k = releaseContentSigningKey(root);
  mkdirSync(join(root, ".cache"), { recursive: true });
  const pubOut = join(root, ".cache/release-content-signing.pub.json");
  writeFileSync(pubOut, JSON.stringify({ _comment: "生产内容签名公钥（由 KWL_CONTENT_SIGNING_KEY_FILE 导出；随包内置）", publicKeyPem: k.publicKeyPem }, null, 2));
  process.env.KWL_CONTENT_SIGNING_PUB_FILE = pubOut;
  log("生产内容签名：内容包用 KWL_CONTENT_SIGNING_KEY_FILE 签名，随包公钥由其导出");
}
if (prebuiltContent && !process.env.KWL_CONTENT_SIGNING_PUB_FILE) throw new Error("--prebuilt-content 须同时给 KWL_CONTENT_SIGNING_PUB_FILE（现成内容包的签名公钥）");
if (!skipBuild) {
  if (prebuiltContent) log("--prebuilt-content：不在本机构建内容包，用 content/<类>/dist 里现成的（内核构建按 KWL_CONTENT_SIGNING_PUB_FILE 核对签名者）");
  else for (const s of ["build:lawdb", "build:agent-profile", "build:tool-manifest", "build:skills"]) run("npm", ["run", s]);
  run("npm", ["run", "build", "-w", "@zr-legal/desktop"]);
}
if (!existsSync(join(desktop, "dist/index.html"))) throw new Error("缺少前端产物 apps/desktop/dist：先去掉 --skip-build 构建");

// ── 2. 随包运行时 ──────────────────────────────────────────────────────
if (platform === "win32") {
  const lock = JSON.parse(readFileSync(join(root, "scripts/win-runtime.lock.json"), "utf8"));
  // 随包 Node 或锁定的原生包 tarball 不在缓存里即重新获取（build-runtime 每次按锁文件复核 tarball 并重新解出，复核 B4-R15）
  const tarballMissing = Object.entries(lock.npm ?? {}).some(([name, ent]) => !existsSync(join(root, ".cache/win-runtime/npm", `${name.replace(/^@/, "").replace(/\//g, "-")}-${ent.version}.tgz`)));
  if (!existsSync(join(root, ".cache/win-runtime", `node-${lock.node.version}-${target}`, "node.exe")) || tarballMissing) run("node", ["scripts/fetch-win-runtime.mjs"]);
} else {
  // macOS：官方 Node 二进制（OpenJS 基金会签名）不在缓存里即下载核验；摘要由 build-runtime 按 mac-runtime.lock.json 复核
  const lock = JSON.parse(readFileSync(join(root, "scripts/mac-runtime.lock.json"), "utf8"));
  if (!existsSync(join(root, ".cache/mac-runtime", `node-${lock.node.version}-${target}`, "node"))) run("node", ["scripts/fetch-mac-runtime.mjs", "--target", target]);
}
run("node", ["scripts/build-runtime.mjs", "--target", target, "--out", join(desktop, "runtime")]);

// ── 3. 暂存应用目录 ────────────────────────────────────────────────────
const stage = join(desktop, ".stage/app");
rmSync(join(desktop, ".stage"), { recursive: true, force: true });
mkdirSync(join(stage, "electron"), { recursive: true });
const desktopPkg = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const sqlitePkgDir = join(root, "node_modules/better-sqlite3-multiple-ciphers");
const sqlitePkg = JSON.parse(readFileSync(join(sqlitePkgDir, "package.json"), "utf8"));
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify(
    {
      name: "kimi-work-legal",
      productName: "Kimi Work 法律版",
      version: desktopPkg.version,
      description: "Kimi Work 法律行业发行版",
      author: "中国软件国际",
      main: "electron/main.cjs",
      // 内核制品唯一的外部依赖（N-API 预编译）；其余全部打进单文件制品
      dependencies: { "better-sqlite3-multiple-ciphers": sqlitePkg.version },
    },
    null,
    2,
  ),
);
// 原生模块：只留 lib 与目标平台预编译二进制（node-addon-api 只在源码编译时用，运行时不需要）
const sqliteDest = join(stage, "node_modules/better-sqlite3-multiple-ciphers");
mkdirSync(join(sqliteDest, "prebuilds"), { recursive: true });
cpSync(join(sqlitePkgDir, "lib"), join(sqliteDest, "lib"), { recursive: true });
cpSync(join(sqlitePkgDir, "LICENSE"), join(sqliteDest, "LICENSE"));
cpSync(join(sqlitePkgDir, "prebuilds", `${target}.node`), join(sqliteDest, "prebuilds", `${target}.node`));
writeFileSync(join(sqliteDest, "package.json"), JSON.stringify({ ...sqlitePkg, dependencies: {}, devDependencies: {}, scripts: {} }, null, 2));

cpSync(join(desktop, "dist"), join(stage, "dist"), { recursive: true });
// 主进程：入口与本地模块、electron-updater 打成一个文件（electron 与原生模块 external）
const mainBuild = await build({
  metafile: true,
  entryPoints: [join(desktop, "electron/main.cjs")],
  outfile: join(stage, "electron/main.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node24",
  external: ["electron"],
  sourcemap: false,
  logLevel: "warning",
  legalComments: "none",
  ...(minify ? { minify: true, keepNames: true } : {}),
  // 试用构建：本次的解封密钥写进主进程制品（trial-mode.cjs 的 __KWL_TRIAL_SEAL__）
  ...(trial ? { define: { __KWL_TRIAL_SEAL__: JSON.stringify((trial.sealKey = randomBytes(32)).toString("base64")) } } : {}),
});
if (trial) {
  // 本机法律模型网关（utilityProcess）：网关与席位令牌代码打成一个文件
  await build({
    entryPoints: [join(desktop, "electron/trial-gateway.mjs")],
    outfile: join(stage, "electron/trial-gateway.bundle.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node24",
    external: ["electron"],
    sourcemap: false,
    logLevel: "warning",
    legalComments: "none",
  });
  const { sealTrialKey } = createRequire(import.meta.url)("../apps/desktop/electron/trial-mode.cjs");
  const cfg = { trial: true, label: "试用版", upstream_base: trial.upstreamBase, model: trial.model, ...(trial.expires ? { expires: trial.expires } : {}), sealed: sealTrialKey(trial.apiKey, trial.sealKey) };
  writeFileSync(join(stage, "electron/trial.json"), `${JSON.stringify(cfg, null, 2)}\n`);
  log(`试用构建：本机网关 → ${trial.upstreamBase}（${trial.model}）${trial.expires ? `，${trial.expires} 到期` : ""}；密钥已封装`);
}
for (const f of ["preload.cjs", "escrow-preload.cjs", "kernel.bundle.cjs"]) cpSync(join(desktop, "electron", f), join(stage, "electron", f));
// 恢复份额工具窗口（V55 G0⑤）：三个静态文件加设计令牌；窗口只加载这四个文件（electron/escrow-window.cjs）
cpSync(join(desktop, "electron/escrow-tool"), join(stage, "electron/escrow-tool"), { recursive: true });
cpSync(join(root, "packages/design-tokens/src/tokens.css"), join(stage, "electron/escrow-tool/tokens.css"));
// 第三方许可声明（第 62 批）：主进程 + 内核/解析/闸门制品按打包清单列出；渲染进程由 vite build.license 生成；
// 放在安装目录的 Resources/notices 下（用户可直接打开，不在 asar 里）
{
  const { renderNotices } = await import("./lib/third-party-notices.mjs");
  const km = join(desktop, "electron/.kernel-metafiles.json");
  if (!existsSync(km)) throw new Error("缺少内核打包清单 electron/.kernel-metafiles.json：先运行 build:kernel");
  const kmeta = JSON.parse(readFileSync(km, "utf8"));
  const mainNotice = renderNotices("Kimi Work 法律版 —— 应用与后台服务使用的第三方组件", [mainBuild.metafile], process.cwd());
  const kernelNotice = renderNotices("Kimi Work 法律版 —— 后台服务（内核、解析、出站闸门）使用的第三方组件", kmeta.metas, kmeta.cwd);
  // Agent 宿主嵌入的 Kimi Code（kap-embed，Apache-2.0）：按其构建清单列组件（许可原文在 runtime/kap-host/main.mjs 末尾）
  const kapInputs = JSON.parse(readFileSync(join(root, "packages/kap-host/vendor/kap-embed/inputs.json"), "utf8"));
  const kapNotice = renderNotices("Kimi Work 法律版 —— Agent 宿主（Kimi Code 私有嵌入，Apache-2.0）使用的第三方组件", [{ inputs: Object.fromEntries(kapInputs.map((x) => [x.file, 1])) }], root);
  const noticesDir = join(desktop, ".stage/notices");
  rmSync(noticesDir, { recursive: true, force: true });
  mkdirSync(noticesDir, { recursive: true });
  writeFileSync(join(noticesDir, "THIRD_PARTY_NOTICES.txt"), `${mainNotice.text}\n${kernelNotice.text}\n${kapNotice.text}`);
  const ui = join(desktop, "dist/third-party-licenses.md");
  if (!existsSync(ui)) throw new Error("缺少渲染进程许可清单 dist/third-party-licenses.md（vite build.license）");
  cpSync(ui, join(noticesDir, "THIRD_PARTY_NOTICES-界面.md"));
  for (const f of ["LICENSE", "LICENSES.chromium.html"]) {
    const src = join(root, "node_modules/electron/dist", f);
    if (existsSync(src)) cpSync(src, join(noticesDir, f === "LICENSE" ? "LICENSE.electron.txt" : f));
  }
  log(`第三方许可声明：主进程 ${mainNotice.count} 个、后台服务 ${kernelNotice.count} 个、Agent 宿主 ${kapNotice.count} 个组件${[...mainNotice.unknown, ...kernelNotice.unknown].length ? `（许可证未标注：${[...new Set([...mainNotice.unknown, ...kernelNotice.unknown])].join("、")}）` : ""}`);
}
// 随包运行时的期望摘要放进 asar（主进程按它核对 resources/runtime，见 runtime-paths.cjs trustedManifestFile）；
// 另记 asar.unpacked 里原生模块的摘要（内核进程装载它，asar 完整性不覆盖 unpacked；复核 B4-A01）
{
  const rm = JSON.parse(readFileSync(join(desktop, "runtime/runtime-manifest.json"), "utf8"));
  const rel = `node_modules/better-sqlite3-multiple-ciphers/prebuilds/${target}.node`;
  rm.unpacked = [{ path: rel, sha256: createHash("sha256").update(readFileSync(join(stage, rel))).digest("hex") }];
  writeFileSync(join(stage, "electron/runtime-manifest.json"), JSON.stringify(rm, null, 2));
}
for (const d of ["migrations", "lawdb", "tool-manifest", "skills"]) {
  if (!existsSync(join(desktop, "electron", d))) throw new Error(`缺少 electron/${d}：先运行内容构建`);
  cpSync(join(desktop, "electron", d), join(stage, "electron", d), { recursive: true });
}
// 随包内容的签名信封（第 8 批复核 S8A-01/02）：发布流程把本通道当前的 lawdb.release.json / skills.release.json 放进 KWL_CONTENT_RELEASE_DIR
// （dist-publish --bundled-out 生成）；逐个核对签名、通道与随包内容摘要，不符即中止。缺失时随包内容按 seq 0 计——
// 应用升级带来更新的随包内容时，本机仍会选用更旧的在线版本：开通在线更新（release.json 的 dist_base）的正式发布必须提供
{
  const relDir = process.env.KWL_CONTENT_RELEASE_DIR;
  const releaseCfg = existsSync(join(desktop, "electron/release.json")) ? JSON.parse(readFileSync(join(desktop, "electron/release.json"), "utf8")) : {};
  const channel = releaseCfg.dist_channel === "beta" ? "beta" : "stable";
  if (!relDir) {
    if (releaseCfg.dist_base) throw new Error("release.json 开通了在线内容更新（dist_base），但没有给出 KWL_CONTENT_RELEASE_DIR（随包内容的签名信封）");
    log("提示：未给出 KWL_CONTENT_RELEASE_DIR——随包法规库与方法模板不带签名信封（未开通在线更新时无影响）");
  } else {
    const { verifyChannelManifest, contentKeyId } = await import("../packages/content-dist/src/index.ts");
    const pub = JSON.parse(readFileSync(join(stage, "electron/lawdb/content-signing.pub.json"), "utf8")).publicKeyPem;
    const keys = new Map([[contentKeyId(pub), pub], ...(Array.isArray(releaseCfg.content_keys) ? releaseCfg.content_keys.map((k) => [contentKeyId(k), k]) : [])]);
    const want = {
      lawdb: JSON.parse(readFileSync(join(stage, "electron/lawdb/lawdb.manifest.json"), "utf8")).content_sha256,
      skills: JSON.parse(readFileSync(join(stage, "electron/skills/skills.manifest.json"), "utf8")).content_sha256,
    };
    for (const kind of ["lawdb", "skills"]) {
      const f = join(relDir, `${kind}.release.json`);
      if (!existsSync(f)) throw new Error(`KWL_CONTENT_RELEASE_DIR 缺少 ${kind}.release.json`);
      const v = verifyChannelManifest(JSON.parse(readFileSync(f, "utf8")), keys, { kind, channel, ignoreExpiry: true });
      if (!v.ok) throw new Error(`${kind}.release.json 核验失败：${v.reason}（通道须为 ${channel}）`);
      if (v.manifest.content_sha256 !== want[kind]) throw new Error(`${kind}.release.json 的内容摘要与随包内容不符`);
      cpSync(f, join(stage, "electron", kind, `${kind}.release.json`));
      log(`随包 ${kind} 信封：${channel} seq ${v.manifest.seq}`);
    }
  }
}
// 安装包上游与钉住集（审计 S5）：发布流程放置 electron/release.json；缺失时安装包只有本机能力（控制面缺失即退出模式）
if (existsSync(join(desktop, "electron/release.json"))) cpSync(join(desktop, "electron/release.json"), join(stage, "electron/release.json"));
else log("提示：未找到 electron/release.json——安装包不含中软云上游（只能用本机能力）；正式构建会在门禁处失败，开发或内部测试包请加 --dev-build");
// K9-1：v5 SDK 宿主已退役——暂存目录里不得出现它的制品或 SDK 入口（防止旧的本地构建产物被带进安装包）
for (const f of readdirSync(join(stage, "electron"))) if (/^agent-host/.test(f)) throw new Error(`暂存目录含已退役的 SDK 宿主制品：electron/${f}`);
if (readFileSync(join(stage, "electron/kernel.bundle.cjs"), "utf8").includes("createKimiHarness")) throw new Error("内核制品含已退役的 SDK 宿主入口（createKimiHarness）：先重新构建内核");
// 试用构建：暂存目录里不得出现明文密钥（封装失效或误把密钥文件放进来时中止）
if (trial) {
  const needle = Buffer.from(trial.apiKey, "utf8");
  const scan = (d) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) scan(p);
      else if (readFileSync(p).includes(needle)) throw new Error(`暂存目录含明文试用密钥：${p.slice(stage.length + 1)}`);
    }
  };
  scan(stage);
  trial.apiKey = null;
  log("试用构建：暂存目录未发现明文密钥");
}
// 第 54 批：给客户的安装包里不得出现构建机的用户目录（曾随 W 运行时的源码编译原生插件带进 /Users/<构建者>/…）
{
  const home = homedir();
  const needles = home && home.length > 3 ? [...new Set([home, home.split("\\").join("/")])].map((s) => Buffer.from(s, "utf8")) : [];
  const leaks = [];
  const scanHome = (d) => {
    if (!existsSync(d)) return;
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) scanHome(p);
      else if (needles.some((n) => readFileSync(p).includes(n))) (upstreamPrebuiltPath(p.slice(desktop.length + 1)) ? upstream : leaks).push(p.slice(desktop.length + 1));
    }
  };
  const upstream = [];
  for (const d of [stage, join(desktop, "runtime")]) scanHome(d);
  if (leaks.length) throw new Error(`安装包内容含构建机用户目录路径（${leaks.length} 个文件，例如 ${leaks.slice(0, 3).join("、")}）：先排除这些构建产物再打包`);
  if (upstream.length) log(`上游预编译原生包里出现与本机同名的用户目录（${upstream.length} 个文件，上游构建机路径，按锁文件核验过，不是本次构建带入）：${upstream.slice(0, 2).join("、")}`);
  log("安装包内容未发现构建机用户目录路径");
}
// 第 60 批安全加固（审计 11 文第 4 项）：通用秘密扫描——暂存目录与随包运行时全部文件，查私钥 PEM（带正文）、sk- 形态的模型 API Key、
// GitHub 令牌、AWS 访问密钥。命中即中止（安装包里不得有任何服务端秘密）；JWT 形态只提示（第三方库文档里常有示例）
{
  const hits = [];
  const jwt = [];
  const scanSecrets = (d) => {
    if (!existsSync(d)) return;
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) scanSecrets(p);
      else {
        const r = secretHits(readFileSync(p));
        if (r.fatal.length) hits.push(`${p.slice(desktop.length + 1)}（${r.fatal.join("、")}）`);
        if (r.jwt) jwt.push(p.slice(desktop.length + 1));
      }
    }
  };
  for (const d of [stage, join(desktop, "runtime")]) scanSecrets(d);
  if (hits.length) throw new Error(`安装包内容疑似含秘密（${hits.length} 个文件）：${hits.slice(0, 5).join("；")}——先查明来源并排除再打包`);
  if (jwt.length) log(`提示：${jwt.length} 个文件含 JWT 形态的字符串（多为第三方库示例），例如 ${jwt.slice(0, 2).join("、")}`);
  log("安装包内容未发现私钥、API Key 或访问令牌");
}

/**
 * 通用秘密形态（第 60 批）。纯函数（用例从源码取出单测）：fatal 为命中的形态名，jwt 表示含 JWT 形态字符串。
 * 先按字节找标记再对候选文件跑正则，大文件（随包 Node、OCR 模型）也很快。
 */
function secretHits(buf) {
  const markers = ["PRIVATE KEY-----", "sk-", "AKIA", "ghp_", "gho_", "ghs_", "ghu_", "ghr_", "github_pat_", "eyJ"];
  if (!markers.some((m) => buf.includes(m))) return { fatal: [], jwt: false };
  const t = buf.toString("latin1");
  const fatal = [];
  // 正文允许真换行或 JS/JSON 字符串里的 \n 转义（私钥常以 JSON 字符串形态夹带在制品里）
  if (/-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\\[rn]|\s)*(?:[A-Za-z0-9+/=\r\n]|\\[rn]){64,}/.test(t)) fatal.push("私钥 PEM");
  if (/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9][A-Za-z0-9_-]{31,}(?![A-Za-z0-9_-])/.test(t)) fatal.push("sk- 形态的 API Key");
  if (/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/.test(t)) fatal.push("GitHub 令牌");
  if (/(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/.test(t)) fatal.push("AWS 访问密钥");
  const jwtHit = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}/.test(t);
  return { fatal, jwt: jwtHit };
}

/**
 * 第 54 批（Windows 运行器实测）：@napi-rs/canvas-<平台> 是上游在 GitHub 运行器上预编译、按锁文件（package-lock / win-runtime.lock.json）
 * integrity 核验过的原生包，里面带上游构建机的路径（C:\Users\runneradmin\.cargo\…、/Users/runner/…）。在同名账户的运行器上构建时会与
 * 本机用户目录撞上——那不是本次构建带进去的，不算泄露。只豁免这一类，其余照旧失败。纯函数（用例从源码取出单测）。
 */
function upstreamPrebuiltPath(rel) {
  return /(^|[\\/])node_modules[\\/]@napi-rs[\\/]canvas-[a-z0-9-]+[\\/]/.test(String(rel));
}
log(`暂存完成 → ${stage}`);

/** 正式构建缺 release.json 时的失败原因（不缺或不是正式构建时为 null）。纯函数（用例从源码取出单测：apps/desktop/test/b46-client-polish.test.ts）。 */
function releaseMissingFailure(o) {
  if (o.hasRelease || o.trial || o.devBuild || o.pubDev || o.sign === "dev" || o.sign === "none") return null;
  return "正式构建缺少 apps/desktop/electron/release.json：先用 scripts/make-release-config.mjs --spec <规格文件> 生成（只含地址、钉住值与公钥，不含秘密），再重新打包；只做开发或内部测试包请加 --dev-build";
}

// 正式发布门禁（第 13 批，评审 Z4 P0-3）：放了 release.json 的安装包不得随包开发内容签名公钥、不得用测试代码签名证书——
// 只有 release.json 明确写 "test_build": true（CI 与内部测试）才放行
{
  const rel = existsSync(join(desktop, "electron/release.json")) ? JSON.parse(readFileSync(join(desktop, "electron/release.json"), "utf8")) : null;
  // 按公钥指纹识别开发公钥（复核 A-14/B13-O05）：随包公钥与 release.json 的每把 content_keys 都核，标记只作辅助。
  // 已知开发公钥 = 仓库登记表 ∪ 本机开发公钥 ∪ 构建内核时随包写下的清单（第 14 批第二轮复核 A 余项：原先只认构建机本机那一把）
  const { keyFp, knownDevFingerprints } = await import("./lib/dev-content-keys.mjs");
  const devFps = knownDevFingerprints(root);
  const fpFile = join(stage, "electron/lawdb/content-dev-fingerprints.json");
  if (existsSync(fpFile)) for (const f of JSON.parse(readFileSync(fpFile, "utf8"))) devFps.add(f);
  const bundledPub = JSON.parse(readFileSync(join(stage, "electron/lawdb/content-signing.pub.json"), "utf8"));
  const pubDev = bundledPub.dev === true || devFps.has(keyFp(bundledPub.publicKeyPem));
  const devExtra = (Array.isArray(rel?.content_keys) ? rel.content_keys : []).flatMap((k, i) => (typeof k === "string" && devFps.has(keyFp(k)) ? [i + 1] : []));
  if (rel && rel.test_build !== true) {
    if (pubDev) throw new Error("正式发布（release.json 未标 test_build）不得随包开发内容签名公钥：请用 KWL_CONTENT_SIGNING_PUB_FILE 给出生产公钥并重新构建内核");
    if (devExtra.length) throw new Error(`正式发布（release.json 未标 test_build）的 content_keys 第 ${devExtra.join("、")} 把是开发公钥`);
    if (sign === "dev" || (sign === "none" && !unsignedRelease)) throw new Error(`正式发布（release.json 未标 test_build）不得用 --sign ${sign}：须用正式代码签名证书（--sign env）${sign === "none" ? "；证书到位前的过渡出包须显式加 --unsigned-release" : ""}`);
    if (sign === "none") log("注意：--unsigned-release——正式发布内容信任（生产内容签名公钥、无开发公钥），但安装包未经操作系统代码签名（Windows SmartScreen 会提示、macOS 须“仍要打开”）；对外分发须附 SHA256SUMS 及其签名");
  } else if (unsignedRelease) throw new Error("--unsigned-release 只用于正式发布（release.json 未标 test_build）");
  if (pubDev) log("提示：随包的是开发内容签名公钥——本安装包只能用于测试");
  // 第 46 批（主文 §5-6）：正式构建（非试用、非测试包）必须带 release.json——缺了打出来的安装包要求控制面却没有地址，律师登录只会看到
  // “连不上中软服务”。测试包的判据：--dev-build、--sign dev|none，或随包开发内容公钥（CI 与本机开发打包都是这种）
  const missing = releaseMissingFailure({ hasRelease: !!rel, trial: !!trial, devBuild, sign, pubDev });
  if (missing) throw new Error(missing);
}

// ── 4. electron-builder ────────────────────────────────────────────────
const env = { ...process.env };
if (sign === "dev") {
  const dir = join(root, ".cache/dev-codesign");
  if (!existsSync(join(dir, "dev-codesign.pfx"))) run("node", ["scripts/dev-codesign.mjs"]);
  env.CSC_LINK = join(dir, "dev-codesign.pfx");
  env.CSC_KEY_PASSWORD = readFileSync(join(dir, "password.txt"), "utf8").trim();
  log("使用仅供测试的自签名证书签名（不能用于对外发布）");
} else if (sign === "none") {
  delete env.CSC_LINK;
  delete env.CSC_KEY_PASSWORD;
  env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
} else if (sign === "env") {
  if (!env.CSC_LINK && !env.WIN_CSC_LINK) throw new Error("--sign env 需要 CSC_LINK（或 WIN_CSC_LINK）与 CSC_KEY_PASSWORD");
} else throw new Error(`未知的 --sign ${sign}`);

// 平台开关与 --dir；试用安装包另起文件名（与正式安装包、更新源上的文件区分）。见 scripts/lib/package-targets.mjs
const builderArgs = electronBuilderArgs({ target, sign, trial: !!trial, dirOnly });
run("npx", builderArgs, { cwd: desktop, env });
log(`完成 → ${join(desktop, "release")}`);
