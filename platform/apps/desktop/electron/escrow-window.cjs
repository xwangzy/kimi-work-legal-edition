/**
 * 恢复份额工具窗口（V55 G0⑤）：律所管理员在开通电脑上不装 Node、不开命令行，也能做完分发、读回核对、签收、删除，以及接回托管公钥与恢复事项。
 * 流程与命令行工具 scripts/escrow-tool.mjs 相同，判断全在内核（packages/kernel/src/services/escrow.ts）；这里只转述。
 *
 * 安全边界：
 * - 独立窗口、独立的内存会话（不落盘、无缓存）、沙箱、无开发者工具、不许截屏录屏；只能加载随包的三个静态文件，没有任何网络请求；
 * - 与主界面不共用渲染进程与 IPC：主界面只能“打开 / 关闭通道、看状态”（rendererEscrowBlocked），拿不到也传不进份额；
 * - 介质位置由主进程弹系统对话框选，路径直接交给内核；写出与读回都在内核里做，份额内容不经过任何窗口；
 * - 只有“逐行录入”那条路，律师敲进去的三行经这个窗口 → 主进程 → 本机套接字 → 内核，提交后立即清空，哪里都不存；
 * - 关窗、断开、到时，内核清掉已读入的份额（EscrowToolHost.close）；没走到最后的删除，本机份额都还在。
 */
const path = require("node:path");
const { openLink, receiptText, receiptFile } = require("./escrow-link.cjs");

const TOOL_HOST = "escrow";
const TOOL_URL = `kwl://${TOOL_HOST}/index.html`;
const CHANNEL = "kwl-escrow:op";
const FILES = { "/index.html": "text/html; charset=utf-8", "/tool.js": "text/javascript; charset=utf-8", "/tool.css": "text/css; charset=utf-8", "/tokens.css": "text/css; charset=utf-8" };

/** 主界面的渲染进程只能用这三个恢复份额接口；其余（含用读入的份额恢复事项）只能从工具里做。 */
const RENDERER_OK = new Set(["escrow.status", "escrow.tool_open", "escrow.tool_close"]);
function rendererEscrowBlocked(method, params) {
  const m = String(method);
  return (m.startsWith("escrow.") && !RENDERER_OK.has(m)) || (m === "recovery.restore_matter" && !!params && params.from_collected !== undefined);
}

const str = (v, n) => String(v ?? "").slice(0, n);
/** 工具页面能做的事 → 内核方法与参数（纯函数；多余的字段一律不转）。 */
const PLAIN_OPS = {
  status: () => ["escrow.status", {}],
  begin: (p) => ["escrow.begin", { holders: (Array.isArray(p.holders) ? p.holders : []).slice(0, 5).map((h) => str(h, 40)), redistribute: p.redistribute === true }],
  acknowledge: (p) => ["escrow.acknowledge", { share_no: Number(p.share_no), holder: str(p.holder, 40) }],
  finish: (p) => ["escrow.finish", { os_backup: p.os_backup === "found" ? "found" : p.os_backup === "none" ? "none" : "", os_backup_where: str(p.os_backup_where, 200) }],
  adopt_key: (p) => ["escrow.adopt", { public_key_pem: str(p.public_key_pem, 2000), fingerprint: str(p.fingerprint, 40) }],
  restore: (p) => ["escrow.restore", { matter_id: str(p.matter_id, 80).trim(), reason: p.reason === "device_lost" ? "device_lost" : "other" }],
  cancel: () => ["escrow.cancel", {}],
};
const READ_METHODS = { verify: "escrow.verify_share", adopt: "escrow.adopt", collect: "escrow.collect" };
/** 录入的三行拼成份额文本；不是三行返回 null。 */
function typedShare(rows) {
  const r = (Array.isArray(rows) ? rows : []).map((x) => str(x, 80).trim());
  return r.length === 3 && r.every(Boolean) ? ["KWS1", ...r].join("\n") : null;
}

