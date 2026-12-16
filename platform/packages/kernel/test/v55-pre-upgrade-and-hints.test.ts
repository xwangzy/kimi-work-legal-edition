import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KernelDb } from "../src/db.ts";
import { dropPreUpgradeCopies, migrateWithCopy, preUpgradeCopies } from "../src/services/pre-upgrade.ts";
import { DATE_ARGS, NOT_DEADLINE_ARGS, stageHint, stageOfDocument, unregisteredDates } from "../src/services/matter-hints.ts";

const REAL = fileURLToPath(new URL("../src/migrations/", import.meta.url));
const KEY = "a".repeat(64);
/** 一个停在旧版本的账本：只跑到倒数第 n 号迁移，里面有一件事项的数据。 */
function oldLedger(drop: number): { dir: string; file: string; full: string } {
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-upg-"));
  const old = join(dir, "old");
  const full = join(dir, "full");
  mkdirSync(old);
  mkdirSync(full);
  const files = readdirSync(REAL).filter((f) => f.endsWith(".sql")).sort();
  files.forEach((f, i) => {
    copyFileSync(join(REAL, f), join(full, f));
    if (i < files.length - drop) copyFileSync(join(REAL, f), join(old, f));
  });
  const file = join(dir, "ledger.db");
  const db = new KernelDb(file, { key: KEY });
  db.migrate(old);
  db.run(`CREATE TABLE keep_me (v text)`);
  db.run(`INSERT INTO keep_me VALUES ('升级前的数据')`);
  db.close();
  return { dir, file, full };
}
const read = (file: string): string | undefined => {
  const db = new KernelDb(file, { key: KEY });
  try {
    return db.get<{ v: string }>(`SELECT v FROM keep_me`)?.v;
  } finally {
    db.close();
  }
};

test("复制到一半断电留下的半截副本：开机清理、删事项、删密钥时都删掉；别的文件不碰", () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-v55-part-"));
  const file = join(dir, "ledger.db");
  const part = `${file}.before-0100-20261201000000.part`;
  const mine = join(dir, "ledger.db.before-律师自己的.part");
  for (const o of [{}, { all: true }]) {
    for (const f of [file, part, mine]) writeFileSync(f, "x");
    dropPreUpgradeCopies(file, o);
    assert.deepEqual([existsSync(part), existsSync(file), existsSync(mine)], [false, true, true]);
  }
  rmSync(dir, { recursive: true, force: true });
});

test("升级前自动留一份账本：内容完整、仍是密文；再开一次不重复留；删除事项时一并删掉", () => {
  const { dir, file, full } = oldLedger(3);
  const db = new KernelDb(file, { key: KEY });
  const r = migrateWithCopy(db, file, { migrationsDir: full });
  assert.ok(r.copied);
  assert.equal(db.pendingMigrations(full).pending.length, 0, "迁移跑完了");
  db.close();
  const [c] = preUpgradeCopies(file);
  assert.equal(read(c!.file), "升级前的数据");
  // 副本停在升级前的那一号，旧版客户端认得
  const back = new KernelDb(c!.file, { key: KEY });
  assert.equal(back.pendingMigrations(full).pending.length, 3);
  back.close();
  assert.throws(() => new KernelDb(c!.file, { key: "b".repeat(64) }).get(`SELECT 1 FROM keep_me`), "没有主密钥打不开");

  const again = new KernelDb(file, { key: KEY });
  assert.deepEqual(migrateWithCopy(again, file, { migrationsDir: full }), { copied: null, skipped: "none_pending" });
  again.close();
  assert.equal(dropPreUpgradeCopies(file), 0, "30 天内、只有一份的留着");
  assert.equal(dropPreUpgradeCopies(file, { now: Date.now() + 31 * 86_400_000 }), 1);
  rmSync(dir, { recursive: true, force: true });
});

test("迁移中途失败：账本放回升级前的样子，旧版还能打开", () => {
  const { dir, file, full } = oldLedger(3);
  const last = readdirSync(full).sort().at(-1)!;
  writeFileSync(join(full, last), "CREATE TABLE will_fail (a text);\nINSERT INTO no_such_table VALUES (1);");
  const db = new KernelDb(file, { key: KEY });
  assert.throws(() => migrateWithCopy(db, file, { migrationsDir: full }), /no_such_table/);
  assert.equal(read(file), "升级前的数据");
  const back = new KernelDb(file, { key: KEY });
  assert.equal(back.pendingMigrations(full).pending.length, 3, "前两号已经跑过的也退回去了");
  back.close();
  rmSync(dir, { recursive: true, force: true });
});

