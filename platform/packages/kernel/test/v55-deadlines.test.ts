/** V55 A5/A5b：送达登记推出期限、第二人独立确认、常设与载明期限、提醒跟着走、导出、仲裁机构参数包、首页待办。人名机构名虚构（仲裁机构为公开规则）。 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readCreatedXlsx } from "@zr-legal/docx-engine";
import { importText, makeKernel, type TestKernel } from "./helpers.ts";
import { newMatter } from "./v55-helpers.ts";
import { arbDeadline } from "../src/services/arbitration-rules.ts";
import { deriveDeadlines, guessServed } from "../src/services/served-documents.ts";
import { blindService, board, checkService, listServices } from "../src/services/deadline-board.ts";
import { localToday } from "../src/services/local-date.ts";

let k: TestKernel;
let M = "";
before(async () => {
  k = await makeKernel({}, "deadline-firm");
  M = await newMatter(k);
});
after(async () => {
  await k.kernel.close();
});
const plus = (n: number): string => new Date(Date.parse(`${localToday()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const SECOND = "usr_deadline-firm_second";
const add2 = (mid: string): void => {
  k.kernel.db.run(`INSERT OR IGNORE INTO users (user_id, tenant_id, display_name) VALUES (?,?,?)`, [SECOND, "ten_deadline-firm", "第二人"]);
  k.kernel.db.run(`INSERT INTO matter_members (matter_id, user_id, matter_role, added_by) VALUES (?,?,'editor',?)`, [mid, SECOND, k.kernel.identity.userId]);
};

test("仲裁机构期限：次日逢休息日从其后第一个工作日起算，届满日逢休息日顺延", () => {
  // 2026-09-25（周五，中秋）→ 次日周六休息，从 09-28 周一起算（09-27 周日休息）
  const a = arbDeadline("2026-09-25", 15);
  assert.match(a.steps[1]!, /从其后第一个工作日 2026-09-28/);
  assert.equal(a.due, "2026-10-12");
  // 2026-03-02（周一）收到：次日周二是第 1 日，第 15 日 03-17 周二
  assert.equal(arbDeadline("2026-03-02", 15).due, "2026-03-17");
  const ds = deriveDeadlines({ doc_type: "arb_notice", served_on: "2026-03-02", institution: "shiac-2024" });
  assert.deepEqual(ds.map((d) => [d.name, d.due]), [["仲裁答辩期", "2026-04-01"], ["仲裁反请求期限", "2026-04-01"], ["选定仲裁员期限", "2026-03-23"], ["共同选定首席仲裁员期限", "2026-03-23"]]);
  assert.equal(deriveDeadlines({ doc_type: "arb_notice", served_on: "2026-03-02", institution: "bac-2026", simple: true })[0]!.due, "2026-03-12");
  const none = deriveDeadlines({ doc_type: "arb_notice", served_on: "2026-03-02", institution: null });
  assert.equal(none[0]!.due, null);
  assert.match(none[0]!.notes[0]!, /没有收录/);
});

test("认送达文书：类型、案号、载明的举证期限与开庭时间；我方自己写的答辩状不认", () => {
  const g = guessServed("应诉通知书.pdf", "某某区人民法院\n应诉通知书\n（2026）某0101民初1234号\n你方应在收到起诉状副本后十五日内提交答辩状。举证期限至2026年12月28日止。本院定于2027年1月8日9时在第三法庭开庭审理。")!;
  assert.equal(g.doc_type, "complaint");
  assert.equal(g.case_no, "（2026）某0101民初1234号");
  assert.deepEqual(g.stated.map((s) => [s.name, s.date]), [["举证期限", "2026-12-28"], ["开庭", "2027-01-08"]]);
  assert.equal(guessServed("民事答辩状.docx", "民事答辩状\n针对原告起诉状副本所述……"), null);
  assert.equal(guessServed("判决.pdf", "民事判决书\n（2026）某民初1号")!.doc_type, "judgment");
  assert.equal(guessServed("裁定.pdf", "民事裁定书\n申请人申请财产保全")!.doc_type, "ruling_preservation");
  assert.equal(guessServed("采购合同.docx", "采购合同 甲方 乙方"), null);
});

test("登记送达：推出期限、设提醒；更正后旧期限作废、提醒改日期；撤销后全部撤掉", async () => {
  await assert.rejects(k.inv("services.set", { matter_id: M, doc_type: "complaint", served_on: plus(1), served_to: "当事人本人", served_how: "直接送达" }), /不能晚于今天/);
  await assert.rejects(k.inv("services.set", { matter_id: M, doc_type: "complaint", served_on: plus(0), served_to: "当事人本人", served_how: "公告送达" }), /公告送达/);
  const r = await k.inv("services.set", { matter_id: M, doc_type: "complaint", served_on: plus(-1), served_to: "当事人本人", served_how: "直接送达" });
  assert.equal(r.deadlines.length, 2);
  assert.ok(r.deadlines.every((d: any) => d.due > localToday() && d.confirm_state === "alone"), "只有一位成员：提示常驻");
  const rem = (): any[] => k.kernel.db.all(`SELECT * FROM reminders WHERE matter_id = ? AND status = 'active'`, [M]);
  assert.equal(rem().length, 2);
  // 争点页的管辖异议连着这一天
  await k.inv("issues.seed", { matter_id: M });
  const iss = await k.inv("issues.list", { matter_id: M });
  assert.equal(iss.issues.find((i: any) => i.proc_key === "jurisdiction").due.due, r.deadlines[0].due);
  const r2 = await k.inv("services.set", { matter_id: M, service_id: r.service_id, doc_type: "judgment", served_on: plus(-2), served_to: "当事人本人", served_how: "电子送达" });
  assert.deepEqual(r2.deadlines.map((d: any) => d.name), ["上诉期（判决）"]);
  assert.equal(rem().length, 1);
  assert.equal(rem()[0].due_date, r2.deadlines[0].due);
  const listed = (await k.inv("reminders.list", {})).reminders ?? (await k.inv("reminders.list", {})).items;
  assert.equal(listed.find((x: any) => x.reminder_id === rem()[0].reminder_id).deadline_id, r2.deadlines[0].deadline_id, "期限页据此把提醒并进登记的期限");
  await assert.rejects(k.inv("deadlines.close", { matter_id: M, deadline_id: r2.deadlines[0].deadline_id, status: "void" }), /更正或撤销/);
  const r3 = await k.inv("services.remove", { matter_id: M, service_id: r.service_id });
  assert.equal(r3.deadlines.length, 0);
  assert.equal(rem().length, 0);
});

test("第二人确认：看不到第一人填的；一致才算确认；不一致两边报警；更正后要重新确认；登记人自己不能确认", async () => {
  const mid = await newMatter(k, { title: "第二人确认（虚构）" });
  add2(mid);
  const doc = await importText(k.inv, mid, "民事判决书.txt", "民事判决书\n（2026）某民初9号");
  void doc;
  const dv = k.kernel.db.get<any>(`SELECT document_version_id AS d FROM document_versions WHERE matter_id = ?`, [mid]).d;
  const sug = await k.inv("services.suggest", { matter_id: mid });
  assert.deepEqual(sug.items.map((x: any) => [x.document_version_id, x.doc_type]), [[dv, "judgment"]]);
  const r = await k.inv("services.set", { matter_id: mid, doc_type: "judgment", served_on: plus(-3), served_to: "代理人", served_how: "电子送达", document_version_id: dv, checker: SECOND });
  assert.equal((await k.inv("services.suggest", { matter_id: mid })).items.length, 0);
  assert.equal(r.deadlines[0].confirm_state, "pending");
  assert.match(r.confirm_text.pending, /未经第二人确认 · 请同时在本所期限登记中登记/);
  const deps = (k.kernel as any).workDeps("ten_deadline-firm");
  const me = k.kernel.identity.userId;
  const o = { today: localToday(), isMember: () => true, canWrite: () => true };
  const w = { writers: [me, SECOND], team: true };
  // 第二人看到的
  const b = board(deps, mid, SECOND, w);
  assert.equal(b.to_check.length, 1);
  const seen = JSON.stringify(b) + JSON.stringify(blindService(deps, mid, r.service_id, SECOND));
  assert.ok(!seen.includes(r.deadlines[0].due) && !seen.includes(plus(-3)) && !seen.includes("judgment") && !seen.includes("上诉期"), seen);
  assert.throws(() => checkService(deps, mid, r.service_id, me, {}, o), /不能自己/);
  const bad = checkService(deps, mid, r.service_id, SECOND, { doc_type: "ruling_appealable", served_on: plus(-3) }, o);
  assert.equal(bad.match, false);
  assert.deepEqual(bad.diff, ["文书类型"]);
  assert.notEqual(bad.mine[0]!.due, bad.registered[0]!.due);
  assert.equal(board(deps, mid, me, w).deadlines[0]!.confirm_state, "mismatch");
  const inbox = await k.inv("work.inbox", {});
  assert.ok(inbox.items.some((i: any) => i.kind === "mismatch" && i.matter_id === mid));
  // 登记人更正（其实日期错了）：旧确认作废，重新请第二人
  await k.inv("services.set", { matter_id: mid, service_id: r.service_id, doc_type: "judgment", served_on: plus(-2), served_to: "代理人", served_how: "电子送达", document_version_id: dv, checker: SECOND });
  assert.equal(listServices(deps, mid)[0]!.check.state, "none");
  const ok = checkService(deps, mid, r.service_id, SECOND, { doc_type: "judgment", served_on: plus(-2) }, o);
  assert.equal(ok.match, true);
  const after1 = board(deps, mid, SECOND, w);
  assert.equal(after1.deadlines[0]!.confirm_state, "ok");
  assert.equal(after1.deadlines[0]!.blind, false, "核对完就看得到");
  assert.throws(() => checkService(deps, mid, r.service_id, SECOND, { doc_type: "judgment", served_on: plus(-2) }, o), /已经核对过/);
});

test("常设期限要写起算依据；载明期限只登记；放宽单人对上诉期不生效；导出与告知草稿", async () => {
  const mid = await newMatter(k, { title: "期限导出（虚构）", client_name: "青禾设备有限公司" });
  add2(mid);
  await assert.rejects(k.inv("deadlines.save", { matter_id: mid, category: "standing", rule_kind: "civil_limitation", start: "2025-06-01" }), /起算日的依据/);
  const s1 = await k.inv("deadlines.save", { matter_id: mid, category: "standing", rule_kind: "civil_limitation", start: "2025-06-01", start_basis: "最后一期付款期限届满" });
  assert.equal(s1.deadlines[0].due, "2028-06-01");
  await k.inv("deadlines.save", { matter_id: mid, category: "stated", name: "举证期限;含补充证据", due: plus(9) });
  const r = await k.inv("services.set", { matter_id: mid, doc_type: "judgment", served_on: plus(-1), served_to: "当事人本人", served_how: "邮寄送达" });
  const deps = (k.kernel as any).workDeps("ten_deadline-firm");
  const me = k.kernel.identity.userId;
  assert.equal(board(deps, mid, me, { writers: [me, SECOND], team: true, relaxed: () => true }).deadlines.find((d) => d.rule_kind === "appeal_judgment")!.confirm_state, "pending");
  const x = await k.inv("deadlines.export", { matter_id: mid });
  const rows = readCreatedXlsx(Buffer.from(x.data_base64, "base64"))![0]!.rows;
  assert.equal(rows.length, 4);
  assert.equal(rows[1]![0], mid);
  const cal = Buffer.from((await k.inv("deadlines.export", { matter_id: mid, format: "ics" })).data_base64, "base64").toString("utf8");
  assert.equal(cal.match(/BEGIN:VEVENT/g)!.length, 3);
  assert.match(cal.replace(/\r\n /g, ""), /举证期限\\;含补充证据/, "分号要转义，不然日历软件截断标题");
  assert.ok(cal.split("\r\n").every((l) => Buffer.byteLength(l) <= 75), "每行不超过 75 字节");
  const n = await k.inv("services.notice", { matter_id: mid, service_id: r.service_id });
  const page = await k.inv("drafts.open", { artifact_version_id: n.artifact_version_id });
  const t = page.blocks.map((b: any) => b.text).join("\n");
  assert.match(t, /青禾设备有限公司：/);
  assert.match(t, /上诉期（判决）：\d{4}年\d{1,2}月\d{1,2}日届满/);
  // 待办指派
  await assert.rejects(k.inv("todos.set", { matter_id: mid, text: "补送货单", owner: "usr_nobody" }), /本事项的成员/);
  const td = await k.inv("todos.set", { matter_id: mid, text: "补送货单", owner: me, due: plus(2) });
  assert.ok((await k.inv("work.inbox", {})).items.some((i: any) => i.kind === "todo" && i.todo_id === td.todo_id));
  await k.inv("todos.set", { matter_id: mid, todo_id: td.todo_id, status: "done" });
  assert.ok(!(await k.inv("work.inbox", {})).items.some((i: any) => i.kind === "todo"));
});

test("任务里填过、没登记的日期：期限页与首页都提示，登记后消失；只看成员不在首页提示；阶段对不上提示一句，改了就没有", async () => {
  const mid = await newMatter(k, { title: "日期与阶段提示（虚构）", stage: "pre_filing" });
  const other = await newMatter(k, { title: "别的事项（虚构）" });
  const run = (m: string, key: string, args: Record<string, unknown>): void =>
    void k.kernel.db.run(`INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, input_snapshot, created_by) VALUES (?,?,?,'a1.agent_task','1','succeeded',?,?,?)`, [`run_${key}`, "ten_deadline-firm", m, key, JSON.stringify({ title: "答辩状", skill_args: args }), k.kernel.identity.userId]);
  run(mid, "hint-a", { received_on: plus(-3), hearing_on: plus(20), proof_deadline: plus(-1) });
  run(other, "hint-b", { hearing_on: plus(9) });
  const mine = async (): Promise<string[]> => (await k.inv("dates.unregistered", { matter_id: mid })).items.map((x: any) => `${x.name}|${x.date}`);
  assert.deepEqual(await mine(), [`收到诉状、申请书的日期|${plus(-3)}`, `开庭|${plus(20)}`], "已过去的举证期限不提，别的事项不混进来");
  const home = async (): Promise<any[]> => (await k.inv("work.inbox", {})).items.filter((x: any) => x.kind === "date" && x.matter_id === mid);
  assert.equal((await home()).length, 2);
  await k.inv("services.set", { matter_id: mid, doc_type: "complaint", served_on: plus(-3), served_to: "当事人本人", served_how: "直接送达" });
  assert.deepEqual(await mine(), [`开庭|${plus(20)}`]);
  k.kernel.db.run(`UPDATE matter_members SET matter_role = 'viewer' WHERE matter_id = ? AND user_id = ?`, [mid, k.kernel.identity.userId]);
  assert.equal((await home()).length, 0, "只能看的人在首页不催");
  k.kernel.db.run(`UPDATE matter_members SET matter_role = 'owner' WHERE matter_id = ? AND user_id = ?`, [mid, k.kernel.identity.userId]);

  // 旧送达日再多，也不把临近的开庭挤掉；早过了一年的离职日不在首页提
  for (let i = 0; i < 35; i++) run(other, `hint-old-${i}`, { received_on: plus(-200 - i) });
  run(mid, "hint-c", { hearing_on: plus(1) });
  run(mid, "hint-d", { left_on: plus(-300) });
  run(mid, "hint-e", { left_on: plus(-500) });
  const dates = (await k.inv("work.inbox", {})).items.filter((x: any) => x.kind === "date" && [mid, other].includes(x.matter_id));
  assert.deepEqual(dates.map((x: any) => x.date), [plus(1), plus(9), plus(20), plus(-300)], JSON.stringify(dates.map((x: any) => [x.text, x.date, x.due])));
  assert.equal((await k.inv("matters.stageHint", { matter_id: mid })).hint, null);
  await importText(k.inv, mid, "庭审笔录.txt", "某某区人民法院 庭审笔录\n案号（2026）某民初9号");
  const h = (await k.inv("matters.stageHint", { matter_id: mid })).hint;
  assert.deepEqual([h.stage, h.filename], ["first_instance", "庭审笔录.txt"]);
  k.kernel.db.run(`UPDATE matters SET stage = 'first_instance' WHERE matter_id = ?`, [mid]);
  assert.equal((await k.inv("matters.stageHint", { matter_id: mid })).hint, null);
});
