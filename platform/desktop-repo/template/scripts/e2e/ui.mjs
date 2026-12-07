/**
 * 安装包真实联调驱动（第 54 批）：连已安装、以 --remote-debugging-port 启动的 Kimi Work 法律版，按“阶段”操作真实界面，
 * 所有 AI 结果来自真实模型调用，账号、用量来自云端；本脚本不注入任何模拟数据，也不绕过界面直接改内核状态
 * （只在读取状态与核对时调用 window.zrKernel.invoke 的只读方法）。
 *
 * 用法：node scripts/e2e/ui.mjs <阶段> [参数]
 *   环境：KWL_CDP_PORT（缺省 9222）、KWL_E2E_OUT（证据目录，缺省 ./e2e-out）、PW_CORE（playwright-core 所在目录，可选）
 *   ready                              等主窗口加载，打印当前页面
 *   auth-pages                         第 69 批：不登录——核对登录方式、找回密码、注册第一步按线上策略出现并截图（不发短信、不建账号）
 *   register                           注册（KWL_EMAIL / KWL_PASSWORD / KWL_NAME，凭码时加 KWL_CODE；云端要求手机验证时加 KWL_PHONE 与 KWL_SMS_RELAY）；
 *                                      凭成员邀请码的会停在“等待批准”，打印入组核对码
 *   login                              登录（KWL_EMAIL / KWL_PASSWORD）；云端开了验证码登录时先切到“密码登录”
 *   login-sms                          第 63 批：手机号验证码登录（KWL_PHONE；验证码由人转交：KWL_SMS_RELAY_LOGIN，缺省同 KWL_SMS_RELAY）。
 *                                      在开通页（这台电脑还没有身份）或已激活电脑的“设置 · 账号”就地登录框里都可用；新电脑会停在“等待批准这台电脑”
 *   logout                             第 63 批：设置 · 账号 → 退出登录（确认对话框），核对出现就地登录框
 *   approve-join                       第 63 批：管理员电脑上“设置 · 管理 · 成员”里按 KWL_CHECK_CODE 找到待批准申请、逐位一致才批准
 *   await-approval [分钟]              等管理员批准；出现“本所识别码”后与 KWL_FIRM_CODE 逐位比对，一致才点“一致，打开”
 *   diagnose [expect-ok|expect-fail]   设置里的“检测连接”（connection.diagnose），打印各服务结论
 *   qa <问题>                          问答页真实提问，等回答，打印前 800 字与引用条数
 *   task <卡片 JSON 文件>              新建事项、加材料（真实文件输入框）、开始面板、确认计划、等任务到终态
 *   export                             对上一个任务的每份 Word/Excel 成果点“下载”，经系统保存对话框存到 $KWL_E2E_OUT/exports，核对文件
 *   usage                              “套餐与用量”页与额度状态（quota.status）
 *   preview                            第 62 批：上一个任务每份 Word/Excel 成果（含旧版本）在复核页与任务页右栏的预览是否真的出图
 *                                      （按框架区域截图数深色像素，文档载入了但没画出来也判失败），截图存证
 *   shot <名字>                        截主窗口到 $KWL_E2E_OUT/<名字>.png
 *   gallery [标签]                     第 72 批：逐页截图（深浅）+ 窗口尺寸、devicePixelRatio、实际渲染字体（CDP），标签如 100 / 125 / 150；
 *                                      第 74 批加基线核对（对 macOS 表）、主区内容宽度、文字彩边、团队相关页（前置不满足时记跳过）
 *   open-overlay / close-overlays      第 74 批：打开搜索弹层停住（供整屏截图看窗口控件浮层压在遮罩上的样子）/ 关掉
 *   winfacts [标签]                    第 72 批：记一次窗口事实（尺寸、位置、工作区、DPR、是否铺满工作区）
 * 第 74 批（V48 D6）团队共享两机验收（方案见 research/2026-11-28-V48-团队协作闭环与离所交接/16-Windows线上团队共享实机方案.md；结论写进 state.json 的 team.steps）：
 *   成员（Windows 实机）：team-join（KWL_TEAM_INVITE）→ team-share-request（核对码写 team-check-code.txt）→ team-share-await [分钟]
 *     → team-await-matter [分钟]（KWL_TEAM_MATTER_TITLE）→ team-verify [分钟]（KWL_EXPECT_PARTY_NAME：预览是真名、流程条“等你复核”）
 *     → team-sign → team-add-material [文件]（KWL_TEAM_MATERIAL）→ team-shots [标签] → team-report（不连界面，汇总）
 *   负责人 / 管理员（Mac，scripts/e2e/mac-peer.mjs 按顺序调用）：team-upgrade（KWL_TEAM_NAME）→ team-relay-enable → team-invite（KWL_TEAM_MEMBER_NAME；码写 team-invite.txt）
 *     → team-confirm-share [分钟]（KWL_TEAM_CHECK_RELAY）→ team-matter-create <卡片> → task <卡片>（KWL_MATTER_ID）→ team-submit-review
 *     → team-await-signed [分钟] → team-await-material [分钟]（KWL_TEAM_PEER_MATERIAL）→ team-shots mac；验收后手动 team-cleanup
 *   KWL_TEAM_MODE=same_account（同一账号两台电脑）：team-invite 记跳过；建事项不加同事、不改角色；复核交给本人，在另一台电脑上以同一人签发；
 *     Mac 必须是这个账号团队的律所根所在电脑（账号在 Mac 上首次登录开通的），否则开通同步、确认电脑都做不了
 * 保存对话框：Windows 上由 scripts/e2e/win-save-dialog.ps1 按 $KWL_E2E_OUT/next-save-path.txt 填路径并点“保存”；
 * macOS 上没有辅助功能权限时由人点“存储”（脚本等文件出现，最多 5 分钟）。
 */
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { inflateRawSync, inflateSync } from "node:zlib";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

/**
 * 第 71 批：读一个“可能不存在”的元素的文字——先数一下，没有就立即回 null。原来直接 .textContent() 在元素不存在时会等满 30 秒默认超时，
 * 轮询里每一轮都白等 30 秒：第 70 批 Windows 联调“注册 41 秒”大半就是这个测量误差（实际进入约 1～2 秒）。
 */
async function optText(loc) {
  return (await loc.count()) ? await loc.first().textContent({ timeout: 2000 }).catch(() => null) : null;
}

const require = createRequire(import.meta.url);
const pwDir = process.env.PW_CORE;
const { chromium } = require(pwDir ? join(pwDir, "node_modules", "playwright-core") : "playwright-core");

const PORT = Number(process.env.KWL_CDP_PORT || 9222);
const OUT = resolve(process.env.KWL_E2E_OUT || "e2e-out");
mkdirSync(OUT, { recursive: true });
const STATE = join(OUT, "state.json");
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const saveState = () => writeFileSync(STATE, JSON.stringify(state, null, 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[e2e ${new Date().toISOString().slice(11, 19)} +${Math.round((Date.now() - t0) / 1000)}s]`, ...a);

async function connect() {
  let lastErr;
  for (let i = 0; i < 60; i++) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`, { timeout: 10000 });
      let page = null;
      let best = -1;
      for (const p of browser.contexts().flatMap((c) => c.pages())) {
        if (!p.url().startsWith("kwl://") && !p.url().startsWith("http")) continue;
        const area = await p.evaluate(() => window.innerWidth * window.innerHeight).catch(() => 0);
        if (area > best) [best, page] = [area, p];
      }
      if (page) return { browser, page };
      lastErr = new Error("还没有主窗口");
    } catch (e) {
      lastErr = e;
    }
    await sleep(2000);
  }
  throw lastErr;
}

// 第 74 批（D6）：team-report 只读证据目录、不连界面（工作流最后一步汇总团队共享各步结论）
const OFFLINE_PHASES = new Set(["team-report"]);
const { page } = OFFLINE_PHASES.has(process.argv[2]) ? { page: null } : await connect();
page?.setDefaultTimeout(20000);
const text = () => page.evaluate(() => document.body.innerText);
const inv = (method, params = {}) =>
  page.evaluate(
    async ([m, p]) => {
      try {
        return { ok: true, result: await window.zrKernel.invoke(m, p) };
      } catch (e) {
        return { ok: false, code: e.code, message: e.message };
      }
    },
    [method, params],
  );
// 页面重载、内核按新身份重启时，正在执行的页面脚本会报“Execution context was destroyed”等：这类瞬时错误照常轮询，不算失败
// （第 54 批 Windows 运行 44917507144：入组批准后应用重启内核、页面重载，旧驱动在这里失败）
const TRANSIENT = /Execution context was destroyed|Cannot find context|Target (page, context or browser )?closed|navigation|frame was detached|Protocol error/i;
async function until(fn, ms, step = 1000, what = "条件") {
  const end = Date.now() + ms;
  for (;;) {
    let v = null;
    try {
      v = await fn();
    } catch (e) {
      if (!TRANSIENT.test(String(e?.message ?? e))) throw e;
      log("页面正在重载，稍后再看：", String(e?.message ?? e).slice(0, 80));
    }
    if (v) return v;
    if (Date.now() > end) throw new Error(`等待超时：${what}`);
    await sleep(step);
  }
}
/**
 * 截图（第 64 批隐私修复）：截图会作为构件上传，公开仓库里任何人可下载——截图前把手机号、验证码、密码与邮箱输入框遮成圆点
 * （只改显示，不改值；截完即撤），页面里出现的完整手机号文字也换成打码形式。此前“登录-验证码已填”等截图里有完整手机号。
 */
// 第 74 批（D6）：团队邀请码输入框、核对码输入框一并遮成圆点；页面上显示的团队邀请码与“接收团队共享”核对码换成圆点占位
// （码经预发布附件 / 本机文件传递，截图里只需看出“这里有一串码”；模糊处理仍能认出几位，不用）
const SHOT_MASK_CSS =
  'input[type="tel"],input[autocomplete="username"],input[autocomplete="one-time-code"],input[type="password"],input[type="email"],input.ws-join-input,input.members-code-input{-webkit-text-security:disc !important;}' +
  '.invite-code,.share-code,.activate-checkcode{visibility:hidden !important;}';
const shot = async (name) => {
  const p = join(OUT, `${name}.png`);
  try {
    await page.evaluate(() => {
      const changed = [];
      window.__kwlShotRestore = changed;
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const original = n.nodeValue;
        const masked = original
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[邮箱已隐藏]")
          .replace(/(1[3-9]\d)\d{4}(\d{4})/g, "$1****$2");
        if (original === masked) continue;
        changed.push([n, original]);
        n.nodeValue = masked;
      }
    });
    await page.screenshot({ path: p, style: SHOT_MASK_CSS });
  } finally {
    await page
      .evaluate(() => {
        for (const [n, v] of window.__kwlShotRestore ?? []) n.nodeValue = v;
        window.__kwlShotRestore = [];
      })
      .catch(() => {});
  }
  log("截图", basename(p));
};
const go = async (hash) => {
  await page.evaluate((h) => (location.hash = h), hash);
  await sleep(1500);
};
const btnExact = (label) => page.locator("button:visible").filter({ hasText: new RegExp(`^\\s*${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`) });
const mask = (s) => String(s ?? "").replace(/[A-Z0-9]{4}(?:-[A-Z0-9]{4}){3,}/g, "<码>");


