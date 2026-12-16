/**
 * 恢复份额工具的页面（V55 G0⑤）。流程同命令行工具；走到哪一步一律看内核给的状态（stepOf），中途停下、重开都能接着做。
 * 份额内容只在“逐行录入”的输入框里出现，提交后立即清空；页面不存任何东西。
 */

export const STEPS = ["写下保管人", "写到各自的 U 盘", "读回 3 份核对", "保管人签收", "删除本机的"];

/** 分发走到第几步（0 起）；null = 没有正在做的分发。 */
export function stepOf(st) {
  const d = st.distribution;
  if (!d || d.deleted_at) return null;
  if (d.shares.length < st.total) return 1;
  if (!d.verified_at) return 2;
  return d.shares.every((s) => s.acknowledged_at) ? 4 : 3;
}
/** 五位保管人写得行不行：空着的、同一个人凑够 3 份的。 */
export function holdersProblem(holders, threshold = 3) {
  const h = holders.map((x) => x.trim());
  if (h.some((x) => !x)) return "每一份都要写明由谁保管";
  const who = h.find((x) => h.filter((y) => y === x).length >= threshold);
  return who ? `${who}拿了 ${threshold} 份或更多：任意 ${threshold} 份就能打开全部团队事项，一个人最多 ${threshold - 1} 份` : null;
}
/** 打开工具时的一句现状。 */
export function statusLine(st) {
  if (!st.holds_root) return "这台电脑不是开通本所时用的那台，只能在这里用份额恢复一个事项。";
  if (st.needs === "distribute") return "5 份恢复份额还在这台电脑上，没有交给保管人。在此之前不能建团队事项。";
  if (st.needs === "adopt") return "这台电脑恢复过，还没有接回本所的恢复设置。接回之前不能建团队事项。";
  if (st.needs === "redistribute") return "这台电脑上没有份额，也没有分发记录。请用保管人手里的 3 份确认一次；找不齐的再重新分发。";
  return "恢复份额已经交给保管人，这台电脑上没有留。";
}

const op = async (name, params) => {
  const r = await window.escrowTool.op(name, params);
  if (!r || r.ok !== true) throw Object.assign(new Error(r?.message ?? "这一步没有做成，请重试"), { reason: r?.reason ?? null, shares: r?.shares ?? null, gone: r?.gone === true });
  return r.result;
};
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked" || k === "disabled") e[k] = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}

/** 页面状态；份额内容不进这里。 */
const s = { view: "loading", st: null, note: null, busy: false, holders: ["", "", "", "", ""], redistribute: false, read: 0, have: [], typing: null, two: false, receipt: "", matter: "", reason: "device_lost", code: "" };

function say(text, tone = "") {
  s.note = text ? { text, tone } : null;
  document.getElementById("say").textContent = text ?? "";
}
const go = (view, note = null) => {
  s.view = view;
  s.typing = null;
  if (!note) say(null);
  else say(note.text, note.tone);
  draw(true);
};
async function refresh() {
  s.st = await op("status");
  for (const x of s.st.distribution && !s.st.distribution.deleted_at ? s.st.distribution.shares : []) s.holders[Number(x.share_no) - 1] = x.holder;
}
/** 做一步：忙时禁用按钮；失败把内核的原因原样写出来。 */
async function run(fn) {
  if (s.busy) return;
  s.busy = true;
  say(null);
  draw();
  try {
    await fn();
  } catch (e) {
    if (e.gone) {
      s.busy = false;
      return go("gone");
    }
    say(e.message, "bad");
    // 读回核对失败：内核已清掉读入的份额，从头读
    if (e.shares) s.read = 0;
    await refresh().catch(() => undefined);
  }
  s.busy = false;
  draw();
}

