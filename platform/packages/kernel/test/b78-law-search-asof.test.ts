/**
 * 第 78 批盲评 T2：基准日 2022-03-15 的尽调要查当时有效、此后已废止或修改的规则；law.search 原先只在现行版本里找条文。
 * 给 as_of 就按那一天施行的版本找（施行 ≤ as_of < 失效），不给仍是现行版本。用库里已有两版的《律师法》（2017 修正本 2026-09-01 被取代）验证。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openLawdb } from "@zr-legal/lawdb";
import { lawSearch } from "../src/tools/tools/law.ts";
import { findTool, validateParams } from "../src/tools/registry.ts";

const repo = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const signerPub = (JSON.parse(readFileSync(repo("content/keys/content-signing-dev.pub.json"), "utf8")) as { publicKeyPem: string }).publicKeyPem;
const db = openLawdb(repo("content/lawdb/dist/lawdb.sqlite"), { expectedSignerPubPem: signerPub });

test("law.search as_of：查过去某日施行的版本；不给是现行版本；同一部法不混两版", () => {
  const q = "律师法 律师事务所";
  const now = lawSearch(db, { query: q }).articles;
  assert.ok(now.length > 0);
  assert.ok(now.every((a) => a.lsv_id === "lsv_lawyers_2026"), JSON.stringify(now.map((a) => a.lsv_id)));
  const past = lawSearch(db, { query: q, as_of: "2022-03-15" }).articles;
  assert.ok(past.length > 0);
  assert.ok(past.every((a) => a.lsv_id === "lsv_lawyers_2017"), JSON.stringify(past.map((a) => a.lsv_id)));
  // 写了条号的那几条（排在最前）也按时点取版本
  const pinned = lawSearch(db, { query: "律师法第三十八条 保密", as_of: "2022-03-15" }).articles[0];
  assert.equal(pinned?.lsv_id, "lsv_lawyers_2017");
  assert.equal(pinned?.article_no, 38);
  // 格式不对的 as_of 由 schema 拒绝
  const t = findTool("law.search")!;
  assert.doesNotThrow(() => validateParams(t.inputSchema, { query: q, as_of: "2022-03-15" }));
  assert.throws(() => validateParams(t.inputSchema, { query: q, as_of: "2022/03/15" }));
});
