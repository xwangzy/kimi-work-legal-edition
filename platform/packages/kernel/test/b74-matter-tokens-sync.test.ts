/**
 * 第 74 批（V48，D-326）：团队共享事项的令牌钥匙、令牌表、当事人词典随事项段同步（A8 §1.8、§4“A”）。
 *
 * 修前真实两机实测（impl-D5a-进度.md 第 1 步）：同事电脑上甲的 AI 成果预览与下载都是〔…·XXXX〕代号；乙在同一事项发起的任务对同一个人用另一套代号；
 * 甲补录的证人别名不到乙，乙那一单把“陈会计”按原文发给了模型。
 *
 * 一、纯函数：tokenizer.verifies（两种代号形态、规范值、换钥匙即对不上）；还原表合并历史代号，冲突与“两处所指不同”的不还原。
 * 二、共享文件夹两台内核：钥匙随第一段到乙、乙还原甲的成果、同一人同一代号、证人别名到乙；“排除的别名”只在本机生效；乙写的新代号回到甲；
 *     篡改的代号行拒收并告警；同一代号另有所指登记冲突、不还原；乙拿到团队钥匙之前自己生成的钥匙降为历史钥匙（旧代号照常还原、不外发）；
 *     移出成员不轮换令牌钥匙；个人事项的三张表零字节出本机。
 * 三、真实中继（控制面 + 中继服务，同 b73 起法）两台内核：同一套断言经中继走一遍；中继上只有密文（找不到名字与令牌钥匙）、没有个人事项。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-matter-tokens-sync-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MatterTokenizer } from "@zr-legal/tokenizer";
import { TEAM_BASIS, exportRootBackup, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";
import { MatterTokenStore } from "../src/egress/matter-tokens.ts";
import { restoreEntries, tokenKeyFp } from "../src/egress/matter-token-sync.ts";

const MATERIAL = [
  "欠款确认书",
  "出卖人：王建国，联系电话 13911112222。买受人：李明辉，联系电话 13633334444。",
  "双方于 2025 年 10 月 15 日对账确认：李明辉尚欠王建国货款人民币 286,500 元。",
  "对账时在场人：陈晓燕（王建国的会计）。陈会计当场核对了送货单 23 张。",
].join("\n");
const CODE = /〔[^〕]{2,6}·[0-9A-Z]{6,10}〕/g;

const kernels: Kernel[] = [];
const clouds: CloudCp[] = [];
after(async () => {
  for (const k of kernels) await k.close().catch(() => {});
  for (const c of clouds) await c.close().catch(() => {});
});

async function second(first: TestKernel, firm: string, slug: string, env: Record<string, string>): Promise<TestKernel> {
  const ws = mkdtempSync(join(tmpdir(), `kwl-b74-${slug}-`));
  mkdirSync(join(ws, firm, "keys"), { recursive: true });
  copyFileSync(join(first.dir, firm, "keys", "firm-root.json"), join(ws, firm, "keys", "firm-root.json"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({ dataDir: ws, firmSlug: firm, userSlug: slug, env: { ...process.env, ...env } });
  kernels.push(kernel);
  return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
}

/** 一份令牌形态的成果（模拟 Agent 写出、入库时保持代号形态）。 */
function putArtifact(tk: TestKernel, matterId: string, label: string, text: string): string {
  const live = liveTaskIdentity(tk, matterId, label);
  tk.kernel.db.run(`UPDATE runs SET status = 'succeeded' WHERE run_id = ?`, [live.rid]);
  tk.kernel.db.run(`UPDATE attempts SET status = 'succeeded' WHERE attempt_id = ?`, [live.aid]);
  const stored = tk.kernel.blobs.put(Buffer.from(text, "utf8"), matterId);
  const id = `artv_b74_${label}`;
  const v = tk.kernel.db.get<{ v: number }>(`SELECT COALESCE(MAX(version), 0) AS v FROM artifact_versions WHERE matter_id = ? AND kind = 'a1_agent_draft' AND audience = 'internal'`, [matterId])!.v + 1;
  tk.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by)
     VALUES (?,?,?,?,'a1_agent_draft',?,'internal','draft',?,?,?,'[]','{}',?)`,
    [id, live.tid, matterId, live.rid, v, `备忘录-${label}.md`, stored.sha256, stored.storage_uri, live.uid],
  );
  return id;
}

async function download(tk: TestKernel, id: string): Promise<{ text: string; restored: number; unresolved: number }> {
  const r = await tk.inv("artifacts.download", { artifact_version_id: id });
  return { text: Buffer.from(r.data_base64, "base64").toString("utf8"), restored: r.tokens_restored, unresolved: r.unresolved_tokens };
}

const codeOf = (store: MatterTokenStore, mid: string, value: string) => store.table(mid).find((e) => e.value === value)?.token;
const keyOf = (tk: TestKernel, mid: string) => tk.kernel.db.get<{ key_b64: string; origin_device: string | null }>(`SELECT key_b64, origin_device FROM matter_token_keys WHERE matter_id = ?`, [mid]);

/** 目录里任一文件（含子目录）是否含这段字节。 */
function anyFileContains(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (readFileSync(p).includes(Buffer.from(needle, "utf8"))) hits.push(p);
    }
  };
  walk(dir);
  return hits;
}

// ───────────────────────── 一、纯函数 ─────────────────────────

test("tokenizer.verifies：只认这把钥匙下该值的 6 位或 10 位形态、规范值须按现行规则；换钥匙、换值、改规范值都对不上", () => {
  const k1 = Buffer.alloc(32, 7);
  const k2 = Buffer.alloc(32, 9);
  const tz = new MatterTokenizer({ matterKey: k1 });
  const e = tz.tokenFor("person", "王建国");
  assert.equal(tz.verifies(e), true);
  // 10 位形态（另一台电脑短编号冲突时用的）同样认
  const long = e.token.replace(/·([0-9A-Z]{6})〕$/, "·$1XXXX〕");
  assert.equal(tz.verifies({ ...e, token: long }), false, "随便补 4 位不算");
  assert.equal(new MatterTokenizer({ matterKey: k2 }).verifies(e), false, "换钥匙对不上");
  assert.equal(tz.verifies({ ...e, value: "李明辉", normalized: "李明辉" }), false, "同一代号配另一个名字对不上");
  assert.equal(tz.verifies({ ...e, normalized: "李明辉" }), false, "规范值与原文不符");
  assert.equal(tz.verifies({ ...e, category: "phone" }), false, "类别不符");
  assert.equal(tz.verifies({ ...e, category: "nonsense" }), false);
  const tz2 = new MatterTokenizer({ matterKey: k1 });
  tz2.dispose();
  assert.equal(tz2.verifies(e), false, "释放后一律不认");
});

test("还原表：现用 + 历史代号；登记的冲突代号、同一代号两处所指不同的都不还原（零错名）", async () => {
  const tk = await makeKernel({}, "b74u-firm");
  kernels.push(tk.kernel);
  const { matter } = await tk.inv("matters.create", { title: "还原表", stance: "原告", consent_status: "not_required" });
  const mid = matter.matter_id as string;
  const db = tk.kernel.db;
  const cur = [
    { token: "〔自然人·AAAAAA〕", category: "person" as const, value: "王建国", normalized: "王建国", source: "dictionary" as const },
    { token: "〔自然人·BBBBBB〕", category: "person" as const, value: "李明辉", normalized: "李明辉", source: "dictionary" as const },
  ];
  db.run(`INSERT INTO matter_token_history (matter_id, key_fp, token, category, value, normalized, source) VALUES (?,?,?,?,?,?,?)`, [mid, "fp1", "〔自然人·CCCCCC〕", "person", "王建国", "王建国", "pattern"]);
  db.run(`INSERT INTO matter_token_history (matter_id, key_fp, token, category, value, normalized, source) VALUES (?,?,?,?,?,?,?)`, [mid, "fp1", "〔自然人·BBBBBB〕", "person", "张三", "张三", "pattern"]);
  const r = restoreEntries(db, mid, cur, new Set(["〔自然人·AAAAAA〕"]));
  assert.deepEqual(r.map((e) => `${e.token}=${e.value}`).sort(), ["〔自然人·CCCCCC〕=王建国"], "冲突代号与两处所指不同的都去掉，历史旧代号照常");
  assert.deepEqual(restoreEntries(db, "mat_none", cur, new Set()).length, 2, "没有历史代号时就是现用表");
});

// ───────────────────────── 二、共享文件夹两台内核 ─────────────────────────

const FF = "b74f-firm";
let fA: TestKernel;
let fB: TestKernel;
let share: string;
let mid1 = "";

async function folderPair(): Promise<void> {
  if (fA) return;
  share = mkdtempSync(join(tmpdir(), "kwl-b74-share-"));
  fA = await makeKernel({}, FF);
  kernels.push(fA.kernel);
  fB = await second(fA, FF, "bob", { ZR_MODEL_PROVIDER: "mock" });
  const bobDev = fB.kernel.db.get<any>(`SELECT * FROM devices WHERE device_id = ?`, [`dev_${FF}_bob`]);
  fA.kernel.db.run(
    `INSERT OR IGNORE INTO devices (device_id, tenant_id, member_id, role, sign_pub_pem, enc_pub_pem, cert_json, status, key_epoch_at_issue) VALUES (?,?,?,?,?,?,?, 'active', 1)`,
    [bobDev.device_id, bobDev.tenant_id, bobDev.member_id, bobDev.role, bobDev.sign_pub_pem, bobDev.enc_pub_pem, bobDev.cert_json],
  );
}
const xA = async () => {
  await fA.inv("sync.export", { share_dir: share });
  return fB.inv("sync.import", { share_dir: share });
};
const xB = async () => {
  await fB.inv("sync.export", { share_dir: share });
  return fA.inv("sync.import", { share_dir: share });
};

test("共享文件夹：钥匙随第一段到乙；乙还原甲的成果（真名、未还原 0）；同一人同一代号；证人别名到乙并被替换", { timeout: 300_000 }, async () => {
  await folderPair();
  const { matter } = await fA.inv("matters.create", { title: "王建国诉李明辉买卖合同货款纠纷", client_name: "王建国", counterparty: "李明辉", stance: "债权人", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS });
  mid1 = matter.matter_id;
  await fA.inv("matters.members.add", { matter_id: mid1, user_id: `usr_${FF}_bob`, matter_role: "editor" });
  await fA.inv("matters.parties.upsert", { matter_id: mid1, name: "陈晓燕", kind: "person", aliases: ["陈会计"], role: "证人" });
  const sA = new MatterTokenStore(fA.kernel.db);
  const sB = new MatterTokenStore(fB.kernel.db);
  // 甲的“AI 成果”：材料按甲的事项令牌化后写成的备忘录（代号形态入库）
  const tokText = sA.tokenizeAll(mid1, [MATERIAL])[0]!.text;
  assert.ok(!/王建国|李明辉|陈晓燕|陈会计/.test(tokText) && CODE.test(tokText), tokText);
  const art = putArtifact(fA, mid1, "a1", `# 案情备忘录\n\n${tokText}\n`);
  assert.deepEqual((await download(fA, art)).unresolved, 0);

  const im = await xA();
  assert.ok(im.segmentsApplied >= 1, JSON.stringify(im).slice(0, 400));
  // 钥匙：乙与甲同一把，来源记为甲的电脑（成员链起点作者）
  assert.equal(sB.keyFingerprint(mid1), sA.keyFingerprint(mid1), "同一把令牌钥匙");
  assert.equal(keyOf(fB, mid1)?.origin_device, `dev_${FF}_test-lawyer`);
  assert.equal(keyOf(fA, mid1)?.origin_device, `dev_${FF}_test-lawyer`, "甲导出时以本机签名");
  // 乙下载甲的成果：真名、未还原 0（修前：unresolved 2、Word 里留着代号）
  const d = await download(fB, art);
  assert.equal(d.unresolved, 0, d.text);
  assert.ok(d.restored > 0);
  for (const n of ["王建国", "李明辉", "陈晓燕", "陈会计"]) assert.ok(d.text.includes(n), `${n}：${d.text}`);
  assert.equal(d.text.match(CODE), null);
  // 同一人同一代号；证人别名在乙那边也被替换（修前：“陈会计”按原文发出）
  const pA = sA.preview(mid1, [MATERIAL])[0]!.text;
  const pB = sB.preview(mid1, [MATERIAL])[0]!.text;
  assert.equal(pB, pA, "乙发出去的样子与甲一致");
  assert.ok(!pB.includes("陈会计"));
  for (const n of ["王建国", "李明辉", "陈晓燕"]) assert.equal(codeOf(sB, mid1, n), codeOf(sA, mid1, n), n);
  const partiesB = (await fB.inv("matters.parties.list", { matter_id: mid1 })).parties;
  assert.deepEqual(partiesB.find((p: any) => p.name === "陈晓燕")?.aliases, ["陈会计"]);
  // 移出成员不轮换令牌钥匙（代号要稳定）——在第三方事项上验，不影响本用例的成员
  const fpBefore = sA.keyFingerprint(mid1);
  const { matter: m3 } = await fA.inv("matters.create", { title: "移出不换钥匙", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS });
  await fA.inv("matters.members.add", { matter_id: m3.matter_id, user_id: `usr_${FF}_bob` });
  const fp3 = sA.keyFingerprint(m3.matter_id);
  const rm = await fA.inv("matters.members.remove", { matter_id: m3.matter_id, user_id: `usr_${FF}_bob` });
  assert.ok(rm.new_epoch >= 2, "事项密钥照常轮换");
  assert.equal(sA.keyFingerprint(m3.matter_id), fp3, "令牌钥匙不换");
  assert.equal(sA.keyFingerprint(mid1), fpBefore);
});