const btn = (label, onclick, o = {}) => h("button", { type: "button", class: o.cls ?? "ghost", disabled: s.busy || o.off, onclick, "aria-label": o.aria }, label);
const note = () => (s.note ? h("p", { class: `note ${s.note.tone}` }, s.note.text) : null);
const toHome = () => btn("返回", () => run(async () => { await op("cancel"); s.read = 0; s.have = []; await refresh(); go("home"); }), { cls: "link" });

function shell(title, ...kids) {
  return [h("div", { class: "top" }, h("h1", {}, title)), ...kids];
}

// ─── 各页 ───

function home() {
  const st = s.st;
  const at = stepOf(st);
  const items = [];
  if (st.holds_root && (st.needs === "distribute" || at !== null))
    items.push(
      at !== null
        ? h("li", {}, h("b", {}, "接着上次没做完的分发"), h("p", { class: "muted" }, `已写出 ${st.distribution.shares.length} 份，停在“${STEPS[at]}”。`), h("div", { class: "actions" }, btn("接着做", () => go("distribute"), { cls: "primary", off: !s.two }), btn("从头重来", () => { s.holders = ["", "", "", "", ""]; s.redistribute = false; go("holders"); }, { off: !s.two || st.local_shares === 0 })))
        : h("li", {}, h("b", {}, "把 5 份分发给保管人"), h("p", { class: "muted" }, "约 20 分钟。要准备 5 个 U 盘，由保管人自己带来；任意 3 份可以打开本所全部团队事项，所以一个人最多拿 2 份，人手不够的可以写保管处所（如“银行保管箱”）。"), btn("开始分发", () => { s.redistribute = false; go("holders"); }, { cls: "primary", off: !s.two })),
    );
  if (st.holds_root && at === null && st.needs !== "distribute") {
    items.push(h("li", {}, h("b", {}, st.needs === "adopt" ? "接回本所的恢复设置" : "用 3 份核对保管人手里的份额还能用"), h("p", { class: "muted" }, st.needs === "adopt" ? "读入保管人手里任意 3 份；凑不齐的，可以用同事电脑上的公开码。" : "读入任意 3 份，核对它们还能用；份额不会留在这台电脑上。"), btn(st.needs === "adopt" ? "接回" : "核对", () => { s.read = 0; go("adopt"); }, { cls: st.needs ? "primary" : "ghost", off: !s.two })));
    items.push(h("li", {}, h("b", {}, "重新分发"), h("p", { class: "muted" }, "只在原来的份额找不齐 3 份时用：会换一把新的钥匙，原来的份额对这台电脑上的事项不再有用。"), btn("重新分发", () => { s.holders = ["", "", "", "", ""]; s.redistribute = true; go("holders"); }, { off: !s.two })));
  }
  items.push(h("li", {}, h("b", {}, "用份额恢复一个事项"), h("p", { class: "muted" }, "要 3 位保管人带着各自的份额。每用一次都会留下记录，并通知本所风控与合伙人。"), btn("恢复事项", () => { s.have = []; go("restore"); }, { off: !s.two })));
  if (st.receipt) items.push(h("li", {}, h("b", {}, "上次的回执"), h("p", { class: "muted" }, "保管人签收与删除情况。"), btn("查看回执", () => run(async () => { s.receipt = (await op("receipt")).text; go("receipt"); }))));
  return shell(
    "恢复份额工具",
    h("p", {}, statusLine(st)),
    h("p", { class: "muted" }, "恢复份额是本所自己的备用钥匙：开通电脑坏了、负责人联系不上时，凭它才能读回团队事项。由本所的人自己操作，中软不到场、不经手，也不会向你索要它。"),
    note(),
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: s.two, onchange: (e) => { s.two = e.target.checked; draw(); } }), "现在至少有两个人在场"),
    h("ul", { class: "choice" }, items),
  );
}

function stepper(at) {
  return h("ol", { class: "steps" }, STEPS.map((t, i) => h("li", { class: i < at ? "done" : "", "aria-current": i === at ? "step" : undefined }, `${i + 1} ${t}`)));
}

