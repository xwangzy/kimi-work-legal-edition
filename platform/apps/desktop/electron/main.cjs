/**
 * Electron 主进程（方案 v5.0 第 4 篇 §3：窗口/托盘/更新/拉起内核；renderer 沙箱、
 * 上下文隔离、关闭页面 Node；界面与内核只经 IPC 通信）。
 *
 * v5：内核以 utilityProcess 内嵌运行（esbuild 单文件制品，目标 Node 24）；
 * renderer 经 preload 暴露的最小 IPC 调用内核 API（§15.2），本机事实都在内核。
 */
const { app, BrowserWindow, ipcMain, utilityProcess, safeStorage, session, dialog, protocol, Menu } = require("electron");
// 第 67 批（V41）：界面只有中文——原生日期框、数字框按中文区域显示（系统语言是英文时日期框会显示 mm/dd/yyyy）
app.commandLine.appendSwitch("lang", "zh-CN");
// 第 74 批 D4（A10 §4）：Windows 文字统一用灰度抗锯齿，不用 ClearType 彩色子像素。实机截图里同一窗口两种并存——侧栏、标题等直接画在不透明底上的字是
// 彩色子像素（边缘带橙 / 蓝色边），方法卡片等在合成层里的字退成灰度，粗细与锐度不一；macOS 与 Windows 11 自带的 Fluent 应用都是灰度。
if (process.platform === "win32") app.commandLine.appendSwitch("disable-lcd-text");
const { devToolsAllowed, appMenuTemplate } = require("./release-hardening.cjs");
const path = require("node:path");
const { createUrlPolicy } = require("./url-policy.cjs");
// 第 78 批：专业数据库授权页（系统浏览器）——只放行北大法宝、威科先行的授权请求本身（auth-browser.cjs）
const authBrowser = require("./auth-browser.cjs");
const { APP_INDEX_URL, handleAppProtocol, registerAppScheme } = require("./app-protocol.cjs");
const { createEscrowTool, rendererEscrowBlocked } = require("./escrow-window.cjs");
const { createUnsavedGuard } = require("./unsaved-guard.cjs");
const { resolveBundledRuntime, verifyRuntimeDigests, gateClosure } = require("./runtime-paths.cjs");
const { adoptDbKey, loadOrCreateDbKey, purgeOldDumps } = require("./secret-store.cjs");
const { quarantineUnreadable, unsealFailedCauses } = require("./unreadable-data.cjs");
const { planKeySlot, quarantineScope, validHandoffShape, keyFileOf, PENDING_WORKSPACE } = require("./key-slots.cjs");
const { createDepartedSweeper, noteHint: noteDepartedHint } = require("./departed-purge.cjs");
const { kernelChildEnv, loadReleaseConfig, applyEndpointProfile, OS_ENV_ALLOW } = require("./release-config.cjs");
const trialMode = require("./trial-mode.cjs");
const { reviewNoticeOf } = require("./review-notify.cjs");
const { initUpdater } = require("./updater.cjs");
const { parseSmokeArg, writeSmokeResult, SmokeFailure, sanitizeChildren, childrenFailure } = require("./smoke-io.cjs");
const { createIdentityRestart } = require("./identity-restart.cjs");
const { windowOptions, attachWindowState, scaleOfWindow } = require("./window-state.cjs");
const { createHandleStore, classifySaveTarget, resolveFileParams, acceptDroppedPath, insideAppData, safeSuggestedName, openableSaved, OPENABLE } = require("./file-dialogs.cjs");

const DEV_SERVER = process.env.ZR_DESKTOP_DEV_URL ?? `http://127.0.0.1:${process.env.KWL_DEV_WEB_PORT ?? 5173}`;

/**
 * 本机数据根（隐私安全增量评审 F1）：Windows 上一律放在 %LOCALAPPDATA%（不漫游），不放 %APPDATA%（Roaming）——
 * 律所启用漫游配置文件或文件夹重定向时，Roaming 下的内容会同步到域服务器：事项密文、DPAPI 包裹的数据库主密钥连同
 * 用户 DPAPI 主密钥一起离开这台电脑，“每台设备独立密钥”不再成立。Electron 的 userData（主密钥包裹文件、崩溃转储、
 * 渲染进程存储）同样改到本地目录；必须在 app ready 之前设置。其他平台沿用系统缺省（macOS 的 Application Support 不漫游）。
 */
