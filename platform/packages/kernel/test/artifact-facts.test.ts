/**
 * v9.4 第 21 批 C-03 残余（评审 C1 §4.3）：成果里的事实角标——文中日期按事项事实行对：对上律师已确认的显示“已确认”，
 * 只对上 AI 提交未确认的显示“未确认”；驳回的不参与；日期写法变体都认；前后紧挨数字的不算。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createDocx } from "@zr-legal/docx-engine";
import { importText, liveTaskIdentity, makeKernel, type TestKernel } from "./helpers.ts";
import { artifactFactMarks, dateForms } from "../src/services/artifact-facts.ts";
import { submitFacts } from "../src/services/review-cards.ts";

let tk: TestKernel;
before(async () => {
  tk = await makeKernel({}, "artifact-facts-firm");
});
after(async () => {
  await tk.kernel.close();
});

test("dateForms：常见中文写法，长的在前", () => {
  const f = dateForms("2026-03-01");
  assert.deepEqual(f.slice(0, 2), ["2026 年 03 月 01 日", "2026 年 3 月 1 日"]);
  assert.ok(f.includes("2026年3月1日") && f.includes("2026-03-01") && f.includes("2026.3.1"));
  assert.deepEqual(dateForms("2026-03"), []);
});

test("事实角标：已确认 / 未确认 / 驳回不参与；artifacts.citations 一并返回", { timeout: 60_000 }, async () => {
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "事实角标", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const doc = await importText(inv, m, "签收单.txt", "买方于 2026 年 3 月 1 日签收全部货物。2026 年 4 月 2 日卖方催款。2026 年 5 月 3 日买方回函。");
  const live = liveTaskIdentity(tk, m, "facts");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, {
    facts: [
      { statement: "买方签收全部货物", kind: "claimed", occurred_on: "2026-03-01", document_version_id: doc.document_version_id, quote: "买方于 2026 年 3 月 1 日签收全部货物。" },
      { statement: "卖方催款", kind: "claimed", occurred_on: "2026-04-02" },
      { statement: "买方回函", kind: "claimed", occurred_on: "2026-05-03" },
    ],
  });
  const facts = (await inv("facts.list", { matter_id: m })).facts as any[];
  await inv("facts.decide", { matter_id: m, fact_id: facts.find((f) => f.statement === "买方签收全部货物").fact_id, decision: "confirm" });
  await inv("facts.decide", { matter_id: m, fact_id: facts.find((f) => f.statement === "买方回函").fact_id, decision: "reject" });

  const text = "一、事实\n2026年3月1日，买方签收货物。2026 年 4 月 2 日卖方催款。2026 年 5 月 3 日买方回函。再如 2026-03-01 签收单载明。合同编号 12026-03-011 无关。";
  const marks = artifactFactMarks(kernel.db, m, text);
  // 第 75 批复评 P0：角标按段——同段还写了未确认的催款、律师驳回的回函（“2026 年 5 月 3 日”不在任何已确认事实里），整段“未确认”
  assert.deepEqual(
    marks.map((x) => [x.raw, x.nth, x.status]),
    [["2026年3月1日", 1, "proposed"], ["2026 年 4 月 2 日", 1, "proposed"], ["2026-03-01", 1, "proposed"]],
    "驳回的 5 月 3 日不作锚；紧挨数字的不算；同段各处同一状态",
  );
  assert.deepEqual(marks[0]!.unmatched, ["2026 年 5 月 3 日"], "驳回的回函日期列为“已确认事实里没有”");
  assert.deepEqual(marks[0]!.facts.map((f) => f.statement), ["买方签收全部货物", "卖方催款"]);
  assert.equal(marks[0]!.facts[0]!.filename, "签收单.txt");
  assert.match(marks[0]!.facts[0]!.quote ?? "", /签收全部货物/);

  const bytes = createDocx("起诉状", [{ heading: "事实与理由", paragraphs: ["2026 年 3 月 1 日，被告签收全部货物。"] }]);
  const { sha256, storage_uri } = kernel.blobs.put(bytes, m);
  const id = `artv_${randomUUID()}`;
  kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, audience, version, filename, sha256, storage_uri, status, created_by)
     VALUES (?,?,?,?,?,?,?,?,?,?, 'draft', ?)`,
    [id, kernel.identity.tenantId, m, null, "test_facts", "internal", 1, "起诉状.docx", sha256, storage_uri, kernel.identity.userId],
  );
  const r = await inv("artifacts.citations", { artifact_version_id: id });
  assert.deepEqual(r.facts.map((x: any) => [x.raw, x.status]), [["2026 年 3 月 1 日", "confirmed"]]);
});

test("编号与界面一致（复核 Q3-04）：“2026.3.15”在前、“2026.3.1”在后——界面按内核给的第几次加角标，落在真正那一处", { timeout: 60_000 }, async () => {
  const { scanMarks } = await import("../../../apps/desktop/src/lib/cite-scan.ts");
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "角标编号", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "nth");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, { facts: [{ statement: "签收", kind: "claimed", occurred_on: "2026-03-01" }] });
  // 第 75 批（D-332）：“`2026.3.1` 见附件”一句与“签收”无关，照样计数、不再标；其余两处句中写的就是签收
  const text = "2026.3.15 发货。`2026.3.1` 见附件。2026.3.1 签收，2026年3月1日 再确认。";
  const marks = artifactFactMarks(kernel.db, m, text);
  // 界面：只知道内核给的写法，逐处扫描，按（写法，第几次）对上才加角标
  const raws = [...new Set(marks.map((x) => x.raw))];
  const seen = new Map<string, number>();
  const placed = scanMarks(text, raws, seen).filter((h) => marks.some((x) => x.raw === h.raw && x.nth === h.nth));
  assert.deepEqual(
    placed.map((h) => text.slice(h.start, h.end + 3)),
    ["2026.3.1 签收", "2026年3月1日 再确"],
    "“2026.3.15”里的那处与写别的事的那处都计数、不加角标；其余各处按（写法，第几次）对上",
  );
  assert.deepEqual(marks.map((x) => [x.raw, x.nth]), [["2026.3.1", 3], ["2026年3月1日", 1]]);
});

test("第 75 批（D-332）：关联收紧——法条施行日期不算事实、同日多条取最像的一条、写别的事的同日句子不标、并列取较弱状态", { timeout: 60_000 }, async () => {
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "事实关联", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "assoc");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, {
    facts: [
      { statement: "原告向被告交付首批设备", kind: "claimed", occurred_on: "2024-07-01" },
      { statement: "被告支付预付款 50000 元", kind: "claimed", occurred_on: "2024-07-01", amount_yuan: 50000 },
      { statement: "双方签订买卖合同", kind: "claimed", occurred_on: "2024-03-05" },
    ],
  });
  const facts = (await inv("facts.list", { matter_id: m })).facts as any[];
  await inv("facts.decide", { matter_id: m, fact_id: facts.find((f) => f.statement.startsWith("被告支付")).fact_id, decision: "confirm" });
  const text = [
    "2024 年 3 月 5 日，双方签订《设备买卖合同》。",
    "2024 年 7 月 1 日，原告交付首批设备。",
    "同日即 2024 年 7 月 1 日，被告支付预付款 5 万元。",
    "依据《中华人民共和国公司法》（2024 年 7 月 1 日起施行）第二十一条。",
    "2024 年 7 月 1 日天气晴好。",
  ].join("\n");
  const marks = artifactFactMarks(kernel.db, m, text);
  assert.deepEqual(
    marks.map((x) => [x.raw, x.nth, x.status, x.facts.map((f) => f.statement)]),
    [
      ["2024 年 3 月 5 日", 1, "proposed", ["双方签订买卖合同"]],
      ["2024 年 7 月 1 日", 1, "proposed", ["原告向被告交付首批设备"]],
      ["2024 年 7 月 1 日", 2, "confirmed", ["被告支付预付款 50000 元"]],
    ],
    "施行日期（第 3 次）与写别的事的同日句子（第 4 次）计数但不标；交付与付款各对各的，状态不串",
  );
});

test("第 75 批（D-332）集成走查补：同段同日的另一条事实没确认——这一处取较弱状态，不把段落说成“已确认事实”", { timeout: 60_000 }, async () => {
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "同段同日", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "para");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, {
    facts: [
      { statement: "2026年3月1日，双方签订《货物买卖合同》，约定远航物流有限公司向华锦商贸有限公司采购冷链周转箱2000只，单价150元，总价款300,000元。", kind: "claimed", occurred_on: "2026-03-01" },
      { statement: "合同第五条约定，买方应于收货验收合格之日起30日内一次性付清全部货款；逾期付款的，按未付金额每日万分之五支付违约金。", kind: "claimed", occurred_on: "2026-03-01" },
    ],
  });
  const facts = (await inv("facts.list", { matter_id: m })).facts as any[];
  const sign = facts.find((f) => f.statement.includes("签订")).fact_id;
  const clause = facts.find((f) => f.statement.startsWith("合同第五条")).fact_id;
  await inv("facts.decide", { matter_id: m, fact_id: sign, decision: "confirm" });
  // 真实 K3 起诉状（12-03 走查）里的一段：日期句写签订，同段后一句写第五条
  const para = "2026年3月1日，原告与被告签订《货物买卖合同》，约定被告向原告采购冷链周转箱2,000只，单价150元，合同总价款300,000元。合同第五条约定，被告应于收货验收合格之日起30日内付清全部货款；逾期付款的，按未付金额每日万分之五支付违约金。（见证据1）";
  const text = ["事实与理由", para, "2026年3月1日系合同签订日。"].join("\n");
  let marks = artifactFactMarks(kernel.db, m, text);
  assert.deepEqual(
    marks.map((x) => [x.raw, x.nth, x.status, x.facts.map((f) => f.fact_id)]),
    [
      ["2026年3月1日", 1, "proposed", [sign, clause]],
      ["2026年3月1日", 2, "confirmed", [sign]],
    ],
    "签订已确认、同段第五条未确认 → 这一处“未确认”，两条都列出；第二段只写签订日——这一天只有签订那条的原句写过、短句的字落在它原句里（第四轮 P2-2）→ 挂签订那条，已确认",
  );
  await inv("facts.decide", { matter_id: m, fact_id: clause, decision: "confirm" });
  marks = artifactFactMarks(kernel.db, m, text);
  assert.equal(marks[0]!.status, "confirmed", "两条都确认后才是“已确认事实”");
  // 同日事实不在这一段里写：不挂（不扩大关联）
  const only = artifactFactMarks(kernel.db, m, "2026年3月1日，原告与被告签订《货物买卖合同》，约定采购冷链周转箱2,000只，总价款300,000元。");
  assert.deepEqual(only.map((x) => x.facts.map((f) => f.fact_id)), [[sign]]);
});

const REVIEW_FACTS = [
  {"statement": "双方于2026年3月1日在上海市浦东新区签订编号PS-2026-0301的《产品买卖合同》，约定原告向被告出售WF-200型数控折弯机2台，合同总价款500,000元（含税）。", "kind": "claimed", "occurred_on": "2026-03-01", "amount_yuan": 500000, "party": "上海评审贸易有限公司、杭州示例机械有限公司", "quote": "鉴于乙方需要采购数控折弯机，双方于2026年3月1日在上海市浦东新区签订本合同，约定如下：\n\n第一条 标的\n甲方向乙方出售 WF-200 型数控折弯机 2 台，单价 250,000 元，合同总价款 500,000 元（含税）。"},
  {"statement": "合同约定被告应在设备验收合格之日起30日内一次性付清全部价款，逾期付款的，每逾期一日按未付款项的万分之五支付违约金。", "kind": "claimed", "occurred_on": "2026-03-01", "party": "杭州示例机械有限公司", "quote": "乙方应在设备验收合格之日起30日内一次性付清全部价款。乙方逾期付款的，每逾期一日按未付款项的万分之五向甲方支付违约金。"},
  {"statement": "合同约定被告对设备质量有异议的，应在验收之日起15日内书面提出，逾期未提出的，视为设备质量符合约定。", "kind": "claimed", "occurred_on": "2026-03-01", "party": "杭州示例机械有限公司", "quote": "乙方对设备质量有异议的，应在验收之日起15日内书面提出；逾期未提出的，视为设备质量符合约定。"},
  {"statement": "合同第五条约定，因本合同发生的争议由甲方所在地人民法院管辖。", "kind": "claimed", "occurred_on": "2026-03-01", "party": "上海评审贸易有限公司、杭州示例机械有限公司", "quote": "因本合同发生的争议，由甲方所在地人民法院管辖。"},
  {"statement": "原告于2026年3月15日将合同项下2台设备送至被告位于杭州市萧山区〔地址·W2QRT1〕的厂房；被告于同日签章确认设备外观完好、数量相符、试机运行正常、验收合格。", "kind": "claimed", "occurred_on": "2026-03-15", "party": "上海评审贸易有限公司、杭州示例机械有限公司", "quote": "货物：WF-200 型数控折弯机 2 台\n送达地点：杭州市萧山区示例路 88 号乙方厂房\n送达日期：2026年3月15日\n\n收货单位验收意见：设备外观完好，数量相符，经试机运行正常，验收合格。\n收货单位签章：杭州示例机械有限公司（设备部章）\n签收日期：2026年3月15日"},
  {"statement": "被告于2026年4月20日通过银行转账支付合同项下部分货款200,000元，此后再无付款。", "kind": "claimed", "occurred_on": "2026-04-20", "amount_yuan": 200000, "party": "杭州示例机械有限公司", "quote": "2026年4月20日，杭州示例机械有限公司通过银行转账向上海评审贸易有限公司支付货款 200,000 元，附言“PS-2026-0301 部分货款”。此后再无付款。"},
  {"statement": "原告于2026年6月1日以EMS向被告发出催款函，要求被告支付剩余货款300,000元及逾期付款违约金。", "kind": "claimed", "occurred_on": "2026-06-01", "amount_yuan": 300000, "party": "上海评审贸易有限公司", "quote": "2026年6月1日，上海评审贸易有限公司以 EMS 向杭州示例机械有限公司发出催款函，要求其在 2026年6月15日前支付剩余货款 300,000 元及逾期付款违约金。"},
  {"statement": "被告于2026年6月10日回函确认尚欠货款300,000元，同时称其中一台设备自2026年5月起液压系统偶发漏油，要求减价50,000元后再付款；回函未附检测报告。", "kind": "claimed", "occurred_on": "2026-06-10", "amount_yuan": 300000, "party": "杭州示例机械有限公司", "quote": "2026年6月10日，杭州示例机械有限公司回函称：确认尚欠货款 300,000 元，但其中一台设备自 2026年5月起液压系统偶发漏油，要求减价 50,000 元后再付款。回函未附任何检测报告。"},
  {"statement": "载有原告催款函的EMS邮件于2026年6月3日妥投。", "kind": "claimed", "occurred_on": "2026-06-03", "party": "杭州示例机械有限公司", "quote": "EMS 单号 1180000000000，2026年6月3日妥投。"},
];
const REVIEW_COMPLAINT = [
  "诉讼请求",
  "1. 判令被告向原告支付货款300,000.00元；",
  "2. 判令被告以300,000.00元为基数，按日万分之五向原告支付自2026年4月15日起至实际清偿之日止的逾期付款违约金（暂计至2026年12月3日为34,950.00元，此后按同一标准计至实际清偿之日止）；",
  "3. 判令本案诉讼费用由被告承担。",
  "以上第1、2项诉讼请求暂合计334,950.00元。",
  "事实与理由",
  "2026年3月1日，原、被告在上海市浦东新区签订编号为PS-2026-0301的《产品买卖合同》。合同约定：原告向被告出售WF-200型数控折弯机2台，单价250,000.00元，合同总价款500,000.00元（含税）；被告应在设备验收合格之日起30日内一次性付清全部价款，逾期付款的，每逾期一日按未付款项的万分之五向原告支付违约金；被告对设备质量有异议的，应在验收之日起15日内书面提出；因本合同发生的争议由甲方所在地人民法院管辖。（见证据1）",
  "2026年3月15日，原告将合同项下2台设备送至被告位于杭州市萧山区〔地址·W2QRT1〕的厂房。被告于同日签章确认设备外观完好、数量相符，经试机运行正常，验收合格。依据合同约定，被告应于2026年4月14日前付清全部价款。（见证据2）",
  "2026年4月20日，被告通过银行转账向原告支付部分货款200,000.00元，银行回单附言载明“PS-2026-0301 部分货款”。此后再无付款，剩余货款300,000.00元未付。（见证据3）",
  "2026年6月1日，原告通过EMS向被告发出催款函，要求被告支付剩余货款300,000.00元及逾期付款违约金；该邮件于2026年6月3日妥投。（见证据4）",
  "2026年6月10日，被告回函确认尚欠货款300,000.00元，同时提出其中一台设备自2026年5月起液压系统偶发漏油，要求减价50,000.00元后再付款。该回函未附任何检测报告，亦未说明减价50,000.00元的计算依据。（见证据5）",
  "被告的减价主张不能据以扣减本案到期货款。对于设备外观、数量及试机运行情况，被告已在2026年3月15日的送货签收单上明确确认合格，其于2026年6月10日提出的书面异议已超出合同约定的验收之日起15日异议期。对于被告所述验收后出现的液压系统偶发漏油，原告并非仅以15日异议期排除该项主张；但被告回函未附任何检测报告，亦未说明减价金额的依据，仅凭该回函所述情况不足以证明设备存在不符合合同约定的情形以及减价50,000.00元的合理性。该单方减价要求不影响被告支付已到期货款的义务。（见证据1、证据2、证据5）",
  "依照《中华人民共和国民法典》第五百零九条第一款、第五百七十九条、第六百二十六条、第六百二十八条，当事人应当按照约定全面履行义务，买受人应当按照约定的数额和时间支付价款，一方未支付价款的，对方可以请求其支付。被告未付清到期货款，应向原告支付剩余货款300,000.00元。",
  "依照《中华人民共和国民法典》第五百七十七条、第五百八十五条第一款、第三款，被告迟延支付货款，应按合同第三条约定承担逾期付款违约金。原告以剩余货款300,000.00元为基数，自2026年4月15日起按日万分之五主张违约金至实际清偿之日止；暂计至2026年12月3日为34,950.00元（计算明细附后）。",
  "依照《中华人民共和国民法典》第六百二十条、第六百二十一条、第六百二十二条、第五百八十二条及《中华人民共和国民事诉讼法》第六十七条第一款，买受人应在约定检验期限内检验并通知质量异议；约定检验期限过短的，应依法确定其适用范围；主张减少价款的一方应对履行不符合约定及相应减价依据提供证据。被告的验收记录及其回函不足以支持单方扣减货款50,000.00元。",
  "合同第五条约定，因本合同发生的争议由甲方所在地人民法院管辖。原告为合同甲方，依照《中华人民共和国民事诉讼法》第三十五条，原告向贵院提起诉讼，请依法判如所请。",
].join("\n");

test("第 75 批复评 P0（否决 1）：段落按全部事实算相关——没写那条事实的日期、只写了它的内容或由它推算的内容，也不显示“已确认事实”", { timeout: 60_000 }, async () => {
  const { scanMarks } = await import("../../../apps/desktop/src/lib/cite-scan.ts");
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "评审复现", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "review");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, { facts: REVIEW_FACTS });
  const facts = (await inv("facts.list", { matter_id: m })).facts as any[];
  const idOf = (head: string) => facts.find((f) => f.statement.startsWith(head)).fact_id as string;
  const [f2, f3, f4, f5, f8] = [idOf("合同约定被告应在"), idOf("合同约定被告对设备质量"), idOf("合同第五条"), idOf("原告于2026年3月15日"), idOf("被告于2026年6月10日")];
  const text = REVIEW_COMPLAINT;
  const paraOf = (raw: string, nth: number) => {
    const placed = scanMarks(text, [raw], new Map()).find((h) => h.nth === nth)!;
    return text.slice(text.lastIndexOf("\n", placed.start) + 1, text.indexOf("\n", placed.start) < 0 ? undefined : text.indexOf("\n", placed.start));
  };
  // 评审数据：只确认事实 5（3 月 15 日交付验收）与事实 8（6 月 10 日回函）
  await inv("facts.decide", { matter_id: m, fact_id: f5, decision: "confirm" });
  await inv("facts.decide", { matter_id: m, fact_id: f8, decision: "confirm" });
  let marks = artifactFactMarks(kernel.db, m, text);
  const at = (raw: string, nth: number) => marks.find((x) => x.raw === raw && x.nth === nth)!;
  // “4 月 14 日前付清”：由事实 2（验收后 30 日内付清）推算，事实里没有 → 整段未确认，挂上事实 2 作可能出处
  const p14 = at("2026年3月15日", 1);
  assert.ok(paraOf("2026年3月15日", 1).startsWith("2026年3月15日，原告将合同项下"));
  assert.equal(p14.status, "proposed", "第 13 段（4 月 14 日前付清）必须是“未确认事实”");
  assert.deepEqual(p14.unmatched, ["2026年4月14日"]);
  assert.ok(p14.facts.some((f) => f.fact_id === f5) && p14.facts.some((f) => f.fact_id === f2));
  // “15 日异议期”：事实 3（未确认）的内容，段内没写它的日期 → 挂上事实 3，未确认
  for (const [raw, nth] of [["2026年3月15日", 2], ["2026年6月10日", 2]] as const) {
    assert.ok(paraOf(raw, nth).startsWith("被告的减价主张不能据以扣减本案"));
    assert.equal(at(raw, nth).status, "proposed", "第 17 段（15 日异议期）必须是“未确认事实”");
    assert.ok(at(raw, nth).facts.some((f) => f.fact_id === f3), "挂上事实 3");
  }
  // 6 月 10 日回函一段只写事实 8（已确认）：日期、欠款、减价金额、漏油起始月都在事实 8 原句里 → 已确认
  assert.equal(at("2026年6月10日", 1).status, "confirmed");
  assert.deepEqual(at("2026年6月10日", 1).facts.map((f) => f.fact_id), [f8]);
  // 没有日期的管辖一段：写的就是事实 4 → 以一小段全文唯一的文字作锚，界面按（写法，第 1 次）落在这一段
  const venue = marks.find((x) => x.facts.some((f) => f.fact_id === f4) && x.facts.length === 1)!;
  assert.ok(venue && venue.nth === 1 && !/[\d第条年月日]/.test(venue.raw), `管辖段的文字锚：${venue?.raw}`);
  const raws = [...new Set(marks.map((x) => x.raw))];
  const placed = scanMarks(text, raws, new Map()).filter((h) => h.raw === venue.raw);
  assert.equal(placed.length, 1);
  // 第 77 批：文字锚取一段汉字的结尾——角标挂在锚后，紧跟的不能是汉字（否则把词拆开，如“支付货^已确认^款”）
  assert.doesNotMatch(text.charAt(placed[0]!.end), /\p{Script=Han}/u, `文字锚后面紧跟汉字：${venue.raw}|${text.slice(placed[0]!.end, placed[0]!.end + 4)}`);
  assert.ok(text.slice(text.lastIndexOf("\n", placed[0]!.start) + 1).startsWith("合同第五条约定，因本合同发生的争议"));
  assert.equal(venue.status, "proposed");
  // 诉讼请求、法律依据各段（第二轮评审 N1 起）：写了推算的日期、算出的金额，照样标“未确认事实”并写出是哪一处
  const claim2 = marks.find((x) => paraLineOf(text, x).startsWith("2. 判令"))!;
  assert.equal(claim2.status, "proposed");
  assert.deepEqual(claim2.unmatched, ["2026年4月15日", "2026年12月3日", "34,950.00元"]);

  // 全部确认：减价一段变“已确认事实”（15 日由已确认的事实 3 原句写明）；推算出的 4 月 14 日、只在出处原文里的单价仍“未确认”
  for (const f of facts) await inv("facts.decide", { matter_id: m, fact_id: f.fact_id, decision: "confirm" });
  marks = artifactFactMarks(kernel.db, m, text);
  assert.equal(at("2026年3月15日", 2).status, "confirmed");
  assert.equal(at("2026年6月10日", 1).status, "confirmed");
  assert.equal(at("2026年4月20日", 1).status, "confirmed", "剩余 300,000 元写在已确认的事实 7、8 原句里");
  assert.equal(at("2026年3月15日", 1).status, "proposed");
  assert.deepEqual(at("2026年3月15日", 1).unmatched, ["2026年4月14日"]);
  assert.equal(at("2026年3月1日", 1).status, "proposed");
  assert.deepEqual(at("2026年3月1日", 1).unmatched, ["250,000.00元"], "单价只在出处原文里、律师确认的原句没写");
  assert.equal(marks.find((x) => x.raw === venue.raw)!.status, "confirmed");
});

test("第 75 批第二轮评审 N1：挂不上“写的就是它”的段落也要核对具体内容——推算的日期、算出的金额照样标“未确认事实”；落款、附件、法条施行日期不标；确认只会让角标更接近“已确认”", { timeout: 60_000 }, async () => {
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "第二轮评审 N1", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "review-n1");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, { facts: REVIEW_FACTS });
  const facts = (await inv("facts.list", { matter_id: m })).facts as any[];
  const idOf = (head: string) => facts.find((f) => f.statement.startsWith(head)).fact_id as string;
  // 评审第二轮真实 K3 起诉状里的原段落（评审律师己的事项）
  const R2 = [
    "合同第四条约定的15日书面质量异议期于2026年3月30日届满，被告在验收时已确认设备外观、数量及试机运行情况。对于被告所称此后出现的液压系统漏油，依法应由其就设备质量不符合约定、责任范围及减价50,000.00元提供证据。现有回函未附检测报告，亦未载明减价金额的计算依据，双方未就减价达成合意，故不足以据此扣减被告已确认的剩余货款。（见证据1、证据2、证据6）",
    "依照《中华人民共和国民法典》第五百零九条第一款、第五百七十七条，以及《中华人民共和国民事诉讼法》第六十七条第一款之规定，被告应当支付剩余货款及合同约定的逾期付款违约金。上述剩余货款及暂计至2026年12月3日的违约金合计335,450.00元。为维护原告合法权益，现依法提起诉讼，请判如所请。",
    "1. 判令被告向原告支付剩余货款300,000.00元；",
    "以上第1、2项诉讼请求暂合计334,950.00元。",
    "附：本诉状副本1份；证据目录及证据1套；计算明细1份。",
    "具状人：上海评审贸易有限公司（盖章）　2026年12月3日",
    "依照《中华人民共和国民法典》（2021年1月1日起施行）第五百七十七条，被告应当承担违约责任。",
  ];
  const text = R2.join("\n");
  const markOf = (marks: ReturnType<typeof artifactFactMarks>, head: string) => marks.find((x) => paraLineOf(text, x).startsWith(head));
  const check = (label: string) => {
    const marks = artifactFactMarks(kernel.db, m, text);
    const d330 = markOf(marks, "合同第四条约定的15日")!;
    assert.ok(d330, `${label}：3 月 30 日那一段要有角标`);
    assert.equal(d330.status, "proposed", `${label}：3 月 30 日由 3 月 15 日加 15 日推出，不在任何事实里`);
    assert.deepEqual(d330.unmatched, ["2026年3月30日"]);
    assert.ok(d330.facts.some((f) => f.fact_id === idOf("合同约定被告对设备质量")), "挂上事实 3（15 日异议期）");
    const total = markOf(marks, "依照《中华人民共和国民法典》第五百零九条")!;
    assert.equal(total.status, "proposed");
    assert.deepEqual(total.unmatched, ["2026年12月3日", "335,450.00元"]);
    const sum = markOf(marks, "以上第1、2项")!;
    assert.equal(sum.status, "proposed", "算出来的合计金额：没有事实可挂也标“未确认事实”");
    assert.deepEqual(sum.unmatched, ["334,950.00元"]);
    assert.deepEqual(sum.facts, []);
    for (const head of ["附：本诉状副本", "具状人", "依照《中华人民共和国民法典》（2021年1月1日起施行）"]) assert.equal(markOf(marks, head), undefined, `${label}：${head} 不标`);
    return markOf(marks, "1. 判令被告")!;
  };
  // 没有确认任何事实
  assert.equal(check("全未确认").status, "proposed");
  // 评审第二轮的确认状态：事实 3、5、8；剩余货款 300,000 元写在事实 8 里，但这一句最像的是未确认的事实 7（催款函）——仍“未确认”，角标不消失
  for (const h of ["合同约定被告对设备质量", "原告于2026年3月15日", "被告于2026年6月10日"]) await inv("facts.decide", { matter_id: m, fact_id: idOf(h), decision: "confirm" });
  const c1 = check("确认 3、5、8");
  assert.equal(c1.status, "proposed");
  assert.ok(c1.facts.some((f) => f.fact_id === idOf("原告于2026年6月1日")));
  // 全部确认：推算 / 算出的仍“未确认”；诉讼请求第 1 项的金额由已确认事实写明 → “已确认事实”
  for (const f of facts) await inv("facts.decide", { matter_id: m, fact_id: f.fact_id, decision: "confirm" });
  assert.equal(check("全部确认").status, "confirmed");
});

function paraLineOf(text: string, mark: { raw: string; nth: number }): string {
  let from = 0;
  let at = -1;
  for (let i = 0; i < mark.nth; i++) {
    at = text.indexOf(mark.raw, from);
    from = at + mark.raw.length;
  }
  return text.slice(text.lastIndexOf("\n", at) + 1);
}

// 第 75 批第三轮复核 R1 / R2 / R9：同一次任务的《答复摘要》草稿（评审律师己的真实 K3 输出与真实事实，事实 2、3、5、6、8 已确认）。
// 短行凑不出 6 个连续汉字的文字锚时，锚落在对不上的具体内容本身（原来整条丢掉、没有角标）；
// 推算的时效届满日没有任何事实写过也要标；文件名里的日期不算；落在具体内容上的锚，第几次出现按界面的扫描规则数。
test("第 75 批第三轮复核 R1：答复摘要草稿短行——剩余货款、付款期限、时效届满日都有“未确认事实”角标，锚落在日期 / 金额上；文件名里的日期不算", () => {
  const rows = [
    {
      "fact_id": "f2",
      "statement": "合同约定被告应在设备验收合格之日起30日内一次性付清全部价款，逾期付款按未付款项每日万分之五支付违约金。",
      "status": "confirmed",
      "occurred_on": "2026-03-01",
      "quote": "乙方应在设备验收合格之日起30日内一次性付清全部价款。乙方逾期付款的，每逾期一日按未付款项的万分之五向甲方支付违约金。",
      "filename": null,
      "decided_by": "律师",
      "party": "上海评审贸易有限公司、杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f3",
      "statement": "合同约定质量异议应在验收之日起15日内书面提出，逾期未提出视为设备质量符合约定。",
      "status": "confirmed",
      "occurred_on": "2026-03-01",
      "quote": "乙方对设备质量有异议的，应在验收之日起15日内书面提出；逾期未提出的，视为设备质量符合约定。",
      "filename": null,
      "decided_by": "律师",
      "party": "上海评审贸易有限公司、杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f5",
      "statement": "原告于2026年3月15日将2台设备送至被告厂房，被告验收意见为设备外观完好、数量相符、试机运行正常、验收合格，并加盖设备部章。",
      "status": "confirmed",
      "occurred_on": "2026-03-15",
      "quote": "收货单位验收意见：设备外观完好，数量相符，经试机运行正常，验收合格。",
      "filename": null,
      "decided_by": "律师",
      "party": "杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f6",
      "statement": "被告于2026年4月20日支付货款200,000元，材料记载此后再无付款。",
      "status": "confirmed",
      "occurred_on": "2026-04-20",
      "quote": "2026年4月20日，杭州示例机械有限公司通过银行转账向上海评审贸易有限公司支付货款 200,000 元，附言“PS-2026-0301 部分货款”。此后再无付款。",
      "filename": null,
      "decided_by": "律师",
      "party": "杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f8",
      "statement": "被告于2026年6月10日回函确认尚欠货款300,000元，但称一台设备自2026年5月起液压系统偶发漏油，要求减价50,000元后再付款，回函未附检测报告。",
      "status": "confirmed",
      "occurred_on": "2026-06-10",
      "quote": "2026年6月10日，杭州示例机械有限公司回函称：确认尚欠货款 300,000 元，但其中一台设备自 2026年5月起液压系统偶发漏油，要求减价 50,000 元后再付款。回函未附任何检测报告。",
      "filename": null,
      "decided_by": "律师",
      "party": "杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f1",
      "statement": "双方于2026年3月1日签订产品买卖合同，约定原告向被告出售WF-200型数控折弯机2台，单价250,000元，合同总价款500,000元（含税）。",
      "status": "proposed",
      "occurred_on": "2026-03-01",
      "quote": "甲方向乙方出售 WF-200 型数控折弯机 2 台，单价 250,000 元，合同总价款 500,000 元（含税）。",
      "filename": null,
      "decided_by": null,
      "party": "上海评审贸易有限公司、杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f4",
      "statement": "合同约定因合同发生的争议由甲方所在地人民法院管辖。",
      "status": "proposed",
      "occurred_on": "2026-03-01",
      "quote": "因本合同发生的争议，由甲方所在地人民法院管辖。",
      "filename": null,
      "decided_by": null,
      "party": "上海评审贸易有限公司、杭州示例机械有限公司",
      "amount_yuan": null
    },
    {
      "fact_id": "f7",
      "statement": "原告于2026年6月1日以EMS向被告发出催款函，要求支付剩余货款300,000元及逾期付款违约金，邮件于2026年6月3日妥投。",
      "status": "proposed",
      "occurred_on": "2026-06-03",
      "quote": "2026年6月1日，上海评审贸易有限公司以 EMS 向杭州示例机械有限公司发出催款函，要求其在 2026年6月15日前支付剩余货款 300,000 元及逾期付款违约金。EMS 单号 118****000000，2026年6月3日妥投。",
      "filename": null,
      "decided_by": null,
      "party": "上海评审贸易有限公司",
      "amount_yuan": null
    }
  ];
  const db = { all: () => rows } as unknown as Parameters<typeof artifactFactMarks>[0];
  const text = "已完整读取本事项 3 份材料，无未读或识别不全的内容；已生成起诉状及全部附件。合同、交付验收、付款催告及被告回函等 8 项事实均有材料原文依据，但你尚未逐项确认，已列入核对清单。\n\n**交付文件**\n- `民事起诉状.docx`：含诉讼请求、事实与理由及递交用计算明细。\n- `证据目录-产品买卖合同纠纷.xlsx`：含证据目录、随附材料两张工作表。\n- `提交前核对清单-产品买卖合同纠纷.xlsx`：含管辖、时效、证据形式、签章等 24 项核对事项。\n- `计算明细-产品买卖合同货款-截至2026-12-03.xlsx`：内部测算底稿，不直接作为法院附件。\n\n**金额与期限**\n- 剩余货款：**300,000.00 元**。\n- 逾期付款违约金：暂计至 2026 年 12 月 3 日为 **35,450.00 元**；此后以 300,000.00 元为基数，按日万分之五计至实际清偿之日。\n- 两项暂计合计：**335,450.00 元**；案件受理费预估 **6,331.75 元**，以法院交费通知为准。\n- 付款期限：**2026 年 4 月 14 日届满**；合同约定的 15 日质量异议期：**2026 年 3 月 30 日届满**。\n- 诉讼时效按最早届满口径为 **2029 年 4 月 16 日**；各中断口径均已列入核对清单，截至分析截止日均未届满。\n\n起诉状已回应被告的漏油减价主张：既写明验收情况和质量异议期，也区分内在质量问题与外观瑕疵，并指出被告应就质量不符、责任范围及 50,000.00 元减价依据举证，未仅以异议期届满驳回其主张。\n\n**你的决定及落实位置**\n- 按原告住所地确定管辖：结尾法院名称暂写“【待填】人民法院”，核对清单第 5 项列明住所及级别管辖核查。\n- 暂不申请财产保全：本次未出保全申请书，落实于核对清单第 23 项。\n- 仅列原、被告：文书首部仅列双方，起诉状副本按 1 份准备。\n- 已确认论点：货款、违约金、质量抗辩、管辖及诉讼费请求均按确认版起草。\n\n**全部待填项**\n- 原告：住所地、统一社会信用代码、法定代表人、职务、联系方式、委托诉讼代理人姓名及执业机构。\n- 被告：住所地、统一社会信用代码、法定代表人、职务及联系方式。\n- 受诉法院名称。\n\n**待你确认的 8 项事实**\n1. 2026 年 3 月 1 日合同订立及设备数量、价款。\n2. 付款期限与逾期违约金约定。\n3. 15 日书面质量异议期约定。\n4. 原告住所地协议管辖条款。\n5. 2026 年 3 月 15 日交付、验收合格及设备部章签章情况。\n6. 2026 年 4 月 20 日付款 200,000.00 元后未再付款。\n7. 2026 年 6 月 1 日催款及 6 月 3 日妥投。\n8. 2026 年 6 月 10 日回函确认欠款，并提出漏油与减价主张。\n\n全部交付件已通过交付前检查，所引法条的来源与适用版本均已核验。\n\n通用辅助 · 未经本所质量验收";
  const marks = artifactFactMarks(db, "m", text);
  const lines = text.split("\n");
  const byLine = (s: string) => marks.filter((m) => lines[m.para]!.includes(s));
  const one = (s: string) => {
    const ms = byLine(s);
    assert.equal(ms.length, 1, `${s}：${JSON.stringify(ms.map((m) => [m.raw, m.status]))}`);
    return ms[0]!;
  };
  // R1：短行有角标，状态如实
  const rest = one("剩余货款：");
  assert.deepEqual([rest.raw, rest.status], ["300,000.00 元", "proposed"]);
  const due = one("付款期限：");
  assert.deepEqual([due.raw, due.status, due.unmatched], ["2026 年 4 月 14 日", "proposed", ["2026 年 4 月 14 日", "2026 年 3 月 30 日"]]);
  const lim = one("诉讼时效按最早届满口径");
  assert.deepEqual([lim.raw, lim.status, lim.unmatched], ["2029 年 4 月 16 日", "proposed", ["2029 年 4 月 16 日"]]);
  // R9：锚（下划线）落在对不上的日期上，不再落在一截文字上
  assert.equal(one("逾期付款违约金：").raw, "2026 年 12 月 3 日");
  // 只出现在未确认事实里的日期：未确认，悬停列出写了它的那条事实（第四轮 P2-2：不只说“补上或改正”，免得律师去新增一条）
  const item7 = one("7. 2026 年 6 月 1 日催款");
  assert.equal(item7.status, "proposed");
  assert.ok(item7.facts.some((f) => f.fact_id === "f7"), JSON.stringify(item7.facts.map((f) => f.fact_id)));
  // 确认事实 7 后：这一行变“已确认事实”，不是角标消失（确认得越多只会越接近“已确认”）
  const db7 = { all: () => rows.map((r) => (r.fact_id === "f7" ? { ...r, status: "confirmed" } : r)) } as unknown as Parameters<typeof artifactFactMarks>[0];
  const after7 = artifactFactMarks(db7, "m", text).filter((m) => lines[m.para]!.includes("7. 2026 年 6 月 1 日催款"));
  assert.deepEqual(after7.map((m) => m.status), ["confirmed"]);
  assert.ok(artifactFactMarks(db7, "m", text).length >= marks.length, "确认之后角标不减少");
  // R2：文件名里的日期不算具体内容，这一行不标
  assert.deepEqual(byLine("计算明细-产品买卖合同货款-截至2026-12-03.xlsx"), []);
  // 已确认的条目照旧“已确认”
  assert.equal(one("8. 2026 年 6 月 10 日回函").status, "confirmed");
  assert.equal(one("6. 2026 年 4 月 20 日付款").status, "confirmed");
  // 第四轮 P2-3：第 1 条写的是未确认的签约事实（这一天只有事实 1 的原句写过）——标“未确认事实”并列出事实 1，
  // 不因为已确认的付款期限、异议期条款也发生在 3 月 1 日就不标
  const item1 = one("1. 2026 年 3 月 1 日合同订立");
  assert.equal(item1.status, "proposed");
  assert.deepEqual(item1.facts.map((f) => f.fact_id), ["f1"]);
  // 不能把未确认的写成已确认：凡挂了推算 / 未对上内容的都是“未确认”
  for (const m of marks) if ((m.unmatched ?? []).length > 0) assert.equal(m.status, "proposed");
  // 第几次出现与界面扫描一致：按（写法，第几次）在全文里找得到、且落在所标的那一行
  const raws = [...new Set(marks.map((m) => m.raw))].sort((a, b) => b.length - a.length);
  const seen = new Map<string, number>();
  const found = new Map<string, number>();
  for (let from = 0; ; ) {
    let at = -1;
    let hit = "";
    for (const r of raws) {
      const i = text.indexOf(r, from);
      if (i >= 0 && (at < 0 || i < at)) [at, hit] = [i, r];
    }
    if (at < 0) break;
    const n = (seen.get(hit) ?? 0) + 1;
    seen.set(hit, n);
    found.set(`${hit}#${n}`, text.slice(0, at).split("\n").length - 1);
    from = at + hit.length;
  }
  for (const m of marks) assert.equal(found.get(`${m.raw}#${m.nth}`), m.para, `${m.raw} 第 ${m.nth} 次应在第 ${m.para} 段`);
});

// 第 77 批起诉状实测：没有日期的段落用文字作锚，角标挂在锚后；原来取第一个全文唯一的 8 字窗口，落在词中间（“因合同引起或与合^已确认^同有关的争议”“支付货^已确认^款”）。
// 现在只取一段汉字的结尾，角标后面紧跟标点或数字。
test("文字锚取一段汉字的结尾，角标不拆词", async () => {
  const { textAnchor, sentencesOf, textGrams } = await import("../src/services/artifact-facts.ts");
  const cases = [
    { para: "合同第7.1条约定，因合同引起或与合同有关的争议，协商不成的，任何一方均可向原告所在地人民法院起诉。", fact: "合同约定因合同引起或与合同有关的争议由原告所在地人民法院管辖。" },
  ];
  // 汉字段被日期条款用字截断（“支付货|款”）：不取文字锚（返回 null，角标改落在金额本身，见上面“短行”一例）
  const cut = "一、判令被告向原告支付货款310,000.00元；";
  assert.equal(textAnchor(cut, cut, sentencesOf(cut), textGrams("被告尚欠原告货款310,000.00元。")), null);
  for (const c of cases) {
    const w = textAnchor(c.para, c.para, sentencesOf(c.para), textGrams(c.fact));
    assert.ok(w, c.para);
    const end = c.para.indexOf(w) + w.length;
    assert.doesNotMatch(c.para.charAt(end), /\p{Script=Han}/u, `锚“${w}”后面紧跟“${c.para.slice(end, end + 3)}”`);
  }
});

test("《外部数据库检索记录》不标事实角标：检索任务生成的那版与助手后来改的版本（同一 lineage）都不标；内容相同的其他成果照标", { timeout: 60_000 }, async () => {
  const { inv, kernel } = tk;
  const { matter } = await inv("matters.create", { title: "检索记录不标角标", stance: "原告", consent_status: "agreed" });
  const m = matter.matter_id;
  const live = liveTaskIdentity(tk, m, "facts");
  submitFacts({ db: kernel.db, blobs: kernel.blobs }, { tenantId: live.tid, matterId: m, runId: live.rid }, { facts: [{ statement: "买方签收全部货物", kind: "claimed", occurred_on: "2026-03-01" }] });
  const bytes = createDocx("外部数据库检索记录", [{ heading: "检索说明", paragraphs: ["发起时间：2026年3月1日 10:00（北京时间）"] }]);
  const { sha256, storage_uri } = kernel.blobs.put(bytes, m);
  const put = (version: number, lineage: string) => {
    const id = `artv_${randomUUID()}`;
    kernel.db.run(
      `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, audience, version, filename, sha256, storage_uri, status, created_by, lineage)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'draft', ?, ?)`,
      [id, kernel.identity.tenantId, m, null, "agent_table", "internal", version, "外部数据库检索记录.docx", sha256, storage_uri, kernel.identity.userId, lineage],
    );
    return id;
  };
  const v1 = put(1, "run:x|外部数据库检索记录.xlsx");
  const v2 = put(2, "run:x|外部数据库检索记录.xlsx");
  const other = put(3, "run:x|来源目录.xlsx");
  kernel.db.run(
    `INSERT INTO research_jobs (job_id, tenant_id, matter_id, user_id, request, summary, status, artifact_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
    [`rj_${"b".repeat(32)}`, kernel.identity.tenantId, m, kernel.identity.userId, "{}", "检索", "done", v1, new Date().toISOString()],
  );
  for (const id of [v1, v2]) assert.deepEqual((await inv("artifacts.citations", { artifact_version_id: id })).facts, [], id === v1 ? "检索任务生成的那版" : "助手改过的第 2 版");
  assert.equal((await inv("artifacts.citations", { artifact_version_id: other })).facts.length, 1, "不是检索记录的照常标");
});