function holders() {
  const problem = holdersProblem(s.holders, s.st.threshold);
  return shell(
    s.redistribute ? "重新分发恢复份额" : "分发恢复份额",
    stepper(0),
    s.redistribute ? h("p", { class: "note warn" }, "重新分发会换一把新的钥匙。原来的份额能找齐 3 份的，请返回改用“核对”或“接回”。") : null,
    note(),
    h("p", {}, "这 5 份各由谁保管？"),
    h(
      "ul",
      { class: "rows" },
      s.holders.map((v, i) =>
        h("li", {}, h("span", { class: "no" }, `第 ${i + 1} 份`), h("input", { type: "text", maxlength: 40, value: v, "aria-label": `第 ${i + 1} 份由谁保管`, placeholder: i === 0 ? "姓名，或保管处所" : "", oninput: (e) => { s.holders[i] = e.target.value; const p = holdersProblem(s.holders, s.st.threshold); document.getElementById("go").disabled = !!p; document.getElementById("why").textContent = s.holders.every((x) => x.trim()) ? (p ?? "") : ""; } }), h("span", {})),
      ),
    ),
    h("p", {}, `${s.st.threshold} 份合起来也能打开设了隔离的事项：和某个案件有利益冲突的人，不要凑进同一组。保管人离开本所后，他手里的那份仍然有效，要重新分发。`),
    h("p", { id: "why", class: "muted" }, s.holders.every((x) => x.trim()) ? (problem ?? "") : ""),
    h("div", { class: "actions" }, h("button", { id: "go", type: "button", class: "primary", disabled: s.busy || !!problem, onclick: () => run(async () => { const r = await op("begin", { holders: s.holders, redistribute: s.redistribute }); s.redistribute = false; s.read = 0; await refresh(); go("distribute", r.note ? { text: r.note, tone: "warn" } : null); }) }, "下一步"), toHome()),
  );
}

function writeRow(i) {
  const x = s.st.distribution.shares.find((y) => Number(y.share_no) === i + 1);
  const holder = x?.holder ?? s.holders[i];
  const write = () => run(async () => {
    const r = await op("export", { share_no: i + 1, holder: s.holders[i] || holder });
    if (r.canceled) return;
    s.read = 0;
    await refresh();
    say(`${r.next}`, "good");
  });
  return h(
    "li",
    {},
    h("span", { class: "no" }, `第 ${i + 1} 份`),
    h("span", { class: "who" }, holder || h("input", { type: "text", maxlength: 40, "aria-label": `第 ${i + 1} 份由谁保管`, placeholder: "由谁保管", onchange: (e) => { s.holders[i] = e.target.value.trim(); draw(); } }), x ? h("div", { class: "st ok" }, `已写到“${x.medium}”`) : null),
    h("span", { class: "act" }, btn(x ? "换一个 U 盘重写" : "选 U 盘并写入", write, { cls: x ? "link" : "ghost", off: !holder, aria: `第 ${i + 1} 份：${x ? "重写" : "选 U 盘并写入"}` })),
  );
}

/** 读一份：选 U 盘，或逐行录入。done(r) 处理内核的应答。 */
function reader(mode, label, done) {
  const take = (params) => run(async () => {
    const r = await op("read", { mode, ...params });
    if (!r.canceled) await done(r);
  });
  if (s.typing) {
    const rows = [0, 1, 2].map((i) => h("label", { class: "field" }, h("span", {}, `KWS1 下面的第 ${i + 1} 行（连同行末的校验字符；输入时不显示）`), h("input", { type: "password", class: "mono", autocomplete: "off", maxlength: 80 })));
    const boxes = rows.map((r) => r.querySelector("input"));
    const submit = () => {
      const typed = boxes.map((b) => b.value);
      // 先清空再送出：页面上不留
      for (const b of boxes) b.value = "";
      s.typing = null;
      void take({ typed });
    };
    return h("form", { onsubmit: (e) => { e.preventDefault(); submit(); } }, h("p", {}, "照着份额上“KWS1”下面的三行敲，大小写和空格不影响。"), rows, h("div", { class: "actions" }, h("button", { type: "submit", class: "primary", disabled: s.busy }, "读入这一份"), btn("改用 U 盘", () => { s.typing = null; draw(); }, { cls: "link" })));
  }
  return h("div", { class: "actions" }, btn(label, () => take({}), { cls: "primary" }), btn("没有 U 盘，逐行录入", () => { s.typing = mode; draw(); }, { cls: "link" }));
}