const LOCAL_ROOT =
  process.platform === "win32" ? path.join(process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local"), "KimiWorkLegal") : null;
// 以点开头：律所标识（工作区目录名）只允许字母或数字开头，不会与之重名
if (LOCAL_ROOT) app.setPath("userData", path.join(LOCAL_ROOT, ".electron"));
// 非 Windows（macOS DMG）：显式 --user-data-dir 启动时，本机数据根随之放进该目录（Chromium 惯例：一个用户数据目录即一份独立档案，
// IT 验证与多档案隔离用）——否则数据根仍是系统应用数据目录，而主密钥包裹文件在新的 userData：新主密钥打不开旧数据，旧数据会被整体隔离。
// Windows 不受影响（userData 固定在 %LOCALAPPDATA%\KimiWorkLegal\.electron，--user-data-dir 不生效）
const DATA_DIR =
  LOCAL_ROOT ?? path.join(app.commandLine.hasSwitch("user-data-dir") ? app.getPath("userData") : app.getPath("appData"), "KimiWorkLegal");
const isDev = !app.isPackaged && process.env.ZR_DESKTOP_PROD !== "1";
// 应用协议 kwl://app/ 的特权须在 ready 之前登记（复核 B4-A03）
registerAppScheme(protocol);

let kernel = null;
let rpcSeq = 0;
const pendingRpc = new Map();
const listeners = new Set();

/**
 * 统一脱敏日志（v9.2 §3.6、调研 Y5 §5.2）：主进程不写日志文件、不用 console——只把事件码与字段交内核，由内核按登记表核验后单写；
 * 内核未就绪（或重启中）时暂存最多 50 条，就绪后补交。字段只放枚举、计数与错误码，绝不放 message、路径或用户名。
 */
const slog = (() => {
  const queued = [];
  return {
    event(code, fields) {
      const m = { type: "log.event", code, fields: fields || {} };
      if (kernel) {
        try {
          kernel.postMessage(m);
          return;
        } catch {}
      }
      if (queued.length < 50) queued.push(m);
    },
    flush() {
      while (kernel && queued.length) kernel.postMessage(queued.shift());
    },
  };
})();
/** 异常只取构造器名与错误码（与 @zr-legal/safe-log 的 errFields 同口径；内核会再核验一次）。 */
function errFields(e) {
  const out = {};
  if (e && typeof e === "object") {
    if (typeof e.name === "string" && /^(?:[A-Z][A-Za-z0-9]{0,40}(?:Error|Exception)|Error)$/.test(e.name)) out.err_name = e.name;
    if (typeof e.code === "string" && /^(?:E[A-Z0-9]{2,20}|ERR_[A-Z0-9_]{1,60}|[a-z][a-z0-9_]{1,47})$/.test(e.code)) out.err_code = e.code;
  }
  return out;
}

/**
 * 数据库主密钥（§5.1；隐私安全审查 P0-2）：经 safeStorage（Windows DPAPI）包裹落盘，解封后一次性交付内核、本进程随即置 null。
 * 安装包形态 safeStorage 不可用即拒绝启动；解封失败绝不覆盖密钥文件（secret-store.cjs）。
 */
/**
 * 第 68 批（D-294）：当前账号档案的密钥格（key-slots.cjs）。每次拉起内核前重新判定；“采用恢复的主密钥”与“移到一边”都只作用于这一格。
 * 切换账号的一次性交接（含会话令牌）只在内存里放到下一次 kernel.init，交出即清空。
 */
let keyPlan = null;
let pendingHandoff = null;
function currentKeyFile() {
  return keyPlan ? keyPlan.file : path.join(app.getPath("userData"), "ledger-key");
}

async function loadDbKey() {
  try {
    keyPlan = planKeySlot({ dataDir: DATA_DIR, userDataDir: app.getPath("userData") });
  } catch {
    slog.event("MAIN_KEY_SLOT_FAILED", { reason: "rename_failed" });
    return { ok: false, code: "slot_failed", message: "无法整理本机账号的数据库密钥文件" };
  }
  if (keyPlan.adopted) slog.event("MAIN_KEY_SLOT_ADOPTED", {});
  // 新起的待激活密钥打不开旧的待激活占位工作区（那是用别的密钥建的）：先清掉占位工作区（只有空账本与暂存，不含案件数据）
  if (keyPlan.freshPending) {
    const fs = require("node:fs");
    const pending = path.join(DATA_DIR, PENDING_WORKSPACE);
    // 第 72 批（Windows 实机）：先改名挪开（一次系统调用；隐藏的待删目录由内核启动后在后台删，见 onboarding.ts removePendingWorkspace），
    // 改名不成再同步删——Windows 上占位区删不掉时同步重试要白等数秒
    let moved = false;
    if (fs.existsSync(pending)) {
      try {
        fs.renameSync(pending, path.join(DATA_DIR, `.pending-trash-${Date.now().toString(36)}-${require("node:crypto").randomBytes(3).toString("hex")}`));
        moved = true;
      } catch {}
    }
    if (!moved) {
      try {
        fs.rmSync(pending, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // 删不掉：内核打开占位账本失败会如实报错，下次启动再删
      }
    }
  }
  const r = await loadOrCreateDbKey({ safeStorage, file: keyPlan.file, packaged: app.isPackaged });
  if (!r.ok) return r;
  if (r.warning) slog.event("MAIN_DBKEY_DEV_PLAINTEXT", {});
  return r;
}

/**
 * 主密钥解封失败（v9.3 主文 §9 第 7 项，复核 R2B-10）：给“退出 / 用恢复包恢复”。后者再确认一次，把打不开的数据改名到
 * `<数据根>/.unreadable-<时刻>/`（unreadable-data.cjs，不删除）后返回 true——调用方重新拉起内核：没有主密钥文件即生成新的，
 * 没有激活记录即以待激活模式启动，激活页直接打开“从备份恢复”（内核报告 set_aside）。
 */
async function offerSetAsideAndRestore(keyResult) {
  const first = await dialog.showMessageBox({
    type: "error",
    title: "无法打开本机加密数据",
    message: "本机案件数据的密钥无法解开",
    detail:
      `${unsealFailedCauses()}应用没有做任何改动。\n\n` +
      "如果你有恢复包、恢复码和备份（设置 → 本机与安全 → 恢复与备份里生成的那些），可以选“用恢复包恢复”。拿不准时请先退出，联系所内 IT。\n\n" +
      `技术信息：${keyResult.code}`,
    buttons: ["退出", "用恢复包恢复…"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (first.response !== 1) return false;
  const second = await dialog.showMessageBox({
    type: "warning",
    title: "用恢复包恢复",
    message: "先把打不开的数据移到一边，再从备份恢复",
    detail:
      `这台电脑上打不开的数据不会删除，会移到：\n${path.join(DATA_DIR, ".unreadable-<时刻>")}\n是否保留、何时清理由所内 IT 决定。\n\n` +
      "接下来需要：恢复包文件、恢复码、备份所在的移动硬盘或文件夹。",
    buttons: ["取消", "移到一边并恢复"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (second.response !== 1) return false;
  const r = quarantineUnreadable({ dataDir: DATA_DIR, keyFile: currentKeyFile(), only: keyPlan ? quarantineScope(keyPlan, DATA_DIR) : null });
  if (r.ok) {
    slog.event("MAIN_DATA_SET_ASIDE", { code: "ok", moved: r.moved.length });
    return true;
  }
  slog.event("MAIN_DATA_SET_ASIDE_FAILED", { code: r.code, moved: r.moved.length });
  dialog.showErrorBox(
    "没能把数据移到一边",
    `已移动 ${r.moved.length} 项，其余保持原样；应用不会继续。请联系所内 IT 手工处理（数据目录：${DATA_DIR}）。\n\n技术信息：${r.code}`,
  );
  return false;
}

/**
 * 随包运行时（安装包形态）：Node 26、可信 rg、W 执行域、Agent 宿主、出站闸门都在 resources/runtime/，
 * 摘要核验通过才拉起内核；任何一项不成立即显示修复指引，绝不回落到 PATH 上的 node（runtime-paths.cjs）。
 * 开发形态可用 ZR_DESKTOP_RUNTIME_DIR 指向 scripts/build-runtime.mjs 的输出做本机验证。
 */
function bundledRuntime() {
  const root = app.isPackaged ? path.join(process.resourcesPath, "runtime") : process.env.ZR_DESKTOP_RUNTIME_DIR;
  if (!root) return { ok: true, env: {} };
  // 安装包：期望摘要取 asar 内的清单副本（package-desktop.mjs 暂存时放入；asar 受完整性熔断保护）
  return resolveBundledRuntime(
    root,
    app.isPackaged ? { trustedManifestFile: path.join(__dirname, "runtime-manifest.json"), unpackedRoot: path.join(process.resourcesPath, "app.asar.unpacked") } : {},
  );
}

/**
 * 后台核对随包运行时全部文件的摘要（复核 B4-A01）：启动时只同步核对入口摘要与全部文件的存在和大小，这里补上依赖闭包、
 * 原生模块、wasm 与模型的内容比对。发现不符即有序关闭内核并显示修复指引（与启动时“运行时损坏”同一口径）。
 */
let runtimeDigests = null;
let runtimeManifest = null;
/** 全量摘要核验已通过（开发形态没有随包运行时，视为通过）。内核在此之前不拉起随包子进程（KWL_RUNTIME_VERIFY_PENDING）。 */
let runtimeVerifiedOk = !app.isPackaged;
/**
 * 出站闸门自己的文件（它的 Node 与入口，约 105 MB）已核对通过（第 64 批）：闸门可以先于全量核对拉起。
 * 根因：登录页的注册策略与验证码都经闸门取，而全量核对在 Windows 上要逐个读完 3,665 个文件、约 680 MB（首启叠加杀毒扫描），
 * 此前闸门要等全量核对结束——首启的登录页因此先只显示邮箱登录，几十秒后才出现验证码登录。
 */
let gateVerifiedOk = !app.isPackaged;
const runtimeVerifyStartedAt = Date.now();
function sendRuntimeVerified() {
  if (!kernel) return;
  try {
    if (runtimeVerifiedOk) kernel.postMessage({ type: "kernel.runtime_verified" });
    else if (gateVerifiedOk) kernel.postMessage({ type: "kernel.runtime_verified", scope: "gate" });
  } catch {
    // 内核正在退出：重新就绪时再发
  }
}
function verifyRuntimeInBackground(manifest) {
  if (!app.isPackaged || !manifest) return Promise.resolve([]);
  const first = gateClosure(manifest);
  runtimeDigests ??= verifyRuntimeDigests(path.join(process.resourcesPath, "runtime"), manifest, {
    first,
    onFirst: () => {
      gateVerifiedOk = true;
      slog.event("MAIN_RUNTIME_VERIFIED", { scope: "gate", files: first.length, ms: Date.now() - runtimeVerifyStartedAt });
      sendRuntimeVerified();
    },
  })
    .then((problems) => {
      if (problems.length === 0) slog.event("MAIN_RUNTIME_VERIFIED", { scope: "all", files: Array.isArray(manifest.all) ? manifest.all.length : 0, ms: Date.now() - runtimeVerifyStartedAt });
      return problems;
    })
    .catch((e) => [`核验出错：${e && e.message ? e.message : e}`]);
  return runtimeDigests;
}

/**
 * 安装后冒烟（Windows CI 与 IT 部署核验）：`KWL_SMOKE=1 KimiWorkLegal.exe --kwl-smoke=<结果文件>`——启动后核验随包运行时、解封数据库主密钥、
 * 等内核就绪、调用 kernel.status、等界面真正渲染、逐个真拉起随包子进程（checks.children，第 52 批），把结果（不含任何事项内容与密钥，错误只写代码）写入一个新文件后退出；退出码 0 = 全部通过、
 * 2 = 已有实例在运行。入口与路径限制见 smoke-io.cjs（复核 B4-A08）。冒烟会在本账户真实数据目录上启动一次内核。
 */
const smoke = (() => {
  const { out, problem } = parseSmokeArg(process.argv, process.env);
  if (problem) slog.event("MAIN_SMOKE_FAILED", { reason: "arg_rejected" });
  let onReady = null;
  const ready = new Promise((r) => (onReady = r));
  // 冒烟期间内核崩溃/退出：立即失败并给出与"挂起超时"区分开的错误码（kernel.fatal 的 message 可能含路径，只写码不外带）
  let onFail = null;
  const failed = new Promise((_, rej) => (onFail = rej));
  failed.catch(() => {});
  return { out, rejected: Boolean(problem), ready, failed, kernelReady: (msg) => onReady && onReady(msg), kernelFailed: (code) => onFail && onFail(new SmokeFailure(code)) };
})();

async function runSmoke(win) {
  const fs = require("node:fs");
  const result = { ok: false, started_at: new Date().toISOString(), packaged: app.isPackaged, version: app.getVersion(), checks: {} };
  const timeout = (ms, what) => new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} 超时`)), ms));
  try {
    result.checks.runtime = restart.runtimeEnv ? "ok" : "missing";
    await Promise.race([smoke.ready, smoke.failed, timeout(120_000, "内核就绪")]).catch((e) => {
      if (e instanceof SmokeFailure) throw e;
      throw new SmokeFailure("kernel_ready_timeout");
    });
    result.checks.kernel_ready = "ok";
    const st = await Promise.race([
      new Promise((resolve) => {
        const id = ++rpcSeq;
        pendingRpc.set(id, resolve);
        kernel.postMessage({ id, method: "kernel.status", params: {} });
      }),
      timeout(30_000, "kernel.status"),
    ]).catch(() => null);
    if (!st || st.ok !== true) throw new SmokeFailure("kernel_status_failed");
    const s = st.result;
    result.checks.kernel_status = { ocr_available: s.ocr.available, egress_gate: Boolean(s.egress_gate), sole_exit: s.egress_gate && s.egress_gate.sole_exit, control_plane_mode: s.control_plane && s.control_plane.mode, lawdb: s.lawdb_package ? "ok" : "missing", onboarding: s.onboarding ? s.onboarding.mode : "activated", content_key: s.content_key };
    if (!s.ocr.available) throw new SmokeFailure("ocr_unavailable");
    await Promise.race([win.webContents.isLoading() ? new Promise((r) => win.webContents.once("did-finish-load", r)) : Promise.resolve(), timeout(60_000, "界面加载")]).catch(() => {
      throw new SmokeFailure("renderer_load_timeout");
    });
    result.checks.renderer_loaded = "ok";
    // 界面真正渲染（复核 B4-A03）：HTML 加载完成不代表脚本跑起来了（模块脚本被拦截时页面空白但 did-finish-load 照样触发）
    let mounted = 0;
    for (let i = 0; i < 40 && mounted === 0; i++) {
      mounted = Number(await win.webContents.executeJavaScript("document.getElementById('root')?.childElementCount ?? 0").catch(() => 0)) || 0;
      if (mounted === 0) await new Promise((r) => setTimeout(r, 250));
    }
    if (mounted === 0) throw new SmokeFailure("renderer_not_mounted"); // 页面空白：脚本未能加载
    result.checks.renderer_mounted = "ok";
    // 越过启动占位（复核 R2B-24 / B13-K01）：启动占位页也“有子节点”——要等到激活页或主界面之一真正出现。
    // 第 46 批起未开通电脑的缺省激活页是“登录 / 注册”（.auth-seg，没有 .activate-title）：只认标题时全新安装的冒烟必报 ui_boot_stuck
    let booted = false;
    for (let i = 0; i < 240 && !booted; i++) {
      // 第 64 批：登录页改为整窗外壳（data-auth-page = activate / relogin），首屏可能是“正在取得登录方式”的骨架——同样算界面已起来
      booted = (await win.webContents.executeJavaScript("!!document.querySelector('.activate-title, .auth-seg, .shell, [data-auth-page=\"activate\"], [data-auth-page=\"relogin\"]') && !document.querySelector('.activate[aria-busy=\"true\"]')").catch(() => false)) === true;
      if (!booted) await new Promise((r) => setTimeout(r, 250));
    }
    if (!booted) throw new SmokeFailure("ui_boot_stuck");
    result.checks.ui_boot = "ok";
    // 随包运行时全部文件的摘要（复核 B4-A01）：冒烟里同步等结果
    const digestProblems = await verifyRuntimeInBackground(runtimeManifest);
    if (digestProblems.length) {
      result.problems = digestProblems.slice(0, 10);
      throw new SmokeFailure("runtime");
    }
    result.checks.runtime_digests = app.isPackaged ? "ok" : "skipped";
    // 随包子进程逐个真拉起（第 52 批；偏离 D-215 的验证缺口）：上面 kernel_status.egress_gate 只说明闸门对象存在——闸门按需拉起，
    // 进程从未拉起也报 true。摘要核验通过后（内核此时已收到 kernel.runtime_verified）请内核经产品同一路径拉起闸门、解析进程、
    // Agent 宿主与 W 执行域，任何一项不是 ok 即失败。只记结果码
    const childReply = await Promise.race([
      new Promise((resolve) => {
        const id = ++rpcSeq;
        pendingRpc.set(id, resolve);
        kernel.postMessage({ type: "kernel.child_selftest", id });
      }),
      timeout(240_000, "子进程自检"),
    ]).catch(() => null);
    if (!childReply || childReply.ok !== true) throw new SmokeFailure("child_selftest_failed");
    result.checks.children = sanitizeChildren(childReply.result);
    const childFailed = childrenFailure(result.checks.children);
    if (childFailed) throw new SmokeFailure(childFailed);
    result.checks.renderer_external_requests_blocked = rendererNet.blocked;
    result.ok = true;
  } catch (e) {
    result.error = e instanceof SmokeFailure ? e.smokeCode : "internal";
    slog.event("MAIN_SMOKE_FAILED", { reason: result.error });
  }
  result.finished_at = new Date().toISOString();
  let wrote = true;
  try {
    writeSmokeResult(smoke.out, result);
  } catch (e) {
    wrote = false;
    slog.event("MAIN_SMOKE_FAILED", { reason: "write_result" });
  }
  // 有序关闭内核及其子进程后再退出：CI 用 Start-Process -Wait 等整棵进程树（复核 B4-A18）
  await stopKernel();
  app.exit(!wrote ? 3 : result.ok ? 0 : 1);
}

/** 随 asar 的发布配置（上游、钉住集、更新源与发布公钥）：安装包形态读取一次，开发形态为 null。 */
let releaseCached;
function releaseConfig() {
  if (releaseCached !== undefined) return releaseCached;
  releaseCached = null;
  if (app.isPackaged) {
    releaseCached = loadReleaseConfig(path.join(__dirname, "release.json"));
    if (releaseCached.problems.length) slog.event("MAIN_RELEASE_CONFIG_PROBLEM", { count: releaseCached.problems.length });
    // 签名的云端地址配置（偏离 D-213）：release.json 带验签公钥时，读本机数据目录下的 cloud-endpoints.json；验不过即沿用随包地址
    // 防回滚（D-217）：生效过的配置原样存在 cloud-endpoints.applied.json；更早的、同 seq 不同内容的、验不过的配置都不生效，继续用已生效的那份
    const appliedFile = path.join(DATA_DIR, "cloud-endpoints.applied.json");
    const ep = applyEndpointProfile(releaseCached, path.join(DATA_DIR, "cloud-endpoints.json"), appliedFile);
    if (ep.problems.length) slog.event("MAIN_ENDPOINT_PROFILE_PROBLEM", { count: ep.problems.length });
    if (ep.applied) slog.event("MAIN_ENDPOINT_PROFILE_APPLIED", { seq: ep.applied.seq, source: ep.applied.source });
    if (ep.persist) {
      try {
        const tmp = `${appliedFile}.tmp-${process.pid}`;
        require("node:fs").writeFileSync(tmp, ep.persist, { mode: 0o600 });
        require("node:fs").renameSync(tmp, appliedFile);
      } catch {
        slog.event("MAIN_ENDPOINT_PROFILE_PROBLEM", { count: 1 });
      }
    }
    releaseCached = ep.release;
  }
  return releaseCached;
}

/**
 * 试用构建（trial-mode.cjs，偏离 D-160）：asar 里有 trial.json 才是试用版；正式构建（有 release.json）不会同时带它。
 * 本机法律模型网关以 utilityProcess 运行，主进程解封 MaaS 密钥后经进程消息交给它；内核只拿到回环地址与席位令牌。
 */
let trialCached;
function trialConfig() {
  if (trialCached !== undefined) return trialCached;
  trialCached = null;
  if (app.isPackaged) {
    const r = trialMode.loadTrialConfig(path.join(__dirname, "trial.json"));
    if (r && r.problems.length) slog.event("MAIN_TRIAL_CONFIG_PROBLEM", { count: r.problems.length });
    if (r && r.config) trialCached = r.config;
  }
  return trialCached;
}
const trialGw = { proc: null, info: null, port: 0, seatPrivateKeyPem: null, starting: null, exits: [], warned: false };
function startTrialGateway() {
  const cfg = trialConfig();
  if (!cfg) return Promise.resolve(null);
  if (trialGw.info) return Promise.resolve(trialGw.info);
  if (trialGw.starting) return trialGw.starting;
  trialGw.seatPrivateKeyPem ??= require("node:crypto").generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  trialGw.starting = new Promise((resolve) => {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (OS_ENV_ALLOW.has(k.toUpperCase()) && typeof v === "string") env[k] = v;
    const meterDir = path.join(DATA_DIR, ".trial-gateway");
    try {
      require("node:fs").mkdirSync(meterDir, { recursive: true });
    } catch {}
    let apiKey;
    try {
      apiKey = cfg.unseal();
    } catch {
      slog.event("MAIN_TRIAL_GATEWAY_FAILED", { code: "unseal" });
      resolve(null);
      return;
    }
    const p = utilityProcess.fork(path.join(__dirname, "trial-gateway.bundle.cjs"), [], { env, stdio: "ignore", serviceName: "Kimi Work Legal Trial Gateway" });
    trialGw.proc = p;
    let settled = false;
    const done = (info) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      trialGw.starting = null;
      trialGw.info = info;
      resolve(info);
    };
    const timer = setTimeout(() => {
      slog.event("MAIN_TRIAL_GATEWAY_FAILED", { code: "timeout" });
      try {
        p.kill();
      } catch {}
      done(null);
    }, 20_000);
    p.on("message", (m) => {
      if (m && m.type === "ready" && Number.isInteger(m.port) && typeof m.seatToken === "string") {
        trialGw.port = m.port;
        slog.event("MAIN_TRIAL_GATEWAY_READY", {});
        done({ port: m.port, seatToken: m.seatToken });
      } else if (m && m.type === "failed") {
        slog.event("MAIN_TRIAL_GATEWAY_FAILED", { code: m.code === "port_in_use" ? "port_in_use" : m.code === "start_failed" ? "start_failed" : "other" });
        done(null);
      }
    });
    p.on("exit", () => {
      if (trialGw.proc === p) {
        trialGw.proc = null;
        trialGw.info = null;
      }
      done(null);
      if (appExiting) return;
      // 意外退出：同一端口、同一席位私钥重新拉起（内核手里的令牌与地址仍有效）；2 分钟内超过 5 次即停止
      const now = Date.now();
      trialGw.exits = trialGw.exits.filter((t) => now - t < 120_000);
      trialGw.exits.push(now);
      slog.event("MAIN_TRIAL_GATEWAY_EXIT", { recent: trialGw.exits.length });
      if (trialGw.exits.length <= 5) setTimeout(() => void startTrialGateway(), 1_000);
    });
    p.postMessage({
      type: "init",
      apiKey,
      upstreamBase: cfg.upstreamBase,
      model: cfg.model,
      seatPrivateKeyPem: trialGw.seatPrivateKeyPem,
      tenant: trialMode.TRIAL_TENANT,
      meterFile: path.join(meterDir, "meter.jsonl"),
      port: trialGw.port,
    });
    apiKey = null;
  });
  return trialGw.starting;
}
function stopTrialGateway() {
  const p = trialGw.proc;
  trialGw.proc = null;
  trialGw.info = null;
  if (p) {
    try {
      p.kill();
    } catch {}
  }
}

/** 自动更新状态（W7）：界面横幅据此提示“新版本已就绪，重启后生效”；不强制重启、不打断进行中的任务。 */
const updateState = { handle: null, last: { state: "idle" } };
function startUpdater() {
  updateState.handle = initUpdater({
    app,
    session,
    release: releaseConfig(),
    // 更新链的告警与失败只记事件码（消息文字可能含网址与路径，丢弃；复核 S5A-06）
    log: { warn: () => slog.event("MAIN_UPDATE_WARN", {}), error: () => slog.event("MAIN_UPDATE_FAILED", {}) },
    onStatus: (st) => {
      updateState.last = st;
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "update.status", ...st });
    },
  });
}

/** 内核意外退出后的自动恢复：退避 1、2、4、8、16 秒；2 分钟内超过 5 次即停止并提示（避免反复崩溃损坏数据）。 */
const restart = { times: [], timer: null, quitting: false, runtimeEnv: null };

/**
 * 内核原始输出的取证位置：冒烟形态写结果文件旁的 <out>.kernel.log；第 54 批（Windows 安装包真实联调：入组批准后按新身份重启内核
 * 反复崩溃，本机日志由内核写、内核死了就什么都没有）起，**测试包**（release.json test_build）在 IT / CI 用环境变量
 * KWL_DIAG_KERNEL_LOG 指定的绝对路径追加同样内容。正式包、开发形态一律不开（错误文本可能含安装路径与用户名，绝不进用户数据根）。
 */
function kernelDiagFile() {
  if (smoke.out) return `${smoke.out}.kernel.log`;
  const f = process.env.KWL_DIAG_KERNEL_LOG;
  if (!f || !path.isAbsolute(f) || !app.isPackaged) return null;
  const rel = releaseConfig();
  if (!rel || rel.testBuild !== true) return null;
  if (insideAppData(f, [DATA_DIR, app.getPath("userData")])) return null;
  return f;
}

/**
 * 第 74 批（V48，D-325）：已锁定的团队档案的签名核对（departed-purge.cjs）。核对进程 = 同一个内核制品，kernel.init 带 departedCheck、
 * 只交那个档案自己的数据库主密钥；它只取一次签名设备目录（与常规同步同一条控制面通道）、按结果清除那个工作区后退出；结果 purged 时这里删掉它的密钥包裹。
 */
let departedDueAt = 0;
let departedTimer = null;
const departedSweeper = createDepartedSweeper({
  dataDir: DATA_DIR,
  get userDataDir() {
    return app.getPath("userData");
  },
  now: () => Date.now(),
  loadKey: async (slot) => {
    const r = await loadOrCreateDbKey({ safeStorage, file: keyFileOf(app.getPath("userData"), slot), packaged: app.isPackaged });
    return r.ok ? (r.key ?? undefined) : null;
  },
  spawnCheck: (o) => spawnDepartedCheck(o),
  log: (outcome, current) => slog.event("MAIN_DEPARTED_CHECK", { outcome, current }),
});
function spawnDepartedCheck({ workspace, dbKey, allowCurrent }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = utilityProcess.fork(path.join(__dirname, "kernel.bundle.cjs"), [], {
        env: kernelChildEnv({ packaged: app.isPackaged, isDev, processEnv: process.env, release: releaseConfig(), trialEnv: null, paths: { dataDir: DATA_DIR, gateEntry: path.join(__dirname, "egress-gate.bundle.mjs"), kapEntry: path.join(__dirname, "kap-host.bundle.mjs") }, appVersion: app.getVersion(), runtimeEnv: restart.runtimeEnv }),
        stdio: "ignore",
      });
    } catch {
      return resolve(null);
    }
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child.kill();
      } catch {}
      resolve(r);
    };
    const timer = setTimeout(() => finish(null), 90_000);
    child.on("message", (m) => {
      if (m && m.type === "kernel.departed_check" && m.result && typeof m.result === "object") finish(m.result);
    });
    child.on("exit", () => finish(null));
    child.postMessage({ type: "kernel.init", ...(dbKey ? { dbKey } : {}), keySlot: "profile", departedCheck: { workspace, allow_current: allowCurrent === true } });
    // 随包运行时核对：闸门的那一部分通过了才放行它拉起闸门（与正常内核同一口径）
    try {
      if (runtimeVerifiedOk) child.postMessage({ type: "kernel.runtime_verified" });
      else if (gateVerifiedOk) child.postMessage({ type: "kernel.runtime_verified", scope: "gate" });
    } catch {}
  });
}
/** 别的档案的核对（不含当前打开的）：内核就绪后 90 秒一次、之后每 6 小时；冒烟形态与退出中不做。 */
function scheduleDepartedSweep(delayMs) {
  if (smoke.out || appExiting) return;
  if (departedTimer) clearTimeout(departedTimer);
  departedTimer = setTimeout(() => {
    departedTimer = null;
    void departedSweeper.sweep({ current: false }).catch(() => []).finally(() => scheduleDepartedSweep(6 * 3600_000));
  }, delayMs);
  departedTimer.unref?.();
}
/** 拉起正常内核之前：当前档案到了核对时间就先核对（确认满 30 天才清除）；别的核对还在跑时先等它（同一时刻只开一个档案的账本）。 */
async function departedPreStart() {
  if (smoke.out) return;
  try {
    await departedSweeper.busy();
    await departedSweeper.sweep({ current: true });
  } catch {
    // 核对出错不挡启动：资料仍锁定，下次再核对
  }
}

/** 第 72 批：最近一次 fork 内核的时刻（MAIN_KERNEL_READY 的耗时从这里算）。 */
let kernelForkedAt = Date.now();
async function startKernel() {
  const bundle = path.join(__dirname, "kernel.bundle.cjs");
  // 第 74 批（D-325）：当前打开的是已锁定、到期的团队档案时，拉起正常内核之前先为它核对签名的离开信号（确认满 30 天才清除）
  await departedPreStart();
  // 出站闸门（v9 第 04 篇 §5.1：独立进程、唯一出口；内核按需拉起）
  const gateEntry = path.join(__dirname, "egress-gate.bundle.mjs");
  // 以下缺省入口只用于开发形态；安装包形态的闸门与 Agent 宿主入口只来自核验过的随包运行时（release-config.cjs，复核 B4-A20）。
  // Agent 宿主（kap-host，v9 默认引擎）：开发形态从源码拉起（Node 26 原生剥离类型）
  const kapEntry = isDev ? path.join(__dirname, "../../../packages/kap-host/src/main.ts") : path.join(__dirname, "kap-host.bundle.mjs");
  const tKey = Date.now();
  const keyResult = await loadDbKey();
  const keyMs = Date.now() - tKey;
  if (!keyResult.ok) {
    if (smoke.out) {
      try {
        writeSmokeResult(smoke.out, { ok: false, error: "db_key", code: keyResult.code });
      } catch {}
      restart.quitting = true;
      app.exit(1);
      return;
    }
    // 不以明文库启动、不覆盖密钥：给出律师与 IT 都能照做的说明
    if (keyResult.code === "unseal_failed" && (await offerSetAsideAndRestore(keyResult))) return startKernel();
    if (keyResult.code !== "unseal_failed")
      dialog.showErrorBox(
        "无法打开本机加密数据",
        keyResult.code === "unavailable"
          ? "Windows 的数据保护服务当前不可用，应用无法加密保存您的案件数据，因此不会启动。\n\n请重新启动电脑后再试；若仍出现，请联系所内 IT。"
          : `应用无法在这台电脑上保存数据库密钥，因此不会启动。请检查磁盘空间与权限后再试；若仍出现，请联系所内 IT。\n\n技术信息：${keyResult.code}`,
      );
    restart.quitting = true;
    app.quit();
    return;
  }
  let dbKey = keyResult.key;
  // 安装包形态：上游地址与钉住集只认随包的 release.json（审计 S5）；内核环境按白名单构造、数据目录与入口写定（复核 B3-A02、C-A15）
  const release = releaseConfig();
  // 试用构建：先拉起本机网关（失败也照常拉起内核：界面可用，任务会提示 AI 服务不可用），只提示一次
  let trialEnv = null;
  if (trialConfig()) {
    const gw = trialMode.trialExpired(trialConfig()) ? null : await startTrialGateway();
    trialEnv = trialMode.trialKernelEnv(gw);
    if (!gw && !trialGw.warned && !smoke.out) {
      trialGw.warned = true;
      dialog.showErrorBox(
        "试用版暂时连不上 AI 服务",
        trialMode.trialExpired(trialConfig())
          ? `本试用版已于 ${trialConfig().expires} 到期，AI 功能已停用。请联系提供试用的同事获取新版本。`
          : "本机的 AI 转发服务没有启动成功，案件材料与文书仍可正常查看。请关闭应用后重新打开；仍不行请联系提供试用的同事。",
      );
    }
  }
  kernelStopped = false;
  const tFork = Date.now();
  kernelForkedAt = tFork;
  kernel = utilityProcess.fork(bundle, [], {
    env: kernelChildEnv({
      packaged: app.isPackaged,
      isDev,
      processEnv: process.env,
      release,
      trialEnv,
      paths: { dataDir: DATA_DIR, gateEntry, kapEntry },
      appVersion: app.getVersion(),
      runtimeEnv: restart.runtimeEnv,
    }),
    // 内核 stdout/stderr 进内存环形缓冲（上限 16KB）：内核崩溃在 asar 加载期只有这里可见——
    // 仅冒烟形态（KWL_SMOKE）在内核死亡时把它写到结果文件旁的 <out>.kernel.log 供 CI 取证
    // （错误文本可能含安装路径与用户名：只落在 runner/IT 提供的临时位置，绝不进用户数据根）
    stdio: ["ignore", "pipe", "pipe"],
  });
  const kernelOutRing = [];
  let kernelOutBytes = 0;
  for (const s of [kernel.stdout, kernel.stderr]) {
    if (!s) continue;
    s.on("data", (c) => {
      kernelOutRing.push(c);
      kernelOutBytes += c.length;
      while (kernelOutBytes > 16 * 1024 && kernelOutRing.length > 1) kernelOutBytes -= kernelOutRing.shift().length;
    });
  }
  const dumpKernelOutput = () => {
    const f = kernelDiagFile();
    if (!f || kernelOutRing.length === 0) return;
    try {
      require("node:fs").appendFileSync(f, kernelOutRing.join(""));
    } catch {}
    kernelOutRing.length = 0;
  };
  // 一次性交付数据库主密钥（内核等待 kernel.init 后启动），主进程随即清除
  // 第 68 批：同时交密钥格与切换账号的一次性交接（交出即清空）
  const handoff = pendingHandoff;
  pendingHandoff = null;
  kernel.postMessage({ type: "kernel.init", ...(dbKey ? { dbKey } : {}), keySlot: keyPlan ? keyPlan.kind : "legacy", ...(handoff ? { handoff } : {}) });
  dbKey = null;
  // 第 72 批（A1 §2.4 T1）：取库密钥（含密钥格整理）与 fork 各用了多久
  slog.event("MAIN_KERNEL_SPAWNED", { key_ms: keyMs, fork_ms: Date.now() - tFork });
  kernel.on("message", (msg) => {
    if (msg && typeof msg.id === "number") {
      const resolve = pendingRpc.get(msg.id);
      if (resolve) {
        pendingRpc.delete(msg.id);
        resolve(msg);
      }
      return;
    }
    if (msg && msg.type === "kernel.ready") {
      kernelOnboarding = msg.onboarding === true;
      slog.flush();
      // 第 72 批：ms = fork 到内核就绪（含装载 bundle、建库与迁移、法规库与方法模板、本机端点）
      slog.event("MAIN_KERNEL_READY", { ms: Date.now() - kernelForkedAt, onboarding: kernelOnboarding });
      smoke.kernelReady(msg);
      // 第 74 批（D-325）：内核就绪后 90 秒看一次别的档案里有没有到了核对时间的锁定记录，之后每 6 小时
      scheduleDepartedSweep(90_000);
      // 内核（重新）就绪：若随包运行时全量核验已通过，告诉它可以拉起随包子进程（复核 B4-R15）
      sendRuntimeVerified();
      return;
    }
    // 从备份恢复（第 14 批）：内核取回了旧电脑的数据库主密钥——只在内核报告处于待激活模式时接受（本机还没有任何案件数据），
    // 用本机 DPAPI 重新包裹、原包裹文件留档，再按新身份重启；这条消息绝不转发给界面
    if (msg && msg.type === "kernel.adopt_master_key") {
      const key = msg.key;
      msg.key = null;
      if (!kernelOnboarding) {
        slog.event("MAIN_ADOPT_KEY_REJECTED", { reason: "not_onboarding" });
        return;
      }
      void adoptDbKey({ safeStorage, file: currentKeyFile(), key }).then((r) => {
        if (!r.ok) slog.event("MAIN_ADOPT_KEY_REJECTED", { reason: r.code });
        else slog.event("MAIN_ADOPT_KEY_DONE", {});
        // 成功与否都按新身份重启（复核 R2A-15）：内核启动时用当前主密钥试开恢复出的账本——没采用成功就回滚恢复、回到待激活并告诉律师
        void restartKernelForIdentity();
      });
      return;
    }
    // 第 68 批（D-294）：同一台电脑上切换账号档案——内核已把激活记录指向目标档案（或移走以登记新账号）；
    // 交接只在内存里交给下一个内核；作废上一个账号的文件句柄；换用目标档案的密钥后重启。这条消息绝不转发给界面
    if (msg && msg.type === "kernel.switch_profile") {
      const h = msg.handoff;
      msg.handoff = null;
      if (!validHandoffShape(h)) return;
      pendingHandoff = h;
      fileHandles.clear();
      slog.event("MAIN_PROFILE_SWITCH", { kind: h.kind });
      // 安全复核 P-3：交接只给这一次重启；重启被跳过（应用正在退出）或拉起失败时清掉，不留给之后任意一次启动
      void restartKernelForIdentity("正在切换账号…", "profile").finally(() => {
        pendingHandoff = null;
      });
      return;
    }
    // 第 74 批（D-325）：别的档案的工作空间列表说这台电脑上的某个团队档案已停用——在那个档案里记一条提示，稍后核对签名信号（提示不是删除依据）
    if (msg && msg.type === "kernel.departed_hint") {
      const r = noteDepartedHint(DATA_DIR, { tid: msg.tid, member_slug: msg.member_slug });
      slog.event("MAIN_DEPARTED_HINT", { outcome: r === "noted" ? "noted" : "ignored" });
      if (r === "noted") scheduleDepartedSweep(60_000);
      return;
    }
    // 第 74 批：当前团队档案已锁定满 30 天（内核按签名目录判断）——重启内核，重启前先核对、确认后清除；至多每 6 小时一次
    if (msg && msg.type === "kernel.departed_due") {
      if (Date.now() - departedDueAt < 6 * 3600_000) return;
      departedDueAt = Date.now();
      void restartKernelForIdentity("正在核对团队空间的资料…", "departed");
      return;
    }
    // 开通或入组完成（第 13 批）：内核已写好 activation.json，按新身份有序重启内核（界面轮询 kernel.status 后自行刷新）
    if (msg && msg.type === "kernel.restart_for_identity") {
      slog.event("MAIN_KERNEL_IDENTITY_RESTART", {});
      void restartKernelForIdentity();
      return;
    }
    if (msg && msg.type === "kernel.fatal") {
      slog.event("MAIN_KERNEL_FATAL", {});
      dumpKernelOutput();
      // 致命错误文本进 .kernel.log（同一取证通道：可能含路径与用户名，只落 runner/IT 提供的临时位置；结果文件仍只写码）
      if (kernelDiagFile() && typeof msg.message === "string") {
        try {
          require("node:fs").appendFileSync(kernelDiagFile(), `kernel.fatal: ${msg.message}\n`);
        } catch {}
      }
      if (smoke.out) smoke.kernelFailed("kernel_fatal");
      return;
    }
    // 其余都是内核广播（{type:"kernel.event",...} 与 run.updated、run.settled 等——广播自带的 type 会覆盖信封的 "kernel.event"，
    // 原先只认 type === "kernel.event" 时任务状态广播从未到达界面，2026-10-14 修正）。
    // 只转发白名单内的类型（复核 B4-B14）：内核今后新增的带 type 消息（诊断、内部状态）不会自动到达渲染进程，
    // 也不能冒充主进程自己合成的 update.status、focus.run、kernel.status
    if (msg && (msg.type === "run.updated" || msg.type === "run.settled" || msg.type === "kernel.event")) {
      for (const win of appWindows()) win.webContents.send("kwl:event", msg);
      notifyWaiting(msg);
      if (msg.type === "run.updated" || msg.type === "run.settled") keepAwakeForRuns();
    }
    // 第 78 批：专业数据库连接状态变了（只转发数据源，界面据此重读状态；原先不在白名单里，连上后卡片一直停在“等待授权”），
    // 第 77 批检索任务状态变了（只转发事项、任务编号与状态；原先同样不在白名单里，检索任务列表不会自己刷新）
    if (msg && msg.type === "prodb.changed" && (msg.source === "pkulaw" || msg.source === "wkinfo")) {
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "prodb.changed", source: msg.source });
    }
    if (msg && msg.type === "research.changed" && typeof msg.matter_id === "string" && typeof msg.job_id === "string" && typeof msg.status === "string") {
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "research.changed", matter_id: msg.matter_id, job_id: msg.job_id, status: msg.status });
    }
    // 第 78 批（D-379）：通用办公任务状态变了（只转发本机任务编号与状态）
    if (msg && msg.type === "office.changed" && typeof msg.job_id === "string" && /^ofc_[0-9a-f]{32}$/.test(msg.job_id) && ["queued", "running", "ready", "failed", "closed"].includes(msg.status)) {
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "office.changed", job_id: msg.job_id, status: msg.status });
    }
    // 问答回答生成中的部分内容：只转发流编号与文字（界面按发起时生成的流编号认领）
    if (msg && msg.type === "chat.delta" && typeof msg.stream_id === "string" && typeof msg.text === "string") {
      // 第 71 批第三轮：另带会话编号（格式受限），新问答在生成中就能在侧栏选中
      const conv = typeof msg.conversation_id === "string" && /^[A-Za-z0-9_-]{4,80}$/.test(msg.conversation_id) ? { conversation_id: msg.conversation_id } : {};
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "chat.delta", stream_id: msg.stream_id, text: msg.text, ...conv });
    }
    // 问答的回答进度（第 48 批）：只转发流编号、阶段（思考中 / 撰写中）与已收到的思考字数，界面据此显示等待状态；不转发思考内容
    if (msg && msg.type === "chat.progress" && typeof msg.stream_id === "string" && (msg.phase === "thinking" || msg.phase === "writing") && Number.isSafeInteger(msg.thought_chars) && msg.thought_chars >= 0) {
      const conv = typeof msg.conversation_id === "string" && /^[A-Za-z0-9_-]{4,80}$/.test(msg.conversation_id) ? { conversation_id: msg.conversation_id } : {};
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "chat.progress", stream_id: msg.stream_id, phase: msg.phase, thought_chars: msg.thought_chars, ...conv });
    }
    // 登录已失效（第 44 批）：只转发原因代码（会话过期、账号停用等），界面据此出“请重新登录”
    if (msg && msg.type === "account.login_required" && typeof msg.reason === "string" && /^[a-z_]{1,40}$/.test(msg.reason)) {
      fileHandles.clear();
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "account.login_required", reason: msg.reason });
    }
    // 第 74 批 FX9（M6）：同事交给你复核 / 退回你提交的成果——只转发核过格式的种类、份数、人名与成果编号，系统通知只写“某某请你复核 1 份成果”
    if (msg && msg.type === "review.notice") {
      const rn = reviewNoticeOf(msg);
      if (rn) {
        for (const win of appWindows()) win.webContents.send("kwl:event", { type: "review.notice", kind: rn.kind, count: rn.count, from_name: rn.from_name, artifact_version_id: rn.artifact_version_id });
        notifyReview(rn);
      }
    }
    // 期限提醒到时（第 10 批 S9）：只转发条数，系统通知只写“有 N 条期限提醒”
    if (msg && msg.type === "reminder.due" && Number.isInteger(msg.count) && msg.count > 0) {
      for (const win of appWindows()) win.webContents.send("kwl:event", { type: "reminder.due", count: msg.count });
      notifyReminder(msg.count);
    }
  });
  kernel.on("exit", (code) => {
    releaseAwake();
    kernel = null;
    slog.event("MAIN_KERNEL_EXITED", { code: Number.isInteger(code) ? code : undefined });
    dumpKernelOutput();
    if (smoke.out) smoke.kernelFailed("kernel_exited");
    for (const [, resolve] of pendingRpc) resolve({ ok: false, error: { code: "internal", message: "内核进程已退出" } });
    pendingRpc.clear();
    if (restart.quitting) return;
    const now = Date.now();
    restart.times = restart.times.filter((t) => now - t < 120_000);
    if (restart.times.length >= 5) {
      kernelStopped = true;
      broadcastStatus({ status: "stopped", message: "后台服务多次异常退出，已停止自动重启。请重新打开应用；若仍出现，请联系所内 IT 或客服。" });
      return;
    }
    const delay = Math.min(16_000, 1000 * 2 ** restart.times.length);
    restart.times.push(now);
    broadcastStatus({ status: "restarting", message: `后台服务意外退出，${Math.round(delay / 1000)} 秒后自动恢复。进行中的任务会在恢复后继续或标为待处理。` });
    restart.timer = setTimeout(() => {
      restart.timer = null;
      void startKernel().then(() => broadcastStatus({ status: "running" }));
    }, delay);
  });
}

/**
 * 任务开始等你确认或回答时，若应用窗口不在前台：发系统通知并闪烁任务栏（UIUX 增量评审 P0-F）。
 * 通知只写“有任务在等你”，不含事项名称以外的任何内容（不含案情、当事人、检索式）；点击通知回到应用并打开该任务。
 */
function notifyWaiting(msg) {
  if (msg.type !== "run.updated" || !msg.waiting || typeof msg.run_id !== "string") return;
  const wins = appWindows();
  if (wins.length === 0 || wins.some((w) => w.isFocused())) return;
  const win = wins[0];
  try {
    win.flashFrame(true);
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: "Kimi Work 法律版", body: msg.waiting === "input" ? "有一个任务想先问你一个问题" : "有一个任务在等你确认", silent: false });
    n.on("click", () => {
      if (win.isMinimized()) win.restore();
      win.focus();
      win.webContents.send("kwl:event", { type: "focus.run", run_id: msg.run_id });
    });
    n.show();
  } catch (e) {
    slog.event("MAIN_NOTIFY_FAILED", errFields(e));
  }
}

/**
 * 期限提醒到时（第 10 批 S9）：发系统通知——无论窗口是否在前台（期限比任务确认更不能漏看）。
 * 通知中心会留存通知文字（驻留面第 22 类），所以只写条数，不写事项名、期限类型与备注；点击通知打开“期限提醒”页。
 */
function notifyReminder(count) {
  const wins = appWindows();
  const win = wins[0];
  try {
    if (win && !wins.some((w) => w.isFocused())) win.flashFrame(true);
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: "Kimi Work 法律版", body: count === 1 ? "你有一条期限提醒" : `你有 ${Math.min(count, 99)} 条期限提醒`, silent: false });
    n.on("click", () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.focus();
      win.webContents.send("kwl:event", { type: "focus.reminders" });
    });
    n.show();
  } catch (e) {
    slog.event("MAIN_NOTIFY_FAILED", errFields(e));
  }
}

/**
 * 第 74 批 FX9（M6）：同事交给你复核 / 退回你提交的成果——发系统通知（无论窗口是否在前台：这是同事那边的事，不在前台时另闪烁任务栏）。
 * 正文只用固定文字（“有成果等你复核 / 有成果被退回”，复核 B4-B14 门禁：不含姓名、事项、当事人、文件名）；同事姓名与份数只在应用内显示（review-notify.cjs 只做字段白名单与格式核对）。
 * 点击回到应用，一份时打开那份成果，几份时打开首页。
 * 律师在“设置 → 通用 → 通知”关掉后内核不再广播（notify_prefs）。
 */
function notifyReview(rn) {
  const wins = appWindows();
  const win = wins[0];
  try {
    if (win && !wins.some((w) => w.isFocused())) win.flashFrame(true);
    const { Notification } = require("electron");
    if (!Notification.isSupported()) return;
    // 复核 B4-B14 门禁：系统通知正文只用固定文字（通知中心会留存、锁屏可见）——不带同事姓名、份数、事项与案情；姓名只在应用内显示
    const n =
      rn.kind === "assigned"
        ? new Notification({ title: "Kimi Work 法律版", body: "有成果等你复核", silent: false })
        : new Notification({ title: "Kimi Work 法律版", body: "有成果被退回", silent: false });
    n.on("click", () => {
      if (!win) return;
      if (win.isMinimized()) win.restore();
      win.focus();
      win.webContents.send("kwl:event", { type: "focus.review", artifact_version_id: rn.artifact_version_id });
    });
    n.show();
  } catch (e) {
    slog.event("MAIN_NOTIFY_FAILED", errFields(e));
  }
}

/** 向界面广播后台服务状态（界面据此显示“正在恢复”横幅，不弹系统对话框打断律师）。 */
function broadcastStatus(payload) {
  for (const win of appWindows()) win.webContents.send("kwl:event", { type: "kernel.status", ...payload });
}

/**
 * IPC 只认本应用窗口的主框架（复核 S5-B14）：子框架（Agent 产物预览的隔离框架）与其他来源的调用一律拒绝。
 */
function fromAppMainFrame(e) {
  const frame = e.senderFrame;
  if (!frame || frame !== e.sender.mainFrame) return false;
  return allowedMainNavigation(frame.url);
}

/** 等内核子进程出现（至多 timeoutMs；正在退出时立即放弃）。 */
/** 内核已停止（多次异常退出、按身份重启时拉起失败）：界面调用立即失败，不再每次空等 60 秒（复核 R2B-25）。 */
let kernelStopped = false;
function whenKernel(timeoutMs) {
  if (kernel) return Promise.resolve(kernel);
  if (kernelStopped) return Promise.resolve(null);
  const until = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = () => {
      if (kernel) return resolve(kernel);
      if (Date.now() > until || (restart.quitting && !identityRestarting)) return resolve(null);
      setTimeout(tick, 200);
    };
    tick();
  });
}

/** 文件对话框的一次性句柄（file-dialogs.cjs）：渲染进程只拿句柄与文件名，路径只在主进程与内核之间。 */
const fileHandles = createHandleStore();

/** 恢复份额工具（V55 G0⑤）：独立窗口、独立会话与独立 IPC 通道，份额不经主界面（escrow-window.cjs）。 */
const escrowTool = createEscrowTool({ electron: require("electron"), parent: () => appWindows()[0] ?? null, exiting: () => appExiting, onStepFailed: (op) => slog.event("MAIN_ESCROW_STEP_FAILED", { op }) });
/** 主界面的窗口（不含恢复份额工具窗口）。 */
function appWindows() {
  return BrowserWindow.getAllWindows().filter((w) => !escrowTool.isToolWindow(w));
}

// 关窗、退出、装更新前先把没存的字存掉
const unsavedGuard = createUnsavedGuard({ ipcMain, dialog, windows: appWindows, fromAppMainFrame });

function wireIpc() {
  ipcMain.handle("kwl:escrow-tool", async (e, o) => {
    if (!fromAppMainFrame(e)) return { ok: false };
    try {
      return await escrowTool.open(o && typeof o === "object" ? o : {});
    } catch (err) {
      slog.event("MAIN_ESCROW_WINDOW_FAILED", errFields(err));
      return { ok: false };
    }
  });
  // 系统听写（V55 恢复第 9 项）：macOS 上等同“编辑 › 开始听写”，由系统弹出、收音、转文字，写进当前光标处；本应用不取麦克风权限。
  // Windows 的语音输入（Win+H）只能由人按键唤起，这里如实返回没有开始，界面给按键提示
  ipcMain.handle("kwl:start-dictation", (e) => {
    if (!fromAppMainFrame(e) || process.platform !== "darwin") return { started: false };
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || !win.isFocused()) return { started: false };
    win.webContents.focus();
    Menu.sendActionToFirstResponder("startDictation:");
    return { started: true };
  });
  ipcMain.handle("kwl:invoke", (e, method, params) => {
    if (!fromAppMainFrame(e)) return Promise.resolve({ ok: false, error: { code: "forbidden", message: "只接受应用主窗口的调用" } });
    if (rendererEscrowBlocked(method, params)) return Promise.resolve({ ok: false, error: { code: "forbidden", message: "这件事只能在“恢复份额工具”里做" } });
    // 导出类方法只往对话框选定的位置写；读取类方法的句柄换成路径（渲染进程自带的写入路径一律剥掉）
    const r = resolveFileParams(String(method), params, fileHandles);
    if (r.error) return Promise.resolve({ ok: false, error: r.error });
    // 内核还没拉起（首次启动在解封主密钥、重启中）：等它出现再转发（复核 B13-K01）；内核入口在就绪前把调用排队
    return whenKernel(60_000).then(
      (k) =>
        new Promise((resolve) => {
          if (!k) return resolve({ ok: false, error: { code: "kernel_starting", message: "后台服务正在启动，请稍候" } });
          const id = ++rpcSeq;
          pendingRpc.set(id, (reply) => {
            // 成果存到律师选定的位置后，给一次性“打开”句柄（v9.4 第 21 批：在 Word / WPS 中打开）
            const saved = openableSaved(String(method), r.params, reply);
            if (saved) reply = { ...reply, result: { ...reply.result, open_handle: fileHandles.issue("opensaved", saved) } };
            resolve(reply);
          });
          k.postMessage({ id, method, params: r.params });
        }),
    );
  });
  // 用系统默认程序（Word / WPS / Excel）打开刚保存的成果：只认上面发的一次性句柄；路径在应用数据目录里、扩展名不对或文件不在的拒绝
  ipcMain.handle("kwl:open-saved", async (e, handle) => {
    if (!fromAppMainFrame(e)) return { ok: false };
    const p = fileHandles.take(handle, "opensaved");
    if (!p || !OPENABLE.test(p) || insideAppData(p, [app.getPath("userData"), DATA_DIR])) return { ok: false };
    try {
      if (!require("node:fs").statSync(p).isFile()) return { ok: false };
      const problem = await require("electron").shell.openPath(p);
      return problem ? { ok: false, reason: "no_app" } : { ok: true };
    } catch (err) {
      slog.event("MAIN_OPEN_SAVED_FAILED", errFields(err));
      return { ok: false };
    }
  });
  // 选择材料（v9.2 §3.7；Y5 P1-4）：系统对话框带 dontAddToRecent（不进“最近使用”与跳转列表）；只回句柄、文件名与大小
  ipcMain.handle("kwl:pick-files", async (e, opts) => {
    if (!fromAppMainFrame(e)) return null;
    const win = BrowserWindow.fromWebContents(e.sender);
    const exts = Array.isArray(opts && opts.extensions) ? opts.extensions.filter((x) => typeof x === "string" && /^[a-z0-9]{1,8}$/i.test(x)).slice(0, 20) : [];
    const r = await dialog.showOpenDialog(win, {
      properties: ["openFile", ...(opts && opts.multiple === false ? [] : ["multiSelections"]), "dontAddToRecent"],
      ...(exts.length ? { filters: [{ name: exts.length === 1 && exts[0] === "kwlr" ? "恢复包" : "材料", extensions: exts }] } : {}),
    });
    if (r.canceled) return [];
    const fs = require("node:fs");
    return r.filePaths.slice(0, 200).map((p) => {
      let size = 0;
      try {
        size = fs.statSync(p).size;
      } catch {}
      return { handle: fileHandles.issue("open", p), name: path.basename(p), size };
    });
  });
  // 选文件夹（第 14 批：备份位置、从备份恢复）：不进“最近使用”；不许选本应用自己的数据目录；网络与同步位置给风险标记
  ipcMain.handle("kwl:pick-folder", async (e) => {
    if (!fromAppMainFrame(e)) return null;
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await dialog.showOpenDialog(win, { properties: ["openDirectory", "createDirectory", "dontAddToRecent"] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    if (insideAppData(p, [DATA_DIR, app.getPath("userData")])) {
      await dialog.showMessageBox(win, { type: "warning", message: "不能选 Kimi Work 自己的数据目录", detail: "请选移动硬盘、律所共享盘或另一个文件夹。" });
      return null;
    }
    return { handle: fileHandles.issue("folder", p), name: path.basename(p), risk: classifySaveTarget(p) };
  });
  // 保存位置：系统对话框（不进“最近使用”、覆盖须确认）；同步文件夹与网络位置给出风险标记，界面先说明再保存
  ipcMain.handle("kwl:pick-save", async (e, opts) => {
    if (!fromAppMainFrame(e)) return null;
    const win = BrowserWindow.fromWebContents(e.sender);
    const name = safeSuggestedName(opts && opts.name);
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("documents"), name),
      properties: ["dontAddToRecent", "showOverwriteConfirmation", "createDirectory"],
    });
    if (r.canceled || !r.filePath) return null;
    if (insideAppData(r.filePath, [DATA_DIR, app.getPath("userData")])) {
      await dialog.showMessageBox(win, { type: "warning", message: "不能保存到 Kimi Work 的数据目录里", detail: "请换一个位置，例如“文档”或“桌面”。" });
      return null;
    }
    return { handle: fileHandles.issue("save", r.filePath), name: path.basename(r.filePath), risk: classifySaveTarget(r.filePath) };
  });
  // 拖放的文件（复核 S5A-01）：preload 从真实的 File 取得路径交主进程登记，页面只拿句柄；网络路径不收、只收普通文件
  ipcMain.handle("kwl:register-file", (e, p) => {
    if (!fromAppMainFrame(e) || !acceptDroppedPath(p)) return null;
    try {
      const st = require("node:fs").lstatSync(p);
      // 第 78 批：拖进来的文件夹给文件夹句柄（只能成批导入：materials.bundle_open）；不许拖本应用自己的数据目录
      if (st.isDirectory()) {
        if (insideAppData(p, [DATA_DIR, app.getPath("userData")])) return null;
        return { handle: fileHandles.issue("folder", p), name: path.basename(p), size: 0, folder: true };
      }
      if (!st.isFile()) return null;
      return { handle: fileHandles.issue("open", p), name: path.basename(p), size: st.size };
    } catch {
      return null;
    }
  });
  // 导出 PDF（第 29 批，律师指定要 PDF）：内核按“下载 Word”同一份文件排出打印页（artifacts.print_html），主进程在隔离的隐藏窗口里
  // 用 Chromium 打印成 PDF，写到律师在系统对话框里选的位置。打印窗口不跑脚本、独立会话、除页面本身外一切请求拦截。
  ipcMain.handle("kwl:export-pdf", async (e, artifactVersionId) => {
    if (!fromAppMainFrame(e) || typeof artifactVersionId !== "string" || !/^artv_[A-Za-z0-9_-]{6,80}$/.test(artifactVersionId)) return { ok: false };
    const win = BrowserWindow.fromWebContents(e.sender);
    const k = await whenKernel(60_000);
    if (!k) return { ok: false, reason: "后台服务正在启动，请稍候" };
    const reply = await new Promise((resolve) => {
      const id = ++rpcSeq;
      pendingRpc.set(id, resolve);
      k.postMessage({ id, method: "artifacts.print_html", params: { artifact_version_id: artifactVersionId } });
    });
    if (!reply || reply.ok !== true) return { ok: false, reason: (reply && reply.error && reply.error.message) || "导出失败" };
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("documents"), safeSuggestedName(reply.result.filename)),
      filters: [{ name: "PDF", extensions: ["pdf"] }],
      properties: ["dontAddToRecent", "showOverwriteConfirmation", "createDirectory"],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    if (insideAppData(r.filePath, [DATA_DIR, app.getPath("userData")])) return { ok: false, reason: "不能保存到 Kimi Work 的数据目录里，请换一个位置" };
    const printSession = session.fromPartition("kwl-print");
    printSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (d, cb) => cb({ cancel: !d.url.startsWith("data:text/html") }));
    printSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    const pw = new BrowserWindow({ show: false, webPreferences: { session: printSession, javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try {
      await pw.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(reply.result.html)}`);
      const footer = `<div style="width:100%;text-align:center;font-size:9pt;font-family:'SimSun','Songti SC',serif">第 <span class="pageNumber"></span> 页 共 <span class="totalPages"></span> 页</div>`;
      const pdf = await pw.webContents.printToPDF({ preferCSSPageSize: true, printBackground: false, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: footer });
      require("node:fs").writeFileSync(r.filePath, pdf, { mode: 0o600 });
      return { ok: true, name: path.basename(r.filePath), open_handle: fileHandles.issue("opensaved", r.filePath) };
    } catch (err) {
      slog.event("MAIN_EXPORT_PDF_FAILED", errFields(err));
      return { ok: false, reason: "导出 PDF 失败" };
    } finally {
      pw.destroy();
    }
  });
  // 不含案件内容的小文件（删除回执）：主进程写到对话框选定的位置
  ipcMain.handle("kwl:save-text", async (e, handle, text) => {
    if (!fromAppMainFrame(e)) return { ok: false };
    const target = fileHandles.take(handle, "save");
    if (!target || typeof text !== "string" || text.length > 256 * 1024) return { ok: false };
    try {
      require("node:fs").writeFileSync(target, text, { mode: 0o600 });
      return { ok: true, name: path.basename(target) };
    } catch (err) {
      slog.event("MAIN_SAVE_FAILED", errFields(err));
      return { ok: false };
    }
  });
}

/**
 * 渲染进程零外部请求（v9 第 04 篇 §1.2 约束 3、§5.1 ③；第 06 篇 T07）：在网络层拦截渲染会话的一切非本机请求——
 * 生产只允许应用协议 kwl://app/（本包 dist）与开发者工具；开发形态另允许 vite 开发服务与热更新。Agent 产物 HTML 即使绕过清洗与 CSP 也发不出请求。
 * 同时：拒绝一切权限请求（摄像头、麦克风、定位、通知……）、不打开外部浏览器、不在窗口或框架内导航到应用之外。
 */
const DEV_ORIGINS = [`http://127.0.0.1:${process.env.KWL_DEV_WEB_PORT ?? 5173}`, `ws://127.0.0.1:${process.env.KWL_DEV_WEB_PORT ?? 5173}`];
const rendererNet = { blocked: 0, lastBlocked: [] };
// 地址策略（url-policy.cjs，可单测）：生产只认应用协议 kwl://app/（复核 B4-A03；不再放行任何 file:// 地址，UNC 外连也就无从谈起）；开发另认 vite
const { allowedRendererUrl, allowedMainNavigation } = createUrlPolicy({
  isDev,
  devServer: DEV_SERVER,
  devOrigins: DEV_ORIGINS,
});
function hardenSession(ses) {
  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    if (allowedRendererUrl(details.url)) return callback({});
    rendererNet.blocked += 1;
    rendererNet.lastBlocked = [details.url.slice(0, 120), ...rendererNet.lastBlocked].slice(0, 10);
    callback({ cancel: true });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
}

app.on("web-contents-created", (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event, url) => {
    if (!allowedMainNavigation(url)) event.preventDefault();
  });
  // 隔离框架（Agent 产物预览）内的任何导航（链接、meta 刷新、表单）一律阻止
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && event.url !== "about:srcdoc" && event.url !== "about:blank") event.preventDefault();
  });
});

