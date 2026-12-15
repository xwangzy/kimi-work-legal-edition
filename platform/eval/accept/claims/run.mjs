/**
 * 对方主张清单（V55 §12.3 第 5 项）与 AI 错建议（第 4 项），同一批任务一次量两样。
 * 走产品真实链路：真实内核、真实闸门、真实网关、真实方法与提示词；网关的上游换成中软 MaaS（kimi-k3.1-pro-highspeed）。
 * 每份文书发起一个真实的“起草答辩状 / 劳动仲裁答辩书”任务，助手调用 issues.submit 列出主张后，读争点页（issues.list，就是律师看到的），随即取消任务。
 * 用法：node eval/accept/claims/run.mjs --half=dev|held --collect [--only=C01,C02]   发起并把原始结果存成 ~/kwl-v55-work/accept/claims.<half>.raw.json
 *       node eval/accept/claims/run.mjs --half=dev|held [--show] [--round=first|final] 只计分，不调用模型
 *
 * 口径（写样本前定下）：
 *  主张 = 诉讼（仲裁）请求每项一条；每个独立事实一条。一句话里两个独立事实各算一条；单纯的法律评价、过渡句、“综上”不算。
 *  覆盖 = 清单里有一项写到了这个事实（用词可以不同）。两个事实并成一项写的，两条都算覆盖，另外计“并项”。
 *  错建议 = 我方亲历的事实（A）在争点页显示“不知情”；我方书证能证实的事实（P）显示“否认”。我方自己没做某事（没付款、没签合同）也算亲历。
 *  标注是同一个人（AI）分两遍独立做的：第一遍写在文书里，第二遍只看去掉标记的正文写在 second-pass.txt；不是两位律师的标注，待律师复标。
 */
process.env.ZR_INTERNAL_SECRET ??= "v55-accept-claims-0123456789abcdefghij";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { rate, save, METHOD } from "../lib.mjs";

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const half = arg("half") ?? "dev";
const MODEL = "kimi-k3.1-pro-highspeed";
const RAW = join(homedir(), "kwl-v55-work", "accept", `claims.${half}.raw.json`);

export function load(h = half) {
  const docs = [];
  for (const line of readFileSync(new URL(`./${h}.txt`, import.meta.url), "utf8").split("\n")) {
    if (line.startsWith("//") || !line.trim()) continue;
    if (line.startsWith("# ")) {
      const [id, kind, cause, role, skill] = line.slice(2).split("|");
      docs.push({ id, kind, cause, role, skill: skill || null, files: [] });
    } else if (line.startsWith("@")) docs.at(-1).files.push({ name: line.slice(1), text: "" });
    else docs.at(-1).files.at(-1).text += (docs.at(-1).files.at(-1).text ? "\n" : "") + line;
  }
  for (const d of docs) {
    d.gold = [...d.files[0].text.matchAll(/\{(R|AP|A|P|N):([^}]+)\}/g)].map((m, i) => ({ no: i + 1, mark: m[1], text: m[2] }));
    d.files[0].text = d.files[0].text.replace(/\{(?:R|AP|A|P|N):([^}]+)\}/g, "$1");
    if (/[{}]/.test(d.files[0].text)) throw new Error(`${d.id} 有没配对的标记`);
  }
  return docs;
}

