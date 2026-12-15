/**
 * 第 74 批（V48，D9；A8 缺口矩阵 #11）：团队共享事项里 AI 提取的事实与“未确认”标记随事项段同步给同事；
 * 同事电脑上客户授权、签发等记录人按同事名单取姓名。
 *
 * 四台律所根电脑 + 真实控制面与共享中继（HTTP 服务），全程经内核方法（事实提交走助手工具同一函数）：
 *   乙 负责人（建事项、记录客户授权）、甲 一起办（出稿、提交事实）、丙 一起办 · 可签发、丁 只看。
 *   甲的任务提交 3 条事实、自己确认 1 条 → 一个周期后丙的事实页有同样 3 条（同一序号）、成果预览与甲电脑一致的“未确认”角标；
 *   丙确认一处 → 甲、乙电脑显示已确认（确认人丙）；丙撤销确认不同步（只增）；乙较新的驳回压过丙的确认；
 *   助手在任务里更正事实 → 随任务的更新到同事电脑（只认任务所在的电脑，已确认的不被改回）；
 *   负向：冒名确认（确认人不是发出者）、只看成员的确认、将来时刻的确认、别人改的事实内容、非成员发来的事实与确认都不收、记同步告警；
 *   升级前写下的事实行（早于导出水位）第一次导出时补发；个人事项的事实零字节出本机；
 *   同事电脑上客户授权的记录人：没有名单时退回本机已知名字（编号片段），有同事名单后显示姓名。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-fact-sync-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { TEAM_BASIS, DEMO_CONTRACT, importText, makeKernel, runScenario, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { createKernel } from "../src/index.ts";
import { submitFacts } from "../src/services/review-cards.ts";
import { importFactRows } from "../src/services/fact-sync.ts";
import { writeRosterCache } from "../src/services/team-roster.ts";

const FIRM = "b74f-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let yi: TestKernel;
let jia: K;
let bing: K;
let ding: K;
const YI = usr("test-lawyer");
const JIA = usr("jia");
const BING = usr("bing");
const DING = usr("ding");
let M = "";
let RUN = "";
let DOC = "";
let ART = "";
const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };

/** 材料原文（事实引文从这里逐字摘）。 */
const MATERIAL = [
  "货款对账确认书",
  "买方于 2026 年 3 月 1 日签收全部货物。",
  "卖方于 2026 年 4 月 2 日发出催款函，要求十日内支付货款。",
  "双方于 2026 年 5 月 10 日对账确认欠款 12 万元。",
].join("\n");
/** 成果正文：三个日期各出现一次，“2026 年 3 月 1 日”出现两次。 */
const LETTER = [
  "律师函（内部稿）",
  "贵司于 2026 年 3 月 1 日签收全部货物，我方于 2026年4月2日发函催款。",
  "2026-05-10 双方对账确认欠款 12 万元；自 2026 年 3 月 1 日起至今仍未付清。",
].join("\n");

before(async () => {
  cloud = await startCloudCp({ tenant: TID, relayChain: false });
  const env = { ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off", ZR_RELAY_PROBE_MS: "0" };
  yi = await makeKernel(env, FIRM);
  await yi.inv("control_plane.sync");
  const second = async (slug: string): Promise<K> => {
    const ws = mkdtempSync(join(tmpdir(), `kwl-b74f-${slug}-`));
    mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
    copyFileSync(join(yi.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
    const { LAWDB_FIXTURE } = await import("./helpers.ts");
    const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env } });
    return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) as Promise<any> };
  };
  jia = await second("jia");
  bing = await second("bing");
  ding = await second("ding");
  for (const k of [jia, bing, ding, yi, jia, bing, ding]) await k.inv("control_plane.sync");
  const body = { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" };
  const { draft } = await yi.inv("firm_policy.create_draft", { kind: "policy", body });
  await yi.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await yi.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [yi, jia, bing, ding]) await k.inv("control_plane.sync");
  // 乙建团队共享事项并记录客户授权；甲一起办、丙一起办 · 可签发、丁只看
  M = (
    await yi.inv("matters.create", { title: "事实同步的买卖合同纠纷", stance: "原告", collab_scope: "team", share_basis: TEAM_BASIS, basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条" })
  ).matter.matter_id;
  await yi.inv("matters.members.add", { matter_id: M, user_id: JIA, matter_role: "editor" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: BING, matter_role: "issuer" });
  await yi.inv("matters.members.add", { matter_id: M, user_id: DING, matter_role: "viewer" });
  await syncAll();
});
after(async () => {
  for (const k of [jia, bing, ding]) await k?.kernel.close().catch(() => {});
  await yi?.kernel.close();
  await cloud?.close();
});

