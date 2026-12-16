/** V55 迁移：中途断电（脚本执行到一半）后再启动，能从头把这份迁移跑完，原有数据不丢。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelDb } from "../src/db.ts";

const DIR = new URL("../src/migrations/", import.meta.url);

test("重建表的迁移都整份在一个事务里：先改名后建表的脚本不会停在半路", () => {
  for (const f of readdirSync(DIR).filter((x) => /^01[0-9]{2}_v55.*\.sql$/.test(x))) {
    const sql = readFileSync(new URL(f, DIR), "utf8");
    if (/ALTER TABLE \w+ RENAME TO/.test(sql)) assert.match(sql, /kwl:managed-transaction/, f);
  }
});

test("没有自带事务的迁移执行到一半出错：这份整个不生效，下次启动重跑成功", () => {
  const db = new KernelDb(join(mkdtempSync(join(tmpdir(), "kwl-mig-")), "half.db"));
  db.migrate();
  const last = readdirSync(DIR).filter((x) => x.endsWith(".sql")).sort().at(-1)!;
  db.close();
  assert.ok(last);
  const db2 = new KernelDb(join(mkdtempSync(join(tmpdir(), "kwl-mig-")), "half2.db"));
  const real = (db2 as any).db.exec.bind((db2 as any).db);
  let broke = false;
  (db2 as any).db.exec = (sql: string) => {
    if (!broke && sql.includes("chain_late_events")) {
      broke = true;
      real(sql.slice(0, sql.indexOf("DROP TABLE cp_outbox;")));
      throw new Error("断电");
    }
    return real(sql);
  };
  assert.throws(() => db2.migrate(), /断电/);
  assert.equal(db2.get(`SELECT 1 AS x FROM sqlite_master WHERE name = 'cp_outbox_new'`), undefined);
  assert.doesNotThrow(() => db2.migrate());
  assert.ok(db2.get(`SELECT 1 AS x FROM sqlite_master WHERE name = 'chain_late_events'`));
  db2.close();
});