test("共享文件夹：乙停用的别名只在乙电脑生效；乙补的别名并入甲；乙写的新代号回到甲、甲还原乙的成果；经同步收下的不回传", { timeout: 300_000 }, async () => {
  await folderPair();
  const sA = new MatterTokenStore(fA.kernel.db);
  const sB = new MatterTokenStore(fB.kernel.db);
  await fB.inv("matters.parties.upsert", { matter_id: mid1, name: "陈晓燕", kind: "person", aliases: ["陈会计", "小陈"], role: "证人" });
  await fB.inv("matters.parties.alias", { matter_id: mid1, name: "陈晓燕", alias: "陈会计", action: "reject" });
  // 乙的任务里出现了新人物（规则识别出的自然人）
  const tokB = sB.tokenizeAll(mid1, ["买受人李明辉的担保人赵六已签字确认，小陈到场。"])[0]!.text;
  assert.ok(!/赵六|李明辉|小陈/.test(tokB), tokB);
  const artB = putArtifact(fB, mid1, "b1", `# 乙的补充\n\n${tokB}\n`);
  const zhao = codeOf(sB, mid1, "赵六");
  assert.ok(zhao);
  const im = await xB();
  assert.ok(im.segmentsApplied >= 1, JSON.stringify(im).slice(0, 400));
  // 甲：别名并集（含乙补的“小陈”），乙停用的“陈会计”在甲仍在用
  const pa = (await fA.inv("matters.parties.list", { matter_id: mid1 })).parties.find((p: any) => p.name === "陈晓燕");
  assert.deepEqual([...pa.aliases].sort(), ["小陈", "陈会计"].sort(), JSON.stringify(pa));
  assert.deepEqual(pa.excluded, [], "乙停用的写法不随同步");
  assert.ok(!sA.preview(mid1, ["陈会计到场"])[0]!.text.includes("陈会计"), "甲仍替换“陈会计”");
  // 乙：自己停用的照旧不替换（只在本人电脑生效）
  const pb = (await fB.inv("matters.parties.list", { matter_id: mid1 })).parties.find((p: any) => p.name === "陈晓燕");
  assert.deepEqual(pb.excluded, ["陈会计"]);
  // 甲收到乙的新代号，还原乙的成果
  assert.equal(codeOf(sA, mid1, "赵六"), zhao);
  const d = await download(fA, artB);
  assert.equal(d.unresolved, 0, d.text);
  assert.ok(d.text.includes("赵六") && d.text.includes("李明辉") && d.text.includes("小陈"), d.text);
  // 再往返一次：甲不把从乙收下的代号行发回，乙不把甲的发回（经同步收下的行不回传）
  await xA();
  const back = fB.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM relay_imported WHERE t = 'matter_tokens' AND matter_id = ? AND pk = ?`, [mid1, `${mid1}|${zhao}`])!.n;
  assert.equal(back, 0, "乙自己的代号行不被当作收下的");
  // 甲的词典行（含“陈会计”）再并回乙：乙本机的停用记录不被并集冲掉
  const pb2 = (await fB.inv("matters.parties.list", { matter_id: mid1 })).parties.find((p: any) => p.name === "陈晓燕");
  assert.deepEqual(pb2.excluded, ["陈会计"], "乙的停用只在乙电脑、不被同步改回");
  // 注：令牌表里已有的“陈会计”代号行仍会替换（与单机上停用之前已令牌化过的写法同一口径：宁可多令牌化）
  assert.ok(!sB.preview(mid1, ["陈会计到场"])[0]!.text.includes("陈会计"));
});

test("共享文件夹：篡改的代号行拒收并告警（不还原成另一个名字）；同一代号另有所指登记冲突、两边都不还原", { timeout: 300_000 }, async () => {
  await folderPair();
  const sA = new MatterTokenStore(fA.kernel.db);
  const sB = new MatterTokenStore(fB.kernel.db);
  // 甲电脑上被写坏（或被恶意改写）的一条：代号与原文对不上事项钥匙
  fA.kernel.db.run(`INSERT INTO matter_tokens (matter_id, token, category, value, normalized, source) VALUES (?,?,?,?,?,?)`, [mid1, "〔自然人·ABCDEF〕", "person", "孙七", "孙七", "pattern"]);
  // 合法代号，但乙本机这个代号已指向另一个原文
  const key = Buffer.from(keyOf(fA, mid1)!.key_b64, "base64");
  const zhou = new MatterTokenizer({ matterKey: key }).tokenFor("person", "周九");
  assert.equal(sA.persist(mid1, [zhou]), 1);
  fB.kernel.db.run(`INSERT INTO matter_tokens (matter_id, token, category, value, normalized, source) VALUES (?,?,?,?,?,?)`, [mid1, zhou.token, "person", "吴十", "吴十", "pattern"]);
  const im = await xA();
  assert.ok(im.originConflicts.some((w: string) => w.startsWith("token_row_rejected:") && w.includes("〔自然人·ABCDEF〕")), JSON.stringify(im.originConflicts));
  assert.ok(im.originConflicts.some((w: string) => w.startsWith("token_conflict:")), JSON.stringify(im.originConflicts));
  // 拒收：乙没有这一行，告警表与签名审计都有
  assert.equal(fB.kernel.db.get(`SELECT 1 AS x FROM matter_tokens WHERE matter_id = ? AND token = ?`, [mid1, "〔自然人·ABCDEF〕"]), undefined);
  assert.equal(fB.kernel.db.get<any>(`SELECT reason FROM matter_token_rejects WHERE matter_id = ? AND token = ?`, [mid1, "〔自然人·ABCDEF〕"])?.reason, "hmac_mismatch");
  assert.ok(fB.kernel.db.get(`SELECT 1 AS x FROM audit_events WHERE action = 'matter_tokens.rejected' AND object_id = ?`, [mid1]), "签名审计");
  assert.deepEqual(sB.restore(mid1, "〔自然人·ABCDEF〕").unknown, ["〔自然人·ABCDEF〕"], "不还原");
  // 冲突：乙登记冲突代号，既不还原成“吴十”也不还原成“周九”
  assert.ok(fB.kernel.db.get(`SELECT 1 AS x FROM matter_token_conflicts WHERE matter_id = ? AND token = ?`, [mid1, zhou.token]));
  const r = sB.restore(mid1, `证人${zhou.token}`);
  assert.equal(r.restored, 0);
  assert.ok(!r.text.includes("吴十") && !r.text.includes("周九"));
  // 甲那边照常（甲本机的映射是对的）
  assert.equal(sA.restore(mid1, zhou.token).text, "周九");
  fA.kernel.db.run(`DELETE FROM matter_tokens WHERE matter_id = ? AND token = ?`, [mid1, "〔自然人·ABCDEF〕"]);
});

test("共享文件夹：乙拿到团队钥匙之前自己生成的钥匙降为本机历史钥匙——旧代号照常还原、不外发；此后令牌化用团队那一把；闸门出的旧钥匙代号进历史表", { timeout: 300_000 }, async () => {
  await folderPair();
  const sA = new MatterTokenStore(fA.kernel.db);
  const sB = new MatterTokenStore(fB.kernel.db);
  const { matter } = await fA.inv("matters.create", { title: "升级前已有的团队事项", client_name: "钱多多", counterparty: "孙少少", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS });
  const mid = matter.matter_id as string;
  await fA.inv("matters.members.add", { matter_id: mid, user_id: `usr_${FF}_bob`, matter_role: "editor" });
  await xA();
  const teamFp = sA.keyFingerprint(mid);
  assert.equal(sB.keyFingerprint(mid), teamFp);
  // 模拟升级前：乙电脑上这件事项还没有团队钥匙，乙自己生成了一把、跑过任务（旧代号写进了乙的成果）
  fB.kernel.db.run(`DELETE FROM matter_token_keys WHERE matter_id = ?`, [mid]);
  fB.kernel.db.run(`DELETE FROM matter_tokens WHERE matter_id = ?`, [mid]);
  const text = "原告钱多多与被告孙少少于 2025 年签订借款合同，证人马小跳在场。";
  const oldTok = sB.tokenizeAll(mid, [text])[0]!.text;
  const ownFp = sB.keyFingerprint(mid);
  assert.notEqual(ownFp, teamFp);
  const oldCode = codeOf(sB, mid, "钱多多")!;
  assert.notEqual(oldCode, codeOf(sA, mid, "钱多多") ?? sA.preview(mid, ["钱多多"])[0]!.text);
  // 乙这时导出：本机钥匙不是团队那一把——钥匙与代号行都不发
  await fB.inv("sync.export", { share_dir: share });
  await fA.inv("sync.import", { share_dir: share });
  assert.equal(fA.kernel.db.get(`SELECT 1 AS x FROM matter_tokens WHERE matter_id = ? AND token = ?`, [mid, oldCode]), undefined, "乙的旧代号不外发");
  assert.equal(sA.keyFingerprint(mid), teamFp, "甲的钥匙不被乙的覆盖");
  // 甲再出一段（钥匙总是附带）→ 乙把自己的那把降为历史钥匙
  const im = await xA();
  assert.ok(im.segmentsApplied >= 1);
  assert.equal(sB.keyFingerprint(mid), teamFp, "乙改用团队那一把");
  assert.ok(fB.kernel.db.get(`SELECT 1 AS x FROM matter_token_history_keys WHERE matter_id = ? AND key_fp = ?`, [mid, ownFp]), "乙原来的钥匙成了历史钥匙");
  assert.equal(fB.kernel.db.get(`SELECT 1 AS x FROM matter_tokens WHERE matter_id = ? AND token = ?`, [mid, oldCode]), undefined, "旧代号不再用于令牌化");
  // 旧代号照常还原（乙以前的成果）；新令牌化与甲一致
  assert.equal(sB.restore(mid, oldTok).text, text);
  assert.equal(sB.preview(mid, [text])[0]!.text, sA.preview(mid, [text])[0]!.text);
  // 换钥匙之前已在跑的闸门令牌化器按旧钥匙报上来的新代号：按历史钥匙核过的进历史表（不登记冲突，本机照常还原）
  const histKey = Buffer.from(fB.kernel.db.get<{ key_b64: string }>(`SELECT key_b64 FROM matter_token_history_keys WHERE matter_id = ?`, [mid])!.key_b64, "base64");
  const late = new MatterTokenizer({ matterKey: histKey }).tokenFor("person", "郑十一");
  assert.equal(sB.persist(mid, [late]), 0);
  assert.ok(!sB.conflicts(mid).has(late.token), "不登记冲突");
  assert.equal(sB.restore(mid, late.token).text, "郑十一");
  // 历史钥匙与历史代号不外发
  await fB.inv("sync.export", { share_dir: share });
  await fA.inv("sync.import", { share_dir: share });
  assert.equal(new MatterTokenStore(fA.kernel.db).restore(mid, late.token).restored, 0, "甲收不到乙的历史代号");
  assert.equal(fA.kernel.db.get(`SELECT COUNT(*) AS n FROM matter_token_history_keys WHERE matter_id = ?`, [mid])!.n as unknown, 0);
  assert.equal(tokenKeyFp(Buffer.from(keyOf(fA, mid)!.key_b64, "base64")), teamFp);
});

test("共享文件夹：个人事项的令牌钥匙、代号行与词典零字节出本机（段里没有、共享目录里找不到）", { timeout: 300_000 }, async () => {
  await folderPair();
  const sA = new MatterTokenStore(fA.kernel.db);
  const { matter } = await fA.inv("matters.create", { title: "只有我的事项", client_name: "欧阳不同步", counterparty: "上官不出门", stance: "原告", consent_status: "not_required" });
  const mid = matter.matter_id as string;
  await fA.inv("matters.parties.upsert", { matter_id: mid, name: "司马证人", kind: "person", aliases: ["司马会计"], role: "证人" });
  const tok = sA.tokenizeAll(mid, ["原告欧阳不同步、被告上官不出门，证人司马证人（司马会计）。"])[0]!.text;
  const code = codeOf(sA, mid, "欧阳不同步")!;
  assert.ok(code && tok.includes(code));
  const key = keyOf(fA, mid)!.key_b64;
  const ex = await fA.inv("sync.export", { share_dir: share });
  assert.ok(ex.skippedPersonal.includes(mid));
  for (const needle of [mid, key, code, "欧阳不同步", "司马会计"]) assert.deepEqual(anyFileContains(share, needle), [], `共享目录里不应有：${needle.slice(0, 16)}`);
  await fB.inv("sync.import", { share_dir: share });
  for (const t of ["matter_token_keys", "matter_tokens", "matter_parties", "matters"]) {
    assert.equal(fB.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t} WHERE matter_id = ?`, [mid])!.n, 0, t);
  }
  // 团队事项的段里也没有明文名字与令牌钥匙（按事项密钥加密）
  for (const needle of ["王建国", "陈会计", keyOf(fA, mid1)!.key_b64]) assert.deepEqual(anyFileContains(share, needle), [], `段里不应有明文：${needle.slice(0, 8)}`);
});

