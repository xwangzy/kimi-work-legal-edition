/**
 * 恢复份额工具的共用部分（V55 G0⑤）：命令行工具（scripts/escrow-tool.mjs）与客户端里的工具窗口（escrow-window.cjs）都经这里连本机内核。
 * - 通道地址由一次性连接码派生（与内核 services/escrow-tool-host.ts 的 toolAddress 同一算法）；只是本机套接字或命名管道，不监听网络端口；
 * - 一行一个 JSON；份额内容只从这里经过，不落盘、不进日志。
 */
const { createHash } = require("node:crypto");
const { connect } = require("node:net");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createInterface } = require("node:readline");

/** 连接码：12 位（数字与大写字母，不含 I L O U），空格与连字符不计；不合格返回 null。 */
function normalizeCode(raw) {
  const c = String(raw ?? "").replace(/[\s-]/g, "").toUpperCase();
  return /^[0-9A-HJKMNP-TV-Z]{12}$/.test(c) ? c : null;
}

function addressOf(code, platform = process.platform) {
  const id = createHash("sha256").update(`kwl-escrow-tool:${code}`).digest("hex").slice(0, 20);
  return platform === "win32" ? `\\\\.\\pipe\\kwl-escrow-${id}` : join(tmpdir(), `kwl-escrow-${id}`, "s");
}

class EscrowLink {
  constructor(sock, onClose = () => undefined) {
    this.sock = sock;
    this.n = 0;
    this.pending = new Map();
    createInterface({ input: sock }).on("line", (l) => {
      let m;
      try {
        m = JSON.parse(l);
      } catch {
        return;
      }
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (!p) return;
      if (m.error) p.no(Object.assign(new Error(m.error.message), { code: m.error.code ?? null, detail: m.error.detail ?? {} }));
      else p.ok(m.result);
    });
    sock.on("close", () => {
      for (const p of this.pending.values()) p.no(Object.assign(new Error("与客户端的连接断开了：请在客户端里重新打开一次，拿到新的连接码再来"), { gone: true }));
      this.pending.clear();
      onClose();
    });
    sock.on("error", () => undefined);
  }
  send(x) {
    return new Promise((ok, no) => {
      if (this.sock.destroyed) return no(Object.assign(new Error("与客户端的连接断开了：请重新拿一个连接码"), { gone: true }));
      const id = ++this.n;
      this.pending.set(id, { ok, no });
      this.sock.write(`${JSON.stringify({ id, ...x })}\n`);
    });
  }
  call(method, params = {}) {
    return this.send({ method, params });
  }
  close() {
    this.sock.destroy();
  }
}

/** 连上并出示连接码；连不上或连接码不对返回 { error }。 */
async function openLink(rawCode, onClose) {
  const code = normalizeCode(rawCode);
  if (!code) return { error: "连接码应为 12 位数字与字母" };
  const sock = connect(addressOf(code));
  const ok = await new Promise((r) => {
    sock.once("connect", () => r(true));
    sock.once("error", () => r(false));
  });
  if (!ok) return { error: "连不上：连接码不对、已过期，或客户端没有开着。" };
  const link = new EscrowLink(sock, onClose);
  try {
    await link.send({ code });
    return { link };
  } catch (e) {
    link.close();
    return { error: e.message };
  }
}

/** 回执上的时刻一律北京时间（律所存档用）。 */
const bj = (iso) => (Number.isFinite(Date.parse(iso)) ? `${new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 16).replace("T", " ")}` : String(iso));
/** 一条确认过的结果 → 可打印、可存档的回执（不含份额内容）。 */
const STATUS_W = { 已删除: "已删除", 待清: "待清　", 未发现: "未发现", 已发现: "已发现" };
function receiptText(r) {
  return [
    `${r.firm_name} · 恢复份额分发与删除回执`,
    `时间：${bj(r.at)}（北京时间）`,
    `恢复份额识别码：${r.fingerprint}`,
    "",
    "一、保管人签收",
    ...r.holders.map((h) => `  第 ${h.share_no} 份　${h.holder}　${h.read_back ? "已读回核对" : "已写出　　"}　签收：${h.acknowledged_at ? bj(h.acknowledged_at) : "未签收"}`),
    "",
    "二、删除情况",
    ...r.lines.map((l) => `  ${STATUS_W[l.status] ?? l.status}　${l.where}\n  　　　　${l.note}`),
    "",
    r.scope,
    "",
  ].join("\n");
}
/** 存成文件的样子：带 BOM、CRLF（Windows 记事本直接能看）。 */
const receiptFile = (r) => `﻿${receiptText(r).replace(/\n/g, "\r\n")}`;

module.exports = { normalizeCode, addressOf, EscrowLink, openLink, receiptText, receiptFile };