// ── 预览出图核对（第 62 批）：截隔离框架所在区域，解 PNG 数深色像素（框架里文书正文是深色字、纸面浅底） ──
function decodePng(buf) {
  let off = 8;
  let w = 0, h = 0, ct = 0, bd = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") [w, h, bd, ct] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8], data[9]];
    if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  if (bd !== 8 || (ct !== 6 && ct !== 2)) throw new Error(`不支持的 PNG（位深 ${bd}、颜色类型 ${ct}）`);
  const bpp = ct === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      out[y * stride + x] = (src[x] + pred) & 0xff;
    }
  }
  return { w, h, bpp, data: out };
}
function darkPixels(png) {
  const { w, h, bpp, data } = decodePng(png);
  let n = 0;
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [data[i * bpp], data[i * bpp + 1], data[i * bpp + 2]];
    if (0.299 * r + 0.587 * g + 0.114 * b < 110) n++;
  }
  return n;
}
async function framePainted(label) {
  const frame = page.locator("iframe.sp-frame").first();
  await frame.waitFor({ state: "visible", timeout: 60_000 });
  await sleep(2500);
  await frame.scrollIntoViewIfNeeded().catch(() => {});
  const box = await frame.boundingBox();
  const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  if (!box || box.width < 50 || box.height < 50) return { label, ok: false, dark: 0, why: "框架尺寸异常" };
  // 只截框架在视口内的部分（框架下沿可能超出窗口）
  const y0 = Math.max(0, box.y);
  const clip = { x: Math.max(0, box.x), y: y0, width: Math.min(box.width, vp.w - Math.max(0, box.x)), height: Math.min(box.height, 600, vp.h - y0) };
  if (clip.width < 50 || clip.height < 50) return { label, ok: false, dark: 0, why: "框架不在视口内" };
  const png = await page.screenshot({ clip });
  const dark = darkPixels(png);
  const name = `预览-${label}`.replace(/[\\/:*?"<>|\s]/g, "_");
  writeFileSync(join(OUT, `${name}.png`), png);
  return { label, ok: dark >= 300, dark, shot: `${name}.png` };
}

// ── 阶段 ──────────────────────────────────────────────────────────────
async function ready() {
  await until(async () => (await text()).trim().length > 20, 180000, 1000, "主窗口内容");
  log("主窗口：", (await text()).replace(/\s+/g, " ").slice(0, 160));
  log("地址：", page.url());
}

const execFileAsync = promisify(execFile);

/** 草稿附件的标签在 REST tags 入口可能不可见，交给 gh 查找。每次读取均确认草稿状态。 */
async function draftTransferAsset(repo, tag, filename, sinceMs) {
  const env = { ...process.env, GH_TOKEN: process.env.GITHUB_TOKEN || process.env.GH_TOKEN };
  const { stdout } = await execFileAsync("gh", ["release", "view", tag, "-R", repo, "--json", "isDraft,assets"], { env });
  const release = JSON.parse(stdout);
  if (release.isDraft !== true) throw new Error("转交验证码或核对码只能使用未发布的 QA 草稿");
  const eligible = (asset) => filename.test(asset.name) && Date.parse(asset.createdAt) >= sinceMs - 60000;
  const asset = release.assets.filter(eligible).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  if (!asset) return null;
  const downloaded = await execFileAsync("gh", ["release", "download", tag, "-R", repo, "-p", asset.name, "-O", "-"], { env });
  return downloaded.stdout;
}

/** 等人把收到的短信验证码转交过来（最多 15 分钟）：只认发码之后写入/上传的那一份。 */
async function waitSmsCode(sinceMs, relay = process.env.KWL_SMS_RELAY ?? "") {
  log("等待转交短信验证码：", relay.replace(/:[^:]*$/, ":…"));
  return until(
    async () => {
      if (relay.startsWith("file:")) {
        const f = relay.slice(5);
        if (existsSync(f) && statSync(f).mtimeMs >= sinceMs - 1000) return (readFileSync(f, "utf8").match(/\b(\d{4,8})\b/) ?? [])[1] ?? null;
        return null;
      }
      if (relay.startsWith("gh-release:")) {
        const [, repo, tag, name] = relay.split(":");
        const body = await draftTransferAsset(repo, tag, new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), sinceMs);
        return body?.match(/\b(\d{4,8})\b/)?.[1] ?? null;
      }
      throw new Error("KWL_SMS_RELAY 须为 file:<路径> 或 gh-release:<owner/repo>:<tag>:<文件名>");
    },
    15 * 60000,
    5000,
    "短信验证码转交",
  );
}

async function register() {
  const { KWL_EMAIL: email, KWL_PASSWORD: pw, KWL_NAME: name, KWL_CODE: code } = process.env;
  // KWL_CODE 可不给：云端 registration=open 时自助注册（自动开试用律所，本人为律所管理员；第 59 批 116 云端改为开放注册）
  if (!email || !pw || !name) throw new Error("register 需要 KWL_EMAIL / KWL_PASSWORD / KWL_NAME（凭码注册再给 KWL_CODE）");
  await ready();
  // 第 64 批：注册从外层页签改为登录卡片下方的“还没有账号？注册”（旧版本仍是页签，两种都认）；表单要等登录方式取到才出现
  await openRegister();
  // 第 69 批：注册分两步——①手机号 + 短信验证码 →“下一步”；②姓名、邮箱、密码（律所名称与邀请码收在“律所名称 / 邀请码”里）→“注册并继续”。
  // 第 68 批及以前是一页（邮箱、密码、姓名、手机号、验证码、律所名称、“我有邀请码”复选框）：两种都认
  const twoStep = await page.locator('[data-auth-step="register-phone"]').waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  const phoneInput = page.locator('input[type="tel"]');
  // 第 62 批：手机号 + 短信验证码（云端要求时界面才有这一栏）。验证码由收到短信的人转交：
  // KWL_SMS_RELAY=file:<路径>（本机：人把验证码写进这个文件）或 gh-release:<owner/repo>:<tag>:<文件名>（CI：人把验证码作为预发布附件上传，凭 GITHUB_TOKEN 读取）
  const fillPhone = async () => {
    const phone = process.env.KWL_PHONE;
    if (!phone) throw new Error("云端要求手机号验证：请给 KWL_PHONE 与 KWL_SMS_RELAY");
    await phoneInput.fill(phone);
    const sendAt = Date.now();
    await page.locator("button").filter({ hasText: /^\s*获取验证码\s*$/ }).first().click();
    const hint = await until(async () => {
      const t = await text();
      // 第 70 批：手机号已注册时云端在发码前就拒绝（不发短信，phone_taken）——原来认不出这句，要等满 30 秒才报“等待超时”
      // 第 74 批（D6）：“刚发过验证码，请 60 秒后再获取”（同一来源 60 秒内再发）也认，原来要等满 30 秒才报“等待超时”
      const m = t.match(/验证码已发送到\s*\S+|测试环境：验证码是\s*\d+|验证码没有发出[^\n]*|发送太频繁[^\n]*|秒后再重新获取[^\n]*|刚发过验证码[^\n]*|这个手机号已注册[^\n]*/);
      return m ? m[0] : null;
    }, 30000, 500, "短信发送结果");
    log("短信：", hint.replace(/\d{4,}/g, "<码>"));
    if (/已注册/.test(hint)) throw new Error(`这个手机号在线上已注册（云端没有发码）：注册要换一个没注册过的号码，或改用 entry=login-sms。${hint}`);
    if (/没有发出|太频繁|秒后再重新获取|刚发过验证码/.test(hint)) throw new Error(`短信没有发出：${hint}`);
    let sms = (hint.match(/测试环境：验证码是\s*(\d+)/) ?? [])[1] ?? "";
    if (!sms) sms = await waitSmsCode(sendAt);
    await page.locator('input[autocomplete="one-time-code"]').fill(sms);
    log("已填入转交的短信验证码");
  };
  if (twoStep) {
    await fillPhone();
    await shot("01-注册第一步");
    await btnExact("下一步").click();
    await page.locator('[data-auth-step="register-account"]').waitFor({ state: "visible", timeout: 10000 });
  }
  await page.locator('input[autocomplete="name"], input[placeholder="同事和客户看到的名字"]').first().fill(name);
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').first().fill(pw);
  if (twoStep) {
    if (code) {
      await page.locator("button.auth-more").first().click();
      await page.locator("input.activate-code").fill(code);
    }
  } else {
    // 第 67 批：注册表单只留占位文字（“姓名（同事和客户看到的名字）”），按 autocomplete 找姓名框（上面已填）。
    // “我有开通码或邀请码”：凭码注册才勾；开放注册不带码时保持不勾（第 59 批）。第 62 批：云端要求邀请码时没有这个勾选框、码框直接显示
    const cb = page.locator("label.auth-check input[type=checkbox]");
    if (await cb.count()) {
      if (Boolean(code) !== (await cb.isChecked())) await cb.setChecked(Boolean(code));
    }
    if (code) await page.locator("input.activate-code").fill(code);
    // 注册策略由云端 /v1/meta 异步取回后才决定是否显示手机号一栏：给了手机号就等它出现（旧云端或策略没开时 8 秒后照旧流程）
    if (process.env.KWL_PHONE) await phoneInput.first().waitFor({ state: "visible", timeout: 8000 }).catch(() => {});
    if (await phoneInput.count()) await fillPhone();
  }
  await shot("01-注册表单");
  // 第 72 批（F5）：Windows 安装包形态的登记耗时——点“注册并继续”到出现工作区，每 200 ms 采一次过渡页文案（阶段序列带相对时刻）
  const clickAt = Date.now();
  const phases = [];
  await btnExact("注册并继续").click();
  const outcome = await until(
    async () => {
      const t = await text();
      const ph = (t.match(/正在[^\n]{1,30}?…|这台电脑已登记[^\n]{0,30}/) ?? [])[0];
      if (ph && phases[phases.length - 1]?.text !== ph) phases.push({ at_ms: Date.now() - clickAt, text: ph });
      if (/等待管理员批准|等待批准这台电脑/.test(t)) return "pending";
      const err = await optText(page.locator(".activate-error"));
      if (err) return `error:${err}`;
      if (/#\/(welcome|home)?$/.test(new URL(page.url()).hash) && !/注册并继续/.test(t) && /事项|问答|首页/.test(t)) return "in";
      return null;
    },
    180000,
    200,
    "注册结果",
  );
  state.register_timing = { outcome: outcome.startsWith("error:") ? "error" : outcome, click_to_result_ms: Date.now() - clickAt, phases };
  saveState();
  log("注册耗时：", JSON.stringify(state.register_timing));
  if (outcome.startsWith("error:")) {
    await shot("01-注册失败");
    throw new Error(`注册失败：${mask(outcome.slice(6))}`);
  }
  if (outcome === "pending") {
    const check = (await page.locator('[aria-label="入组核对码"]').textContent()).trim();
    writeFileSync(join(OUT, "check-code.txt"), check + "\n", { mode: 0o600 });
    log("已提交入组申请；核对码已写入本机转交文件");
    await shot("02-等待管理员批准");
  } else {
    log("注册完成，已进入");
    await shot("02-注册后");
  }
}

/** 开通页上切到注册（第 64 批是表单下方的链接按钮，第 63 批及以前是页签）。 */
async function openRegister() {
  await authFormReady();
  // 第 69 批：已经在注册卡上（例如上一阶段停在注册第一步）就不再找“注册”入口
  if (await page.locator('[data-auth-step="register-phone"], [data-auth-step="register-account"]').count()) return;
  const tab = page.getByRole("tab", { name: "注册", exact: true });
  if (await tab.count()) return tab.click();
  await page.locator('[data-auth-page="activate"] button.btn-link').filter({ hasText: /^\s*注册\s*$/ }).first().click();
}

/** 第 64 批：登录页先显示“正在取得登录方式”的骨架，取到才出表单；取不到会显示“暂时取不到登录方式”（如实失败，不再等到超时）。
 * 记首屏证据：从开始等到表单出现用了多久、期间是否见过骨架、表单出现时有哪几种登录方式（Windows 首启“验证码登录迟到”的回归核对）。 */
async function authFormReady(ms = 60000) {
  const t0 = Date.now();
  let sawSkeleton = false;
  await until(
    async () => {
      if (await page.locator(".auth-unavailable").count()) throw new Error(`登录页取不到登录方式：${mask(await page.locator(".auth-unavailable").innerText())}`);
      if (await page.locator(".auth-skeleton").count()) sawSkeleton = true;
      return (await page.locator('[data-auth-page] form, .auth-seg, .login-box').count()) > 0 && !(await page.locator(".auth-skeleton").count()) ? true : null;
    },
    ms,
    250,
    "登录表单",
  );
  const methods = await page.getByRole("tab").allInnerTexts().catch(() => []);
  const ev = { form_ready_ms: Date.now() - t0, saw_skeleton: sawSkeleton, methods: methods.filter((x) => /登录/.test(x)).map((x) => x.trim()), app_uptime_s: Math.round((Date.now() - t0) / 1000) };
  log("登录页首屏：", JSON.stringify(ev));
  state.auth_first_screen ??= ev;
  saveState();
}

/** 开通页上回到登录（第 64 批：注册页的“已有账号？登录”；旧版本是页签）。 */
async function openLogin() {
  await authFormReady();
  const tab = page.getByRole("tab", { name: "登录", exact: true });
  if (await tab.count()) return tab.click();
  // 第 67 批：“已有账号？登录”从标题行移到表单下方（与登录页“还没有账号？注册”同一位置）；两种都认
  const back = page.locator('[data-auth-page="activate"] button.btn-link').filter({ hasText: /^\s*登录\s*$/ });
  if (await back.count()) await back.first().click();
}

async function login() {
  const { KWL_EMAIL: email, KWL_PASSWORD: pw } = process.env;
  await ready();
  await openLogin();
  // 第 63 批：云端开了验证码登录时登录页缺省是“验证码登录”（或上次用过的方式）——密码登录要先切过去
  await sleep(1500);
  const pwTab = page.getByRole("tab", { name: "密码登录" });
  if (await pwTab.count()) await pwTab.click();
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').first().fill(pw);
  await page.locator('form button[type="submit"]:visible').filter({ hasText: /^\s*登录\s*$/ }).first().click();
  const r = await until(async () => {
    const t = await text();
    if (/等待管理员批准|等待批准这台电脑/.test(t)) return "pending";
    const err = await optText(page.locator(".activate-error"));
    if (err) return `error:${err}`;
    if (!/忘记密码/.test(t) && /事项|问答/.test(t)) return "in";
    return null;
  }, 120000);
  log("登录结果：", r.startsWith("error:") ? r : r);
  await shot("登录后");
  if (r.startsWith("error:")) throw new Error(r);
}

/** 第 63 批：手机号验证码登录（开通页或已激活电脑的就地登录框）。 */
async function loginSms() {
  const phone = process.env.KWL_PHONE;
  if (!phone) throw new Error("login-sms 需要 KWL_PHONE 与 KWL_SMS_RELAY_LOGIN（或 KWL_SMS_RELAY）");
  await ready();
  // 第 64 批：开通页与整窗重新登录页都带 data-auth-page（旧版本开通页是“登录或注册”页签、重新登录在顶部横幅）
  const onActivate = (await page.locator('[data-auth-page="activate"]').count()) > 0 || (await page.getByRole("tablist", { name: "登录或注册" }).count()) > 0;
  const onRelogin = (await page.locator('[data-auth-page="relogin"]').count()) > 0;
  if (onActivate) await openLogin();
  else if (onRelogin) await authFormReady();
  else {
    // 就地登录框只在打开时取一次登录方式：先离开再回来，取到的是云端此刻的策略（例如断网恢复之后）
    await go("#/matters");
    await go("#/connections/account");
  }
  // 登录方式由云端 /v1/meta 异步取回后才出现
  const smsTab = page.getByRole("tab", { name: "验证码登录" });
  await smsTab.first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
  if (!(await smsTab.count())) throw new Error("界面上没有“验证码登录”：云端没有开放验证码登录，或这台电脑还登录着");
  await smsTab.first().click();
  // 第 71 批：这台已登记电脑的重新登录页，手机号一行只读显示打码号（验证码发到账号绑定的手机）——没有可编辑的手机号框就不填
  const tel = page.locator('input[type="tel"]:visible:not([readonly])');
  if (await tel.count()) await tel.first().fill(phone);
  else log("手机号已由这台电脑的账号带出（只读打码），只填验证码");
  const sendAt = Date.now();
  await page.locator("button:visible").filter({ hasText: /^\s*获取验证码\s*$/ }).first().click();
  const hint = await until(async () => {
    const t = await text();
    const m = t.match(/验证码已发送到\s*\S+|验证码已发送，\d+ 分钟内有效|测试环境：验证码是\s*\d+|这个手机号还没有注册账号[^\n]*|手机号验证码登录暂未开放[^\n]*|短信服务暂时不可用[^\n]*|连不上中软服务[^\n]*|获取验证码过于频繁[^\n]*|验证码已发送，请 \d+ 秒后[^\n]*|刚发过验证码，请 \d+ 秒后[^\n]*/);
    return m ? m[0] : null;
  }, 30000, 500, "短信发送结果");
  log("短信：", hint.replace(/\d{4,}/g, "<码>"));
  // 第 71 批：这台电脑的账号重新登录（只填验证码）发到账号绑定的手机，提示是“验证码已发送，N 分钟内有效”（打码手机号已在上面一行）——Windows 运行 45840639039 因此误判超时
  if (!/验证码已发送到|验证码已发送，\d+ 分钟内有效|测试环境/.test(hint)) throw new Error(`验证码没有发出：${hint}`);
  let sms = (hint.match(/测试环境：验证码是\s*(\d+)/) ?? [])[1] ?? "";
  if (!sms) sms = await waitSmsCode(sendAt, process.env.KWL_SMS_RELAY_LOGIN || process.env.KWL_SMS_RELAY || "");
  await page.locator('input[autocomplete="one-time-code"]:visible').first().fill(sms);
  log("已填入转交的短信验证码");
  await shot("登录-验证码已填");
  // 开通页上“登录”既是外层分段（登录｜注册）也是提交按钮：只点表单里的提交按钮（第 63 批 Windows 运行 45427882175 点到了分段）
  const clickAt = Date.now();
  await page.locator('form button[type="submit"]:visible').filter({ hasText: /^\s*登录\s*$/ }).first().click();
  let limitHandled = false;
  const r = await until(
    async () => {
      const t = await text();
      // 第 72 批（D-298 / D-303）：同一账号的电脑已达同时登录上限 → 选择页：截图，按缺省预选（最久没用的）点“退出所选电脑并继续”（可逆：那台电脑只是退出登录）
      if (!limitHandled && (await page.locator('[data-auth-step="device-limit"]').count())) {
        limitHandled = true;
        await shot("登录-同时登录已达上限");
        state.device_limit_page = { at_ms: Date.now() - clickAt, text: mask(((await optText(page.locator('[data-auth-step="device-limit"]'))) ?? "").slice(0, 400)) };
        saveState();
        await page.locator("button").filter({ hasText: /^\s*退出所选电脑并继续\s*$/ }).first().click();
        return null;
      }
      if (/等待管理员批准|等待批准这台电脑/.test(t)) return "pending";
      if (/这台电脑暂时不能继续/.test(t)) return `blocked:${(await optText(page.locator(".activate-error"))) ?? ""}`;
      // 先数再取（没有错误行时 textContent 会等满默认超时 20 秒）
      const al = page.locator('.activate-error[role="alert"]');
      const err = (await al.count()) ? await al.last().textContent().catch(() => null) : null;
      if (err && !/你已退出登录/.test(err)) return `error:${err}`;
      if (onActivate ? !/获取验证码/.test(t) && /事项|问答|开通的最后一步/.test(t) : !(await page.getByRole("tab", { name: "验证码登录" }).count()) && /已登录|登录中/.test(t)) return "in"; // 第 71 批：状态词统一为“登录中”
      return null;
    },
    180000,
    200,
    "验证码登录结果",
  );
  // 第 72 批（F5）：验证码登录点“登录”到进入的耗时（开通页 = 新电脑登记；就地登录 = 已登记电脑重新登录）
  (state.login_timing ??= []).push({ where: onActivate ? "activate" : "relogin", outcome: r.split(":")[0], click_to_result_ms: Date.now() - clickAt });
  saveState();
  log("验证码登录结果：", mask(r), `${Date.now() - clickAt} ms`);
  if (r === "pending") {
    const check = (await page.locator('[aria-label="入组核对码"]').textContent()).trim();
    writeFileSync(join(OUT, "check-code.txt"), check + "\n", { mode: 0o600 });
    log("新电脑已提交入组申请；核对码已写入本机转交文件");
  }
  await shot(r === "pending" ? "登录-等待批准这台电脑" : "登录-验证码登录后");
  if (r.startsWith("error:") || r.startsWith("blocked:")) throw new Error(mask(r));
}

/** 第 63 批：退出登录（设置 · 账号），核对出现就地登录框。 */
async function logout() {
  await ready();
  await go("#/connections/account");
  await btnExact("退出登录").first().click();
  await page.getByRole("dialog").getByRole("button", { name: "退出登录" }).click();
  await until(async () => /你已退出登录/.test(await text()), 30000, 500, "退出登录");
  const st = await inv("account.status");
  log("退出后：", JSON.stringify(st.ok ? { logged_in: st.result.logged_in, login_required: st.result.login_required } : st));
  await shot("退出登录后");
}

/** 第 63 批：管理员电脑上批准新电脑的入组申请（按 KWL_CHECK_CODE 逐位核对，一致才批准）。 */
async function approveJoin() {
  const want = (process.env.KWL_CHECK_CODE || "").replace(/\s+/g, "");
  if (!/^\d{6,}$/.test(want)) throw new Error("approve-join 需要 KWL_CHECK_CODE（新电脑屏幕上的入组核对码）");
  await ready();
  // 成员与待批准申请在“设置 · 管理”（#/connections/admin，缺省子标签“成员”）
  await go("#/connections/admin");
  const row = await until(
    async () => {
      // 别的阶段（例如同时在跟的任务）可能把页面切走：每轮确认还在成员页
      if (!(await page.evaluate(() => location.hash)).startsWith("#/connections/admin")) await go("#/connections/admin");
      const membersTab = page.getByRole("tab", { name: "成员" });
      if ((await membersTab.count()) && (await membersTab.first().getAttribute("aria-selected")) !== "true") await membersTab.first().click();
      for (const tr of await page.locator("tr").all()) {
        const t = (await tr.innerText()).replace(/\s+/g, "");
        if (t.includes(want)) return tr;
      }
      return null;
    },
    10 * 60000,
    5000,
    "待批准申请（核对码一致）",
  );
  await shot("批准-待批准申请");
  await row.getByRole("button", { name: "批准" }).click();
  await page.getByRole("button", { name: "已核对一致，批准" }).click();
  await until(async () => /已批准/.test(await text()), 60000, 500, "批准结果");
  log("已批准入组申请（核对码逐位一致）");
  await shot("批准-已批准");
}

async function awaitApproval(minutes = 45) {
  // 两种入组：账号在新电脑登录（D-186）批准后先显示“本所识别码”请律师比对再打开；邀请码入组由管理员的批准核对段（邀请码本机秘密段的 HMAC）
  // 认证，批准后直接打开——这时到“设置 · 账号与团队 · 本所识别码”取同一串数字比对（第 54 批真实走查：旧驱动只等前一种，邀请码入组会一直等到超时）
  const want = (process.env.KWL_FIRM_CODE || "").replace(/\s+/g, "");
  if (!want) throw new Error("没有给 KWL_FIRM_CODE：不能确认本所识别码，按产品要求不应继续");
  let lastShot = 0;
  let lastClick = 0;
  const got = await until(
    async () => {
      const t = await text();
      if (/已拒绝|被拒绝|没有批准这次申请/.test(t)) throw new Error("入组申请被拒绝");
      if (await page.locator('[aria-label="本所识别码"]').count()) return { via: "account", firm: (await page.locator('[aria-label="本所识别码"]').first().innerText()).trim() };
      if (!(await page.locator('[aria-label="入组核对码"]').count()) && !/等待管理员批准|等待批准这台电脑|正在完成激活/.test(t) && /事项|问答|开通的最后一步/.test(t)) return { via: "invite" };
      if (Date.now() - lastShot > 60000) {
        lastShot = Date.now();
        await shot("03-等待批准-现场");
        writeFileSync(join(OUT, "waiting-text.txt"), t);
      }
      if (Date.now() - lastClick > 30000) {
        lastClick = Date.now();
        await btnExact("现在查一下").click({ timeout: 2000 }).catch(() => {});
      }
      return null;
    },
    Number(minutes) * 60000,
    1500,
    "管理员批准",
  );
  if (got.via === "account") {
    log("已批准（账号新电脑）；本所识别码：", got.firm);
    await shot("03-已批准-本所识别码");
    if (got.firm.replace(/\s+/g, "") !== want) throw new Error(`本所识别码与管理员电脑上的不一致（${got.firm}）：按产品要求停止`);
    log("本所识别码与管理员电脑逐位一致");
    await btnExact("一致，打开").click();
    await until(async () => /事项|问答/.test(await text()) && !/本所识别码/.test(await text()), 180000, 1500, "进入主界面");
  } else {
    log("已批准（邀请码入组），已直接进入；到“设置 · 账号与团队”核对本所识别码");
    const st = await until(async () => {
      const r = await inv("kernel.status", {});
      return r.ok && r.result?.activation?.firm_check_code ? r.result.activation : null;
    }, 120000, 2000, "本机身份");
    await go("#/connections/account");
    await page.locator("summary", { hasText: "本所识别码" }).first().click().catch(() => {});
    await sleep(800);
    await shot("03-已批准-设置里的本所识别码");
    const firm = String(st.firm_check_code);
    log("本所识别码（这台电脑）：", firm, "；律所：", st.firm?.name, "；成员：", st.member?.name, st.member?.role);
    if (firm.replace(/\s+/g, "") !== want) throw new Error(`本所识别码与管理员电脑上的不一致（${firm}）：按产品要求停止`);
    log("本所识别码与管理员电脑逐位一致");
  }
  // 新电脑入组后要等首次同步取得席位令牌才能发起任务（第 54 批 Windows 运行 44918571693：入组约 20 秒就发起，开始前确认提示
  // “席位令牌未取得或已失效（联网后自动续期）……补齐后才能发起”）；等到取得为止并记下用了多久
  const seatT0 = Date.now();
  try {
    await until(async () => {
      const r = await inv("control_plane.status", {});
      return r.ok && r.result?.seat?.has_token ? r.result : null;
    }, 5 * 60000, 2000, "席位令牌");
  } catch (e) {
    // 取不到席位令牌：把同步各步结果留作证据（第 54 批：本所席位用完时新电脑登记成功但没有席位）
    const st = await inv("control_plane.status", {});
    writeFileSync(join(OUT, "control-plane-status.json"), JSON.stringify(st.ok ? { seat: st.result.seat, last_sync: st.result.last_sync, alerts: st.result.alerts } : st, null, 1));
    throw e;
  }
  log(`席位令牌已取得（入组进入后约 ${Math.round((Date.now() - seatT0) / 1000)} 秒）`);
  await sleep(3000);
  await go("#/");
  await sleep(2000);
  await shot("04-入组后主界面");
  log("已进入：", (await text()).replace(/\s+/g, " ").slice(0, 120));
}

async function diagnose(expect = "expect-ok") {
  const r = await inv("connection.diagnose", {});
  if (!r.ok) throw new Error(`检测连接调用失败：${r.code} ${r.message}`);
  const d = r.result;
  log("检测连接：", d.conclusion, "| tone", d.tone, "| gate", d.gate);
  for (const s of d.rows ?? []) log("  ", s.name, `${s.host ?? ""}:${s.port ?? ""}`, "→", s.class, s.label, `${s.elapsed_ms}ms`, s.detail ?? "");
  writeFileSync(join(OUT, `diagnose-${expect}.json`), JSON.stringify(d, null, 1));
  const cap = await inv("kernel.capabilities", {});
  if (cap.ok) {
    log("执行域：", cap.result.execution_domain?.label, "|", cap.result.execution_domain?.status);
    writeFileSync(join(OUT, `capabilities-${expect}.json`), JSON.stringify({ execution_domain: cap.result.execution_domain, customer_rows: cap.result.customer_rows }, null, 1));
  }
  await go("#/connections/general");
  await shot(`diagnose-${expect}`);
  const allOk = d.tone === "ok";
  if (expect === "expect-ok" && !allOk) log("注意：检测连接不是全部正常（见上）");
  if (expect === "expect-fail" && allOk) throw new Error("断网后检测连接仍显示全部正常");
}

async function qa(question, expectation = "reply") {
  await go("#/chat");
  const ta = page.locator("main textarea").first();
  await ta.fill(question);
  await page.locator('button[aria-label="发送"]').click();
  // 第 51 批：第一次用 AI 先弹“开始用 AI 之前”的告知（给律师本人，一次）；点“我知道了，继续”后这次提问照常发出
  // （第 59 批 macOS 新管理员第一次问答停在这个框上）
  const notice = page.locator("[role=dialog] button").filter({ hasText: /^\s*我知道了，继续\s*$/ }).first();
  if (await notice.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) {
    await shot("qa-首次用AI告知");
    await notice.click();
    log("已确认“开始用 AI 之前”的告知");
  }
  const started = Date.now();
  const outcome = await until(
    () => page.evaluate((asked) => {
      const query = [...document.querySelectorAll("main .msg-user")].findLast((el) => el.querySelector(".msg-text")?.textContent?.trim() === asked);
      if (query?.parentElement?.querySelector('.msg-assistant[aria-busy="true"]')) return null;
      const next = query?.nextElementSibling;
      if (next instanceof HTMLElement && next.matches(".msg-assistant") && !next.querySelector(".msg-stopped") && next.innerText.trim().length > 20) {
        return { kind: "reply", text: next.innerText.trim() };
      }
      const banner = document.querySelector("main .banner-red, main .banner-orange");
      return banner instanceof HTMLElement && banner.innerText.trim() ? { kind: "error", text: banner.innerText.trim() } : null;
    }, question),
    Number(process.env.KWL_QA_TIMEOUT_MIN || 15) * 60000,
    2000,
    "问答回答",
  );
  log(`问答用时 ${Math.round((Date.now() - started) / 1000)} 秒；界面结果 ${outcome.kind}`);
  writeFileSync(join(OUT, `qa-${Date.now()}.txt`), `问：${question}\n\n${outcome.text}\n`);
  await shot(expectation === "offline" ? "20-断网时问答" : "qa");
  if (expectation === "reply" && outcome.kind !== "reply") throw new Error("问答未生成已完成的模型回复");
  if (expectation === "offline" && (outcome.kind !== "error" || !/连不上|无法连接|连接.*失败|网络|未能取得回答/.test(outcome.text))) {
    throw new Error("断网时问答未显示连接错误");
  }
  return outcome.text;
}

// 开始面板字段（取自 eval/driver.js 的同一份界面约定）
const VERB = { "contract-review": "开始审查", pleading: "开始起草", "doc-revise": "开始修改", "demand-lit": "开始起草", "research-lit": "开始研究", "legal-opinion": "开始起草", amount: "开始测算", "litigation-budget": "开始测算", "dd-findings": "开始整理" };
async function task(cardFile) {
  const card = JSON.parse(readFileSync(cardFile, "utf8"));
  const base = card.base ? resolve(card.base) : resolve(cardFile, "..");
  const pick = async (startsWith) => {
    await page.locator("[role=option]").filter({ hasText: new RegExp(`^\\s*${startsWith}`) }).first().click();
    await sleep(300);
  };
  // KWL_MATTER_ID：沿用已建好、材料已导入的事项（中断后续跑用），跳过第 1、2 步
  let matterId = process.env.KWL_MATTER_ID || "";
  if (matterId) log("沿用已建事项：", matterId);
  else {
  // 1. 新建事项（真实对话框）
  await go("#/matters");
  await btnExact("新建事项").click();
  const dlg = page.locator("[role=dialog]").last();
  await dlg.waitFor();
  const m = card.matter;
  if (m.type) {
    await dlg.locator("button[type=button]").nth(0).click();
    await pick(m.type);
  }
  await dlg.locator("button[type=button]").nth(1).click();
  await pick(m.stance);
  await dlg.locator('input[placeholder^="例如：甲公司股权转让"]').fill(m.title);
  if (m.client) await dlg.locator('input[placeholder^="委托人"]').fill(m.client);
  if (m.counter) await dlg.locator('input[placeholder^="多个以顿号"]').fill(m.counter);
  // 客户授权（第 48 批 D-202：新建事项时的分段按钮；第 51 批 D-216 起改为每个事项第一次用 AI 时在“开始前确认”里逐案记录，
  // 新建事项不再问）：两种版本都认——有这组按钮就按“已取得”，没有就留到开始前确认那一步记录
  const authz = dlg.locator('[role=radiogroup][aria-label="客户是否同意使用 AI 辅助"] [role=radio]').filter({ hasText: /^\s*已取得\s*$/ });
  if (await authz.count()) await authz.click();
  if (m.asOf || m.region || m.eventDate) {
    await dlg.locator("button").filter({ hasText: "更多设置" }).first().click();
    if (m.eventDate) await dlg.locator('input[placeholder^="如 2023-05"]').fill(m.eventDate);
    if (m.region) await dlg.locator('input[placeholder^="如 上海市"]').fill(m.region);
    // 有模板起算日时对话框里还有一个日期框；分析截止日在“更多设置”里，排在最后
    if (m.asOf) await dlg.locator("input[type=date]").last().fill(m.asOf);
  }
  await shot("10-新建事项");
  await dlg.locator("button").filter({ hasText: /^\s*创建事项\s*$/ }).click();
  await until(async () => /#\/matter\/mat_/.test(page.url()), 30000, 500, "事项创建");
  matterId = page.url().match(/mat_[0-9a-zA-Z_-]+/)[0];
  log("事项已创建：", matterId);
  // 2. 加材料：给“选择文件”背后的真实文件输入框塞文件（与拖放同一路径：preload 经 webUtils 取路径交主进程登记）
  const files = card.files.map((f) => resolve(base, f));
  for (const f of files) if (!existsSync(f)) throw new Error(`材料不存在：${f}`);
  // 经 CDP 的 DOM.setFileInputFiles 给真实磁盘路径（与系统“选择文件”对话框同效）：Playwright 经 connectOverCDP 的 setInputFiles
  // 传的是内存里的文件内容，页面里的 File 没有磁盘路径，preload 的 webUtils.getPathForFile 取不到路径 → 客户端按设计拒收
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "main input[type=file]" });
  if (!nodeId) throw new Error("没有找到材料的文件输入框");
  await cdp.send("DOM.setFileInputFiles", { nodeId, files });
  await cdp.detach().catch(() => {});
  await until(async () => ((await page.locator("main").innerText()).match(/已添加/g) ?? []).length >= files.length, 180000, 1000, "材料加密导入");
  log(`材料已导入 ${files.length} 份`);
  await shot("11-材料已导入");
  }
  // 3. 开始面板
  await go(`#/start/${card.id}/${matterId}`);
  const sp = page.locator("[role=dialog]").last();
  await sp.waitFor();
  await sleep(1500);
  // 第 66 批起材料多于 4 份时清单先收起（“展开其余 n 份”）：先展开，否则只勾得到前 3 份，助手只读这 3 份（勾选即边界）
  const more = sp.locator("button.ss-doc-more");
  if (await more.count()) await more.first().click();
  // 只勾材料（第 67 批：“先看计划”复选框也有 aria-label，不能顺手勾上）
  for (const c of await sp.locator('input[type=checkbox][aria-label]:not([aria-label="开始前先给我看计划"])').all()) if (!(await c.isChecked())) await c.check();
  // 第 77 批：不常用的字段收在“更多选项”里（第 55 批起；填过的才自动展开）——卡片要填其中的字段时先展开
  const moreBtn = sp.locator('button.ss-more[aria-expanded="false"]');
  if (Object.keys(card.fields ?? {}).length && (await moreBtn.count())) await moreBtn.first().click();
  for (const [label, v] of Object.entries(card.fields ?? {})) {
    // 第 55 批：字段外层由 <label> 改为 <div>（逐项请求一栏里有多个输入框与按钮）；两种都认
    const field = sp.locator(".ss-field").filter({ has: page.locator(".ss-label", { hasText: label }) }).first();
    if (Array.isArray(v)) {
      for (const x of v) await field.locator("button").filter({ hasText: new RegExp(`^\\s*${x}\\s*$`) }).click();
    } else if (await field.locator("textarea, input:not([type=checkbox])").count()) {
      await field.locator("textarea, input:not([type=checkbox])").first().fill(v);
    } else {
      await field.locator("button").first().click();
      await pick(v);
    }
  }
  if (card.extra) await sp.locator('textarea[aria-label="补充要求"]').fill(card.extra);
  await sleep(1500);
  await shot("12-开始面板");
  // 第 69 批：还要先过一步确认时主按钮写“开始起草…”（原“下一步：确认”）；三种都认
  const verb = sp.locator("button").filter({ hasText: new RegExp(`^\\s*(${VERB[card.id] ?? "开始"}…?|下一步：确认)\\s*$`) }).first();
  await verb.click();
  for (let i = 0; i < 10 && !/#\/run\//.test(page.url()); i++) {
    await sleep(1500);
    const d2 = page.locator("[role=dialog]").last();
    if (await d2.count()) {
      // 第 51 批 D-216：本事项第一次用 AI——记录客户授权的依据与出处（本单材料是虚构案例，按“委托合同中的 AI 条款”记录）
      const record = d2.locator("button").filter({ hasText: /^\s*记录授权并开始\s*$/ }).first();
      if (await record.count()) {
        await d2.getByText("委托合同中的 AI 条款").first().click().catch(() => {});
        const ref = d2.locator('input[aria-label="授权依据的出处"]').first();
        if ((await ref.count()) && !(await ref.inputValue())) await ref.fill("委托代理合同（验收用虚构案例）第 9 条");
        await shot("12b-记录客户授权");
        await record.click().catch(() => {});
        continue;
      }
      // 第 51 批：首次使用 AI 的告知（给律师本人，一次）
      const notice = d2.locator("button").filter({ hasText: /^\s*我知道了，继续\s*$/ }).first();
      if (await notice.count()) {
        await notice.click().catch(() => {});
        continue;
      }
      const b = d2.locator("button").filter({ hasText: /^\s*(确认发起|开始)\s*$/ }).first();
      if (await b.count()) await b.click().catch(() => {});
    }
  }
  const [, runId] = page.url().match(/#\/run\/(run_[0-9a-zA-Z_-]+)/) ?? [];
  if (!runId) throw new Error("没有进入任务页");
  Object.assign(state, { matter_id: matterId, run_id: runId, card: card.id });
  saveState();
  log("任务已发起：", runId);
  // 4. 跟到终态：计划卡点“按这个计划开始”；论点提纲勾“同时确认事实”并确认；提问按卡片预设回答或选第一项
  const answers = [...(card.answers ?? [])];
  const started = Date.now();
  let last = "";
  const terminal = /^(succeeded|failed|partial|cancelled|canceled|timed_out|expired)/;
  for (;;) {
    const r = await inv("runs.get", { run_id: runId });
    const st = r.ok ? r.result.run?.status : `?${r.code}`;
    if (st !== last) {
      log("任务状态：", st);
      last = st;
    }
    if (r.ok && terminal.test(st)) break;
    if (Date.now() - started > (card.timeout_min ?? 75) * 60000) throw new Error("任务超时（驱动侧）");
    if (st === "waiting_approval" || st === "waiting_input") {
      await go(`#/run/${runId}/${matterId}`);
      await sleep(2500);
      const main = page.locator("main");
      const plan = main.locator("button").filter({ hasText: /^\s*按这个计划开始\s*$/ });
      const outline = main.locator("button").filter({ hasText: /^\s*确认并开始起草/ });
      // 第 77 批：连接器确认卡（专业数据库检索等）——存卡片原文与截图后点“允许”（卡片按 KWL_E2E_REJECT_CONNECTOR=1 时点“不允许”，验收拒绝路径）
      const connector = main.locator(".card-connector");
      if (await connector.count()) {
        writeFileSync(join(OUT, `approval-${Date.now()}.txt`), await connector.first().innerText());
        await shot(`13a-确认卡-${Date.now()}`);
        const reject = process.env.KWL_E2E_REJECT_CONNECTOR === "1";
        // 请求不合格的卡只有“退回让助手改正”（第 77 批）
        const back = connector.first().locator("button").filter({ hasText: /^\s*退回让助手改正\s*$/ });
        if (await back.count()) {
          await back.first().click();
          log("连接器确认卡请求不合格：已退回让助手改正");
        } else {
          await connector.first().locator("button").filter({ hasText: reject ? /^\s*不允许\s*$/ : /^\s*允许\s*$/ }).first().click();
          log(reject ? "已拒绝连接器确认卡" : "已允许连接器确认卡");
        }
        await sleep(3000);
        continue;
      }
      if (await plan.count()) {
        writeFileSync(join(OUT, "plan.txt"), await main.innerText());
        await shot("13-工作计划");
        await plan.first().click();
        log("已确认工作计划");
      } else if (await outline.count()) {
        writeFileSync(join(OUT, "outline.txt"), await main.innerText());
        const cb = main.locator("label", { hasText: "同时确认" }).locator("input[type=checkbox]");
        if ((await cb.count()) && !(await cb.first().isChecked())) await cb.first().check();
        await outline.first().click();
        log("已确认论点提纲");
      } else {
        const q = await main.innerText();
        writeFileSync(join(OUT, `question-${Date.now()}.txt`), q);
        await shot(`14-提问-${Date.now()}`);
        const opts = await main.locator("[role=radio], [role=checkbox]").all();
        const want = answers.shift();
        if (want && (await main.locator("textarea").count())) {
          await main.locator("textarea").first().fill(want);
          log("按预设回答：", want);
        } else if (opts.length) {
          await opts[0].click();
          log("提问未预设，选第一项：", (await opts[0].innerText()).slice(0, 60));
        }
        // 第 62 批：一张提问卡可能有多道题（如“论点确认”+“财产保全”），每组单选都要有选择，否则“确定”不可点、驱动原地打转
        for (const g of await main.locator("[role=radiogroup]").all()) {
          if (await g.locator('[role=radio][aria-checked="true"]').count()) continue;
          const first = g.locator("[role=radio]").first();
          if (!(await first.count())) continue;
          await first.click().catch(() => {});
          log("同卡另一题未预设，选第一项：", (await first.innerText().catch(() => "")).slice(0, 60));
        }
        const ok = main.locator("button").filter({ hasText: /^\s*确定\s*$/ });
        if (await ok.count()) await ok.first().click().catch(() => {});
      }
      await sleep(3000);
      continue;
    }
    await sleep(10000);
  }
  await go(`#/run/${runId}/${matterId}`);
  await sleep(3000);
  const runText = await page.locator("main").innerText();
  writeFileSync(join(OUT, "run-view.txt"), runText);
  await shot("15-任务完成");
  const run = (await inv("runs.get", { run_id: runId })).result;
  const arts = (await inv("artifacts.list", { matter_id: matterId })).result?.artifacts ?? [];
  const mine = arts.filter((a) => a.run_id === runId);
  state.artifacts = mine.map((a) => ({ id: a.artifact_version_id, filename: a.filename, kind: a.kind, status: a.status, version: a.version, is_latest: a.is_latest }));
  state.run_status = run?.run?.status;
  state.run_hash = await page.evaluate(() => location.hash);
  state.run_minutes = Math.round((Date.now() - started) / 60000);
  saveState();
  log(`任务终态 ${run?.run?.status}，用时约 ${state.run_minutes} 分钟；成果 ${mine.length} 份：`);
  for (const a of state.artifacts) log("   ", a.kind, a.filename);
  // 部分完成（partial）是产品如实报告“还有没做完的地方”（复核回看发现必须改的意见没落到文件等，D-182）：成果已交付、照常导出核对，
  // 但不记成成功——终态与“没做完的地方”原文写进证据（run-view.txt），由验收报告如实写明
  if (/^partial/.test(run?.run?.status ?? "")) log("注意：任务终态是“部分完成”——成果照常导出核对，验收按部分完成记录（见 run-view.txt 的“还有没做完的地方”）");
  else if (!/^(succeeded|completed)/.test(run?.run?.status ?? "")) throw new Error(`任务没有成功：${run?.run?.status}（${run?.run?.error ?? ""}）`);
}

/** 读 zip（docx/xlsx）里的一个条目：只用中央目录 + inflateRaw，不依赖第三方包。 */
function zipEntry(buf, name) {
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("不是 zip");
  const n = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < n; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const fnLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const cmt = buf.readUInt16LE(p + 32);
    const off = buf.readUInt32LE(p + 42);
    const fn = buf.toString("utf8", p + 46, p + 46 + fnLen);
    names.push(fn);
    if (fn === name) {
      const lfn = buf.readUInt16LE(off + 26);
      const lex = buf.readUInt16LE(off + 28);
      const data = buf.subarray(off + 30 + lfn + lex, off + 30 + lfn + lex + csize);
      return method === 0 ? data.toString("utf8") : inflateRawSync(data).toString("utf8");
    }
    p += 46 + fnLen + extra + cmt;
  }
  return name === null ? names : null;
}

async function exportAll() {
  if (!state.artifacts?.length) throw new Error("没有上一个任务的成果（先跑 task）");
  const dir = join(OUT, "exports");
  mkdirSync(dir, { recursive: true });
  const results = [];
  // 只导出每份成果的最新版本（任务过程中的旧版本在“成果”里另有，不逐个导出）
  const latest = new Map();
  for (const x of state.artifacts.filter((x) => /\.(docx|xlsx)$/i.test(x.filename))) {
    const cur = latest.get(x.filename);
    if (x.is_latest === true || !cur || (cur.is_latest !== true && (x.version ?? 0) > (cur.version ?? 0))) latest.set(x.filename, x);
  }
  for (const a of latest.values()) {
    await go(`#/review/${a.id}`);
    await sleep(2500);
    const btn = page.locator(".page-head-actions button").filter({ hasText: /^\s*下载/ }).first();
    const target = join(dir, a.filename.replace(/[\\/:*?"<>|]/g, "_"));
    writeFileSync(join(OUT, "next-save-path.txt"), target);
    const before = existsSync(target) ? statSync(target).mtimeMs : 0;
    await btn.click();
    log("已点“下载”，等系统保存对话框存到：", basename(target));
    // 对话框缺省位置（Windows“文档”、macOS“文稿”，应用给的缺省文件名）也认，再复制进证据目录：macOS 没有辅助功能权限时由人点“存储”；
    // Windows 由 win-save-dialog.ps1 直接按“保存”（第 54 批：往新式文件对话框的文件名框 WM_SETTEXT 不生效，文件仍存到缺省位置）
    // 也认“下载”：macOS 上由人点“存储”时，“文稿”里已有同名文件（律师自己的）就请他改存到“下载”，不覆盖别人的文件（第 59 批）
    const defaults = process.platform === "darwin" || process.platform === "win32" ? ["Documents", "Downloads"].map((d) => join(homedir(), d, basename(target))) : [];
    const befores = defaults.map((p) => (existsSync(p) ? statSync(p).mtimeMs : 0));
    const fresh = (p, b) => existsSync(p) && statSync(p).mtimeMs !== b && statSync(p).size > 0;
    const freshDefault = () => defaults.find((p, i) => fresh(p, befores[i])) ?? null;
    const waitMin = Number(process.env.KWL_SAVE_WAIT_MIN || 5);
    const ok = await until(async () => fresh(target, before) || Boolean(freshDefault()), waitMin * 60000, 1000, `保存 ${a.filename}`).catch((e) => (log(String(e)), false));
    if (ok && !fresh(target, before)) {
      await sleep(1500);
      const got = freshDefault();
      copyFileSync(got, target);
      log("已存到对话框缺省位置（文档 / 文稿 / 下载），复制进证据目录：", basename(target), "←", got);
    }
    if (!ok) {
      results.push({ file: a.filename, saved: false });
      continue;
    }
    await sleep(1500);
    const buf = readFileSync(target);
    const r = { file: a.filename, kind: a.kind, saved: true, bytes: buf.length, sha256: createHash("sha256").update(buf).digest("hex") };
    try {
      const names = zipEntry(buf, null);
      r.zip_entries = names.length;
      if (/\.docx$/i.test(target)) {
        const doc = zipEntry(buf, "word/document.xml") ?? "";
        r.paragraphs = (doc.match(/<w:p[ >]/g) ?? []).length;
        r.ins = (doc.match(/<w:ins /g) ?? []).length;
        r.del = (doc.match(/<w:del /g) ?? []).length;
        const cm = zipEntry(buf, "word/comments.xml");
        r.comments = cm ? (cm.match(/<w:comment /g) ?? []).length : 0;
        const authors = new Set([...doc.matchAll(/w:author="([^"]*)"/g)].map((x) => x[1]));
        r.authors = [...authors].slice(0, 4);
        r.text_chars = doc.replace(/<[^>]+>/g, "").length;
        r.has_token_residue = /〔[^〕]{1,20}〕/.test(doc.replace(/<[^>]+>/g, ""));
      } else {
        r.sheets = names.filter((x) => /^xl\/worksheets\/sheet\d+\.xml$/.test(x)).length;
      }
    } catch (e) {
      r.zip_error = String(e.message);
    }
    log("已导出：", JSON.stringify(r));
    results.push(r);
  }
  await shot("16-导出后");
  writeFileSync(join(OUT, "exports.json"), JSON.stringify(results, null, 1));
  const bad = results.filter((x) => !x.saved || x.zip_error);
  if (!results.length || bad.length) throw new Error(`导出未全部完成：${bad.map((x) => x.file).join("、") || "没有可导出的 Word/Excel"}`);
}

/** 第 62 批：每份 Office 成果（含旧版本）在复核页预览，再到任务页右栏看缺省选中的那份；任何一处没出图即失败。 */
async function preview() {
  if (!state.artifacts?.length) throw new Error("没有上一个任务的成果（先跑 task）");
  const office = state.artifacts.filter((x) => /\.(docx|xlsx)$/i.test(x.filename));
  const results = [];
  for (const a of office) {
    await go(`#/review/${a.id}`);
    results.push(await framePainted(`复核页-${a.filename}-v${a.version ?? "?"}`).catch((e) => ({ label: a.filename, ok: false, dark: 0, why: e.message })));
    log(JSON.stringify(results[results.length - 1]));
  }
  const runHash = state.run_hash ?? (state.run_id && state.matter_id ? `#/run/${state.run_id}/${state.matter_id}` : null);
  if (runHash) {
    await go(runHash);
    await sleep(3000);
    // 合同审查一类任务右栏缺省是“审查摘要”页签：先切到“成果”再看预览
    // 右栏页签是 .exec-right .tabs 里的普通按钮（不是 role=tab）；风险卡晚到时界面会自动切到“审查摘要”，所以等按钮出现再点、点完核对
    const tab = page.locator(".exec-right .tabs button").filter({ hasText: /^\s*成果(\s*\d+)?\s*$/ });
    await tab.first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 3 && (await tab.count()); i++) {
      await tab.first().click().catch(() => {});
      await sleep(1200);
      if (/\bactive\b/.test((await tab.first().getAttribute("class")) ?? "")) break;
    }
    await sleep(1500);
    results.push(await framePainted("任务页右栏-缺省选中").catch((e) => ({ label: "任务页右栏", ok: false, dark: 0, why: e.message })));
    log(JSON.stringify(results[results.length - 1]));
    // 右栏下拉里逐个切换（版本切换时预览要跟着换、不残留上一份）
    // 自绘下拉（components/Select.tsx，listbox 语义、键盘可用）：用键盘逐项选，避开列表滚动与遮挡
    const trigger = page.locator(".artifact-select").first();
    const n = await page.evaluate(() => document.querySelectorAll(".artifact-select").length);
    if (n > 0) {
      await trigger.click();
      const opts = await page.locator('[role="option"]').allInnerTexts();
      await page.keyboard.press("Escape");
      for (let i = 0; i < opts.length; i++) {
        if (!/\.(docx|xlsx)|Word|Excel|起诉状|律师函|意见|修订|清单|目录|备忘录|申请书|明细/.test(opts[i])) continue;
        await trigger.focus();
        await page.keyboard.press("Enter");
        await sleep(300);
        await page.keyboard.press("Home");
        for (let k = 0; k < i; k++) await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        results.push(await framePainted(`任务页右栏-${opts[i].slice(0, 24)}`).catch((e) => ({ label: opts[i], ok: false, dark: 0, why: e.message })));
        log(JSON.stringify(results[results.length - 1]));
      }
    }
  }
  writeFileSync(join(OUT, "preview-check.json"), JSON.stringify(results, null, 1));
  const bad = results.filter((r) => !r.ok);
  log(`预览核对：${results.length - bad.length}/${results.length} 出图`);
  if (bad.length) throw new Error(`预览没出图：${bad.map((b) => b.label).join("；")}`);
}

async function usage() {
  const q = await inv("quota.status", {});
  writeFileSync(join(OUT, "quota-status.json"), JSON.stringify(q, null, 1));
  log("额度状态（quota.status）：", JSON.stringify(q.ok ? q.result : q).slice(0, 1200));
  await go("#/connections/usage");
  await sleep(3500);
  const t = await page.locator("main").innerText();
  writeFileSync(join(OUT, "usage-page.txt"), t);
  log("套餐与用量页：\n" + t.slice(0, 1500));
  await shot("17-套餐与用量");
}

// ── 第 74 批（V48 D6）：团队共享两机验收——Windows 实机（成员）与 Mac（团队负责人 / 管理员）共用的阶段 ──────────────
// 方案：research/2026-11-28-V48-团队协作闭环与离所交接/16-Windows线上团队共享实机方案.md。
// 只经真实界面操作；读状态、核对结果时只调只读方法（workspaces.list、kernel.status、team.deviceShare.status、relay.status、team.roster、
// matters.list / matters.get、artifacts.list、artifacts.render_html、review.completeness、control_plane.status）。
// 每一步把结论写进 state.json 的 team.steps.<步>（ok / why / 证据文件名），team-report 汇总；码（团队邀请码、核对码）只进本机文件，不进日志与 state.json。
// 第 74 批（D6 加急）：KWL_TEAM_MODE=same_account——同一账号两台电脑（Mac 是团队负责人且持律所根，Windows 是同一账号的另一台电脑）：
// 不发邀请、不加同事、不改角色；复核交给本人，在另一台电脑上以同一人签发。其余步骤与“同事”模式相同。
const TEAM_MODE = process.env.KWL_TEAM_MODE === "same_account" ? "same_account" : "colleague";
const SAME_ACCOUNT = TEAM_MODE === "same_account";
const teamSt = () => (state.team ??= { steps: {} });
const teamMark = (step, ok, extra = {}) => {
  teamSt().steps[step] = { ok, at: new Date().toISOString(), ...extra };
  saveState();
};
/** 团队步骤统一出口：成功记 ok；失败记可读原因、截一张“失败-团队-<步>”，再抛出（工作流里该步 continue-on-error，后面不依赖它的步骤照常跑）。 */
async function teamStep(step, fn) {
  try {
    const extra = (await fn()) ?? {};
    teamMark(step, true, extra);
    log(`团队步骤 ${step}：通过`, JSON.stringify(extra).slice(0, 400));
  } catch (e) {
    const why = mask(String(e?.message ?? e)).slice(0, 400);
    teamMark(step, false, { why });
    await shot(`失败-团队-${step}`).catch(() => {});
    throw new Error(`团队步骤 ${step} 未通过：${why}`);
  }
}
// 同事电脑上没还原的当事人代号（如〔自然人·WFY7S1〕）
const TOKEN_RE = /〔[^〕\n]{0,24}[·・]\s*[A-Z0-9]{4,10}\s*〕/g;
const wsNow = async () => {
  const r = await inv("workspaces.list");
  return r.ok ? (r.result?.current ?? null) : null;
};
const wsBrief = (w) => (w ? { kind: w.kind ?? null, name: w.name ?? null, role: w.role ?? null } : null);
async function goTeam() {
  await go("#/connections/team");
  await until(async () => ((await page.locator("main").innerText().catch(() => "")).length > 40 ? true : null), 30000, 500, "团队页");
  await sleep(1500);
}
/** 团队页“团队共享”一行的“立即同步”（有才点；只是让同步提前，不点也会每 30 秒同步一次）。 */
async function syncNow() {
  const b = page.locator("button:visible").filter({ hasText: /^\s*立即同步\s*$/ });
  if (!(await b.count())) return false;
  await b.first().click().catch(() => {});
  await sleep(2500);
  return true;
}
/** 账号菜单切到某个工作空间（侧栏底部你的名字 → 工作空间列表）。 */
async function switchWorkspace(name) {
  await page.locator("button.sidebar-foot").first().click();
  const row = page.locator(".ws-menu-row").filter({ has: page.locator(".ws-menu-name", { hasText: name }) }).first();
  await row.waitFor({ state: "visible", timeout: 10000 });
  await row.click();
  await until(async () => ((await wsNow())?.name === name ? true : null), 180000, 1500, `切换到工作空间「${name}」`);
}
/**
 * 读对侧转交的一段文字（核对码等）：file:<路径> 或 gh-release:<owner/repo>:<tag>:<附件名>（附件名可含 *，取最新一份；凭 GITHUB_TOKEN 读取）。
 * since 之前的旧文件 / 旧附件不认（since = 0 表示不限）。
 */
async function relayRead(relay, { since = 0, re, what, minutes = 30 }) {
  log(`等待对侧转交${what}：`, relay.replace(/:[^:]*$/, ":…"));
  return until(
    async () => {
      if (relay.startsWith("file:")) {
        const f = relay.slice(5);
        if (!existsSync(f) || statSync(f).mtimeMs < since - 1000) return null;
        return (readFileSync(f, "utf8").match(re) ?? [])[0] ?? null;
      }
      if (relay.startsWith("gh-release:")) {
        const [, repo, tag, name] = relay.split(":");
        const pat = new RegExp(`^${name.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
        const body = await draftTransferAsset(repo, tag, pat, since);
        return body?.match(re)?.[0] ?? null;
      }
      throw new Error("转交通道须为 file:<路径> 或 gh-release:<owner/repo>:<tag>:<附件名>");
    },
    minutes * 60000,
    5000,
    what,
  );
}
const findTeamMatter = async (title) => {
  const r = await inv("matters.list");
  const list = r.ok ? (r.result?.matters ?? []) : [];
  return list.find((m) => m.collab_scope === "team" && (!title || String(m.title ?? "").includes(title))) ?? null;
};
const matterIdOf = (m) => m?.matter_id ?? m?.id ?? null;
/**
 * 自绘下拉（components/Select.tsx，listbox 语义）里选一项：用键盘选（Home + ↓×n + 回车）。
 * 列表贴着页面底部时会向上弹出并随滚动重新定位，直接点选项会一直“不稳定”（本机对跑：复核页“交给谁复核”点不中）。
 */
async function selectOption(trigger, re) {
  await trigger.scrollIntoViewIfNeeded().catch(() => {});
  await trigger.click();
  const list = page.locator('[role="listbox"]').last();
  await list.waitFor({ state: "visible", timeout: 10000 });
  const opts = await list.locator('[role="option"]').allInnerTexts();
  const i = opts.findIndex((t) => re.test(t.replace(/\s+/g, " ").trim()));
  if (i < 0) {
    await page.keyboard.press("Escape");
    throw new Error(`下拉里没有“${re.source}”（现有：${opts.map((t) => t.replace(/\s+/g, " ").slice(0, 20)).join("、")}）`);
  }
  await page.keyboard.press("Home");
  for (let k = 0; k < i; k++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await sleep(500);
}
const docsOf = async (matterId) => {
  const r = await inv("matters.get", { matter_id: matterId });
  return r.ok ? { matter: r.result?.matter ?? null, documents: r.result?.documents ?? [] } : { matter: null, documents: [] };
};
const artsOf = async (matterId) => {
  const r = await inv("artifacts.list", { matter_id: matterId });
  return r.ok ? (r.result?.artifacts ?? []) : [];
};
/** 事项页“事项成员”标签截图（团队共享事项常驻这一标签）；给了 expect 时等名单里出现它（角色变更晚一个同步周期显示），至多 1 分钟。 */
async function shotMatterMembers(matterId, name, expect = null) {
  const open = async () => {
    await go(`#/matter/${encodeURIComponent(matterId)}`);
    await sleep(2500);
    const tab = page.getByRole("tab", { name: "事项成员" });
    if (!(await tab.count())) return null;
    await tab.first().click();
    await sleep(1800);
    return (await page.locator(".mm-list").innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
  };
  let line = await open();
  for (let i = 0; line !== null && expect && !expect.test(line) && i < 6; i++) {
    await sleep(8000);
    line = await open();
  }
  if (line !== null) await shot(name);
  return line;
}
/** 真实文件输入框塞材料（与 task 第 2 步同一做法：CDP 给磁盘路径，preload 取得到路径）。 */
async function addMaterialFile(matterId, file) {
  const abs = resolve(file);
  if (!existsSync(abs)) throw new Error(`材料不存在：${abs}`);
  await go(`#/matter/${encodeURIComponent(matterId)}`);
  await sleep(2500);
  const mt = page.getByRole("tab", { name: /^材料/ });
  if (await mt.count()) await mt.first().click().catch(() => {});
  await sleep(1200);
  const before = (await docsOf(matterId)).documents.length;
  const cdp = await page.context().newCDPSession(page);
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector: "main input[type=file]" });
  if (!nodeId) throw new Error("事项页上没有材料的文件输入框（可能是只看角色或事项已结案）");
  await cdp.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
  await cdp.detach().catch(() => {});
  const want = basename(abs).replace(/\.[^.]+$/, "");
  const doc = await until(
    async () => {
      const err = await optText(page.locator("main .activate-error, main .banner-red"));
      if (err && /不能|失败|拒/.test(err)) throw new Error(`材料没加进去：${err}`);
      const d = (await docsOf(matterId)).documents;
      return d.length > before ? (d.find((x) => String(x.filename ?? "").includes(want)) ?? d[d.length - 1]) : null;
    },
    180000,
    1500,
    "材料加密导入",
  );
  return { filename: doc.filename, document_version_id: doc.document_version_id ?? null };
}

// ── Windows（成员）一侧 ──

/** 凭团队邀请码加入团队并切到团队空间（设置 · 账号 · 加入团队）；已在团队空间（重跑）则只核对。 */
async function teamJoin() {
  await ready();
  await teamStep("join", async () => {
    const wantName = process.env.KWL_TEAM_NAME || "";
    const before = await wsNow();
    if (before?.kind === "team" && (!wantName || before.name === wantName)) {
      await shot("T01-已在团队空间");
      return { already: true, workspace: wsBrief(before) };
    }
    const all = (await inv("workspaces.list")).result?.workspaces ?? [];
    const known = all.find((w) => w.kind === "team" && (!wantName || w.name === wantName));
    if (known && !known.current && (wantName || !process.env.KWL_TEAM_INVITE)) {
      await switchWorkspace(known.name);
      await shot("T01-切到团队空间");
      return { switched: true, workspace: wsBrief(await wsNow()) };
    }
    const code = (process.env.KWL_TEAM_INVITE || "").trim();
    if (!/^[A-Za-z0-9]{4}(-?[A-Za-z0-9]{4}){3}$/.test(code)) throw new Error("没有给 KWL_TEAM_INVITE（Mac 上“设置 → 团队 → 邀请成员”生成的 16 位团队邀请码）");
    await go("#/connections/account");
    const input = page.locator('input[aria-label="团队邀请码"]');
    await input.waitFor({ state: "visible", timeout: 30000 });
    await input.fill(code);
    await shot("T01a-填入团队邀请码");
    const clickAt = Date.now();
    await page.locator("form.ws-join button[type=submit]").first().click();
    const r = await until(
      async () => {
        const err = await optText(page.locator("form.ws-join .activate-error"));
        if (err) return `error:${err}`;
        const t = await text();
        if (/等待批准这台电脑|等待管理员批准/.test(t)) return "pending";
        if (await page.locator(".ws-switching").count()) return null;
        const w = await wsNow();
        return w?.kind === "team" ? "in" : null;
      },
      180000,
      1000,
      "加入团队",
    );
    if (r.startsWith("error:")) {
      // 重跑：上一次已经凭这个码加入过（码已用掉），这次只是登录进了个人空间——切到那个团队即可
      const teams = ((await inv("workspaces.list")).result?.workspaces ?? []).filter((w) => w.kind === "team");
      if (/已经是这个团队的成员/.test(r) && teams.length === 1) {
        await switchWorkspace(teams[0].name);
        await shot("T01-切到团队空间");
        return { switched: true, already_member: true, workspace: wsBrief(await wsNow()) };
      }
      throw new Error(`加入团队失败：${r.slice(6)}`);
    }
    if (r === "pending") {
      await shot("T01-加入后等待批准这台电脑");
      throw new Error("团队把“成员新电脑”设成了须管理员确认：请在 Mac 上“设置 → 团队 → 成员新电脑”批准这台电脑（或改回直接登录）后重跑");
    }
    await sleep(3000);
    const ws = await wsNow();
    await go("#/");
    await sleep(2000);
    await shot("T01-加入团队后");
    // 名额：团队有空余席位时这台电脑登记即自动分到；没有名额收不到团队共享事项、用不了 AI（不算失败，记下）
    const seat = await until(async () => {
      const c = await inv("control_plane.status", {});
      return c.ok && c.result?.seat?.has_token ? true : null;
    }, 3 * 60000, 3000, "席位令牌").catch(() => false);
    if (!seat) log("::warning::加入团队后 3 分钟内没有取得席位令牌：请管理员在“设置 → 团队 → 成员”给这位成员分配席位");
    return { joined: true, click_to_team_ms: Date.now() - clickAt, workspace: wsBrief(ws), seat: Boolean(seat) };
  });
}

/** 团队页“团队共享”→ 申请接收团队共享事项；12 位核对码写到 $KWL_E2E_OUT/team-check-code.txt（工作流把它作为预发布附件上传，Mac 读取后逐位核对）。 */
async function teamShareRequest() {
  await ready();
  await teamStep("share_request", async () => {
    await goTeam();
    let st = (await inv("team.deviceShare.status")).result ?? {};
    if (st.issuer === "firm_root" || st.state === "confirmed") {
      await shot("T02-这台电脑已可接收团队共享事项");
      return { already_confirmed: true };
    }
    if (st.supported !== true) throw new Error("云端或内核没有“申请接收团队共享事项”这一步（team.deviceShare 不支持）：线上应为 1.7.0 及以上");
    const row = page.locator(".device-row").filter({ has: page.locator(".device-k", { hasText: "团队共享" }) }).first();
    await row.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
    if (!(st.state === "pending" && st.check_code)) {
      const btn = page.locator("button:visible").filter({ hasText: /^\s*(申请接收团队共享事项|重新申请)\s*$/ }).first();
      await btn.waitFor({ state: "visible", timeout: 30000 }).catch(() => {});
      if (!(await btn.count())) throw new Error(`团队页上没有“申请接收团队共享事项”：${((await row.innerText().catch(() => "")) || "（没有团队共享一行）").replace(/\s+/g, " ").slice(0, 160)}`);
      await btn.click();
    }
    const codeEl = page.locator(".share-code").first();
    await codeEl.waitFor({ state: "visible", timeout: 60000 });
    const code = (await codeEl.innerText()).trim();
    if (code.replace(/\D/g, "").length !== 12) throw new Error(`核对码不是 12 位：长度 ${code.replace(/\D/g, "").length}`);
    writeFileSync(join(OUT, "team-check-code.txt"), `${code}\n`, { mode: 0o600 });
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await shot("T02-已申请接收团队共享事项");
    st = (await inv("team.deviceShare.status")).result ?? {};
    log("核对码已写入 team-check-code.txt（12 位；日志与 state.json 不记号码本身）");
    return { state: st.state ?? null, code_file: "team-check-code.txt" };
  });
}

/** 等 Mac 管理员核对确认这台电脑（本机证书换成律所根签的）；之后等所内同事之间同步可用。 */
async function teamShareAwait(minutes = 45) {
  await ready();
  await teamStep("share_confirmed", async () => {
    await goTeam();
    let lastNav = Date.now();
    const t0 = Date.now();
    await until(
      async () => {
        const k = await inv("kernel.status", {});
        if (k.ok && k.result?.device_issuer === "firm_root") return true;
        const s = (await inv("team.deviceShare.status")).result ?? {};
        if (s.state === "rejected") throw new Error("管理员拒绝了这台电脑的申请（核对码不一致或误点）：在 Mac 上核对后，这边点“重新申请”再跑一次");
        if (s.state === "expired") throw new Error("申请已过期（7 天）：重新申请");
        // 留在团队页（页面每 15 秒问一次结果）；每分钟重开一次，防止别的弹层挡住
        if (Date.now() - lastNav > 60000) {
          lastNav = Date.now();
          await goTeam();
        }
        return null;
      },
      Number(minutes) * 60000,
      3000,
      "管理员核对确认这台电脑",
    );
    const confirmMs = Date.now() - t0;
    // 换证后内核重启：等工作空间与同步状态回来
    await sleep(8000);
    await goTeam();
    const relay = await until(async () => {
      const r = await inv("relay.status");
      return r.ok && r.result ? r.result : null;
    }, 120000, 3000, "同步状态").catch(() => null);
    const ready2 = relay ? relay.blocked === null || relay.blocked === undefined : false;
    const row = page.locator(".device-row").filter({ has: page.locator(".device-k", { hasText: "团队共享" }) }).first();
    // 换证后页面可能还停在“已申请”那一块：重开团队页直到它换成已确认的说法（至多 1 分钟）
    await until(async () => {
      if (!/入组核对码/.test((await row.innerText().catch(() => "")) || "")) return true;
      await goTeam();
      return null;
    }, 60000, 3000, "团队共享一行更新").catch(() => {});
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await shot("T03-已可接收团队共享事项");
    // 核对码不进日志与 state.json（本机对跑发现：换证后这一行若还没刷新，会把“入组核对码 xxx xxx xxx xxx”带进来）
    const line = ((await row.innerText().catch(() => "")) || "").replace(/\s+/g, " ").replace(/\d{3}\s?\d{3}\s?\d{3}\s?\d{3}/g, "<核对码>").slice(0, 200);
    if (!ready2) log("::warning::这台电脑已确认，但同事之间同步还不可用：", relay?.blocked ?? "读不到");
    return { waited_ms: confirmMs, relay_blocked: relay?.blocked ?? "unknown", share_line: line };
  });
}

/** 等团队共享事项同步到这台电脑（标题含 KWL_TEAM_MATTER_TITLE）；截事项页与事项成员，记本人角色。 */
async function teamAwaitMatter(minutes = 60) {
  await ready();
  await teamStep("matter_received", async () => {
    const title = process.env.KWL_TEAM_MATTER_TITLE || "";
    let lastSync = 0;
    const t0 = Date.now();
    const m = await until(
      async () => {
        const hit = await findTeamMatter(title);
        if (hit) return hit;
        if (Date.now() - lastSync > 90000) {
          lastSync = Date.now();
          await goTeam();
          await syncNow();
        }
        return null;
      },
      Number(minutes) * 60000,
      5000,
      `团队共享事项「${title || "任意"}」到达`,
    );
    const id = matterIdOf(m);
    teamSt().matter_id = id;
    saveState();
    await go(`#/matter/${encodeURIComponent(id)}`);
    await sleep(3000);
    await shot("T10-收到团队共享事项");
    // 角色可能晚一个同步周期才到（负责人建好事项后再把我设为“一起办 · 可签发”）：至多等 KWL_TEAM_ROLE_WAIT_MIN 分钟
    const role = await until(async () => {
      const d = await docsOf(id);
      return d.matter?.my_role === "issuer" || d.matter?.my_role === "owner" ? d.matter.my_role : null;
    }, Number(process.env.KWL_TEAM_ROLE_WAIT_MIN || 10) * 60000, 5000, "本人角色为一起办 · 可签发").catch(async () => (await docsOf(id)).matter?.my_role ?? null);
    const members = await shotMatterMembers(id, "T11-事项成员", role === "issuer" ? /一起办 · 可签发/ : null);
    const d = await docsOf(id);
    return { matter_id: id, waited_ms: Date.now() - t0, my_role: role, documents: d.documents.length, members_line: members };
  });
}

/** 等负责人“交给我复核”的成果到达，预览核对当事人是真名（不是〔…·XXXX〕代号），流程条是“等你复核”。 */
async function teamVerify(minutes = 60) {
  await ready();
  await teamStep("verify_names", async () => {
    const id = teamSt().matter_id ?? matterIdOf(await findTeamMatter(process.env.KWL_TEAM_MATTER_TITLE || ""));
    if (!id) throw new Error("这台电脑上还没有那件团队共享事项（team-await-matter 没通过）");
    const names = (process.env.KWL_EXPECT_PARTY_NAME || "").split(/[、,，\s]+/).filter(Boolean);
    if (!names.length) throw new Error("没有给 KWL_EXPECT_PARTY_NAME（材料里的当事人姓名，如相对方的名字）");
    let lastSync = 0;
    const art = await until(
      async () => {
        const list = await artsOf(id);
        const mine = list.filter((a) => a.review?.assignee_is_me && a.status === "pending_review");
        const hit = mine.find((a) => /\.docx$/i.test(a.filename)) ?? mine[0];
        if (hit) return hit;
        if (Date.now() - lastSync > 90000) {
          lastSync = Date.now();
          await goTeam();
          await syncNow();
        }
        return null;
      },
      Number(minutes) * 60000,
      5000,
      "负责人交给我复核的成果",
    );
    teamSt().artifact = { id: art.artifact_version_id, filename: art.filename };
    saveState();
    await go(`#/review/${art.artifact_version_id}`);
    await sleep(2500);
    const painted = await framePainted(`团队-复核页-${art.filename}`).catch((e) => ({ ok: false, why: e.message }));
    await sleep(1000);
    await shot("T20-等你复核-预览");
    // 预览框架里的文字（沙箱框架；取不到时用同一份渲染结果 artifacts.render_html——预览显示的就是它）
    let frameText = "";
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      const t = await f.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      if (t.length > frameText.length) frameText = t;
    }
    const rh = await inv("artifacts.render_html", { artifact_version_id: art.artifact_version_id });
    const htmlText = rh.ok ? String(rh.result?.html ?? "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ") : "";
    const body = frameText || htmlText;
    const found = names.filter((n) => body.includes(n));
    const residue = [...new Set(body.match(TOKEN_RE) ?? [])];
    const stages = ((await page.locator(".rv-stages").innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    const hint = ((await page.locator(".rv-hint").first().innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    const ev = {
      artifact: art.filename,
      status: art.status,
      painted: painted.ok === true,
      text_source: frameText ? "preview_frame" : htmlText ? "render_html" : "none",
      names_expected: names.length,
      names_found: found.length,
      token_residue: residue.length,
      token_samples: residue.slice(0, 3).map((x) => x.replace(/[A-Z0-9]{4,10}/, "XXXX")),
      flow: stages.slice(0, 160),
      flow_hint: hint.slice(0, 160),
      waiting_for_me: /等你复核/.test(stages + hint),
    };
    writeFileSync(join(OUT, "team-verify.json"), JSON.stringify({ ...ev, names_missing: names.filter((n) => !found.includes(n)).length }, null, 1));
    // same_account：交给本人复核，流程条的写法以界面为准（只记下）；同事模式必须是“等你复核”
    if (!ev.waiting_for_me && !SAME_ACCOUNT) throw new Error(`流程条没有显示“等你复核”：${ev.flow}`);
    if (residue.length) throw new Error(`预览里还有 ${residue.length} 个没还原的当事人代号（D-326 回归）`);
    if (found.length < names.length) throw new Error(`预览里没找到 ${names.length - found.length} 个当事人姓名（共 ${names.length} 个）`);
    if (!ev.painted) log("::warning::预览框架出图核对没过（文字核对已过）：", painted.why ?? painted.dark);
    return ev;
  });
}

/** 签发负责人交给我的成果：逐条引用点“我已知悉”（不行再“确认支持”）、勾选签发前各项人工核对，点“确认签发”。 */
async function teamSign() {
  await ready();
  await teamStep("sign", async () => {
    const a = teamSt().artifact;
    if (!a?.id) throw new Error("没有要签发的成果（team-verify 没找到负责人交给我复核的那份）");
    await go(`#/review/${a.id}`);
    await sleep(3500);
    const checks = page.locator(".review-checks");
    await checks.waitFor({ state: "visible", timeout: 60000 });
    // 本人角色（一起办 · 可签发）可能晚一个同步周期到：签发区还写“不能签发”时重开页面再看，至多 10 分钟
    await until(async () => {
      if (await page.locator(".review-checks button").filter({ hasText: /^\s*(确认签发|正在签发…)\s*$/ }).count()) return true;
      await goTeam();
      await syncNow();
      await go(`#/review/${a.id}`);
      await sleep(4000);
      return null;
    }, 10 * 60000, 2000, "签发按钮出现（本人须为“一起办 · 可签发”）");
    // 引用逐条决定（系统已核到来源与版本的那几条）
    for (const item of await checks.locator(".claim-actions").all()) {
      if (await item.locator('button[aria-pressed="true"]').count()) continue;
      await item.locator("button").filter({ hasText: /^\s*我已知悉\s*$/ }).first().click().catch(() => {});
      await sleep(600);
    }
    for (const cb of await checks.locator('input[type="checkbox"]').all()) if (!(await cb.isChecked().catch(() => true))) await cb.check().catch(() => {});
    const reason = checks.locator('input[aria-label="不确认论点就签发的理由"]');
    if (await reason.count()) await reason.fill("自动化验收：论点由负责人在 Mac 上确认，复核人只核对文书");
    await sleep(800);
    const signBtn = checks.locator("button").filter({ hasText: /^\s*确认签发\s*$/ }).first();
    if (await signBtn.isDisabled()) {
      // 还有“支持待判”时改点“确认支持”
      for (const item of await checks.locator(".claim-actions").all()) {
        if (await item.locator('button[aria-pressed="true"]').count()) continue;
        await item.locator("button").filter({ hasText: /^\s*确认支持\s*$/ }).first().click().catch(() => {});
        await sleep(600);
      }
      await sleep(800);
    }
    await shot("T21-签发前检查");
    if (await signBtn.isDisabled()) {
      const why = ((await checks.locator(".banner-orange, .banner-red, .activate-error").allInnerTexts().catch(() => [])).join("；") || "签发按钮不可点（原因见截图 T21）").replace(/\s+/g, " ");
      throw new Error(`不能签发：${why.slice(0, 240)}`);
    }
    await signBtn.click();
    const done = await until(async () => {
      const arts = await artsOf(teamSt().matter_id);
      const x = arts.find((y) => y.artifact_version_id === a.id);
      if (x?.status === "approved") return x;
      const err = await optText(checks.locator(".activate-error"));
      if (err) throw new Error(`签发失败：${err}`);
      return null;
    }, 120000, 1500, "签发结果");
    await sleep(1500);
    await shot("T22-已签发");
    const stages = ((await page.locator(".rv-stages").innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    return { artifact: a.filename, status: done.status, approved_by: done.review?.approved_by_name ?? null, flow: stages.slice(0, 160) };
  });
}

/** 成员往团队共享事项里加一份材料（Mac 一侧核对收到）。 */
async function teamAddMaterial(file) {
  await ready();
  await teamStep("add_material", async () => {
    const id = teamSt().matter_id ?? matterIdOf(await findTeamMatter(process.env.KWL_TEAM_MATTER_TITLE || ""));
    if (!id) throw new Error("这台电脑上没有那件团队共享事项");
    const f = file || process.env.KWL_TEAM_MATERIAL;
    if (!f) throw new Error("没有给要加的材料（参数或 KWL_TEAM_MATERIAL）");
    const r = await addMaterialFile(id, f);
    await sleep(1500);
    await shot("T30-加了一份材料");
    // 让它尽快发出（不点也会在 30 秒内的同步里发出）
    await goTeam();
    await syncNow();
    return r;
  });
}

/** 团队相关页截图（团队页、事项成员、复核页；浅色与深色）。 */
async function teamShots(tag = "win") {
  await ready();
  await teamStep(`shots_${tag}`, async () => {
    const shots = [];
    const prev = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
      const sfx = theme === "light" ? "浅" : "深";
      await goTeam();
      await shot(`T90-${tag}-团队-${sfx}`);
      shots.push(`T90-${tag}-团队-${sfx}`);
      const id = teamSt().matter_id;
      if (id && (await shotMatterMembers(id, `T91-${tag}-事项成员-${sfx}`)) !== null) shots.push(`T91-${tag}-事项成员-${sfx}`);
      const a = teamSt().artifact ?? teamSt().submitted;
      if (a?.id) {
        await go(`#/review/${a.id}`);
        await sleep(3000);
        await shot(`T92-${tag}-复核页-${sfx}`);
        shots.push(`T92-${tag}-复核页-${sfx}`);
      }
    }
    await page.evaluate((v) => { if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme; }, prev);
    await go("#/");
    return { shots };
  });
}

// ── Mac（团队负责人 / 管理员）一侧 ──

/** 设置 · 账号 → 把工作室升级为团队（二次确认，不可撤回）；已是团队管理员则跳过。 */
async function teamUpgrade() {
  await ready();
  await teamStep("upgrade", async () => {
    const name = process.env.KWL_TEAM_NAME || "";
    const cur = await wsNow();
    if (cur?.kind === "team") {
      await shot("M01-已是团队");
      if (cur.role !== "admin") throw new Error(`当前工作空间是团队但本人不是管理员（${cur.role}）`);
      return { already: true, workspace: wsBrief(cur) };
    }
    if (name.length < 2) throw new Error("没有给 KWL_TEAM_NAME（团队名称，2～40 个字）");
    await go("#/connections/account");
    await page.locator("button:visible").filter({ hasText: /把工作室升级为团队/ }).first().click({ timeout: 30000 });
    const dlg = page.locator("form.ws-upgrade");
    await dlg.waitFor({ state: "visible", timeout: 10000 });
    await dlg.locator("input:not([type=checkbox])").first().fill(name);
    await dlg.locator("input[type=checkbox]").check();
    await shot("M01-升级为团队-确认");
    await dlg.locator("button[type=submit]").click();
    await until(async () => {
      const err = await optText(dlg.locator(".activate-error"));
      if (err) throw new Error(`升级失败：${err}`);
      return (await page.locator(".ws-done").count()) ? true : null;
    }, 60000, 1000, "升级结果");
    await sleep(2500);
    await shot("M02-已升级为团队");
    return { workspace: wsBrief(await wsNow()) };
  });
}

/** 设置 · 团队 · 同事之间同步 → 开通（团队版一位管理员确认即生效）；已开通则跳过。 */
async function teamRelayEnable() {
  await ready();
  await teamStep("relay_enable", async () => {
    await goTeam();
    const row = page.locator("#row-share-relay");
    await row.waitFor({ state: "visible", timeout: 30000 });
    const stateText = async () => ((await row.locator(".relay-state").innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    await until(async () => (/正在读取/.test(await stateText()) ? null : true), 30000, 500, "同事之间同步状态");
    let s = await stateText();
    if (/^已开通/.test(s)) {
      await row.scrollIntoViewIfNeeded().catch(() => {});
      await shot("M03-同事之间同步-已开通");
      return { already: true, state: s.slice(0, 80) };
    }
    if (/需要中软|升级后才能使用|经团队确认后/.test(s)) throw new Error(`不能开通：${s}`);
    const openEnable = async () => {
      const btn = row.locator("button").filter({ hasText: /^\s*(发起)?(重新)?开通…\s*$/ }).first();
      if (!(await btn.count())) throw new Error(`没有“开通…”按钮：${s}`);
      await btn.click();
      const d = page.getByRole("dialog").last();
      await d.waitFor({ state: "visible", timeout: 10000 });
      await sleep(1500); // 律所根备份状态（backup.status）与开通状态分开读：等它到了再看确认框要不要先导出
      return d;
    };
    let dlg = await openEnable();
    // 第 75 批（S-3 方案 A）：这台电脑持有律所根、还没导出过整机恢复包时，确认框先要求导出（主按钮“导出整机恢复包…”，没有“开通”）。
    // 导出走设置 → 备份与安全的同一流程：系统保存对话框（Windows 由 win-save-dialog.ps1 按“保存”，macOS 无辅助功能权限时由人点“存储”），
    // 存好后页面显示只出现一次的恢复码——不截图、不进日志（证据是公开仓库的运行产物）。
    if (await dlg.locator(".relay-backup-first").count()) {
      await shot("M03a-开通前先导出整机恢复包");
      const dir = join(OUT, "recovery");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(OUT, "next-save-path.txt"), join(dir, "整机恢复包"));
      await dlg.locator("button").filter({ hasText: /导出整机恢复包/ }).first().click();
      log("已点“导出整机恢复包…”，等系统保存对话框存好（macOS 无辅助功能权限时请人点“存储”）");
      const waitMin = Number(process.env.KWL_SAVE_WAIT_MIN || 5);
      await page.locator('ol[aria-label="恢复码"]').first().waitFor({ state: "visible", timeout: waitMin * 60000 });
      log("整机恢复包已导出（恢复码不记录）");
      await goTeam();
      await row.waitFor({ state: "visible", timeout: 30000 });
      await until(async () => (/正在读取/.test(await stateText()) ? null : true), 30000, 500, "同事之间同步状态");
      dlg = await openEnable();
      if (await dlg.locator(".relay-backup-first").count()) throw new Error("已导出整机恢复包，开通确认框仍要求先导出");
    }
    await shot("M03a-开通同事之间同步-确认");
    await dlg.locator("button").filter({ hasText: /^\s*(开通|确认开通|确认并发起)\s*$/ }).first().click();
    s = await until(async () => {
      const err = await optText(row.locator(".relay-err"));
      if (err) throw new Error(`开通失败：${err}`);
      const t = await stateText();
      return /^已开通|还需/.test(t) ? t : null;
    }, 90000, 1000, "开通结果");
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await shot("M03-同事之间同步-已开通");
    if (/还需/.test(s)) throw new Error(`还需要另一位管理员确认（律所版门限 2）：${s}`);
    return { state: s.slice(0, 80) };
  });
}

/** 设置 · 团队 → 邀请成员（姓名 + 角色“律师”）→ 16 位团队邀请码写到 $KWL_E2E_OUT/team-invite.txt（0600；日志只打前 4 位）。 */
async function teamInvite() {
  await ready();
  await teamStep("invite", async () => {
    if (SAME_ACCOUNT) return { skipped: true, reason: "same_account：同一账号两台电脑，不发邀请" };
    const name = process.env.KWL_TEAM_MEMBER_NAME || "Windows验收律师";
    await goTeam();
    await page.locator("button:visible").filter({ hasText: /邀请成员/ }).first().click({ timeout: 30000 });
    const form = page.locator("form.invite-form");
    await form.waitFor({ state: "visible", timeout: 10000 });
    await form.locator("input").first().fill(name);
    await form.locator(".role-opt").filter({ has: page.locator("b", { hasText: /^律师$/ }) }).first().click();
    await shot("M04a-邀请成员");
    await form.locator("button[type=submit]").click();
    const el = page.locator(".invite-code").first();
    await el.waitFor({ state: "visible", timeout: 30000 });
    const code = (await el.innerText()).trim();
    writeFileSync(join(OUT, "team-invite.txt"), `${code}\n`, { mode: 0o600 });
    await shot("M04-团队邀请码");
    await page.getByRole("dialog").locator("button").filter({ hasText: /^\s*完成\s*$/ }).first().click().catch(() => {});
    log(`团队邀请码已写入 team-invite.txt（${code.slice(0, 4)}-…，只能用一次、7 天有效）`);
    return { member_name: name, code_file: "team-invite.txt" };
  });
}

/** 设置 · 团队 · 电脑待确认：按对侧转交的 12 位核对码确认成员电脑（KWL_TEAM_CHECK_RELAY；逐位比对在内核）。 */
async function teamConfirmShare(minutes = 60) {
  await ready();
  await teamStep("confirm_share", async () => {
    const relay = process.env.KWL_TEAM_CHECK_RELAY || "";
    if (!relay) throw new Error("没有给 KWL_TEAM_CHECK_RELAY（file:<路径> 或 gh-release:<owner/repo>:<tag>:team-check-<运行编号>.txt）");
    const name = SAME_ACCOUNT ? "" : process.env.KWL_TEAM_MEMBER_NAME || "";
    const code = await relayRead(relay, { re: /\d{3}\s?\d{3}\s?\d{3}\s?\d{3}/, what: "成员电脑的核对码", minutes: Number(minutes), since: Number(process.env.KWL_TEAM_CHECK_SINCE || 0) });
    await goTeam();
    const row = await until(
      async () => {
        const r = page.locator("table.join-table tbody tr").filter({ has: page.locator("input.members-code-input") });
        const hit = name ? r.filter({ has: page.locator(".join-name", { hasText: name }) }) : r;
        if (await hit.count()) return hit.first();
        await goTeam();
        return null;
      },
      10 * 60000,
      5000,
      "电脑待确认里成员的申请",
    );
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await row.locator("input.members-code-input").fill(code);
    await shot("M05a-电脑待确认-已填核对码");
    await row.locator("button").filter({ hasText: /^\s*确认\s*$/ }).first().click();
    const res = await until(async () => {
      const err = await optText(row.locator(".members-row-error"));
      if (err) throw new Error(`确认失败：${err}`);
      return optText(page.locator(".join-done.is-ok"));
    }, 60000, 1000, "确认结果");
    await sleep(1500);
    await shot("M05-已确认成员电脑");
    return { result: String(res).replace(/\s+/g, " ").slice(0, 120) };
  });
}

/**
 * 新建团队共享事项：卡片里的名称、委托人、相对方、立场；“谁能看到”选“团队共享”、共享依据选“委托合同 / 授权委托书约定由本所律师团队承办”并写出处、
 * 勾上成员（KWL_TEAM_MEMBER_NAME）；建好后在“事项成员”把他改为“一起办 · 可签发”，再放卡片里的材料。事项编号记进 state（task 阶段用 KWL_MATTER_ID 沿用）。
 */
async function teamMatterCreate(cardFile) {
  await ready();
  await teamStep("matter_create", async () => {
    const card = JSON.parse(readFileSync(cardFile, "utf8"));
    const base = card.base ? resolve(card.base) : resolve(cardFile, "..");
    const m = card.matter;
    const title = process.env.KWL_TEAM_MATTER_TITLE || m.title;
    const who = process.env.KWL_TEAM_MEMBER_NAME || "Windows验收律师";
    const existing = await findTeamMatter(title);
    let id = matterIdOf(existing);
    if (!id) {
      // 上一次没建成时弹窗可能还开着：先关掉再从事项页重新打开
      await page.keyboard.press("Escape").catch(() => {});
      await go("#/");
      await go("#/matters");
      await btnExact("新建事项").click();
      const dlg = page.locator("[role=dialog]").last();
      await dlg.waitFor();
      await dlg.locator('input[placeholder^="例如：甲公司股权转让"]').fill(title);
      if (m.client) await dlg.locator('input[placeholder^="委托人"]').fill(m.client);
      if (m.counter) await dlg.locator('input[placeholder^="多个以顿号"]').fill(m.counter);
      if (m.stance) {
        await dlg.locator('button[aria-label^="我方立场"]').click();
        await page.locator("[role=option]").filter({ hasText: new RegExp(`^\\s*${m.stance}`) }).first().click();
      }
      const scope = dlg.locator('[role=radiogroup][aria-label="谁能看到"]');
      await scope.waitFor({ state: "visible", timeout: 20000 });
      // 第 73 批起两项是“只有我 | 团队共享”（早期稿叫“和同事一起办”，两种都认）
      const teamBtn = scope.locator("[role=radio]").filter({ hasText: /团队共享|和同事一起办/ }).first();
      await until(async () => ((await teamBtn.count()) && !(await teamBtn.isDisabled()) ? true : null), 60000, 1000, "“团队共享”可选").catch(async () => {
        throw new Error(`不能选“团队共享”：${((await dlg.locator(".scope-reason").innerText().catch(() => "")) || "原因见截图").replace(/\s+/g, " ")}`);
      });
      await teamBtn.click();
      const basis = dlg.locator('[role=radiogroup][aria-label="共享依据"]');
      await basis.waitFor({ state: "visible", timeout: 10000 });
      await basis.locator("[role=radio]").filter({ hasText: /委托合同 \/ 授权委托书约定由本所律师团队承办/ }).first().click();
      await dlg.locator('input[aria-label="共享依据的出处"]').fill(card.share_basis_ref ?? "委托代理合同（验收用虚构案例）第 3 条");
      if (!SAME_ACCOUNT) {
        const pick = dlg.locator("label.cp-row").filter({ has: page.locator(".cp-name", { hasText: who }) }).first();
        await until(async () => ((await pick.count()) ? true : null), 30000, 1000, `同事名单里有「${who}」`).catch(async () => {
          const toggle = dlg.locator("button.cp-toggle").first();
          if (await toggle.count()) await toggle.click();
          await pick.waitFor({ state: "visible", timeout: 10000 });
        });
        await pick.locator("input[type=checkbox]").check();
      }
      await shot("M10-新建团队共享事项");
      await dlg.locator("button").filter({ hasText: /^\s*创建事项\s*$/ }).click();
      await until(async () => {
        const err = await optText(dlg.locator(".banner-red"));
        if (err) throw new Error(`创建失败：${err}`);
        return /#\/matter\/mat_/.test(page.url()) ? true : null;
      }, 60000, 500, "事项创建");
      id = page.url().match(/mat_[0-9a-zA-Z_-]+/)[0];
    }
    teamSt().matter_id = id;
    teamSt().matter_title = title;
    saveState();
    // 事项成员：把同事改为“一起办 · 可签发”（same_account：只有本人，是负责人，不改角色）
    await go(`#/matter/${encodeURIComponent(id)}`);
    await sleep(2500);
    await page.getByRole("tab", { name: "事项成员" }).first().click();
    await sleep(1800);
    if (SAME_ACCOUNT) await shot("M11-事项成员-只有本人");
    const rowM = page.locator(".mm-row").filter({ has: page.locator(".mm-name", { hasText: who }) }).first();
    if (!SAME_ACCOUNT) {
      await rowM.waitFor({ state: "visible", timeout: 30000 });
      const sel = rowM.locator("button.select-trigger").first();
      if (!/一起办 · 可签发/.test(await sel.innerText().catch(() => ""))) {
        await selectOption(sel, /^一起办 · 可签发/);
        await until(async () => (/一起办 · 可签发/.test(await sel.innerText().catch(() => "")) ? true : null), 30000, 800, "角色改为一起办 · 可签发");
      }
      await sleep(1200);
      await shot("M11-事项成员-一起办可签发");
    }
    // 材料
    const have = (await docsOf(id)).documents.map((d) => String(d.filename ?? ""));
    const added = [];
    for (const f of card.files ?? []) {
      if (have.some((x) => x.includes(basename(f).replace(/\.[^.]+$/, "")))) continue;
      added.push(await addMaterialFile(id, resolve(base, f)));
    }
    await shot("M12-团队事项-材料");
    return { matter_id: id, mode: TEAM_MODE, ...(SAME_ACCOUNT ? { member: "本人（同一账号）", role: "owner" } : { member: who, role: "issuer" }), materials_added: added.length };
  });
}

/** 把最新的那份 Word 成果“交给 <成员> 复核”（复核页“交给谁复核”）。 */
async function teamSubmitReview() {
  await ready();
  await teamStep("submit_review", async () => {
    const id = teamSt().matter_id ?? state.matter_id;
    const who = process.env.KWL_TEAM_MEMBER_NAME || "Windows验收律师";
    const arts = (await artsOf(id)).filter((a) => (!state.run_id || a.run_id === state.run_id) && /\.docx$/i.test(a.filename) && a.is_latest !== false);
    const prim = arts.find((a) => /律师函|催告函|催款/.test(a.filename)) ?? arts[0];
    if (!prim) throw new Error("没有可交给复核的 Word 成果（先跑 task）");
    await go(`#/review/${prim.artifact_version_id}`);
    await sleep(3500);
    const sel = page.locator('button.select-trigger[aria-label^="交给谁复核"]').first();
    const hasSel = await sel.waitFor({ state: "visible", timeout: SAME_ACCOUNT ? 10000 : 30000 }).then(() => true, () => false);
    if (!hasSel && !SAME_ACCOUNT) throw new Error("复核页没有“交给谁复核”（这件事项不是团队共享事项，或还没有能复核签发的同事）");
    // same_account：交给本人（候选里本人写“你”，按钮是“自己复核签发”——第 74 批 FX9 改名，点了只是交给自己复核、不当场签发；旧名“交给自己复核”），在另一台电脑上以同一人签发
    const pickRe = SAME_ACCOUNT ? /^你/ : new RegExp(`^${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
    if (hasSel && !pickRe.test((await sel.innerText()).replace(/^.*：/, "").trim())) await selectOption(sel, pickRe);
    await sleep(800);
    const btn = page.locator("button:visible").filter({ hasText: SAME_ACCOUNT ? /^\s*(自己复核签发|交给自己复核|提交复核)\s*$/ : new RegExp(`^\\s*交给${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}复核\\s*$`) }).first();
    await shot("M20-交给谁复核");
    await btn.click();
    await until(async () => {
      const x = (await artsOf(id)).find((y) => y.artifact_version_id === prim.artifact_version_id);
      return x?.status === "pending_review" ? true : null;
    }, 60000, 1000, "提交复核");
    await sleep(1500);
    await shot("M21-已交给同事复核");
    teamSt().submitted = { id: prim.artifact_version_id, filename: prim.filename };
    saveState();
    const stages = ((await page.locator(".rv-stages").innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    return { artifact: prim.filename, flow: stages.slice(0, 160) };
  });
}

/** 等同事签发（同步过来的签名记录推算出“已签发”）。 */
async function teamAwaitSigned(minutes = 60) {
  await ready();
  await teamStep("signed_seen", async () => {
    const a = teamSt().submitted;
    if (!a?.id) throw new Error("没有交给同事复核的成果（先跑 team-submit-review）");
    let lastSync = 0;
    const x = await until(
      async () => {
        const y = (await artsOf(teamSt().matter_id)).find((z) => z.artifact_version_id === a.id);
        if (y?.status === "approved") return y;
        if (Date.now() - lastSync > 90000) {
          lastSync = Date.now();
          await goTeam();
          await syncNow();
        }
        return null;
      },
      Number(minutes) * 60000,
      5000,
      "同事签发",
    );
    await go(`#/review/${a.id}`);
    await sleep(3500);
    await shot("M30-同事已签发");
    const stages = ((await page.locator(".rv-stages").innerText().catch(() => "")) || "").replace(/\s+/g, " ");
    return { artifact: a.filename, status: x.status, approved_by: x.review?.approved_by_name ?? null, flow: stages.slice(0, 160) };
  });
}

/** 等同事加的材料同步过来（文件名含 KWL_TEAM_PEER_MATERIAL）。 */
async function teamAwaitMaterial(minutes = 60) {
  await ready();
  await teamStep("material_seen", async () => {
    const want = process.env.KWL_TEAM_PEER_MATERIAL || "";
    if (!want) throw new Error("没有给 KWL_TEAM_PEER_MATERIAL（同事加的材料文件名的一部分）");
    const id = teamSt().matter_id;
    let lastSync = 0;
    const d = await until(
      async () => {
        const hit = (await docsOf(id)).documents.find((x) => String(x.filename ?? "").includes(want));
        if (hit) return hit;
        if (Date.now() - lastSync > 90000) {
          lastSync = Date.now();
          await goTeam();
          await syncNow();
        }
        return null;
      },
      Number(minutes) * 60000,
      5000,
      "同事加的材料",
    );
    await go(`#/matter/${encodeURIComponent(id)}`);
    await sleep(2500);
    const mt = page.getByRole("tab", { name: /^材料/ });
    if (await mt.count()) await mt.first().click().catch(() => {});
    await sleep(1500);
    await shot("M31-收到同事加的材料");
    return { filename: d.filename };
  });
}

/**
 * 验收后清理（负责人电脑，手动跑）：结案 → 删除本事项数据（保留期未届满须写提前删除原因）→ 删除回执。
 * 0.13.0 会同时请中软删除加密副本；线上 1.8.0 的中继没有删除接口，回执写“待处理（会重试）”，中继升级到 1.9.0 后这台电脑自动重试。
 */
async function teamCleanup() {
  await ready();
  await teamStep("cleanup", async () => {
    const id = teamSt().matter_id;
    const title = teamSt().matter_title;
    if (!id || !title) throw new Error("state.json 里没有本次的团队共享事项");
    await go(`#/matter/${encodeURIComponent(id)}`);
    await sleep(2500);
    await page.locator("button.tab-more").click();
    await page.locator(".tab-more-menu [role=menuitem]").filter({ hasText: "结案与删除" }).first().click();
    await sleep(1500);
    const close = page.locator(".lifecycle-card button").filter({ hasText: /^\s*结案\s*$/ });
    if (await close.count()) {
      await close.first().click();
      await until(async () => (/已结案/.test(await page.locator(".lifecycle").innerText().catch(() => "")) ? true : null), 30000, 800, "结案");
    }
    const early = page.locator('input[aria-label="保留期未届满，仍要提前删除"]');
    if (await early.count()) {
      await early.check();
      await page.locator('input[aria-label="提前删除原因"]').fill("自动化验收的测试事项（虚构案例），验收完成后删除");
    }
    await page.locator('input[aria-label="输入事项名称以确认删除"]').fill(title);
    await shot("M90-删除前");
    await page.locator(".lifecycle-danger button").filter({ hasText: /删除本事项数据/ }).first().click();
    const receipt = await until(async () => {
      const t = (await page.locator("main").innerText().catch(() => "")).replace(/\s+/g, " ");
      return /删除于/.test(t) ? t : null;
    }, 60000, 1000, "删除回执");
    await shot("M91-删除回执");
    void receipt;
    // 回执表“中软上的加密副本”一行的状态（1.8.0 中继没有删除接口：排队重试；1.9.0：随后删除）；再记一次本机排队数（只读）
    const relayRow = ((await page.locator("tr").filter({ hasText: "中软上的加密副本" }).locator("td").nth(1).innerText().catch(() => "")) || "").trim();
    await sleep(20000);
    const st = await inv("relay.status");
    return { purged: true, relay_copy: relayRow.slice(0, 40), remote_delete_pending_after_20s: st.ok ? (st.result?.remote_delete_pending ?? null) : null };
  });
}

/** 汇总团队共享各步结论（工作流最后一步；不连界面）。必选步骤有一步没过即退出码 1。 */
async function teamReport() {
  const steps = state.team?.steps ?? {};
  const need = (process.env.KWL_TEAM_REQUIRED || "join,share_request,share_confirmed,matter_received,verify_names,sign,add_material").split(",").filter(Boolean);
  const rows = need.map((k) => [k, steps[k] ? (steps[k].ok ? "通过" : `未通过：${steps[k].why ?? ""}`) : "没跑到"]);
  for (const k of Object.keys(steps)) if (!need.includes(k)) rows.push([k, steps[k].ok ? "通过" : `未通过：${steps[k].why ?? ""}`]);
  for (const [k, v] of rows) log(`  ${k}：${v}`);
  writeFileSync(join(OUT, "team-report.json"), JSON.stringify({ at: new Date().toISOString(), required: need, steps }, null, 1));
  const bad = need.filter((k) => !steps[k]?.ok);
  if (bad.length) throw new Error(`团队共享未全部通过：${bad.join("、")}`);
}

function taskCompletion() {
  if (state.run_status !== "succeeded") throw new Error("真实任务未全部完成；请核对 run-view.txt 与任务终态");
}

const [phase, ...args] = process.argv.slice(2);
/**
 * 第 69 批：不登录也能核对的登录类页面（windows-e2e entry=install-only）——不发短信、不建账号：
 * 按线上 /v1/meta 出现的登录方式逐个截图（验证码登录、密码登录、找回密码、注册第一步），并核对卡片统一的骨架与页脚隐私说明。
 */
async function authPages() {
  await ready();
  await authFormReady();
  const t = await text();
  if (!/登录只核对账号信息，你的案卷不会上传/.test(t)) throw new Error("登录卡片页脚没有隐私说明（新版应有）");
  const sms = page.getByRole("tab", { name: "验证码登录" });
  const pw = page.getByRole("tab", { name: "密码登录" });
  log("登录方式：", (await sms.count()) ? "验证码 + 密码" : "只有密码");
  if (await sms.count()) {
    await sms.click();
    await sleep(300);
    await shot("01-登录-验证码");
  }
  if (await pw.count()) await pw.click();
  await sleep(300);
  await shot("02-登录-密码");
  const forgot = page.locator("button:visible").filter({ hasText: /^\s*忘记密码？\s*$/ });
  if (await forgot.count()) {
    await forgot.first().click();
    await sleep(400);
    await shot("03-找回密码");
    // 第 69 批第四轮起找回密码的返回写“返回”（标题行右侧）；旧版是“返回登录”——两种都认
    await page.locator("button:visible").filter({ hasText: /^\s*返回(登录)?\s*$/ }).first().click();
    await sleep(400);
  }
  await openRegister();
  const step1 = await page.locator('[data-auth-step="register-phone"]').waitFor({ state: "visible", timeout: 8000 }).then(() => true, () => false);
  await shot("04-注册第一步");
  log("注册：", step1 ? "两步（先手机号）" : "一页");
  // 卡片宽度一致（登录、注册同一张卡）
  const w = await page.locator(".auth-card").first().evaluate((el) => Math.round(el.getBoundingClientRect().width));
  log("卡片宽度：", w);
}

/**
 * 第 72 批（V46，D-300）：双端统一的实机证据——登录后逐页截图（深浅两色），并记录窗口与渲染事实：
 * 窗口外框 / 工作区（经主进程不可得时用 screen.avail*）、devicePixelRatio、平台类名、字体是否就绪，
 * 以及**实际用于渲染**的字体（CDP CSS.getPlatformFontsForNode：Windows 上中文应落到随包 Noto Sans SC，而不是雅黑回退；
 * 品牌字标应落到随包 Inter）。只读：不发起任务、不改设置；主题切换只改界面主题偏好并在结束时恢复。
 * 第 74 批（V48 D4，A10 双端一致性审计）加：
 * - 字体实测改为在页面里找“直接含文字”的节点再问 CDP（原先问 main / .sidebar 这类容器，容器自己没有文字，结果多为空）；
 * - 基线核对：用界面实际字体栈在 6 个字号 × 4 个行高下量基线位置，与 macOS 实测表（MAC_BASELINES）逐项比（应为 0）：DPR 1 须完全相同，缩放下容差取量化上限 0.5 + 1/DPR（表的取整误差 + 设备像素格子），超出才记不一致；
 * - 主区内容宽度（应与 macOS 同宽：滚动条占宽已扣回）、图标线宽令牌、文字抗锯齿彩边（侧栏文字的平均色差：灰度约 0～3，ClearType 约 15～30）；
 * - 团队相关页（第 73、74 批）：设置 · 团队（含成员表）、团队共享事项的“事项成员”。前置：登录的账号在团队工作空间里（管理员看得到成员表的管理列），
 *   这台电脑上有至少一个团队共享事项（collab_scope = team，需云端 1.8.0 及以上与所内同步中继）；不满足时如实记“跳过”及原因，不改任何状态。
 * 用法：gallery [标签]（标签进文件名，如 100 / 125 / 150）。
 */
// macOS（Chromium，SF + 苹方）实测：字号 12/13/14/16/20/28 × 行高 1.25/1.5/1.6/1.75 时，基线距行框顶部的 CSS px（DPR 1、1.25、1.5、2 相同）
const MAC_BASELINES = { sizes: [12, 13, 14, 16, 20, 28], lhs: [1.25, 1.5, 1.6, 1.75], baseline: [12, 13, 14, 15, 13, 14, 15, 16, 14, 16, 16, 17, 16, 18, 18, 20, 20, 22, 23, 25, 28, 31, 32, 35] };

/** 侧栏一块文字区域的“彩边”程度：深色像素上 max(R,G,B) − min(R,G,B) 的平均值。灰度抗锯齿约 0～3，ClearType 子像素约 15～30。 */
async function textChroma() {
  const box = await page.locator(".sidebar .nav-item").first().boundingBox().catch(() => null);
  if (!box) return null;
  const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: Math.min(160, box.width), height: box.height * 3 } });
  const { w, h, bpp, data } = decodePng(png);
  let sum = 0, n = 0;
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = [data[i * bpp], data[i * bpp + 1], data[i * bpp + 2]];
    if (0.299 * r + 0.587 * g + 0.114 * b < 170) { sum += Math.max(r, g, b) - Math.min(r, g, b); n++; }
  }
  return n ? Math.round((sum / n) * 10) / 10 : null;
}

async function gallery(tag = "100") {
  await ready();
  const facts = await page.evaluate(async (ref) => {
    await document.fonts.ready;
    const cls = document.documentElement.className;
    const fam = getComputedStyle(document.body).fontFamily;
    // 基线核对（第 74 批 D4）：与 macOS 表逐项比
    const host = document.createElement("div");
    host.style.cssText = "position:absolute;left:-9999px;top:0;white-space:nowrap";
    document.body.appendChild(host);
    const got = [];
    for (const s of ref.sizes) for (const lh of ref.lhs) {
      const d = document.createElement("div");
      d.style.cssText = `font-family:${fam};font-size:${s}px;line-height:${lh}`;
      d.innerHTML = '期限<span style="display:inline-block;width:0;height:0;vertical-align:baseline"></span>Ab';
      host.appendChild(d);
      got.push(Math.round(((d.lastElementChild ? d.querySelector("span").getBoundingClientRect().top : 0) - d.getBoundingClientRect().top) * 100) / 100);
      d.remove();
    }
    host.remove();
    // 第 74 批实机复核：基准表是 1 倍像素下取整的整数值（本身有 ±0.5 的取整误差）；缩放下基线还要对齐到设备像素，
    // 即落在 1/DPR 个 CSS 像素的格子上（125% 时 0.8、150% 时 0.67、Retina 0.5）。所以容差按量化上限取：
    // DPR 1 时两边都是整数，必须完全相同；其余 0.5 + 1/DPR（例：125% 下 24.0 对表中 25 是格子造成的，同一台 100% 正好 25）。
    // 原始值记在 baseline_raw、容差记在 baseline_tolerance 里备查。
    const dpr = window.devicePixelRatio || 1;
    const tol = dpr === 1 ? 0 : 0.5 + 1 / dpr;
    const mismatch = got.map((v, i) => (Math.abs(v - ref.baseline[i]) <= tol + 1e-6 ? null : `${ref.sizes[Math.floor(i / ref.lhs.length)]}px/${ref.lhs[i % ref.lhs.length]}:${v}≠${ref.baseline[i]}`)).filter(Boolean);
    return {
      inner: [window.innerWidth, window.innerHeight],
      outer: [window.outerWidth, window.outerHeight],
      screen_avail: [screen.availWidth, screen.availHeight],
      screen_pos: [window.screenX, window.screenY],
      dpr: window.devicePixelRatio,
      html_class: cls,
      body_font_family: fam,
      noto_500: document.fonts.check('500 14px "Noto Sans SC"', "法律"),
      noto_600: document.fonts.check('600 14px "Noto Sans SC"', "法律"),
      // 度量面（只含空格的 Segoe UI 本地面）是否真的加载上了：Windows 应为 loaded；macOS 不引用它（没有这一项或 unloaded）
      metrics_face: [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "KWL Metrics").map((f) => f.status).join(",") || "无",
      baseline_mismatch: mismatch,
      baseline_raw: got,
      baseline_tolerance: Math.round(tol * 100) / 100,
      icon_stroke: getComputedStyle(document.documentElement).getPropertyValue("--icon-stroke").trim(),
      scrollbar_size: getComputedStyle(document.documentElement).getPropertyValue("--scrollbar-size").trim(),
    };
  }, MAC_BASELINES);
  log(`窗口与渲染（${tag}%）：`, JSON.stringify(facts));
  if (facts.baseline_mismatch.length) log(`::warning::基线与 macOS 不一致 ${facts.baseline_mismatch.length} 组：${facts.baseline_mismatch.slice(0, 8).join("，")}`);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const usedFonts = async (selector) => {
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    if (!nodeId) return null;
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts.map((f) => `${f.familyName}${f.isCustomFont ? "（随包）" : ""}×${f.glyphCount}`).join("，");
  };
  // 在 scope 里找第一个“直接含文字”的元素（中文 / 西文各一个）打上探针，CDP 才量得到字体（容器自己没有文字时结果为空）
  const probe = (scope) =>
    page.evaluate((scope) => {
      for (const el of document.querySelectorAll("[data-kwl-probe]")) el.removeAttribute("data-kwl-probe");
      const out = {};
      const root = document.querySelector(scope);
      if (!root) return out;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const t = n.nodeValue || "";
        const el = n.parentElement;
        if (!el || !el.getClientRects().length) continue;
        const kind = /[\u4e00-\u9fff]/.test(t) ? "cjk" : /[A-Za-z]{2,}/.test(t) ? "latin" : null;
        if (!kind || out[kind] || el.hasAttribute("data-kwl-probe")) continue;
        el.setAttribute("data-kwl-probe", kind);
        out[kind] = `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/)[0] : ""}「${t.trim().slice(0, 12)}」`;
      }
      return out;
    }, scope);
  const fontsOf = async (scope) => {
    const where = await probe(scope);
    const r = {};
    for (const k of ["cjk", "latin"]) if (where[k]) r[`${k} ${where[k]}`] = await usedFonts(`[data-kwl-probe="${k}"]`).catch((e) => `取不到：${e.message.slice(0, 80)}`);
    return r;
  };
  const pages = [
    ["首页", "#/"],
    ["方法库", "#/methods"],
    ["问答", "#/chat"],
    ["成果", "#/deliverables"],
    ["期限提醒", "#/reminders"],
    ["设置-通用", "#/connections/general"],
    ["设置-账号", "#/connections/account"],
    ["设置-用量", "#/connections/usage"],
  ];
  const fontLog = {};
  const layout = {};
  for (const [name, hash] of pages) {
    await go(hash);
    await sleep(2200);
    await shot(`G${tag}-${name}-浅`);
    fontLog[name] = await fontsOf(".shell-main .main, .shell-main");
    // 主区内容宽度（扣掉内边距与滚动条）：与 macOS 同窗口宽度时应相同
    layout[name] = await page.evaluate(() => {
      const m = document.querySelector(".shell-main .main");
      if (!m) return null;
      const cs = getComputedStyle(m);
      return { content_w: Math.round(m.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)), scrollbar_w: m.offsetWidth - m.clientWidth, scrolls: m.scrollHeight > m.clientHeight + 1 };
    });
  }
  fontLog["侧栏"] = await fontsOf(".sidebar");
  fontLog["品牌"] = { sidebar: await usedFonts(".sidebar .brand-wordmark-text, .sidebar .brand text").catch(() => null) };
  await go("#/");
  await sleep(800);
  const chroma = await textChroma().catch(() => null);
  // 第 73、74 批团队相关页（前置见上；不满足时记跳过原因）
  const team = {};
  await go("#/connections/account");
  await sleep(1500);
  const hasTeamTab = (await page.getByRole("tab", { name: "团队", exact: true }).count()) > 0;
  if (!hasTeamTab) team["团队"] = "跳过：这个账号不在团队工作空间（设置里没有“团队”页签）";
  else {
    await go("#/connections/team");
    await sleep(2200);
    await shot(`G${tag}-团队-浅`);
    const members = page.locator("#sec-members");
    if (await members.count()) {
      await members.first().scrollIntoViewIfNeeded().catch(() => {});
      await sleep(600);
      await shot(`G${tag}-团队-成员表-浅`);
      team["团队"] = "已截：团队页、成员表";
    } else team["团队"] = "已截团队页；没有成员表（不是管理员或云端未下发）";
  }
  const shared = await inv("matters.list", {}).then((r) => (r.ok ? (r.result?.matters ?? r.result ?? []).find?.((m) => m.collab_scope === "team") : null)).catch(() => null);
  if (!shared) team["事项成员"] = "跳过：这台电脑上没有团队共享事项（collab_scope = team）";
  else {
    await go(`#/matter/${encodeURIComponent(shared.matter_id ?? shared.id)}`);
    await sleep(2200);
    const tab = page.getByRole("tab", { name: "事项成员" });
    if (await tab.count()) {
      await tab.first().click();
      await sleep(1800);
      await shot(`G${tag}-事项成员-浅`);
      team["事项成员"] = "已截";
    } else team["事项成员"] = "跳过：事项页没有“事项成员”页签（可能已被移出）";
  }
  log(`团队相关页（${tag}%）：`, JSON.stringify(team));
  writeFileSync(join(OUT, `gallery-${tag}.json`), JSON.stringify({ facts, layout, text_chroma: chroma, team, fonts: fontLog }, null, 1));
  log(`主区内容宽度（${tag}%）：`, JSON.stringify(layout), "文字彩边：", chroma);
  log(`实际渲染字体（${tag}%）：`, JSON.stringify(fontLog).slice(0, 2400));
  // 深色：只切界面主题偏好（与“设置 · 通用 · 外观”同一个键），截首页、问答（团队空间再加团队页）后恢复
  const prev = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  for (const [name, hash] of [["首页", "#/"], ["问答", "#/chat"], ...(hasTeamTab ? [["团队", "#/connections/team"]] : [])]) {
    await go(hash);
    await sleep(1500);
    await shot(`G${tag}-${name}-深`);
  }
  await page.evaluate((v) => { if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme; }, prev);
  await go("#/");
}

/**
 * 第 74 批（D4）：打开一个弹层（搜索面板，带半透明遮罩）后停住，供工作流整屏截图——看 Windows 右上角系统窗口控件浮层（titleBarOverlay 自带底色）
 * 盖在半透明遮罩上的样子（A10 §7：浮层底色不随遮罩变暗，浅色主题下可能是一块亮色方块）。不填、不提交；close-overlays 关掉。
 */
async function openOverlay() {
  await ready();
  await go("#/");
  await sleep(1200);
  // 与侧栏“搜索”同一入口（App.tsx 监听 kwl:search）：只打开搜索面板，不输入
  await page.evaluate(() => window.dispatchEvent(new Event("kwl:search")));
  await sleep(1200);
  const open = (await page.locator(".modal-mask:visible").count()) > 0;
  log("弹层：", open ? "已打开（搜索）" : "没打开");
  state.overlay_open = open;
  saveState();
}
async function closeOverlays() {
  await page.keyboard.press("Escape").catch(() => {});
  await sleep(400);
  await go("#/");
}

/** 第 72 批（F1）：记一次窗口事实（尺寸、位置、工作区、DPR、是否铺满工作区），供“再次启动恢复尺寸 / 最大化后再次启动恢复最大化”核对。 */
async function winfacts(label = "now") {
  await ready();
  const f = await page.evaluate(() => ({
    outer: [window.outerWidth, window.outerHeight],
    screen_pos: [window.screenX, window.screenY],
    screen_avail: [screen.availWidth, screen.availHeight],
    dpr: window.devicePixelRatio,
  }));
  f.fills_work_area = Math.abs(f.outer[0] - f.screen_avail[0]) <= 16 && Math.abs(f.outer[1] - f.screen_avail[1]) <= 16;
  (state.window_facts ??= {})[label] = f;
  saveState();
  log(`窗口事实（${label}）：`, JSON.stringify(f));
}

const phases = {
  ready, gallery, winfacts, "open-overlay": openOverlay, "close-overlays": closeOverlays, "auth-pages": authPages, register, login, "login-sms": loginSms, logout, "approve-join": approveJoin, "await-approval": awaitApproval, diagnose, qa, task, "task-completion": taskCompletion, export: exportAll, preview, usage, shot: (n) => shot(n ?? "shot"),
  // 第 74 批（D6）：团队共享两机验收
  "team-join": teamJoin, "team-share-request": teamShareRequest, "team-share-await": teamShareAwait, "team-await-matter": teamAwaitMatter, "team-verify": teamVerify, "team-sign": teamSign, "team-add-material": teamAddMaterial, "team-shots": teamShots,
  "team-upgrade": teamUpgrade, "team-relay-enable": teamRelayEnable, "team-invite": teamInvite, "team-confirm-share": teamConfirmShare, "team-matter-create": teamMatterCreate, "team-submit-review": teamSubmitReview, "team-await-signed": teamAwaitSigned, "team-await-material": teamAwaitMaterial, "team-cleanup": teamCleanup, "team-report": teamReport,
};
if (!phases[phase]) {
  console.error(`未知阶段：${phase}`);
  process.exit(2);
}
try {
  await phases[phase](...args);
  log(`阶段 ${phase} 完成`);
  process.exit(0);
} catch (e) {
  log(`阶段 ${phase} 失败：`, mask(e.message));
  await shot(`失败-${phase}`).catch(() => {});
  process.exit(1);
}