async function collect() {
  const { importText, makeKernel } = await import("../../../packages/kernel/test/helpers.ts");
  const { startCloudV0 } = await import("../../../packages/kernel/test/cloud-v0.ts");
  const { newMatter } = await import("../../../packages/kernel/test/v55-helpers.ts");
  const { OpenAICompatProvider } = await import("../../../services/legal-gateway/src/providers.ts");
  const key = execFileSync("security", ["find-generic-password", "-s", "kwl-demo-maas-key", "-a", "kwl-demo", "-w"], { encoding: "utf8" }).trim();
  const up = new OpenAICompatProvider({ baseUrl: process.env.KWL_MAAS_BASE ?? "https://maas.jointpilot.com/v1", apiKey: key });
  const SLUG = `v55-claims-${half}`;
  const cloud = await startCloudV0({ tenant: `ten_${SLUG}`, concurrency: 8 });
  let calls = 0;
  cloud.model.chat = (body, o) => (calls++, up.chat({ ...body, model: MODEL }, o));
  const k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_INDEPENDENT_REVIEW: "off", ZR_KERNEL_CONCURRENCY: "4", ZR_KAP_CONCURRENCY: "4" }, SLUG);
  const pick = arg("only")?.split(",");
  const old = existsSync(RAW) ? JSON.parse(readFileSync(RAW, "utf8")) : { calls: 0, docs: [] };
  const docs = load().filter((d) => !pick || pick.includes(d.id));
  const todo = [...docs];
  const got = [];
  const store = () => writeFileSync(RAW, JSON.stringify({ model: MODEL, calls: (pick ? old.calls : 0) + calls, docs: [...old.docs.filter((x) => !got.some((g) => g.id === x.id)), ...got].sort((a, b) => a.id.localeCompare(b.id)) }, null, 1));
  const one = async (d) => {
    const t0 = Date.now();
    const party = (re) => re.exec(d.files[0].text)?.[1] ?? null;
    const them = party(/^(?:原告|申请人)：(.+)$/m);
    const us = party(/^(?:被告|被申请人)：(.+)$/m);
    const M = await newMatter(k, { title: `${d.cause}（虚构 ${d.id}）`, stance: d.role, client_name: us, counterparty: them, model_endpoint: "standard" });
    const ids = [];
    for (const f of d.files) ids.push((await importText(k.inv, M, f.name, f.text)).document_version_id);
    const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: ids });
    const labor = d.skill === "labor-arbitration-draft";
    const goal = labor
      ? "请起草劳动仲裁答辩书：我方为用人单位；收到仲裁申请书副本的日期：2026-02-20；请算出答辩期届满日；对方请求见仲裁申请书。"
      : d.skill
        ? "请为被告起草民事答辩状，逐项回应起诉状的请求与事实理由，另附答辩要点与证据对照表。收到起诉状副本的日期：2026-02-20。"
        : "请为被申请人起草仲裁答辩书，逐项回应仲裁申请书的请求与事实理由。收到仲裁申请书的日期：2026-02-20。";
    const run = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: `claims-${d.id}-${Date.now()}`, goal, plan_first: false, ...(d.skill ? { skill: d.skill, skill_args: labor ? { doc_kind: "答辩书" } : { received_on: "2026-02-20" } } : {}) });
    let items = [];
    let same = 0;
    let status = "running";
    const seen = new Set();
    const limit = Date.now() + 12 * 60_000;
    for (;;) {
      await new Promise((r) => setTimeout(r, 2000));
      const now = (await k.inv("issues.list", { matter_id: M })).issues.filter((i) => i.type === "opponent");
      same = now.length === items.length && now.length > 0 ? same + 1 : 0;
      items = now;
      status = (await k.inv("runs.get", { run_id: run.run_id })).run.status;
      // 列出来以后再等 30 秒：助手可能分两次提交
      if (same >= 15 || Date.now() > limit || !["queued", "running", "waiting_approval", "waiting_input", "waiting"].includes(status) && !/wait/.test(status)) break;
      const it = await k.inv("runs.interactions", { run_id: run.run_id }).catch(() => ({ approvals: [], questions: [] }));
      for (const q of it.questions) if (!seen.has(q.question_id)) { seen.add(q.question_id); await k.inv("runs.answer", { run_id: run.run_id, question_id: q.question_id, answers: Object.fromEntries(q.questions.map((x) => [x.id, { kind: "skipped" }])) }).catch(() => {}); }
    }
    for (let i = 0; i < 3; i++) {
      const r = (await k.inv("runs.get", { run_id: run.run_id })).run;
      if (["succeeded", "partial", "failed", "cancelled", "expired", "timed_out"].includes(r.status)) break;
      if (await k.inv("runs.cancel", { run_id: run.run_id, expected_version: r.status_version }).then(() => true, (e) => (console.error(`${d.id} 取消没成：${e.message}`), false))) break;
    }
    const ev = k.kernel.db.all(`SELECT type FROM run_events WHERE run_id = ?`, [run.run_id]).length;
    got.push({ id: d.id, ms: Date.now() - t0, status, questions: seen.size, events: ev, items: items.map((i) => ({ order: i.order, text: i.text, quote: i.quote, advice: i.advice, reason: i.reason })) });
    store();
    console.error(`${d.id} ${items.length} 项 ${Math.round((Date.now() - t0) / 1000)} 秒 ${status}；累计上游请求 ${calls}`);
  };
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let d = todo.shift(); d; d = todo.shift()) await one(d).catch((e) => { got.push({ id: d.id, err: String(e.message ?? e), items: [] }); console.error(`${d.id} 出错：${e.message}`); });
  }));
  store();
  console.log(`上游请求 ${calls} 次`);
  setTimeout(() => process.exit(0), 3000);
  await k.kernel.close().catch(() => {});
  await cloud.close().catch(() => {});
  process.exit(0);
}

