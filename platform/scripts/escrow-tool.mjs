#!/usr/bin/env node
/**
 * 恢复份额工具（V55 G0⑤）：把律所的 5 份恢复份额逐份交给保管人、读回核对、从这台电脑与备份里删除，并出四行回执；
 * 也用来在恢复开通电脑之后接回托管公钥，以及用任意 3 份份额恢复一个事项。
 *
 * 由律所的信息部门或指定合伙人本人操作，至少两人在场、保管人自带 U 盘；中软不到场、不经手份额。
 *
 *   node scripts/escrow-tool.mjs
 *
 * 不带任何参数：连接码与份额都在提示里输入，不进命令行历史。连接码在客户端里打开（设置 → 恢复份额），30 分钟内有效、只能用一次。
 * 本工具只转述内核的结果，判断都在内核（packages/kernel/src/services/escrow.ts）；份额不经过本工具写到任何地方。
 * 任何时候按 Ctrl+C 或输入“退出”都可以停下：没走到“删除”那一步之前，这台电脑上的份额都还在。
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";

if (process.argv.length > 2) {
  console.error("本工具不接受任何参数：连接码与份额请在提示里输入，不要写在命令行上。");
  process.exit(2);
}

class Quit extends Error {}
let muted = false;
const rl = createInterface({
  input: process.stdin,
  output: new Writable({ write: (c, e, cb) => (muted || process.stdout.write(c, e), cb()) }),
  terminal: process.stdin.isTTY === true,
});
// 逐行排队取用：粘贴多行、或用管道喂输入时不丢行
const lines = [];
const waiters = [];
let ended = false;
rl.on("line", (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
rl.on("close", () => {
  ended = true;
  for (const w of waiters.splice(0)) w(null);
});
rl.on("SIGINT", () => rl.close());
const say = (s = "") => process.stdout.write(`${s}\n`);
async function ask(q, { hidden = false } = {}) {
  process.stdout.write(q);
  muted = hidden;
  const l = lines.length ? lines.shift() : ended ? null : await new Promise((r) => waiters.push(r));
  muted = false;
  if (hidden) say();
  if (l === null || l.trim() === "退出") throw new Quit();
  return l.trim();
}
async function yes(q) {
  for (;;) {
    const a = await ask(`${q}（输入“是”或“否”）：`);
    if (a === "是") return true;
    if (a === "否") return false;
  }
}

/** 与内核 toolAddress 同一算法：通道地址由连接码派生。 */
function addressOf(code) {
  const id = createHash("sha256").update(`kwl-escrow-tool:${code}`).digest("hex").slice(0, 20);
  return process.platform === "win32" ? `\\\\.\\pipe\\kwl-escrow-${id}` : join(tmpdir(), `kwl-escrow-${id}`, "s");
}
class Link {
  constructor(sock) {
    this.sock = sock;
    this.n = 0;
    this.pending = new Map();
    createInterface({ input: sock }).on("line", (l) => {
      const m = JSON.parse(l);
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (!p) return;
      if (m.error) p.no(Object.assign(new Error(m.error.message), { detail: m.error.detail ?? {} }));
      else p.ok(m.result);
    });
    sock.on("close", () => {
      for (const p of this.pending.values()) p.no(Object.assign(new Error("与客户端的连接断开了：请在客户端里重新打开一次，拿到新的连接码再来"), { gone: true }));
      this.pending.clear();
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
}
async function open() {
  for (let i = 0; i < 3; i++) {
    const code = (await ask("请输入客户端上显示的 12 位连接码（输入时不显示）：", { hidden: true })).replace(/[\s-]/g, "").toUpperCase();
    const sock = connect(addressOf(code));
    const ok = await new Promise((r) => {
      sock.once("connect", () => r(true));
      sock.once("error", () => r(false));
    });
    if (ok) {
      const l = new Link(sock);
      try {
        await l.send({ code });
        return l;
      } catch (e) {
        say(e.message);
      }
    } else say("连不上：连接码不对、已过期，或客户端没有开着。");
  }
  throw new Quit();
}
/** 做一步；内核说不行就把原因说给操作人听，由他决定再试还是停下。 */
async function attempt(fn) {
  for (;;) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Quit || e.gone) throw e;
      say(`没有做成：${e.message}`);
      if (!(await yes("再试一次？"))) throw new Quit();
    }
  }
}
/** 读一份：插入介质后给出位置，或逐行录入（录入不回显）。 */
async function readShare(link, method, label) {
  return attempt(async () => {
    const where = await ask(`${label}：插好介质后输入它的位置（如 E:\\ 或 /Volumes/USB），或输入“录入”逐行敲：`);
    if (where !== "录入") return link.call(method, { path: where });
    const rows = ["KWS1"];
    for (const t of ["KWS1 下面的第 1 行", "第 2 行", "第 3 行"]) rows.push(await ask(`${t}（连同行末的校验字符，输入时不显示）：`, { hidden: true }));
    return link.call(method, { text: rows.join("\n") });
  });
}

