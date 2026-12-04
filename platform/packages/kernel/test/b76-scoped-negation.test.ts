/**
 * 第 76 批 L 回归（m25-L-2，评分 19 分未通过）：一致性核对把“只管某一事项的否定”当成整份文件的口径，报了两条必须改的假冲突，
 * 修改轮照改后运行被判“部分完成”。材料取自 m25-L-2 第一版成果原句：
 * - 提交前核对清单“规章制度版本比对”第 4 行“条件拆分”列：“源代码外发不以该版为制度依据”（2021 版没有信息安全条款，源代码外发改以劳动合同评价）；
 * - 同一份清单“核对清单”第 11 行：“主依据选2021版第5.3条第（5）项……”（旷工解除）；
 * - 答辩书：“答辩人现明确以2021版第5.3条第（5）项及劳动合同约定作为依据……”（旷工解除）。
 * 两处说的是不同的事，不是口径不一。否定写在某一事项之下的，只与提到这一事项的依据用法相比。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc, AmountRow } from "../src/services/amount-check.ts";
import * as cdc from "../src/services/cross-deliverable-check.ts";

const { checkCrossDeliverables, explainRoles } = cdc;
const selfCheck = (docs: AmountDoc[]) => (cdc as unknown as { checkDocSelfConsistency: (d: AmountDoc[]) => cdc.CrossIssue[] }).checkDocSelfConsistency(docs);

const ANSWER: AmountDoc = {
  filename: "劳动仲裁答辩书.docx",
  kind: "docx",
  paragraphs: [
    { where: "二、第一项请求 第 3 段", text: "答辩人据以评价该旷工行为的制度依据，是经职工大会讨论、与工会协商并由申请人于入职时签收的《员工手册（2021版）》第5.3条第（5）项。该项规定“连续旷工3日以上（含）或一年内累计旷工5日以上的”属于严重违反规章制度，本案连续旷工三日已满足第一项并列条件。申请人在2024年续订劳动合同时再次确认已阅知2021版手册，并同意遵守答辩人依法制定并公示的规章制度，符合《中华人民共和国劳动合同法》第四条及《最高人民法院关于审理劳动争议案件适用法律问题的解释（一）》第五十条规定的适用条件。（证据1、证据2）" },
    { where: "二、第一项请求 第 4 段", text: "解除通知虽引用《员工手册（2023版）》条号，但其所认定的旷工日期、不到岗行为及严重违纪解除理由与上述2021版规则一致。2023版前言虽载旧版同时废止，申请人在其后于2024年续订劳动合同时仍明确确认已阅知2021版手册并同意遵守依法制定、公示的规章制度。答辩人现明确以2021版第5.3条第（5）项及劳动合同约定作为依据，并非以2023版新增的累计旷工条款改变解除事实或理由。（证据1、证据2、证据8）" },
    { where: "二、第一项请求 第 5 段", text: "此外，2026年8月21日14时07分，信息安全系统记录申请人工作电脑将lq-vision-core代码库压缩包（约312MB）上传至个人百度网盘。该行为直接违反劳动合同第5.1条、第5.2条。该行为与连续旷工共同构成解除通知所载的严重违纪事实。（证据1、证据6、证据7、证据8）" },
  ],
  rows: [],
};
const CK_COLS = ["序号", "核对项", "要求", "核对方式", "依据或来源", "责任人"];
const VER_COLS = ["版本", "制定或修订程序", "公示或告知", "争议行为规定原文", "条件拆分", "本案事实是否满足", "适用时点与结论"];
const ver = (r: number, cells: string[]): AmountRow => ({ where: `规章制度版本比对 第 ${r} 行`, columns: VER_COLS, cells });
const ROW11 = "主依据选2021版第5.3条第（5）项，因该版有民主程序、签收及2024年合同再次确认；2023版未经民主程序，不作为直接依据。通知援引版本不同的风险已在正文回应。";
const checklist = (row11: string, row4Split: string): AmountDoc => ({
  filename: "提交前核对清单-澜栖智能劳动争议.xlsx",
  kind: "xlsx",
  paragraphs: [],
  rows: [
    { where: "核对清单 第 11 行", columns: CK_COLS, cells: ["10", "规章制度版本", row11, "比对结论见“规章制度版本比对”工作表；需补齐2021版完整文本及原始程序材料", "《劳动合同法》第四条；《劳动争议解释（一）》第五十条；员工手册摘录；劳动合同第6.1条；事实5至8", "人力资源部、法务部"] },
    ver(2, ["2021版", "2021年1月经职工大会讨论、与工会协商后发布", "员工2021年3月1日签收；2024年续订合同第6.1条再次确认阅知", "第5.3条第（5）项：连续旷工3日以上（含）或一年内累计旷工5日以上的", "第一支：连续旷工3日以上（含）", "是；2026年8月17日至19日连续三日，OA未完整审批且8月14日邮件否决；证据3至5", "作为旷工解除主依据；事实与解除通知相同"]),
    ver(3, ["2021版", "同上", "同上", "第5.3条第（5）项：连续旷工3日以上（含）或一年内累计旷工5日以上的", "第二支：一年内累计旷工5日以上", "否；现有记录为3日，但与第一支为选择关系，不影响第一支成立", "无需依赖第二支"]),
    ver(4, ["2021版", "同上", "同上", "无信息安全专门条款", row4Split, "上传事实由DLP证明；直接依据为劳动合同第5.1、5.2条", "不以2021版处理信息安全条款缺失问题"]),
    ver(5, ["2023版", "2023年5月18日总经理办公会审议；未提交职工代表大会或全体职工讨论，未与工会协商", "2023年5月25日企业微信发布并显示已读；未组织签收或培训", "第5.3条第（6）项：一个自然年度内累计旷工3日（含）以上的", "累计3日（含）以上", "事实数量满足，但程序要件不满足", "2026年行为发生时该版已发布；不作直接解除依据，正文说明通知条号与主依据关系"]),
  ],
});
const SCOPED = "源代码外发不以该版为制度依据";
const keys2021 = (issues: cdc.CrossIssue[], prefix: string): string[] => issues.filter((i) => i.key.startsWith(prefix) && /2021/.test(i.key)).map((i) => i.key);

test("m25-L-2：版本比对表“源代码外发不以该版为制度依据”只管源代码外发——不与核对清单、答辩书里旷工解除的 2021 版依据用法报冲突", () => {
  const docs = [ANSWER, checklist(ROW11, SCOPED)];
  const neg = explainRoles(docs).filter((r) => r.sign === "不作依据" && r.sentence.includes("源代码外发"));
  assert.equal(neg.length, 1, JSON.stringify(explainRoles(docs), null, 1));
  assert.equal(neg[0]!.scope, "源代码外发");
  assert.deepEqual(keys2021(selfCheck(docs), "self|"), [], "同一份核对清单不报自相矛盾");
  assert.deepEqual(keys2021(checkCrossDeliverables(docs), "role|"), [], "答辩书的旷工依据不与清单比出“另一份成果却写它不作为依据”");
});

test("m25-L-2 对照：同一句去掉事项（“该版不作为制度依据”）仍是整份文件的口径——照旧报、必须改", () => {
  const docs = [ANSWER, checklist(ROW11, "该版不作为制度依据")];
  assert.equal(explainRoles(docs).find((r) => r.sign === "不作依据" && r.sentence === "该版不作为制度依据")?.scope, undefined);
  const self = selfCheck(docs).filter((i) => i.key.startsWith("self|") && /2021/.test(i.key));
  assert.equal(self.length, 1);
  assert.equal(self[0]!.must, true);
  const role = checkCrossDeliverables(docs).filter((i) => i.key.startsWith("role|") && /2021/.test(i.key) && i.filename === "劳动仲裁答辩书.docx");
  assert.equal(role.length, 1);
  assert.equal(role[0]!.must, true);
});

test("m25-L-2 对照：依据用法提到了同一事项（源代码外发也以 2021 版为依据）——与“源代码外发不以该版为制度依据”相反，照旧报", () => {
  const docs = [ANSWER, checklist(`${ROW11}源代码外发亦以2021版第5.3条为依据。`, SCOPED)];
  const self = selfCheck(docs).filter((i) => i.key.startsWith("self|") && /2021/.test(i.key));
  assert.equal(self.length, 1, JSON.stringify(selfCheck(docs), null, 1));
  assert.match(self[0]!.problem, /源代码外发不以该版为制度依据/);
});

test("“就源代码外发而言，不以2021版为依据”：事项写在前一分句里同样只管这件事；“因该版未经民主程序，故不以该版为依据”不算事项", () => {
  const memo = (text: string): AmountDoc => ({ filename: "内部备忘录.docx", kind: "docx", paragraphs: [{ where: "第 2 段", text }], rows: [] });
  const a = explainRoles([ANSWER, memo("就源代码外发而言，不以《员工手册（2021版）》为依据。")]).find((r) => r.filename === "内部备忘录.docx" && r.sign === "不作依据");
  assert.equal(a?.scope, "源代码外发");
  const b = explainRoles([ANSWER, memo("因《员工手册（2021版）》第8条未经公示，故不以该条为依据。")]).find((r) => r.filename === "内部备忘录.docx" && r.sign === "不作依据");
  assert.ok(b, "否定照常认出");
  assert.equal(b!.scope, undefined);
  const c = explainRoles([ANSWER, memo("在本案中，答辩人不以《员工手册（2021版）》为依据。")]).find((r) => r.filename === "内部备忘录.docx" && r.sign === "不作依据");
  assert.ok(c);
  assert.equal(c!.scope, undefined, "“本案”“答辩人”是泛指，不是事项");
});