/** 随包静态文件；tokens.css 打包时放在同一目录（scripts/package-desktop.mjs），源码直跑时取设计令牌原文件。 */
function toolFile(pathname, exists) {
  if (!Object.hasOwn(FILES, pathname)) return null;
  const f = path.join(__dirname, "escrow-tool", pathname.slice(1));
  return pathname === "/tokens.css" && !exists(f) ? path.join(__dirname, "../../../packages/design-tokens/src/tokens.css") : f;
}

function createEscrowTool({ electron, parent, exiting = () => false, log = () => undefined }) {
  const { BrowserWindow, dialog, ipcMain, session } = electron;
  const fs = require("node:fs");
  let win = null;
  let link = null;
  let expiresAt = null;
  let ses = null;
  /** 开始分发之后、做完之前：关窗先问一句。 */
  let midway = false;

  const dropLink = () => {
    const l = link;
    link = null;
    l?.close();
  };
  async function connect(code) {
    dropLink();
    let mine = null;
    const r = await openLink(code, () => {
      if (link !== mine) return;
      link = null;
      if (win && !win.isDestroyed()) win.webContents.send("kwl-escrow:gone");
    });
    if (r.link) mine = link = r.link;
    return r.link ? { connected: true } : { connected: false, message: r.error };
  }
  async function pickMedium(title) {
    const r = await dialog.showOpenDialog(win, { title, message: title, buttonLabel: "用这个位置", properties: ["openDirectory", "dontAddToRecent"], ...(process.platform === "darwin" ? { defaultPath: "/Volumes" } : {}) });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  }
  const call = async (method, params) => {
    if (!link) throw Object.assign(new Error("工具已经与客户端断开：请回到“设置 → 团队 → 恢复份额”重新打开"), { gone: true });
    return link.call(method, params);
  };
  const ops = {
    state: async () => ({ connected: !!link, expires_at: expiresAt, platform: process.platform }),
    connect: async (p) => connect(str(p.code, 40)),
    export: async (p) => {
      const n = Number(p.share_no);
      const holder = str(p.holder, 40);
      const dir = await pickMedium(`第 ${n} 份（${holder}）：请选放这一份的 U 盘`);
      if (!dir) return { canceled: true };
      return { ...(await call("escrow.export_share", { share_no: n, holder, dir })), place: path.basename(dir) || dir };
    },
    read: async (p) => {
      const method = Object.hasOwn(READ_METHODS, p.mode) ? READ_METHODS[p.mode] : null;
      if (!method) throw new Error("不认识的操作");
      if (p.typed !== undefined) {
        const text = typedShare(p.typed);
        if (!text) throw new Error("请把三行都填上（连同每行末尾的校验字符）");
        return call(method, { text });
      }
      const dir = await pickMedium("请选放着这一份恢复份额的 U 盘");
      return dir ? call(method, { path: dir }) : { canceled: true };
    },
    save_receipt: async () => {
      const { receipt } = await call("escrow.status", {});
      if (!receipt) return { saved: false };
      const r = await dialog.showSaveDialog(win, { defaultPath: path.join(electron.app.getPath("documents"), `恢复份额回执-${String(receipt.at).slice(0, 10)}.txt`), properties: ["dontAddToRecent", "showOverwriteConfirmation", "createDirectory"] });
      if (r.canceled || !r.filePath) return { saved: false };
      fs.writeFileSync(r.filePath, receiptFile(receipt), { mode: 0o600 });
      return { saved: true, name: path.basename(r.filePath) };
    },
    receipt: async () => {
      const { receipt } = await call("escrow.status", {});
      return { text: receipt ? receiptText(receipt) : null };
    },
    close: async () => void setImmediate(() => win?.close()),
  };
  for (const [k, f] of Object.entries(PLAIN_OPS)) ops[k] = async (p) => call(...f(p));

  ipcMain.handle(CHANNEL, async (e, op, params) => {
    const frame = e.senderFrame;
    if (!win || win.isDestroyed() || e.sender !== win.webContents || !frame || frame !== e.sender.mainFrame || !frame.url.startsWith(TOOL_URL)) return { ok: false, message: "只接受恢复份额工具窗口的调用" };
    const f = Object.hasOwn(ops, String(op)) ? ops[op] : null;
    if (!f) return { ok: false, message: "不认识的操作" };
    try {
      const result = await f(params && typeof params === "object" ? params : {});
      if (op === "begin") midway = true;
      if (op === "finish" || op === "cancel") midway = false;
      return { ok: true, result };
    } catch (err) {
      // 只记是哪一步，不记原因文字（原因里没有份额，但也没有必要留在日志里）
      log("MAIN_ESCROW_STEP_FAILED", { op: String(op).slice(0, 20) });
      return { ok: false, message: err.message, reason: err.detail?.reason ?? null, shares: err.detail?.shares ?? null, gone: err.gone === true };
    }
  });

  function toolSession() {
    if (ses) return ses;
    // 没有 persist: 前缀 = 只在内存里的会话
    ses = session.fromPartition("kwl-escrow", { cache: false });
    ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (d, cb) => cb({ cancel: !d.url.startsWith(`kwl://${TOOL_HOST}/`) }));
    ses.protocol.handle("kwl", async (req) => {
      const u = new URL(req.url);
      const f = req.method === "GET" && u.host === TOOL_HOST ? toolFile(u.pathname, fs.existsSync) : null;
      if (!f) return new Response("not found", { status: 404 });
      return new Response(await fs.promises.readFile(f), { headers: { "content-type": FILES[u.pathname], "x-content-type-options": "nosniff", "cache-control": "no-store" } });
    });
    return ses;
  }

  return {
    /** 打开窗口（已开着的换用新的连接码）；o.code 主界面刚从内核拿到的一次性连接码。 */
    async open(o = {}) {
      expiresAt = typeof o.expires_at === "string" && Number.isFinite(Date.parse(o.expires_at)) ? o.expires_at : null;
      const c = await connect(str(o.code, 40));
      if (win && !win.isDestroyed()) {
        win.webContents.reload();
        win.show();
        win.focus();
        return { ok: true, connected: c.connected };
      }
      const dark = o.theme === "dark";
      const main = parent();
      const b = main && !main.isDestroyed() ? main.getBounds() : null;
      win = new BrowserWindow({
        width: 760,
        height: 720,
        minWidth: 560,
        minHeight: 520,
        ...(b ? { x: Math.round(b.x + (b.width - 760) / 2), y: Math.round(b.y + Math.max(0, (b.height - 720) / 2)) } : {}),
        title: "恢复份额工具",
        show: false,
        minimizable: true,
        fullscreenable: false,
        backgroundColor: dark ? "#141312" : "#fbfaf9",
        webPreferences: { session: toolSession(), preload: path.join(__dirname, "escrow-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, spellcheck: false, devTools: false },
      });
      win.removeMenu?.();
      // 录入的份额不进截屏、录屏与远程共享
      win.setContentProtection(true);
      win.on("page-title-updated", (e) => e.preventDefault());
      win.on("close", (e) => {
        if (!midway || !link || exiting()) return;
        const r = dialog.showMessageBoxSync(win, { type: "question", buttons: ["接着做", "停下并关闭"], defaultId: 0, cancelId: 0, message: "恢复份额还没有分发完", detail: "现在停下，这台电脑上的份额都还在，下次可以接着做；已经写好的 U 盘请收好。分发完之前不能建团队事项。" });
        if (r === 0) e.preventDefault();
      });
      win.on("closed", () => {
        win = null;
        midway = false;
        dropLink();
      });
      win.once("ready-to-show", () => win?.show());
      await win.loadURL(`${TOOL_URL}?theme=${dark ? "dark" : "light"}`);
      return { ok: true, connected: c.connected };
    },
    close() {
      midway = false;
      if (win && !win.isDestroyed()) win.close();
    },
    isToolWindow: (w) => !!win && w === win,
  };
}

module.exports = { createEscrowTool, rendererEscrowBlocked, PLAIN_OPS, typedShare, toolFile, TOOL_URL, FILES };