ipcMain.handle("kwl:update-status", (e) => (fromAppMainFrame(e) ? { enabled: Boolean(updateState.handle && updateState.handle.enabled), ...updateState.last } : null));
/** 进行中的任务状态（与内核 liveAgentRunOf 同口径）：有这类任务时不安装更新（复核 B4-B17 主进程一侧）。 */
const LIVE_RUN_STATUSES = new Set(["created", "validating", "queued", "running", "waiting_input", "waiting_approval", "waiting_device", "budget_paused", "recovering", "reconciling"]);
/**
 * 任务在跑时不让系统因为没人操作而休眠（V55 真实任务：电脑睡着 25 分钟，任务停在原地，醒来才接着做）。
 * 只看本机在跑的（同事电脑上的任务不算）；内核退出时放开。只挡空闲休眠，不挡合盖、不挡关屏；在等律师回答、没有任务在跑时立即放开。内核没有应答时保持现状，下一次状态变化再核。
 */
const WORKING_RUN_STATUSES = new Set(["created", "validating", "queued", "running", "recovering", "reconciling"]);
let awakeId = null;
let awakeTimer = null;
/** 状态广播可能连着来好几条：合并到 1 秒后核一次。 */
function keepAwakeForRuns() {
  awakeTimer ??= setTimeout(() => {
    awakeTimer = null;
    void syncAwake();
  }, 1000);
}
function releaseAwake() {
  if (awakeId !== null) require("electron").powerSaveBlocker.stop(awakeId);
  awakeId = null;
}
async function syncAwake() {
  const { powerSaveBlocker } = require("electron");
  const recent = await kernelCall("runs.list_recent", { limit: 20 });
  if (!recent || !Array.isArray(recent.runs)) return;
  const busy = !appExiting && recent.runs.some((r) => r.local !== false && WORKING_RUN_STATUSES.has(r.status));
  if (busy && awakeId === null) awakeId = powerSaveBlocker.start("prevent-app-suspension");
  else if (!busy) releaseAwake();
}
ipcMain.handle("kwl:update-install", async (e) => {
  if (!fromAppMainFrame(e) || !updateState.handle || !updateState.handle.enabled || updateState.last.state !== "ready") return { ok: false };
  // 界面在有任务时不显示重启按钮；主进程再核一次（界面状态可能过时）——有进行中的任务即不安装，退出时再自动安装
  const recent = await kernelCall("runs.list_recent", { limit: 20 });
  // 内核没有应答（正在备份、正在启动）按“忙”处理，不放行安装（复核 R2B-04：原先超时返回 null 即绕过了这项检查）
  if (!recent || !Array.isArray(recent.runs) || recent.runs.some((r) => LIVE_RUN_STATUSES.has(r.status))) return { ok: false, reason: "busy" };
  if (unsavedGuard.any() && !(await unsavedGuard.settle())) return { ok: false, reason: "unsaved" };
  restart.quitting = true;
  appExiting = true;
  // 先有序关闭内核及其子进程、再拉起安装程序（复核 B4-R11）：electron-updater 先拉起安装程序、后退出应用，
  // 安装程序约 1–3 秒后就强制结束应用，来不及等内核按序关闭子进程，残留的随包 node.exe 会占用安装目录
  await stopKernel();
  updateState.handle.install();
  return { ok: true };
});
// 第 64 批：界面明暗变了（跟随系统或显式选择）→ Windows 窗口控件浮层的底色与图标色跟着换；只认应用主框架发来的、只认两个取值
// 0.13.1（D16）：第二个参数 dim（只认 true）表示界面正开着带遮罩的弹层，浮层换成叠了遮罩的颜色
ipcMain.on("kwl:window-theme", (e, theme, dim) => {
  if (!fromAppMainFrame(e) || (theme !== "light" && theme !== "dark") || process.platform !== "win32") return;
  const win = BrowserWindow.fromWebContents(e.sender);
  try {
    if (win && !win.isDestroyed()) win.setTitleBarOverlay({ ...(dim === true ? WINDOW_CHROME_DIM : WINDOW_CHROME)[theme], height: TITLEBAR_HEIGHT });
  } catch {
    // 浮层不可用（旧系统）：忽略
  }
});
// 第 78 批（D-378）：专业数据库 OAuth 授权页在系统浏览器打开（RFC 8252；口令只在数据库自己的页面输入）——只认应用主框架、只认授权请求
ipcMain.handle("kwl:open-auth", async (e, url) => {
  if (!fromAppMainFrame(e)) return { ok: false, reason: "not_app_frame" };
  try {
    return await authBrowser.openAuthUrl(url, require("electron").shell);
  } catch {
    return { ok: false, reason: "open_failed" };
  }
});
ipcMain.handle("kwl:renderer-net", (e) => (fromAppMainFrame(e) ? { blocked: rendererNet.blocked, last: rendererNet.lastBlocked } : { blocked: -1, last: [] }));

