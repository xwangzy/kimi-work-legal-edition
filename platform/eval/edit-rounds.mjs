// “只改点名段”的真实复测（V55 §12.3）：在真实成果上逐轮提意见、让模型改，逐段比对改前改后。
// 用法：KWL_EVAL_DIR=… node eval/edit-rounds.mjs <栈名> <计划.json> <输出.json>
// 计划：[{ art: 成果版本号, rounds: [{ asks: [{ find: 段里的一段原文, text: 意见 }], length? }] }]；同一份文书的各轮接着上一轮的新版做，和律师一样。
// 记：没点名的段落有没有变、模型越界几次（撤回成建议）、耗时（到新版落成）、模型计费（账本）、篇幅变化。
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { inv, ledgerOf, sleep, stackOf } from "./lib.mjs";

const [, , sn, planFile, outFile] = process.argv;
const w = stackOf(sn);
const plan = JSON.parse(readFileSync(planFile, "utf8"));
const db = new DatabaseSync(ledgerOf(w), { readOnly: true });
const open = (id) => inv(w, "drafts.open", { artifact_version_id: id });
const size = (p) => p.blocks.reduce((n, b) => n + (b.text ?? "").replace(/\s/g, "").length, 0);
const out = [];

for (const doc of plan) {
  let art = doc.art;
  const first = size(await open(art));
  for (const [i, r] of doc.rounds.entries()) {
    const before = await open(art);
    const named = new Set();
    const ids = [];
    const row = { art, filename: before.filename, round: i + 1, named: r.asks.length };
    for (const a of r.asks) {
      const b = before.blocks.find((x) => (x.text ?? "").includes(a.find));
      if (!b) { row.error = `找不到段落：${a.find}`; break; }
      named.add(b.key);
      ids.push((await inv(w, "requests.add", { artifact_version_id: art, blocks: [b.key], text: a.text })).request_id);
    }
    if (row.error) { out.push(row); console.log(JSON.stringify(row)); continue; }
    const t0 = Date.now();
    const run = (await inv(w, "requests.run", { artifact_version_id: art, request_ids: ids, ...(r.length ? { length_target: r.length } : {}) })).running;
    let st;
    do {
      await sleep(1500);
      st = await inv(w, "drafts.status", { artifact_version_id: art });
    } while (st.running && Date.now() - t0 < 900_000);
    row.seconds = Math.round((Date.now() - t0) / 1000);
    row.task_id = run.task_id;
    const next = st.latest_artifact_version_id;
    const after = await open(next);
    row.next = next === art ? null : next;
    // 逐段比对：没点名的段必须原样还在、次序不变；多出来的段只许紧跟在点名段后面
    const old = before.blocks.filter((b) => !named.has(b.key)).map((b) => b.text ?? "");
    const now = after.blocks.map((b) => b.text ?? "");
    let j = 0;
    const lost = [];
    for (const t of old) {
      const k = now.indexOf(t, j);
      if (k < 0) lost.push(t.slice(0, 60)); else j = k + 1;
    }
    row.unnamed_changed = lost.length;
    if (lost.length) row.lost = lost;
    row.named_changed = before.blocks.filter((b) => named.has(b.key) && !now.includes(b.text ?? "")).length;
    row.blocks = [before.blocks.length, after.blocks.length];
    row.overreach = (after.suggestions ?? []).length - (before.suggestions ?? []).length;
    row.requests = after.requests.filter((q) => ids.includes(q.request_id)).map((q) => ({ status: q.status, note: q.note ?? null }));
    row.length_ratio = Number((size(after) / first).toFixed(3));
    row.texts = r.asks.map((a) => { const b = before.blocks.find((x) => (x.text ?? "").includes(a.find)); const n = after.blocks.find((x) => x.key === b.key) ?? after.blocks[b.index]; return { ask: a.text, before: b.text, after: n?.text ?? null }; });
    const u = db.prepare(`SELECT COUNT(*) AS calls, SUM(tokens_uncached_input + tokens_cached_input + tokens_cache_write) AS prompt, SUM(tokens_cached_input) AS cached, SUM(tokens_output) AS completion, SUM(cost_microcny) / 1e6 AS yuan FROM usage_records WHERE run_id = ?`).get(run.task_id);
    Object.assign(row, u);
    out.push(row);
    writeFileSync(outFile, JSON.stringify(out, null, 1));
    console.log(JSON.stringify({ ...row, texts: undefined }));
    if (row.next) art = row.next;
  }
}
const ok = out.filter((r) => !r.error);
const med = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
console.log(JSON.stringify({ rounds: ok.length, unnamed_changed: ok.reduce((n, r) => n + r.unnamed_changed, 0), median_seconds_single: med(ok.filter((r) => r.named === 1).map((r) => r.seconds)), median_yuan: med(ok.map((r) => r.yuan ?? 0)) }));