const STATUS_W = { 已删除: "已删除", 待清: "待清　", 未发现: "未发现", 已发现: "已发现" };
function receiptText(r) {
  return [
    `${r.firm_name} · 恢复份额分发与删除回执`,
    `时间：${r.at}`,
    `托管公钥指纹：${r.fingerprint}`,
    "",
    "一、保管人签收",
    ...r.holders.map((h) => `  第 ${h.share_no} 份　${h.holder}　${h.read_back ? "已读回核对" : "已写出　　"}　签收：${h.acknowledged_at ?? "未签收"}`),
    "",
    "二、删除情况",
    ...r.lines.map((l) => `  ${STATUS_W[l.status] ?? l.status}　${l.where}\n  　　　　${l.note}`),
    "",
    r.scope,
    "",
  ].join("\n");
}

async function distribute(link, st) {
  say("\n分发要做四件事：写出 5 份、读回任意 3 份核对、保管人签收、删除这台电脑上的份额。约 20 分钟，请至少两人在场，保管人自带 U 盘。");
  say("任意 3 份就能打开本所全部团队事项：同一个人最多保管 2 份，人手不够的可以写保管处所（如“银行保管箱”）。\n");
  let redistribute = false;
  if (st.local_shares === 0) {
    say("重新分发会换一把新的托管钥匙，原来的份额对这台电脑上的事项不再有用。找得到原来 3 份份额的，请选“接回托管公钥”，不要重新分发。");
    if (!(await yes("确认原来的份额找不齐了，重新分发？"))) return;
    redistribute = true;
  }
  let shares = st.distribution && !st.distribution.deleted_at && !redistribute && st.distribution.shares.length && (await yes(`上次写出过 ${st.distribution.shares.length} 份、没有做完。接着做？`)) ? st.distribution.shares.map((s) => ({ ...s, share_no: Number(s.share_no), done: true })) : null;
  if (!shares) {
    shares = await attempt(async () => {
      const holders = [];
      for (let i = 1; i <= st.total; i++) holders.push(await ask(`第 ${i} 份由谁保管：`));
      const r = await link.call("escrow.begin", { holders, redistribute });
      if (r.note) say(`\n${r.note}\n`);
      return r.shares;
    });
  } else {
    for (let i = 1; i <= st.total; i++) if (!shares.some((s) => s.share_no === i)) shares.push({ share_no: i, holder: await ask(`第 ${i} 份由谁保管：`) });
    shares.sort((a, b) => a.share_no - b.share_no);
  }
  const write = (s) =>
    attempt(async () => {
      const dir = await ask(`\n请放入第 ${s.share_no} 份（${s.holder}）的 U 盘，输入它的位置：`);
      const r = await link.call("escrow.export_share", { share_no: s.share_no, holder: s.holder, dir });
      say(r.next);
    });
  for (const s of shares) if (!s.done) await write(s);

  say("\n现在从刚写好的介质里读回任意 3 份核对。核对通过之前，这台电脑上的份额不会删。");
  for (;;) {
    let r;
    try {
      do r = await readShare(link, "escrow.verify_share", r ? `还差 ${r.need} 份` : "读回第一份");
      while (!r.verified);
      say(r.text);
      break;
    } catch (e) {
      if (!e.detail?.shares) throw e;
    }
  }

  say("\n请各位保管人在自己那一份上签收（输入自己的姓名）。");
  for (const s of shares) {
    await attempt(async () => {
      const holder = await ask(`第 ${s.share_no} 份，保管人签收（写的是${s.holder}）：`);
      await link.call("escrow.acknowledge", { share_no: s.share_no, holder });
    });
  }

  say("\n请先自查操作系统的备份与同步盘：时间机器、文件历史、系统映像、OneDrive / iCloud / 坚果云等同步目录里，有没有这台电脑的数据。");
  const found = await yes("自查时发现有吗？");
  const where = found ? await ask("在哪里发现的：") : "";
  if (!(await yes("\n最后一步：删除这台电脑上的 5 份份额，并清掉备份里的旧份额。删除之后只有保管人手里有。确认删除？"))) throw new Quit();
  const r = await attempt(() => link.call("escrow.finish", { os_backup: found ? "found" : "none", os_backup_where: where }));
  await showReceipt(r.receipt);
}
async function showReceipt(receipt) {
  const text = receiptText(receipt);
  say(`\n${text}`);
  const to = await ask("把回执存成文件：输入完整文件名（回执里没有份额内容），直接回车不存：");
  if (to) {
    try {
      writeFileSync(to, `\uFEFF${text.replace(/\n/g, "\r\n")}`, { flag: "wx" });
      say("已保存。");
    } catch {
      say("没有存成（位置不存在或已有同名文件）：请直接抄录或打印上面的内容。");
    }
  }
}