function distribute() {
  const at = stepOf(s.st);
  if (at === null) return home();
  const body = [];
  if (at === 1) {
    body.push(h("p", {}, "一次插一个 U 盘：写好一份就取下交给保管人，再插下一个。每个 U 盘只放一份。"), h("ul", { class: "rows" }, [0, 1, 2, 3, 4].map(writeRow)));
  } else if (at === 2) {
    body.push(
      h("p", {}, `从刚写好的 U 盘里任意读回 ${s.st.threshold} 份，试着合起来核对一次。核对通过之前，这台电脑上的份额不会删。`),
      h("p", { class: "muted" }, `已读入 ${s.read} 份，还差 ${s.st.threshold - s.read} 份。`),
      reader("verify", s.read ? "读下一份" : "插好 U 盘，读第一份", async (r) => {
        const again = !r.verified && r.read === s.read;
        s.read = r.verified ? 0 : r.read;
        await refresh();
        if (again) return say(`第 ${r.share_no} 份刚才已经读过，还差 ${r.need} 份。请换一个 U 盘。`, "warn");
        say(r.verified ? r.text : `第 ${r.share_no} 份已读入，还差 ${r.need} 份。请换下一个 U 盘。`, "good");
      }),
      h("details", {}, h("summary", { class: "muted" }, "有一份写坏了，要重写"), h("ul", { class: "rows" }, [0, 1, 2, 3, 4].map(writeRow))),
    );
  } else if (at === 3) {
    body.push(
      h("p", {}, "请每位保管人在自己那一份后面写上自己的姓名（保管处所由经手人照写），表示已经收到。"),
      h(
        "ul",
        { class: "rows" },
        s.st.distribution.shares.map((x) => {
          const input = h("input", { type: "text", maxlength: 40, "aria-label": `第 ${x.share_no} 份保管人签收`, placeholder: "写上姓名" });
          const ack = () => run(async () => { const r = await op("acknowledge", { share_no: x.share_no, holder: input.value.trim() }); await refresh(); say(r.left ? `第 ${x.share_no} 份已签收，还差 ${r.left} 份。` : "5 份都签收了。", "good"); });
          input.addEventListener("keydown", (e) => e.key === "Enter" && void ack());
          return h("li", {}, h("span", { class: "no" }, `第 ${x.share_no} 份`), h("span", { class: "who" }, x.holder, x.verified_at ? h("div", { class: "st" }, "已读回核对") : null), h("span", { class: "act" }, x.acknowledged_at ? h("span", { class: "st ok" }, "已签收") : [input, btn("签收", () => void ack(), { aria: `第 ${x.share_no} 份签收` })]));
        }),
      ),
    );
  } else {
    body.push(finishForm());
  }
  return shell("分发恢复份额", stepper(at), note(), ...body, h("div", { class: "actions" }, btn("先停下，下次接着做", () => run(async () => { const r = await op("cancel"); s.read = 0; await refresh(); go("home", { text: r.text, tone: "" }); }), { cls: "link" })));
}