const ALL = () => [yi, jia, bing, ding] as const;
async function cycle(order: readonly (K | TestKernel)[] = ALL()): Promise<void> {
  for (const k of order) await k.inv("relay.sync");
}
async function syncAll(): Promise<void> {
  for (let i = 0; i < 2; i++) await cycle();
}
type FactRow = { fact_id: string; no: number; statement: string; status: string; decided_by: string | null; occurred_on: string | null; anchor_status: string };
const factsOf = async (k: K | TestKernel): Promise<FactRow[]> => (await k.inv("facts.list", { matter_id: M })).facts;
const marksOf = async (k: K | TestKernel) => (await k.inv("artifacts.citations", { artifact_version_id: ART })).facts as { raw: string; nth: number; status: string; unmatched?: string[]; facts: { fact_id: string; status: string; decided_by_name: string | null; decided_by_me: boolean }[] }[];
const view = (ms: Awaited<ReturnType<typeof marksOf>>) => ms.map((m) => [m.raw, m.nth, m.status]);
const factRow = (k: K | TestKernel, id: string) => k.kernel.db.get<{ status: string; kind: string; statement: string; decided_by: string | null; decided_at: string | null }>(`SELECT status, kind, statement, decided_by, decided_at FROM matter_facts WHERE fact_id = ?`, [id]);
/** 同步告警（核对不通过的事实与确认）。 */
const invalidOf = (k: K | TestKernel) => k.kernel.db.all<{ detail: string }>(`SELECT detail FROM sync_conflicts WHERE matter_id = ? AND kind = 'fact_invalid'`, [M]).map((r) => JSON.parse(r.detail) as { fact_id: string; why: string; by: string | null });
/** 甲的任务里提交事实（助手工具 facts.submit 同一函数）。 */
const submit = (facts: unknown[]) => submitFacts({ db: jia.kernel.db, blobs: jia.kernel.blobs }, { tenantId: TID, matterId: M, runId: RUN }, { facts });
/** 本机直接改了一行（模拟改过的客户端）后让它照常发出：去掉“经同步收下”的标记。 */
const resend = (k: K | TestKernel, id: string) => k.kernel.db.run(`DELETE FROM relay_imported WHERE t = 'matter_facts' AND pk = ?`, [id]);

let F1 = "";
let F2 = "";
let F3 = "";