async function adopt(link, st) {
  say("\n接回原来的托管公钥：读入任意 3 份份额（推荐），或用同事电脑上显示的托管公钥。");
  if (!st.key_ready && !(await yes("手里有 3 份份额？"))) {
    await attempt(async () => {
      say("请同事在客户端“恢复份额”里复制整段托管公钥，粘贴到这里（含首尾两行）：");
      const rows = [];
      do rows.push(await ask(""));
      while (!rows.at(-1).startsWith("-----END"));
      const fingerprint = await ask("请同事念出他电脑上显示的 16 位指纹，照念的输入：");
      const r = await link.call("escrow.adopt", { public_key_pem: `${rows.join("\n")}\n`, fingerprint });
      say(`已接回。托管公钥指纹 ${r.fingerprint}；${r.rewrapped.done} 个事项补上了恢复托管。`);
    });
    return;
  }
  let r;
  do r = await readShare(link, "escrow.adopt", r ? `还差 ${r.need} 份` : "读入第一份");
  while (!r.done);
  say(`已核对：份额仍能打开本所的托管。托管公钥指纹 ${r.fingerprint}。请把介质交还各保管人。`);
}

async function restore(link) {
  say("\n用任意 3 份份额恢复一个事项。每次使用都会记入审计，并通知本所风控与任命他的合伙人（没有风控时通知全体合伙人）。");
  const matter_id = await ask("事项编号（mat_ 开头，在事项的“更多 → 事项编号”里复制）：");
  let c;
  do c = await readShare(link, "escrow.collect", c ? `已读入第 ${c.have.join("、")} 份，再读一份` : "读入第一份");
  while (!c.ready);
  const reason = (await yes("是因为电脑丢失或损坏？")) ? "device_lost" : "other";
  const r = await link.call("escrow.restore", { matter_id, reason });
  if (!r.ok) return say(`没有恢复成：${r.reason}`);
  say(`已恢复（使用编号 ${r.use_id}）。${r.shares_note}`);
}

let link = null;
let code = 0;
try {
  say("恢复份额工具　　随时输入“退出”或按 Ctrl+C 停下。\n");
  link = await open();
  for (;;) {
    const st = await link.call("escrow.status");
    say("");
    if (st.needs === "distribute") say("状态：5 份恢复份额还在这台电脑上，没有分发。分发之前不能新建团队事项。");
    else if (st.needs === "adopt") say("状态：这台电脑恢复过，还没有接回托管公钥。接回之前不能新建事项。");
    else if (st.needs === "redistribute") say("状态：这台电脑上没有份额，也没有分发记录。请用 3 份份额确认一次，或重新分发。");
    else say(`状态：${st.holds_root ? "已分发" : "这台电脑不是律所开通时的电脑，只能恢复事项"}。`);
    say("  1 分发恢复份额　2 接回或确认托管公钥　3 用份额恢复一个事项　4 查看回执　0 退出");
    const a = await ask("请选择：");
    if (a === "0") break;
    try {
      if (a === "1") await distribute(link, st);
      else if (a === "2") await adopt(link, st);
      else if (a === "3") await restore(link);
      else if (a === "4") st.receipt ? await showReceipt(st.receipt) : say("还没有回执。");
    } catch (e) {
      if (!(e instanceof Quit) || ended) throw e;
      say((await link.call("escrow.cancel")).text);
    }
  }
} catch (e) {
  if (e instanceof Quit) {
    const r = await link?.call("escrow.cancel").catch(() => null);
    say(`\n${r?.text ?? "已停下。"}`);
  } else {
    say(`\n${e.message}`);
    code = 1;
  }
} finally {
  link?.sock.destroy();
  rl.close();
}
process.exitCode = code;
