/**
 * 第 76 批 L 回归（审合同三卡 L-cr2、L-cr4、L-cr5 独立评分都报）：给客户法务看的《审查意见书》写了“本所覆盖层”，L-cr4 还有“文本快照”。
 * 出处是审合同方法的输出规格——“审查范围与覆盖说明：……是否适用本所覆盖层”——内部叫法被当成意见书要写的一项。
 * 改为：方法只叫写“本所审查规则”且没有的不写；交付前检查把这类内部叫法当系统用语报出。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkDeliverable } from "../src/services/deliverable-check.ts";
import { calcLedgerScenarios, type LedgerParams } from "../src/tools/tools/ledger.ts";
import { ledgerWorkbook } from "../src/tools/tools/ledger-table.ts";

const SKILL = new URL("../../../content/skills/contract-review/SKILL.md", import.meta.url);

test("交付前检查：意见书里的“本所覆盖层”“文本快照”报为系统内部用语；“本所审查规则”不报", () => {
  // 原句取自 L-cr2 第一轮《审查意见书（内部稿）》第一节
  const bad = checkDeliverable("审查意见书（内部稿）-会员数据平台技术服务合同", [
    { heading: "一、审查范围与覆盖说明", paragraphs: ["我方立场为甲方（委托方），审查版本为数衡云智提供稿；本次未适用本所覆盖层。", "对方回稿以文本快照方式读入，附件三未提供。"] },
  ]);
  const hits = bad.issues.filter((i) => /覆盖层|快照/.test(i.text ?? "") || /覆盖层|快照/.test(JSON.stringify(i)));
  assert.ok(hits.length >= 2, JSON.stringify(bad.issues, null, 1));
  assert.ok(hits.every((i) => /本所审查规则|材料名称/.test(i.fix)), JSON.stringify(hits));
  const good = checkDeliverable("审查意见书（内部稿）-会员数据平台技术服务合同", [
    { heading: "一、审查范围与覆盖说明", paragraphs: ["我方立场为甲方（委托方），审查版本为数衡云智提供稿；适用本所审查规则第 3、7 条。附件三未提供。"] },
  ]);
  assert.equal(good.issues.some((i) => /覆盖层|快照/.test(JSON.stringify(i))), false, JSON.stringify(good.issues));
});

test("审合同方法的输出规格不再要求写“是否适用本所覆盖层”；内部叫法注明成果里怎么称呼", () => {
  const s = readFileSync(SKILL, "utf8");
  const spec = s.slice(s.indexOf("## 5. 输出规格"));
  assert.ok(spec.length > 100);
  assert.equal(/覆盖层/.test(spec), false, "输出规格（意见书、清单要写的内容）里没有“覆盖层”");
  assert.match(s, /成果里称“本所审查规则”，不写文件名或“覆盖层”这类内部叫法/);
  assert.match(s, /没有本所规则的不写这一项/);
});

test("递交文书里的自我声明（m25-L-1、m25-L-2 答辩书原句）报出；内部核对清单与正常说法不报", () => {
  const leak = [
    "答辩人对OA审批链原件尚在调取中，并将在实际完成后提交真实形成的OA审批记录。",
    "如仲裁委要求，答辩人将依法补正并另行提交实际形成的书面材料。",
  ];
  const filed = checkDeliverable("劳动仲裁答辩书", [{ heading: "三、答辩意见", paragraphs: leak }]);
  const hits = filed.issues.filter((i) => /自我声明/.test(i.fix));
  assert.equal(hits.length, 2, JSON.stringify(filed.issues, null, 1));
  const internal = checkDeliverable("提交前核对清单-澜栖劳动争议", [{ heading: "补证", paragraphs: leak }]);
  assert.equal(internal.issues.some((i) => /自我声明/.test(i.fix)), false, "内部核对清单可以写补交安排");
  const normal = checkDeliverable("劳动仲裁答辩书", [{ heading: "三、答辩意见", paragraphs: ["申请人2026年8月实际形成的加班时长为12小时，已按考勤台账支付加班费。（证据3）"] }]);
  assert.equal(normal.issues.some((i) => /自我声明/.test(i.fix)), false);
});

test("劳动仲裁方法写明工作边界不写进文书", () => {
  const s = readFileSync(new URL("../../../content/skills/labor-arbitration-draft/SKILL.md", import.meta.url), "utf8");
  assert.match(s, /这是你的工作边界，不写进文书/);
});

test("《计算明细》里不出现工具参数的说法（m05、m08 评分：“按最后履行日给的……”“这之后按最后一次报价计”“需要：……”原样进了表）", () => {
  const list: LedgerParams[] = [
    { name: "口径一", as_of: "2026-11-30", accrual: "penalty", allocation: "principal_only", debts: [{ label: "验收款", amount_yuan: 810_000, accrue_from: "2025-12-04" }], payments: [{ date: "2025-12-26", amount_yuan: 300_000 }], rate: { kind: "daily", per_10k: 5 } },
    { name: "口径二", as_of: "2026-11-30", debts: [{ label: "借款", amount_yuan: 100_000, accrue_from: "2026-05-01", rate: { kind: "lpr_times", multiple: 1.5 } }] },
  ];
  const { params, results } = calcLedgerScenarios(list);
  const text = ledgerWorkbook(params, results).flatMap((sh) => sh.rows.flat()).filter((c) => typeof c === "string").join("\n");
  assert.match(text, /起算：以履行期限届满日计的，自届满次日起算/);
  assert.match(text, /LPR 报价核至 \d{4}-\d{2}-\d{2}，此后期间暂按该日前最后一次公布的报价计算/);
  assert.match(text, /测算调减参照值尚需：违约造成损失的证据/);
  assert.equal(/给的|这之后|没有收录|。需要：/.test(text), false, text.split("\n").filter((l) => /给的|这之后|没有收录|。需要：/.test(l)).join(" / "));
});

test("节标题跳号而中间几部分写成了正文段落（m25-L-2 答辩书：只有“一、”“六、”是节标题）：报出是哪几段、要改成节标题；真跳号照旧报“不连续”", async () => {
  const { headingNumberIssues } = await import("../src/services/deliverable-check.ts");
  const stray = headingNumberIssues([
    { heading: "一、程序意见", paragraphs: ["申请人的仲裁请求已超过时效。", "二、第一项请求：申请人连续旷工三日并擅自外发源代码", "答辩人依据……", "三、第二项请求：加班费已足额支付", "四、第三项请求：扣款有依据", "五、第四项请求：年休假工资已结清"] },
    { heading: "六、第五项请求：竞业限制补偿已按月支付", paragraphs: ["……"] },
  ]);
  assert.equal(stray.length, 1);
  assert.match(stray[0]!.fix, /写成了正文段落、没有用节标题/);
  assert.match(stray[0]!.fix, /“二、第一项请求：申请人连续旷工三……”/);
  assert.match(stray[0]!.fix, /“五、第四项请求：年休假工资已结清……”/);
  const gap = headingNumberIssues([{ heading: "一、事实", paragraphs: ["……"] }, { heading: "三、理由", paragraphs: ["……"] }]);
  assert.equal(gap.length, 1);
  assert.match(gap[0]!.fix, /节标题序号不连续（上一个是第 1 部分）/);
});

test("第三轮评分：“覆盖规则”与“代号按原文保留”也报为内部用语（原句取自 L-cr3、L-cr6、L-cr1 第三轮意见书）", () => {
  const c = checkDeliverable("审查意见书（内部稿）-商铺租赁合同", [
    { heading: "一、审查范围", paragraphs: ["本次审查无适用的特别覆盖规则。", "本次未适用本所覆盖规则。", "法定代表人代号按原文保留，导出时还原。"] },
  ]);
  const terms = c.issues.filter((i) => i.kind === "internal_term").map((i) => i.text);
  assert.ok(terms.filter((t) => /覆盖规则/.test(t ?? "")).length === 2, JSON.stringify(terms));
  assert.ok(terms.some((t) => /代号按原文保留/.test(t ?? "")), JSON.stringify(terms));
  const ok = checkDeliverable("审查意见书（内部稿）-商铺租赁合同", [{ heading: "一、审查范围", paragraphs: ["适用本所审查规则第 2 条。承租人的保险须覆盖第三者责任。", "本条应覆盖规则变更后的情形。"] }]);
  assert.equal(ok.issues.filter((i) => i.kind === "internal_term").length, 0, JSON.stringify(ok.issues));
});