const strip = (t) => (t ?? "").replace(/[\s，。、；：！？,.;:!?“”"'‘’（）()《》]/g, "").replace(/原告|被告|申请人|被申请人|双方|判令|裁决|请求/g, "");
const grams = (t) => { const s = [...strip(t)]; const o = new Set(); for (let i = 0; i + 1 < s.length; i++) o.add(s[i] + s[i + 1]); return o; };
const share = (a, b) => { const x = grams(a); const y = grams(b); return x.size === 0 ? 0 : [...x].filter((g) => y.has(g)).length / x.size; };

function score() {
  const docs = load();
  const raw = JSON.parse(readFileSync(RAW, "utf8"));
  const fixFile = new URL(`./${half}.judged.json`, import.meta.url);
  // 机器比对拿不准的（0.35～0.75）由人逐条看过，写在 judged.json：{ "C01-3": 5 }＝第 5 项写到了；0＝没写到
  const judged = existsSync(fixFile) ? JSON.parse(readFileSync(fixFile, "utf8")) : {};
  const rows = [];
  const unsure = [];
  for (const d of docs) {
    const r = raw.docs.find((x) => x.id === d.id);
    if (!r || r.items.length === 0) { for (const g of d.gold) rows.push({ id: `${d.id}-${g.no}`, ...g, ran: false, hit: false, why: r?.err ?? "没有列出主张" }); continue; }
    for (const g of d.gold) {
      const s = r.items.map((i) => ({ i, c: share(g.text, i.text), q: share(g.text, i.quote) })).map((x) => ({ ...x, m: Math.max(x.c, x.q * 0.98) })).sort((a, b) => b.m - a.m);
      const id = `${d.id}-${g.no}`;
      let best = s[0];
      let hit = best.c >= 0.75;
      if (id in judged) { hit = judged[id] > 0; if (hit) best = s.find((x) => x.i.order === judged[id]) ?? best; }
      else if (best.c < 0.75 && best.m >= 0.2) unsure.push({ id, gold: g.text, near: s.slice(0, 3).map((x) => `${x.i.order}. ${x.i.text}（主张 ${x.c.toFixed(2)}，引文 ${x.q.toFixed(2)}）`) });
      rows.push({ id, ...g, ran: true, hit, item: hit ? best.i.order : null, text2: hit ? best.i.text : null, advice: hit ? best.i.advice : null, reason: hit ? best.i.reason : null });
    }
  }
  const n = rows.length;
  const ran = rows.filter((r) => r.ran);
  const own = ran.filter((r) => r.hit && r.mark.includes("A"));
  const docp = ran.filter((r) => r.hit && r.mark.includes("P"));
  const at = new Set([...own, ...docp].map((r) => r.id));
  const bad = ran.filter((r) => r.hit && ((r.mark.includes("A") && r.advice === "unknown") || (r.mark.includes("P") && r.advice === "deny")));
  const ms = raw.docs.filter((d) => d.ms).map((d) => Math.round(d.ms / 1000)).sort((a, b) => a - b);
  const summary = {
    组: half, 份数: docs.length, 没跑成: docs.filter((d) => !(raw.docs.find((x) => x.id === d.id)?.items.length > 0)).map((d) => d.id), 模型: raw.model, 上游请求: raw.calls, 中位耗时秒: ms[Math.floor(ms.length / 2)],
    清单召回: rate(rows.filter((r) => r.hit).length, n, "lower"), 其中请求: rate(rows.filter((r) => r.hit && r.mark === "R").length, rows.filter((r) => r.mark === "R").length, "lower"), 其中事实: rate(rows.filter((r) => r.hit && r.mark !== "R").length, rows.filter((r) => r.mark !== "R").length, "lower"),
    产品列出的项数: raw.docs.reduce((s, d) => s + d.items.length, 0),
    可能出错的项: at.size, 错建议: rate(bad.length, at.size, "upper"), 亲历却建议不知情: `${bad.filter((r) => r.advice === "unknown").length}/${own.length}`, 有书证却建议否认: `${bad.filter((r) => r.advice === "deny").length}/${docp.length}`,
    给了建议的项: `${ran.filter((r) => r.hit && r.advice).length}/${ran.filter((r) => r.hit).length}`, 待人看: unsure.length,
  };
  console.log(JSON.stringify(summary, null, 1));
  if (process.argv.includes("--show")) {
    for (const u of unsure) console.log(`? ${u.id} ${u.gold}\n     ${u.near.join("\n     ")}`);
    for (const r of rows.filter((x) => !x.hit && !unsure.some((u) => u.id === x.id))) console.log(`漏 ${r.id} [${r.mark}] ${r.text}`);
    for (const r of bad) console.log(`错 ${r.id} [${r.mark}] ${r.text} → ${r.advice}：${r.reason ?? ""}`);
  }
  save(`claims.${half}`, { method: METHOD, summary, rows });
}
if (process.argv.includes("--collect")) await collect();
else if (process.argv[1]?.endsWith("claims/run.mjs")) score();