// ───────────────────────── 三、真实中继 ─────────────────────────

test("真实中继（控制面 + 中继服务）：同事电脑还原甲的成果、同一人同一代号、证人别名到乙；乙的新代号回到甲；中继上只有密文、没有个人事项", { timeout: 300_000 }, async () => {
  const F = "b74r-firm";
  const cloud = await startCloudCp({ tenant: `ten_${F}` });
  clouds.push(cloud);
  const rA = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream" }, F);
  kernels.push(rA.kernel);
  const rB = await second(rA, F, "bob", { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_PROBE_MS: "0" });
  for (const k of [rA, rB, rA, rB]) assert.equal((await k.inv("control_plane.sync")).report.ok, true);
  await exportRootBackup(rA);
  assert.equal((await rA.inv("firm_policy.share_relay_enable")).published, true);
  await cloud.feed.refresh();
  for (const k of [rA, rB]) assert.equal((await k.inv("control_plane.sync")).report.ok, true);
  const made = await rA.inv("matters.create", {
    title: "王建国诉李明辉买卖合同货款纠纷",
    client_name: "王建国",
    counterparty: "李明辉",
    stance: "债权人",
    consent_status: "not_required",
    collab_scope: "team",
    share_basis: TEAM_BASIS,
    members: [{ user_id: `usr_${F}_bob`, matter_role: "editor" }],
  });
  const mid = made.matter.matter_id as string;
  await rA.inv("matters.parties.upsert", { matter_id: mid, name: "陈晓燕", kind: "person", aliases: ["陈会计"], role: "证人" });
  const sA = new MatterTokenStore(rA.kernel.db);
  const sB = new MatterTokenStore(rB.kernel.db);
  const tokText = sA.tokenizeAll(mid, [MATERIAL])[0]!.text;
  const art = putArtifact(rA, mid, "r1", `# 律师函草稿\n\n${tokText}\n`);
  // 个人事项（同一台电脑上）：不上中继
  const pers = (await rA.inv("matters.create", { title: "个人事项", client_name: "欧阳不同步", counterparty: "上官不出门", stance: "原告", consent_status: "not_required" })).matter.matter_id as string;
  sA.tokenizeAll(pers, ["欧阳不同步与上官不出门"]);
  const a1 = await rA.inv("relay.sync");
  assert.deepEqual(a1.push.errors, [], JSON.stringify(a1.push));
  const b1 = await rB.inv("relay.sync");
  assert.ok(b1.pull.applied >= 1, JSON.stringify(b1.pull));
  assert.equal(sB.keyFingerprint(mid), sA.keyFingerprint(mid), "同一把令牌钥匙");
  const d = await download(rB, art);
  assert.equal(d.unresolved, 0, d.text);
  for (const n of ["王建国", "李明辉", "陈晓燕", "陈会计"]) assert.ok(d.text.includes(n), n);
  assert.equal(sB.preview(mid, [MATERIAL])[0]!.text, sA.preview(mid, [MATERIAL])[0]!.text, "乙出站的样子与甲一致");
  // 乙的新代号经中继回到甲
  const tokB = sB.tokenizeAll(mid, ["担保人赵六到场。"])[0]!.text;
  const artB = putArtifact(rB, mid, "r2", `# 乙的补充\n\n${tokB}\n`);
  assert.deepEqual((await rB.inv("relay.sync")).push.errors, []);
  await rA.inv("relay.sync");
  const dA = await download(rA, artB);
  assert.equal(dA.unresolved, 0, dA.text);
  assert.ok(dA.text.includes("赵六"));
  // 中继上：只有密文（找不到名字、令牌钥匙）；个人事项连编号都没有
  const key = keyOf(rA, mid)!.key_b64;
  for (const needle of ["王建国", "陈会计", "赵六", key, pers]) assert.deepEqual(anyFileContains(cloud.relay.dir, needle), [], `中继上不应有：${needle.slice(0, 12)}`);
  assert.equal(rA.kernel.db.get(`SELECT 1 AS x FROM relay_matters WHERE matter_id = ?`, [pers]), undefined, "个人事项从没登记到中继");
});