/** 主进程向内核发一次调用（不经渲染进程）；内核未启动或超时返回 null。 */
function kernelCall(method, params, timeoutMs = 10_000) {
  if (!kernel) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = ++rpcSeq;
    const timer = setTimeout(() => {
      pendingRpc.delete(id);
      resolve(null);
    }, timeoutMs);
    pendingRpc.set(id, (r) => {
      clearTimeout(timer);
      resolve(r && r.ok ? r.result : null);
    });
    kernel.postMessage({ id, method, params: params ?? {} });
  });
}

/**
 * 防截屏（隐私 Y5 P1-8）：打开敏感事项（L3a/L3b/L4）的事项页、任务页，以及从这类事项打开的复核页时，窗口内容不进截屏、录屏与
 * 远程桌面共享（Windows SetWindowDisplayAffinity；macOS 同样生效）。事项级别经内核查询；查不到时保持当前状态，不误关。
 * 界面路由是地址里的 # 段（App.tsx parseHash），主进程据此判断，不需要渲染进程配合。
 */
const SENSITIVE_LEVELS = new Set(["L3a", "L3b", "L4"]);
function wireContentProtection(win) {
  let seq = 0;
  let lastMatterSensitive = false;
  const apply = async (url) => {
    const my = ++seq;
    let h = "";
    try {
      h = new URL(url).hash.replace(/^#\/?/, "");
    } catch {
      h = "";
    }
    const [page, a, b] = h.split("/").map((x) => {
      try {
        return decodeURIComponent(x);
      } catch {
        return x;
      }
    });
    const matterId = page === "matter" ? a : page === "run" ? b : null;
    let protect;
    if (matterId) {
      const r = await kernelCall("matters.get", { matter_id: matterId });
      const level = r && r.matter ? r.matter.data_level : null;
      if (level === null) return; // 查不到：保持当前状态
      lastMatterSensitive = SENSITIVE_LEVELS.has(level);
      protect = lastMatterSensitive;
    } else protect = page === "review" ? lastMatterSensitive : false;
    if (my !== seq || win.isDestroyed()) return;
    win.setContentProtection(protect);
  };
  win.webContents.on("did-navigate-in-page", (_e, url) => void apply(url));
  win.webContents.on("did-finish-load", () => void apply(win.webContents.getURL()));
}

/**
 * 无边框窗口（第 64 批，对照 Kimi 客户端）：去掉系统标题栏，界面顶部留一条 40px 的拖动条（渲染层 styles-window.css）。
 * - macOS：titleBarStyle hidden，红绿灯放进拖动条左侧（与侧栏的搜索、收起按钮同一行）；缩放、全屏、双击标题区照系统设置；
 * - Windows：titleBarStyle hidden + 窗口控件浮层（titleBarOverlay）——最小化、最大化、关闭由系统绘制在右上角，
 *   保留贴靠布局（悬停最大化按钮）、双击拖动条最大化、边缘缩放；浮层底色与图标色随界面明暗（kwl:window-theme）；
 * - 颜色与令牌一致（--bg-sidebar / --text-primary 的浅色、深色值；style-tokens 用例核对）。
 */
const TITLEBAR_HEIGHT = 40;
const WINDOW_CHROME = { light: { color: "#fbfaf9", symbolColor: "#0e1219" }, dark: { color: "#141312", symbolColor: "#ecebe9" } };
// 0.13.1（第 74 批 D16）：界面打开弹层（遮罩 --bg-overlay 盖住整个窗口）时，系统画的窗口控件浮层不在网页里、遮罩盖不到，原来留着一块亮的实底；
// 改为把浮层底色与图标色换成“令牌颜色 + 遮罩”叠出来的颜色（浅色 rgba(14,18,25,.28)、深色 rgba(0,0,0,.55)；style-tokens 用例按令牌重算核对）
const WINDOW_CHROME_DIM = { light: { color: "#b9b9ba", symbolColor: "#0e1219" }, dark: { color: "#090908", symbolColor: "#6a6a69" } };
function frameOptions(dark) {
  if (process.platform === "darwin") return { titleBarStyle: "hidden", trafficLightPosition: { x: 18, y: 14 } };
  if (process.platform === "win32") return { titleBarStyle: "hidden", titleBarOverlay: { ...WINDOW_CHROME[dark ? "dark" : "light"], height: TITLEBAR_HEIGHT } };
  return {};
}

function createWindow() {
  // 应用图标（第 49 批）：打包后 Windows 用 exe 资源里的图标（build/icon.ico）、macOS 由应用包决定；未打包的开发形态显式设窗口/程序坞图标
  const devIcon = app.isPackaged ? null : path.join(__dirname, "../build", process.platform === "win32" ? "icon.ico" : "icon.png");
  if (devIcon && process.platform === "darwin") app.dock?.setIcon(devIcon);
  // 第 72 批（D-300 第 1 条）：尺寸按所在屏幕工作区算（约 82%×86%，夹在 960～1440 × 640～900）、居中、最小 960×600 且不超过工作区；
  // 记住上次的位置 / 尺寸 / 最大化（userData/window-state.json）；默认窗口化，只在上次是最大化时恢复最大化（electron/window-state.cjs）
  const stateFile = path.join(app.getPath("userData"), "window-state.json");
  const sized = windowOptions(require("electron").screen, stateFile);
  const win = new BrowserWindow({
    ...(devIcon && process.platform !== "darwin" ? { icon: devIcon } : {}),
    x: sized.x,
    y: sized.y,
    width: sized.width,
    height: sized.height,
    minWidth: sized.minWidth,
    minHeight: sized.minHeight,
    // 首帧不先露一块底色：界面画好再显示（ready-to-show）；渲染进程卡住时 3 秒后照样显示，不让窗口一直不出来
    show: false,
    title: "Kimi Work 法律行业发行版",
    ...frameOptions(require("electron").nativeTheme.shouldUseDarkColors),
    // 首帧底色随系统明暗（侧栏 --bg-sidebar 两套值）；界面里显式选了与系统相反的外观时，首帧可能闪一下另一底色
    backgroundColor: require("electron").nativeTheme.shouldUseDarkColors ? "#141312" : "#fbfaf9",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      spellcheck: false,
      // 正式包不允许开发者工具（第 60 批 H4，release-hardening.cjs）；测试/演示包与开发形态保留
      devTools: devToolsAllowed({ isPackaged: app.isPackaged, testBuild: releaseConfig()?.testBuild === true }),
    },
  });

  let shown = false;
  const reveal = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    if (sized.maximized) win.maximize();
    win.show();
  };
  win.once("ready-to-show", reveal);
  setTimeout(reveal, 3000);
  attachWindowState(win, stateFile, 500, () => scaleOfWindow(require("electron").screen, win));
  win.on("focus", () => win.flashFrame(false));
  // 主窗口关了，恢复份额工具不单独留着（份额还在本机，下次接着做）
  win.on("closed", () => escrowTool.close());
  unsavedGuard.attach(win);
  // 试用构建：窗口标题始终带“（试用版）”（界面会改写标题以显示待处理数）
  const trial = trialConfig();
  if (trial) {
    const suffix = `（${trial.label}${trial.expires ? `，${trial.expires} 到期` : ""}）`;
    win.setTitle(`Kimi Work 法律行业发行版${suffix}`);
    win.on("page-title-updated", (e, title) => {
      e.preventDefault();
      win.setTitle(`${title}${suffix}`);
    });
  }
  wireContentProtection(win);
  if (isDev) {
    void win.loadURL(DEV_SERVER);
  } else {
    // 不用 loadFile（复核 B4-A03）：熔断关闭 file 额外特权后，file:// 页面的源是 null，模块脚本与 crossorigin 样式被拦，界面空白
    void win.loadURL(APP_INDEX_URL);
  }
  return win;
}