const fin = { os: "", where: "", sure: false };
function finishForm() {
  const ready = () => (fin.os === "none" || (fin.os === "found" && fin.where.trim())) && fin.sure;
  const del = btn("删除这台电脑上的 5 份", () => run(async () => {
    const r = await op("finish", { os_backup: fin.os, os_backup_where: fin.where });
    await refresh();
    s.receipt = (await op("receipt")).text;
    go("receipt", { text: r.receipt ? "已经分发完，可以建团队事项了。请把回执存档。" : "已经分发完。", tone: "good" });
  }), { cls: "danger", off: !ready() });
  const upd = () => (del.disabled = s.busy || !ready());
  const radio = (v, t) => h("label", { class: "check" }, h("input", { type: "radio", name: "os", checked: fin.os === v, onchange: () => { fin.os = v; draw(); } }), t);
  return h(
    "div",
    {},
    h("p", {}, "删除之后，只有保管人手里有份额。这台电脑和备份位置里的都会清掉。"),
    h("p", {}, "先请本所信息部门看一下：时间机器、文件历史、系统映像，以及 OneDrive、iCloud、坚果云等同步目录里，有没有这台电脑的数据？"),
    radio("none", "没有发现"),
    radio("found", "发现有"),
    fin.os === "found" ? h("label", { class: "field" }, h("span", {}, "在哪里发现的（写进回执，由本所处理）"), h("input", { type: "text", maxlength: 200, value: fin.where, oninput: (e) => { fin.where = e.target.value; upd(); } })) : null,
    h("label", { class: "check" }, h("input", { type: "checkbox", checked: fin.sure, onchange: (e) => { fin.sure = e.target.checked; upd(); } }), "保管人都已拿好自己的那一份，删除后不能撤回"),
    h("div", { class: "actions" }, del),
  );
}

const key = { pem: "", fp: "" };
function adopt() {
  const first = !s.st.key_ready;
  return shell(
    first ? "接回本所的恢复设置" : "核对保管人手里的份额",
    note(),
    h("p", {}, "请保管人带来任意 3 份，逐份读入。读入的内容只用来核对，不会留在这台电脑上。"),
    h("p", { class: "muted" }, `已读入 ${s.read} 份，还差 ${s.st.threshold - s.read} 份。`),
    reader("adopt", s.read ? "读下一份" : "插好 U 盘，读第一份", async (r) => {
      if (!r.done) {
        if (r.read === s.read) return say(`第 ${r.share_no} 份刚才已经读过，还差 ${r.need} 份。请换一个 U 盘。`, "warn");
        s.read = r.read;
        return say(`第 ${r.share_no} 份已读入，还差 ${r.need} 份。`, "good");
      }
      s.read = 0;
      await refresh();
      go("home", { text: `已核对：这些份额还能用。恢复份额识别码 ${r.fingerprint}。请把 U 盘交还各位保管人。`, tone: "good" });
    }),
    first
      ? h(
          "details",
          {},
          h("summary", { class: "muted" }, "手边没有 3 份，用同事电脑上的公开码"),
          h("p", {}, "请同事打开“设置 → 团队 → 恢复份额”，展开“恢复份额识别码”，点“复制接回用的公开码”发给你；再打电话请他念出那里的 16 位识别码。"),
          h("label", { class: "field" }, h("span", {}, "公开码（含首尾两行）"), h("textarea", { value: key.pem, spellcheck: "false", oninput: (e) => (key.pem = e.target.value) })),
          h("label", { class: "field" }, h("span", {}, "同事念的 16 位识别码"), h("input", { type: "text", class: "mono", maxlength: 24, value: key.fp, oninput: (e) => (key.fp = e.target.value) })),
          btn("接回", () => run(async () => { const r = await op("adopt_key", { public_key_pem: `${key.pem.trim()}\n`, fingerprint: key.fp }); await refresh(); go("home", { text: `已接回，${r.rewrapped.done} 个事项可以用保管人手里的份额恢复了。`, tone: "good" }); })),
        )
      : null,
    h("div", { class: "actions" }, toHome()),
  );
}