test("新账本不留副本；磁盘放不下时不拦升级；只留最新一份", () => {
  const { dir, file, full } = oldLedger(2);
  const fresh = join(dir, "new.db");
  const n = new KernelDb(fresh, { key: KEY });
  assert.equal(migrateWithCopy(n, fresh, { migrationsDir: full }).skipped, "new_ledger");
  n.close();
  writeFileSync(`${file}.before-0100-20260101000000`, "x");
  utimesSync(`${file}.before-0100-20260101000000`, new Date(), new Date());
  const db = new KernelDb(file, { key: KEY });
  assert.equal(migrateWithCopy(db, file, { migrationsDir: full, freeBytes: 1000 }).skipped, "no_space");
  assert.equal(db.pendingMigrations(full).pending.length, 0);
  db.close();
  const two = oldLedger(2);
  writeFileSync(`${two.file}.before-0100-20260101000000`, "x");
  const d2 = new KernelDb(two.file, { key: KEY });
  migrateWithCopy(d2, two.file, { migrationsDir: two.full });
  d2.close();
  assert.equal(preUpgradeCopies(two.file).length, 1);
  assert.equal(existsSync(`${two.file}.before-0100-20260101000000`), false);
  assert.equal(dropPreUpgradeCopies(two.file, { all: true }), 1);
  for (const d of [dir, two.dir]) rmSync(d, { recursive: true, force: true });
});

test("一再失败不越积越多；空间不够先清更早的；文件被占用先重试，还不行照常升级", () => {
  const { dir, file, full } = oldLedger(2);
  const last = readdirSync(full).sort().at(-1)!;
  const good = join(dir, "good.sql");
  copyFileSync(join(full, last), good);
  writeFileSync(join(full, last), "INSERT INTO no_such_table VALUES (1);");
  for (let i = 0; i < 3; i++) {
    const db = new KernelDb(file, { key: KEY });
    assert.throws(() => migrateWithCopy(db, file, { migrationsDir: full, now: new Date(Date.UTC(2026, 11, 16, 1, i)) }), /no_such_table/);
  }
  assert.equal(preUpgradeCopies(file).length, 1);
  assert.equal(read(file), "升级前的数据");
  copyFileSync(good, join(full, last));
  // 第一次被占用，第二次复制成了
  let n = 0;
  const db = new KernelDb(file, { key: KEY });
  const busy = (from: string, to: string): void => {
    if (n++ === 0) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    copyFileSync(from, to);
  };
  assert.ok(migrateWithCopy(db, file, { migrationsDir: full, copy: busy }).copied);
  db.close();
  const two = oldLedger(2);
  const d2 = new KernelDb(two.file, { key: KEY });
  const r = migrateWithCopy(d2, two.file, { migrationsDir: two.full, copy: () => { throw new Error("EBUSY"); } });
  assert.deepEqual([r.copied, r.skipped, d2.pendingMigrations(two.full).pending.length], [null, "copy_failed", 0], "打得开，只是这次没留");
  d2.close();
  for (const d of [dir, two.dir]) rmSync(d, { recursive: true, force: true });
});

test("任务里填过的日期：没登记的列出来，登记过的、已过去的开庭不列；同一天只列一次", () => {
  const run = (title: string, args: Record<string, unknown>) => ({ matter_id: "m1", matter_title: "甲诉乙", title, args });
  const runs = [run("质证意见", { proof_deadline: "2026-11-18", hearing_on: "2026-12-09", side: "被告" }), run("代理词", { hearing_on: "2026-12-09" }), run("答辩状", { received_on: "2026-10-20", hearing_on: "2026-09-01" })];
  const none = () => ({ deadlines: [], served: [] });
  assert.deepEqual(unregisteredDates(runs, none, "2026-11-01").map((x) => [x.name, x.date, x.kind]), [
    ["收到诉状、申请书的日期", "2026-10-20", "served"],
    ["举证期限", "2026-11-18", "stated"],
    ["开庭", "2026-12-09", "stated"],
  ]);
  const some = () => ({ deadlines: [{ name: "开庭", due: "2026-12-09" }, { name: "举证期限届满", due: "2026-11-18" }], served: ["2026-10-20"] });
  assert.deepEqual(unregisteredDates(runs, some, "2026-11-01"), []);
  // 登记的是另一天：照样提醒，由律师看哪个对
  assert.equal(unregisteredDates(runs, () => ({ deadlines: [{ name: "开庭", due: "2026-12-10" }], served: ["2026-10-20"] }), "2026-11-01").length, 2);
  assert.deepEqual(unregisteredDates([run("坏数据", { hearing_on: "下周三" })], none, "2026-11-01"), []);
});