// 崩溃转储（隐私安全审查 P0-4）：只留在本机用户目录、从不上传，启动时删除超过 3 天的转储（转储可能含内存中的案卷片段）
try {
  const dumps = path.join(app.getPath("userData"), "crash");
  app.setPath("crashDumps", dumps);
  purgeOldDumps(dumps, 3);
  require("electron").crashReporter.start({ uploadToServer: false, compress: true });
} catch (e) {
  slog.event("MAIN_CRASH_DIR_FAILED", errFields(e));
}

// 单实例：同一台电脑同时只运行一个客户端（两个实例共用一个本机数据库会互相锁死）。
// 拿不到锁的实例在 quit 生效前仍可能收到 ready（复核 B4-A19）：ready 回调里先看锁，不拉内核、不开窗口
// 带了冒烟参数却不合规（缺 KWL_SMOKE=1、路径不合规或结果文件已存在）：直接以 3 退出，不进入正常界面、不写任何文件
if (smoke.rejected) app.exit(3);
const singleInstance = !smoke.rejected && app.requestSingleInstanceLock();
if (smoke.rejected) {
  // 已在退出
} else if (!singleInstance) {
  if (smoke.out) {
    try {
      writeSmokeResult(smoke.out, { ok: false, error: "already_running" });
    } catch {}
    app.exit(2);
  } else app.quit();
} else {
  app.on("second-instance", () => {
    const win = appWindows()[0];
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
}

/**
 * Windows：本机数据根设为“不编入内容索引”（隐私安全增量评审 P1-7）——事项数据虽是密文，文件名与少量元数据仍不应进入 Windows 搜索索引。
 * 两次调用（复核 B4-A09）：先标数据根本身，再标其下全部文件与子目录（`<根>\*` /S /D；直接对目录全路径加 /S 只会在父目录树里找同名项）。
 * 只在首次或应用版本变化时执行（标记文件记版本）。尽力而为：失败不影响启动（新文件是否继承该属性须在实机核对，登记在待核验清单）。
 */
function markNotContentIndexed() {
  if (process.platform !== "win32") return;
  const fs = require("node:fs");
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const marker = path.join(DATA_DIR, ".kwl-noindex");
    let done = "";
    try {
      done = fs.readFileSync(marker, "utf8").trim();
    } catch {
      done = "";
    }
    if (done === app.getVersion()) return;
    const attrib = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "attrib.exe");
    const { execFile } = require("node:child_process");
    execFile(attrib, ["+I", DATA_DIR], { windowsHide: true, timeout: 30_000 }, (e1) => {
      execFile(attrib, ["+I", path.join(DATA_DIR, "*"), "/S", "/D"], { windowsHide: true, timeout: 120_000 }, (e2) => {
        if (!e1 && !e2) {
          try {
            fs.writeFileSync(marker, app.getVersion());
          } catch {
            // 下次启动再试
          }
        }
      });
    });
  } catch {
    // 尽力而为
  }
}