function restore() {
  const ready = s.have.length >= s.st.threshold;
  const radio = (v, t) => h("label", { class: "check" }, h("input", { type: "radio", name: "why", checked: s.reason === v, onchange: () => (s.reason = v) }), t);
  return shell(
    "用份额恢复一个事项",
    note(),
    h("label", { class: "field" }, h("span", {}, "事项编号（在事项页“更多 → 复制事项编号”）"), h("input", { type: "text", class: "mono", maxlength: 80, value: s.matter, placeholder: "mat_", oninput: (e) => (s.matter = e.target.value) })),
    radio("device_lost", "电脑丢失或损坏"),
    radio("other", "其他原因"),
    h("p", { class: "muted" }, s.have.length ? `已读入第 ${s.have.join("、")} 份${ready ? "，可以恢复了。" : `，还差 ${s.st.threshold - s.have.length} 份。`}` : "读入任意 3 份之后才能恢复。"),
    ready
      ? h("div", { class: "actions" }, btn("恢复这个事项", () => run(async () => { const r = await op("restore", { matter_id: s.matter, reason: s.reason }); s.have = []; if (!r.ok) return say(`没有恢复成：${r.reason}`, "bad"); go("home", { text: `已恢复。${r.shares_note}`, tone: "good" }); }), { cls: "primary" }))
      : reader("collect", s.have.length ? "读下一份" : "插好 U 盘，读第一份", async (r) => { s.have = r.have; say(`第 ${r.x} 份已读入。`, "good"); }),
    h("div", { class: "actions" }, toHome()),
  );
}

function receipt() {
  return shell(
    "分发与删除回执",
    note(),
    h("pre", { tabindex: 0, "aria-label": "回执" }, s.receipt ?? "还没有回执。"),
    h("div", { class: "actions" }, btn("保存回执", () => run(async () => { const r = await op("save_receipt"); if (r.saved) say(`已保存“${r.name}”。`, "good"); }), { cls: "primary" }), btn("关闭工具", () => void op("close")), btn("返回", () => run(async () => { await refresh(); go("home"); }), { cls: "link" })),
  );
}

function gone() {
  return shell(
    "工具已经断开",
    h("p", {}, "连接码过期（30 分钟）、在客户端里关掉了，或客户端重新启动了。这台电脑上的份额没有变化，没做完的可以接着做。"),
    h("p", {}, "请回到客户端“设置 → 团队 → 恢复份额”，再点一次“打开恢复份额工具”。"),
    note(),
    h("label", { class: "field" }, h("span", {}, "或输入那里显示的连接码"), h("input", { type: "text", class: "mono", maxlength: 20, autocomplete: "off", oninput: (e) => (s.code = e.target.value) })),
    h("div", { class: "actions" }, btn("连接", () => run(async () => { const r = await op("connect", { code: s.code }); if (!r.connected) return say(r.message, "bad"); await refresh(); go("home"); }), { cls: "primary" }), btn("关闭工具", () => void op("close"))),
  );
}

const VIEWS = { home, holders, distribute, adopt, restore, receipt, gone, loading: () => [h("p", { class: "muted" }, "正在读取…")] };
function draw(moved = false) {
  const root = document.getElementById("app");
  const open = !!root.querySelector("details[open]");
  root.replaceChildren(...[VIEWS[s.view]()].flat().filter(Boolean));
  if (open && !moved) root.querySelector("details")?.setAttribute("open", "");
  root.setAttribute("aria-busy", String(s.busy));
  if (moved) {
    window.scrollTo(0, 0);
    root.focus();
  }
}

if (typeof window !== "undefined" && window.escrowTool) {
  document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
  window.escrowTool.onGone(() => s.view !== "receipt" && go("gone"));
  void (async () => {
    const c = await op("state").catch(() => ({ connected: false }));
    if (c.platform) document.documentElement.classList.add(`plat-${c.platform}`);
    if (!c.connected) return go("gone");
    await refresh();
    go("home");
  })().catch(() => go("gone"));
}
