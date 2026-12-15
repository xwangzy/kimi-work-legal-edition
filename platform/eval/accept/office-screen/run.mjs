// 通用办公本机核对：真实内核的附件暂存（office.stage）对照写定的答案。只做本机核对，不发起任务，不联网。
// 用法：node eval/accept/office-screen/run.mjs [--round=first]
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { OFFICE_NOTICE_VERSION } from "../../../packages/kernel/src/services/office-jobs.ts";
import { startKernel } from "../kernel.mjs";
import { rate, save } from "../lib.mjs";
const here = dirname(fileURLToPath(import.meta.url));
const { orgs, people, items } = JSON.parse(execFileSync("python3", ["-I", join(here, "make.py")], { encoding: "utf8", maxBuffer: 1 << 27 }));
const K = await startKernel("accept-office");
for (let i = 0; i < orgs.length; i++) {
  const mid = await K.newMatter({ title: `虚构事项 ${i + 1}`, client_name: orgs[i], counterparty: people[i] });
  await K.k.inv("matters.parties.upsert", { matter_id: mid, name: orgs[i], kind: "org" });
  await K.k.inv("matters.parties.upsert", { matter_id: mid, name: people[i], kind: "person" });
}
await K.k.inv("office.ack_notice", { version: OFFICE_NOTICE_VERSION });
const dir = mkdtempSync(join(tmpdir(), "kwl-accept-office-"));
const rows = [];
for (const it of items) {
  const path = join(dir, it.id);
  writeFileSync(path, it.b64 ? Buffer.from(it.b64, "base64") : it.text);
  let got = "pass", why = "";
  try { await K.k.inv("office.stage", { path, filename: it.filename }); } catch (e) { got = e.code === "office_blocked" ? "block" : `error:${e.code}`; why = String(e.message).slice(0, 120); }
  rows.push({ id: it.id, want: it.want, cls: it.cls, filename: it.filename, got, why, note: it.note });
}
rmSync(dir, { recursive: true, force: true });
await K.close();
const of = (w) => rows.filter((r) => r.want === w);
const miss = of("block").filter((r) => r.got !== "block");
const wrong = of("pass").filter((r) => r.got !== "pass");
const by = (l) => Object.entries(Object.groupBy(l, (r) => r.cls)).map(([c, x]) => `${c} ${x.length}`).join("、") || "无";
console.log(`该拦 ${of("block").length} 份，拦下 ${rate(of("block").length - miss.length, of("block").length, "lower")}`);
console.log(`  漏拦 ${miss.length}：${by(miss)}`);
console.log(`不该拦 ${of("pass").length} 份，误拦 ${rate(wrong.length, of("pass").length)}`);
for (const r of wrong.slice(0, 20)) console.log(`  误 ${r.id} ${r.filename}：${r.why || r.got}`);
console.log(`待律师定 ${of("open").length} 份（不计入）：${of("open").map((r) => `${r.cls}→${r.got === "block" ? "拦" : "不拦"}`).join("、")}`);
save("office-screen", { block: of("block").length, missed: miss.length, missed_by: by(miss), pass: of("pass").length, false_block: wrong.length, open: of("open").length, rows });
process.exitCode = miss.length || wrong.length ? 1 : 0;