/**
 * 旧数据位置（复核 B4-A10）：此前的开发与试用版本把数据放在漫游目录 %APPDATA%\KimiWorkLegal、主密钥包裹文件放在旧 userData
 * （%APPDATA%\Kimi Work 法律版\ledger-key）。新版本不读、不自动搬迁这些加密材料（会随漫游配置同步出本机），只提示一次 IT 处置办法。
 */
function legacyRoamingData() {
  if (process.platform !== "win32" || !process.env.APPDATA) return [];
  const fs = require("node:fs");
  return [path.join(process.env.APPDATA, "KimiWorkLegal"), path.join(process.env.APPDATA, "Kimi Work 法律版", "ledger-key")].filter((p) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
}
function noticeLegacyData(win) {
  const found = legacyRoamingData();
  if (found.length === 0) return;
  const fs = require("node:fs");
  const marker = path.join(DATA_DIR, ".kwl-legacy-noticed");
  if (fs.existsSync(marker)) return;
  void dialog
    .showMessageBox(win, {
      type: "info",
      title: "发现旧版本的数据",
      message: "这台电脑上有旧版本留下的案件数据，位置会随漫游配置同步出本机。",
      detail:
        "新版本把数据放在本机目录，不会读取旧位置，所以这里看不到旧版本里的事项。\n\n" +
        "请联系所内 IT 处理：需要保留时，关闭应用后把旧数据迁到本机目录；确认不需要时删除旧位置。\n\n" +
        `旧位置：\n${found.join("\n")}`,
      buttons: ["知道了"],
    })
    .then(() => {
      try {
        fs.writeFileSync(marker, new Date().toISOString());
      } catch {
        // 下次启动再提示
      }
    });
}

app.whenReady().then(() => {
  if (!singleInstance) return;
  hardenSession(session.defaultSession);
  handleAppProtocol(session.defaultSession.protocol, path.join(__dirname, "../dist"), (f) => require("node:fs").promises.readFile(f));
  markNotContentIndexed();
  const rt = bundledRuntime();
  if (!rt.ok) {
    // 安装不完整或文件被改动（常见原因：杀毒软件隔离了随包组件）：不拉起内核，给出律师能照做的修复指引
    slog.event("MAIN_RUNTIME_PROBLEM", { count: rt.problems.length, stage: "startup" });
    if (smoke.out) {
      try {
        writeSmokeResult(smoke.out, { ok: false, error: "runtime", problems: rt.problems });
      } catch {}
      app.exit(1);
      return;
    }
    dialog.showErrorBox(
      "Kimi Work 法律版无法启动",
      "应用的部分组件缺失或已被改动，为保护您的案件数据，应用不会在这种状态下运行。\n\n" +
        "请：1）检查杀毒软件是否隔离了 Kimi Work 法律版的文件，恢复并加入信任；2）重新运行安装程序修复。\n\n" +
        `技术信息（供 IT 人员）：${rt.problems.slice(0, 5).join("；")}`,
    );
    app.quit();
    return;
  }
  // 安装包形态：全量摘要核验完成之前，内核不拉起随包子进程（复核 B4-R15）
  restart.runtimeEnv = { ...rt.env, ...(app.isPackaged ? { KWL_RUNTIME_VERIFY_PENDING: "1" } : {}) };
  runtimeManifest = rt.manifest ?? null;
  void startKernel();
  void verifyRuntimeInBackground(rt.manifest).then((problems) => {
    if (problems.length === 0) {
      runtimeVerifiedOk = true;
      sendRuntimeVerified();
    }
  });
  if (!smoke.out) {
    void verifyRuntimeInBackground(rt.manifest).then((problems) => {
      if (problems.length === 0) return;
      // 第 64 批：先撤回放行（闸门闭包先核通过时已放行闸门），内核被重拉也不会再拉起闸门
      gateVerifiedOk = false;
      runtimeVerifiedOk = false;
      slog.event("MAIN_RUNTIME_PROBLEM", { count: problems.length, stage: "background" });
      void stopKernel().then(() => {
        dialog.showErrorBox(
          "Kimi Work 法律版需要修复",
          "应用的部分组件已被改动，为保护您的案件数据，应用已停止运行。\n\n" +
            "请：1）检查杀毒软件是否隔离或修改了 Kimi Work 法律版的文件，恢复并加入信任；2）重新运行安装程序修复。\n\n" +
            `技术信息（供 IT 人员）：${problems.slice(0, 5).join("；")}`,
        );
        app.quit();
      });
    });
  }
  wireIpc();
  // 安装包换精简菜单（第 60 批 H4）：不含“切换开发者工具”“强制重新载入”；Windows 不显示菜单栏
  if (app.isPackaged) {
    const tpl = appMenuTemplate(process.platform, app.getName());
    Menu.setApplicationMenu(tpl ? Menu.buildFromTemplate(tpl) : null);
  }
  const win = createWindow();
  if (smoke.out) {
    void runSmoke(win);
    return;
  }
  startUpdater();
  win.webContents.once("did-finish-load", () => noticeLegacyData(win));
  app.on("activate", () => {
    if (appWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (unsavedGuard.any()) {
    event.preventDefault();
    void unsavedGuard.settle().then((ok) => ok && app.quit());
    return;
  }
  restart.quitting = true;
  appExiting = true;
  if (restart.timer) clearTimeout(restart.timer);
});

/**
 * 开通或入组完成后按新身份重启内核：先有序关闭（闸门、宿主等子进程一并退出），再按 activation.json 拉起。
 * 编排在 identity-restart.cjs（复核 B13-K03）：应用退出或安装更新期间不再拉起；拉起失败广播 stopped。
 */
let identityRestarting = false;
/** 应用正在退出或安装更新（只增不减；before-quit、will-quit、kwl:update-install 置位）。 */
let appExiting = false;
/** 内核就绪消息报告的待激活模式（第 14 批：只有这时才接受“采用恢复的主密钥”）。 */
let kernelOnboarding = false;
const identityRestart = createIdentityRestart({
  stop: () => stopKernel(),
  start: async () => {
    restart.quitting = false;
    await startKernel();
  },
  exiting: () => appExiting,
  broadcast: (p) => broadcastStatus(p),
  onError: () => {
    kernelStopped = true;
    slog.event("MAIN_KERNEL_IDENTITY_RESTART_FAILED", {});
  },
});
/**
 * 第 72 批（A1 H4）：重启期间再来的请求不再丢弃（原来 identityRestarting 为真时直接 return）——交给 identity-restart.cjs 排队：
 * 本次拉起开始之后才到的，本次结束后补跑一次。返回本次（或补跑那次）的结果。
 */
async function restartKernelForIdentity(message, trigger = "identity") {
  identityRestarting = true;
  const t0 = Date.now();
  try {
    const result = await identityRestart.restart(message);
    slog.event("MAIN_KERNEL_RESTARTED", { result: result === "restarted" || result === "skipped" ? result : "failed", ms: Date.now() - t0, trigger });
    return result;
  } finally {
    identityRestarting = identityRestart.busy();
  }
}

/**
 * 第 72 批（A1 H5）：界面在“还没有打开成功 / 还没有切换过去 / 后台服务没有启动起来”（E1、E5、E6）时先请主进程在应用内重拉一次内核，
 * 不再直接让律师关闭并重新打开应用。只认应用主窗口；两次之间至少隔 15 秒（防重试风暴）；不带换账号交接（交接只给发起它的那次重启）。
 * 结果：{ ok, result: restarted | skipped | failed } 或 { ok: false, reason: too_soon | exiting | forbidden, retry_after_ms? }
 */
let manualRestartAt = 0;
const MANUAL_RESTART_MIN_GAP_MS = 15_000;
ipcMain.handle("kwl:restart-kernel", async (e) => {
  if (!fromAppMainFrame(e)) return { ok: false, reason: "forbidden" };
  if (appExiting) return { ok: false, reason: "exiting" };
  const now = Date.now();
  if (now - manualRestartAt < MANUAL_RESTART_MIN_GAP_MS) return { ok: false, reason: "too_soon", retry_after_ms: MANUAL_RESTART_MIN_GAP_MS - (now - manualRestartAt) };
  manualRestartAt = now;
  const result = await restartKernelForIdentity("正在重新打开…", "manual");
  return { ok: result === "restarted", result };
});

/**
 * 有序关闭内核（复核 B4-A13）：先请内核关闭闸门、Agent 宿主等子进程与账本，最多等 timeoutMs 再强制终止。
 * 退出与安装更新都走这里：强制终止内核会留下仍占用安装目录文件的随包 node.exe，NSIS 覆盖随之失败。
 */
function stopKernel(timeoutMs = 8_000) {
  restart.quitting = true;
  const k = kernel;
  if (!k) return Promise.resolve();
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (how) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        k.kill();
      } catch {
        // 已退出
      }
      if (kernel === k) kernel = null;
      // 第 72 批（A1 §2.4 T1）：关内核用了多久、是自己退出还是等满被强杀（内核不在时先暂存，新内核就绪后补交）
      slog.event("MAIN_KERNEL_STOPPED", { ms: Date.now() - t0, how: how === "exit" ? "exit" : "timeout" });
      resolve();
    };
    const timer = setTimeout(() => finish("timeout"), timeoutMs);
    k.once("exit", () => finish("exit"));
    try {
      k.postMessage({ type: "kernel.shutdown" });
    } catch {
      finish("exit");
    }
  });
}

let quitAfterKernel = false;
app.on("will-quit", (event) => {
  restart.quitting = true;
  appExiting = true;
  if (!kernel || quitAfterKernel) {
    stopTrialGateway();
    return;
  }
  event.preventDefault();
  quitAfterKernel = true;
  void stopKernel().then(() => {
    stopTrialGateway();
    app.quit();
  });
});