test("代理词的提交期限、强制执行的履行期最后一日也列；后一种登记成申请执行期间，起算日对上了就不再列", () => {
  const run = (title: string, args: Record<string, unknown>) => ({ matter_id: "m1", matter_title: "甲诉乙", title, args });
  const runs = [run("代理词", { deadline: "2026-11-20" }), run("强制执行", { due_on: "2026-05-01" })];
  const got = unregisteredDates(runs, () => ({ deadlines: [], served: [] }), "2026-11-01");
  assert.deepEqual(got.map((x) => [x.name.slice(0, 4), x.date, x.kind, x.rule_kind ?? null]), [["履行期最", "2026-05-01", "standing", "enforcement_application"], ["提交期限", "2026-11-20", "stated", null]]);
  assert.equal(unregisteredDates(runs, () => ({ deadlines: [], served: [], standing: [{ rule_kind: "enforcement_application", start: "2026-05-01" }] }), "2026-11-01").length, 1);
});

test("离职日期：劳动仲裁一年时效从这天起算，列出来；已经收到对方申请书的不列", () => {
  const run = (title: string, args: Record<string, unknown>) => ({ matter_id: "m1", matter_title: "甲诉乙", title, args });
  const none = () => ({ deadlines: [], served: [] });
  assert.deepEqual(unregisteredDates([run("劳动仲裁申请书", { left_on: "2026-03-31", hired_on: "2021-03-01" })], none, "2026-11-01").map((x) => [x.date, x.kind, x.rule_kind]), [["2026-03-31", "standing", "labor_arbitration_limitation"]]);
  assert.deepEqual(unregisteredDates([run("劳动仲裁答辩", { left_on: "2026-03-31", received_on: "2026-10-20" })], none, "2026-11-01").map((x) => x.kind), ["served"]);
});

test("开始面板的每个日期字段都归了类：是期限（或引出期限）的会提示登记，不是的写明不是", () => {
  const src = readFileSync(new URL("../../../apps/desktop/src/lib/scenarios.ts", import.meta.url), "utf8");
  const keys = [...new Set([...src.matchAll(/key: "([a-z_]+)"[^}]*kind: "date"/g)].map((m) => m[1]!))];
  assert.ok(keys.length >= 12);
  assert.deepEqual(keys.filter((x) => (x in DATE_ARGS) === NOT_DEADLINE_ARGS.has(x)), [], "新加的日期字段要在 matter-hints.ts 里选一边");
});

test("阶段提示：材料比登记的阶段靠后才提；合同事项、已经对上的不提", () => {
  assert.equal(stageOfDocument("03-庭审笔录（2026-09-15）.docx", "")?.stage, "first_instance");
  assert.equal(stageOfDocument("仲裁庭审笔录.docx", "")?.stage, "arbitration");
  assert.equal(stageOfDocument("民事判决书.pdf", "某某中级人民法院\n民事判决书\n（2026）某01民终123号")?.stage, "second_instance");
  assert.equal(stageOfDocument("执行通知书.pdf", "")?.stage, "enforcement");
  assert.equal(stageOfDocument("01-民事起诉状.docx", "民事起诉状 原告……"), null, "自己写的起诉状不说明已经立案");
  for (const f of ["类案-（2023）某02民终123号.pdf", "检索报告-二审裁判规则.docx", "上诉状-草稿.docx", "二审代理词范本.docx"]) assert.equal(stageOfDocument(f, "民事判决书（2023）某02民终123号"), null, `${f} 说的不是本案`);
  assert.equal(stageOfDocument("设备买卖合同.docx", "第九条 争议由法院管辖，执行本合同……"), null);
  const docs = [
    { document_version_id: "d1", filename: "01-民事起诉状.docx", text: "" },
    { document_version_id: "d2", filename: "03-庭审笔录.docx", text: "" },
  ];
  assert.deepEqual(stageHint({ stance: "原告", stage: "pre_filing" }, docs), { stage: "first_instance", why: "已经开过庭", filename: "03-庭审笔录.docx", document_version_id: "d2" });
  assert.equal(stageHint({ stance: "原告", stage: null }, docs)?.stage, "first_instance");
  assert.equal(stageHint({ stance: "原告", stage: "first_instance" }, docs), null);
  assert.equal(stageHint({ stance: "原告", stage: "enforcement" }, docs), null);
  assert.equal(stageHint({ stance: "甲方", stage: "signing" }, docs), null);
});