test("甲的任务提交事实、自己确认一条 → 丙电脑的事实页有同样的事实（同一序号）、成果预览与甲电脑一致的“未确认”角标", { timeout: 300_000 }, async () => {
  DOC = (await importText(jia.inv, M, "货款对账确认书.txt", MATERIAL)).document_version_id;
  const d = await runScenario(jia.inv, M, "s1.contract_review", { document_version_ids: [DOC] }, 180_000);
  RUN = d.run.run_id;
  const r = submit([
    { statement: "买方签收全部货物", kind: "claimed", occurred_on: "2026-03-01", document_version_id: DOC, quote: "买方于 2026 年 3 月 1 日签收全部货物。" },
    { statement: "卖方发出催款函", kind: "claimed", occurred_on: "2026-04-02", document_version_id: DOC, quote: "卖方于 2026 年 4 月 2 日发出催款函，要求十日内支付货款。" },
    { statement: "双方对账确认欠款 12 万元", kind: "claimed", occurred_on: "2026-05-10", amount_yuan: 120000, document_version_id: DOC, quote: "双方于 2026 年 5 月 10 日对账确认欠款 12 万元。" },
  ]);
  assert.equal(r.submitted, 3, JSON.stringify(r));
  [F1, F2, F3] = r.facts.map((f: any) => f.fact_id);
  // 甲自己确认第 3 条（他电脑上的确认随同步过去）
  await jia.inv("facts.decide", { matter_id: M, fact_id: F3, decision: "confirm" });
  // 甲出一份内部稿（文中三个日期）
  const put = jia.kernel.blobs.put(Buffer.from(LETTER, "utf8"), M);
  ART = `av_${randomUUID()}`;
  jia.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,?,'lawyer_letter',1,'internal','draft','律师函.md',?,?,'[]','{}',?,?)`,
    [ART, TID, M, RUN, put.sha256, put.storage_uri, JIA, `doc:letter-${randomUUID().slice(0, 8)}`],
  );
  const mine = await marksOf(jia);
  // 第 75 批（D-332）关联收紧：第二处“自 2026 年 3 月 1 日起至今仍未付清”所在句写的不是“买方签收全部货物”，不再挂这条事实、不出角标；
  // 复评 P0：角标按段——那一句的日期不在任何已确认事实里（unmatched），对账一段整段“未确认”，不再因为对账已确认就显示“已确认事实”
  assert.deepEqual(view(mine), [["2026 年 3 月 1 日", 1, "proposed"], ["2026年4月2日", 1, "proposed"], ["2026-05-10", 1, "proposed"]], "甲电脑上的角标");
  assert.deepEqual(mine.find((m) => m.raw === "2026-05-10")!.unmatched, ["2026 年 3 月 1 日"]);

  await cycle([jia, yi, bing, ding]);
  // 丙电脑：同样的事实、同一序号与状态
  const fj = await factsOf(jia);
  const fb = await factsOf(bing);
  assert.deepEqual(
    fb.map((f) => [f.fact_id, f.no, f.statement, f.status, f.decided_by, f.anchor_status]),
    fj.map((f) => [f.fact_id, f.no, f.statement, f.status, f.decided_by, f.anchor_status]),
    "丙的事实页与甲一致（序号、陈述、状态、确认人、引文定位）",
  );
  assert.equal(fb.find((f) => f.fact_id === F3)?.decided_by, JIA, "甲的确认随同步过来");
  // 丙电脑的预览：与甲电脑一致的“未确认”角标（D6 实测：负责人 6 处、签发人 0 处）
  const theirs = await marksOf(bing);
  assert.deepEqual(view(theirs), view(mine), "签发人电脑上的角标与作者电脑一致");
  assert.equal(theirs.filter((m) => m.status === "proposed").length, 3);
  const f3 = theirs.find((m) => m.raw === "2026-05-10")!.facts[0]!;
  // 确认人是甲、不是“我”（姓名在有同事名单后才有——见最后一个用例；用例里的用户行没有姓名）
  assert.deepEqual([f3.status, f3.decided_by_me], ["confirmed", false], "确认人是甲（不是“我”）");
  assert.equal((await marksOf(jia)).find((m) => m.raw === "2026-05-10")!.facts[0]!.decided_by_me, true, "甲电脑上是本人确认");
  // 只看成员也看得到（只读）；乙同样
  assert.deepEqual(view(await marksOf(ding)), view(mine));
  assert.deepEqual(view(await marksOf(yi)), view(mine));
});

test("丙确认一处 → 甲、乙电脑显示已确认（确认人丙）；丙撤销确认不同步（只增）；乙较新的驳回压过丙的确认", { timeout: 300_000 }, async () => {
  await bing.inv("facts.decide", { matter_id: M, fact_id: F1, decision: "confirm" });
  await cycle([bing, jia, yi]);
  for (const k of [jia, yi]) {
    const f = factRow(k, F1)!;
    assert.deepEqual([f.status, f.kind, f.decided_by], ["confirmed", "confirmed", BING], "丙的确认到了");
  }
  const mj = await marksOf(jia);
  // 复评 P0：签收所在段还写了未确认的催款，段落角标仍“未确认”；签收这条事实本身显示已确认（确认人丙）
  assert.deepEqual(view(mj).filter((m) => m[0] === "2026 年 3 月 1 日").map((m) => m[2]), ["proposed"], "甲的预览：签收一段还有未确认的催款（第二处不挂这条事实，见上）");
  const n = mj.find((m) => m.raw === "2026 年 3 月 1 日")!.facts.find((f) => f.fact_id === F1)!;
  assert.equal(n.status, "confirmed", "签收这条事实已确认");
  assert.equal(n.decided_by_me, false, "甲电脑上是同事确认的");
  // 撤销确认：只在丙本机，不同步
  await bing.inv("facts.decide", { matter_id: M, fact_id: F1, decision: "reset" });
  await cycle([bing, jia, yi]);
  assert.equal(factRow(jia, F1)!.status, "confirmed", "撤销确认不同步");
  assert.equal(factRow(bing, F1)!.status, "proposed");
  // 乙较新的驳回：三台都按较新的
  await bing.inv("facts.decide", { matter_id: M, fact_id: F2, decision: "confirm" });
  await cycle([bing, yi, jia]);
  await new Promise((r) => setTimeout(r, 5));
  await yi.inv("facts.decide", { matter_id: M, fact_id: F2, decision: "reject" });
  await cycle([yi, jia, bing]);
  for (const k of [yi, jia, bing]) assert.deepEqual([factRow(k, F2)!.status, factRow(k, F2)!.decided_by], ["rejected", YI], "较新的驳回为准");
});

test("助手在任务里更正事实 → 随任务的更新到同事电脑；只认任务所在的电脑；已确认的不被改回", { timeout: 300_000 }, async () => {
  const r = submit([{ statement: "卖方于催款函中要求十日内付款", kind: "claimed", occurred_on: "2026-04-02", document_version_id: DOC, quote: "要求十日内支付货款" }]);
  const F4 = r.facts[0]!.fact_id as string;
  await cycle([jia, yi, bing]);
  assert.equal(factRow(bing, F4)!.statement, "卖方于催款函中要求十日内付款");
  // 更正（助手带 fact_id 重交）不改任何时间戳；任务随后有更新（任务进度或结束）——按任务的更新时刻再带一次
  const fix = submit([{ fact_id: F4, statement: "卖方在催款函中要求十日内支付货款", kind: "claimed", occurred_on: "2026-04-02", document_version_id: DOC, quote: "要求十日内支付货款" }]);
  assert.equal(fix.corrected?.length, 1, JSON.stringify(fix));
  jia.kernel.db.run(`UPDATE runs SET updated_at = ? WHERE run_id = ?`, [new Date().toISOString(), RUN]);
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) assert.equal(factRow(k, F4)!.statement, "卖方在催款函中要求十日内支付货款", "更正到了同事电脑");
  // 丙改了甲任务里的事实内容（改过的客户端）→ 甲、乙不收
  bing.kernel.db.run(`UPDATE matter_facts SET statement = '被改过的陈述' WHERE fact_id = ?`, [F4]);
  bing.kernel.db.run(`UPDATE runs SET updated_at = ? WHERE run_id = ?`, [new Date().toISOString(), RUN]);
  resend(bing, F4);
  await cycle([bing, yi, jia]);
  for (const k of [yi, jia]) assert.equal(factRow(k, F4)!.statement, "卖方在催款函中要求十日内支付货款", "只认任务所在的电脑");
  // 已确认的不被改回：乙先确认 F4，甲电脑上的旧内容再发一次也不覆盖
  await yi.inv("facts.decide", { matter_id: M, fact_id: F4, decision: "confirm", statement: "卖方在催款函中要求十日内付清货款（乙核过）" });
  await cycle([yi, jia, bing]);
  assert.equal(factRow(jia, F4)!.statement, "卖方在催款函中要求十日内付清货款（乙核过）", "确认时改过的陈述随确认走");
  assert.equal(factRow(bing, F4)!.status, "confirmed");
});

test("负向：冒名确认、只看成员的确认、将来时刻的确认、非成员发来的事实与确认都不收", { timeout: 300_000 }, async () => {
  const r = submit([
    { statement: "货物数量 200 件", kind: "claimed", occurred_on: "2026-03-02", document_version_id: DOC, quote: "签收全部货物" },
    { statement: "货物单价 600 元", kind: "claimed", occurred_on: "2026-03-03", document_version_id: DOC, quote: "签收全部货物" },
    { statement: "付款期限十日", kind: "claimed", occurred_on: "2026-03-04", document_version_id: DOC, quote: "要求十日内支付货款" },
  ]);
  const [G1, G2, G3] = r.facts.map((f: any) => f.fact_id as string) as [string, string, string];
  await cycle([jia, yi, bing, ding]);
  const now = new Date().toISOString();
  // ① 冒名：丙的电脑写“甲确认”
  bing.kernel.db.run(`UPDATE matter_facts SET status = 'confirmed', kind = 'confirmed', decided_by = ?, decided_at = ? WHERE fact_id = ?`, [JIA, now, G1]);
  resend(bing, G1);
  // ② 只看成员丁的确认（界面与内核方法都不让，改过的客户端直接写库）
  await assert.rejects(ding.inv("facts.decide", { matter_id: M, fact_id: G2, decision: "confirm" }), (e: any) => e.code === "forbidden");
  ding.kernel.db.run(`UPDATE matter_facts SET status = 'confirmed', kind = 'confirmed', decided_by = ?, decided_at = ? WHERE fact_id = ?`, [DING, now, G2]);
  resend(ding, G2);
  // ③ 将来时刻：丙的确认写成一小时之后（好一直压过别人）
  bing.kernel.db.run(`UPDATE matter_facts SET status = 'confirmed', kind = 'confirmed', decided_by = ?, decided_at = ? WHERE fact_id = ?`, [BING, new Date(Date.now() + 3600_000).toISOString(), G3]);
  resend(bing, G3);
  await cycle([bing, ding, yi, jia]);
  for (const id of [G1, G2, G3]) assert.deepEqual([factRow(yi, id)!.status, factRow(yi, id)!.decided_by], ["proposed", null], `乙电脑不收 ${id}`);
  for (const id of [G1, G2, G3]) assert.equal(factRow(jia, id)!.status, "proposed", "甲电脑同样不收");
  const inv = invalidOf(yi);
  assert.deepEqual(
    [G1, G2, G3].map((id) => inv.find((x) => x.fact_id === id)?.why),
    ["确认只收确认人自己电脑发出的", "确认人不是本事项能写的成员", "确认时刻晚于本机时钟 5 分钟以上"],
    "记同步告警（同一条只记一次）",
  );
  await cycle([bing, yi]);
  assert.equal(invalidOf(yi).length, inv.length, "同一条不重复记");
  // ④ 非成员：段签发成员不在本事项（直接按摄取规则核）——新的事实行与确认都不收
  const warnings: string[] = [];
  const base = yi.kernel.db.get<Record<string, unknown>>(`SELECT * FROM matter_facts WHERE fact_id = ?`, [G1])!;
  const forgedNew = { ...base, fact_id: `fact_${randomUUID()}`, statement: "非成员塞进来的事实" };
  const forgedDecision = { ...base, status: "confirmed", kind: "confirmed", decided_by: usr("wu"), decided_at: now };
  const deps = { db: yi.kernel.db, keyctx: { device: { deviceId: "dev_self" } } as any, tenantId: TID };
  const got = yi.kernel.db.tx(() =>
    importFactRows(
      deps,
      M,
      [
        { t: "matter_facts", pk: String(forgedNew.fact_id), src_device: "dev_wu", src_lamport: 1, row: forgedNew },
        { t: "matter_facts", pk: G1, src_device: "dev_wu", src_lamport: 1, row: forgedDecision },
      ],
      { segDevice: "dev_wu", segMember: usr("wu"), warnings },
    ),
  );
  assert.deepEqual(got, []);
  assert.equal(yi.kernel.db.get(`SELECT 1 AS x FROM matter_facts WHERE fact_id = ?`, [forgedNew.fact_id]), undefined, "非成员的事实不落库");
  assert.equal(factRow(yi, G1)!.status, "proposed", "非成员的确认不收");
  assert.ok(warnings.some((w) => /不是本事项能写的成员/.test(w)) && warnings.some((w) => /确认人不是本事项能写的成员/.test(w)), warnings.join("\n"));
  // 别的事项的事实行塞进本段：不收
  const w2: string[] = [];
  importFactRows(deps, M, [{ t: "matter_facts", pk: "fact_other", src_device: "dev_wu", src_lamport: 1, row: { ...base, fact_id: "fact_other", matter_id: "mat_other" } }], { segDevice: "dev_wu", segMember: JIA, warnings: w2 });
  assert.match(w2.join(), /不属于本段事项/);
});

test("升级前写下的事实行（早于导出水位）第一次导出时补发；个人事项的事实零字节出本机", { timeout: 300_000 }, async () => {
  // 模拟升级前：甲电脑上一条早就写下、从没发出过的事实（时间早于导出水位），补发记录清空
  const old = submit([{ statement: "合同约定交货地点为买方仓库", kind: "claimed", occurred_on: "2026-02-20", document_version_id: DOC, quote: "签收全部货物" }]).facts[0]!.fact_id as string;
  jia.kernel.db.run(`UPDATE matter_facts SET created_at = '2026-01-01T00:00:00.000Z' WHERE fact_id = ?`, [old]);
  jia.kernel.db.run(`UPDATE runs SET updated_at = '2026-01-01T00:00:00.000Z' WHERE run_id = ?`, [RUN]);
  // 补发前：按水位发不出去
  jia.kernel.db.run(`INSERT OR IGNORE INTO fact_sync_state (matter_id, medium, backfilled_at) VALUES (?, 'relay', ?)`, [M, new Date().toISOString()]);
  await cycle([jia, yi]);
  assert.equal(factRow(yi, old), undefined, "早于水位的事实按水位发不出去（升级前的状态）");
  jia.kernel.db.run(`DELETE FROM fact_sync_state WHERE matter_id = ?`, [M]);
  await cycle([jia, yi, bing]);
  assert.equal(factRow(yi, old)?.status, "proposed", "第一次导出时补发");
  assert.equal(factRow(bing, old)?.status, "proposed");
  assert.ok(jia.kernel.db.get(`SELECT 1 AS x FROM fact_sync_state WHERE matter_id = ? AND medium = 'relay'`, [M]), "补发过记下");
  // 序号仍一致
  assert.deepEqual((await factsOf(bing)).map((f) => [f.fact_id, f.no]), (await factsOf(jia)).map((f) => [f.fact_id, f.no]));

  // 个人事项：事实不出本机
  const p = (await jia.inv("matters.create", { title: "只有我的事项", stance: "原告", consent_status: "not_required" })).matter.matter_id as string;
  const pd = (await importText(jia.inv, p, "协议.txt", DEMO_CONTRACT)).document_version_id;
  const pr = await runScenario(jia.inv, p, "s1.contract_review", { document_version_ids: [pd] }, 180_000);
  const pf = submitFacts({ db: jia.kernel.db, blobs: jia.kernel.blobs }, { tenantId: TID, matterId: p, runId: pr.run.run_id }, { facts: [{ statement: "乙方负有保密义务", kind: "claimed", document_version_id: pd, quote: "乙方应当遵守" }] }).facts[0]!.fact_id as string;
  await jia.inv("facts.decide", { matter_id: p, fact_id: pf, decision: "confirm" });
  await cycle([jia, yi, bing]);
  for (const k of [yi, bing]) assert.equal(factRow(k, pf), undefined, "个人事项的事实不出本机");
  assert.equal(jia.kernel.db.get(`SELECT 1 AS x FROM fact_sync_state WHERE matter_id = ?`, [p]), undefined, "个人事项不记补发");
});

test("同事电脑上客户授权的记录人：没有同事名单时退回本机已知名字，有名单后显示姓名（不显示编号片段）", { timeout: 300_000 }, async () => {
  const before = (await bing.inv("matters.get", { matter_id: M })).matter;
  assert.ok(before.authorization_history.length >= 1, "授权记录随事项同步");
  // 同事电脑上的用户行只有编号式名字（D6 实拍“u00d9f7记录”）
  bing.kernel.db.run(`UPDATE users SET display_name = 'test-lawyer' WHERE user_id = ?`, [YI]);
  assert.equal((await bing.inv("matters.get", { matter_id: M })).matter.basis_recorded_by, "test-lawyer", "没有名单时最后才是编号片段");
  writeRosterCache(join(bing.dir, FIRM, "keys"), TID, [
    { user_id: YI, member_slug: "test-lawyer", name: "许清和", role: "admin", status: "active", seat: true },
    { user_id: JIA, member_slug: "jia", name: "陈予安", role: "lawyer", status: "active", seat: true },
    { user_id: BING, member_slug: "bing", name: "周时雨", role: "lawyer", status: "active", seat: true },
    { user_id: DING, member_slug: "ding", name: "林知远", role: "lawyer", status: "active", seat: true },
  ]);
  const m = (await bing.inv("matters.get", { matter_id: M })).matter;
  assert.equal(m.basis_recorded_by, "许清和", "按同事名单取姓名");
  assert.equal(m.authorization_history[0].recorded_by, "许清和");
  const row = (await bing.inv("matters.list")).matters.find((x: any) => x.matter_id === M);
  assert.equal(row.basis_recorded_by, "许清和", "授权总览同一口径");
  assert.equal(m.share_basis?.recorded_by_name, "许清和", "共享依据同一口径");
  // 事实的确认人同样按名单
  const mk = await marksOf(bing);
  const conf = mk.flatMap((x) => x.facts).find((f) => f.fact_id === F3)!;
  assert.equal(conf.decided_by_name, "陈予安", "事实确认人按名单");
});
