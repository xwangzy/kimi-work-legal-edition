/**
 * 第 76 批第四轮重跑的独立评分（L-cr4 18、m25-L-1 18、m25-L-2 18、m08 21）指出的交付前检查问题，材料都是本轮成果原句：
 * - 方法要求写“核验状态”列与“法律依据与核验状态”一节，检查却把这一列、这一节里的“来源与适用版本已核，原文已对照”报成内部用语
 *   （L-cr4 37 条、m08 14 条），白耗一轮修改；m08 改完丢了“支持与否待律师确认”。
 * - 漏报：答辩书标题“截至分析日”，意见书“未发现识别不全提示”“法律依据不存在核验拦截”，核对清单“任务说明亦采用该日”；
 *   答辩书“已决定立即按真实日期补正通知”“按照实际办理日期落实工会通知”（方法的工作要求换了说法进文书）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDeliverable } from "../src/services/deliverable-check.ts";

const kinds = (c: ReturnType<typeof checkDeliverable>, kind: string) => c.issues.filter((i) => i.kind === kind);
const STATUS = "来源与适用版本已核，原文已对照";
const COLS = ["序号", "条款", "问题与影响", "依据（法名·条号）", "核验状态", "需客户决定"];

test("“核验状态”列、“法律依据与核验状态”一节里的核验状态不报；写进别的列与正文段落照旧报", () => {
  const table = checkDeliverable("问题清单-栖桐智能增资协议", [
    { heading: "问题清单", paragraphs: [], table: { columns: COLS, rows: [["7", "第11.3款", "赔偿上限过低", "《中华人民共和国民法典》第五百八十四条", STATUS, "是"]] } },
  ], { table: true });
  assert.deepEqual(kinds(table, "internal_term"), [], JSON.stringify(table.issues));
  const wrongCol = checkDeliverable("问题清单-栖桐智能增资协议", [
    { heading: "问题清单", paragraphs: [], table: { columns: COLS, rows: [["7", "第11.3款", `赔偿上限过低（${STATUS}）`, "《中华人民共和国民法典》第五百八十四条", "", "是"]] } },
  ], { table: true });
  assert.ok(kinds(wrongCol, "internal_term").length >= 1);

  const opinion = (heading: string) => checkDeliverable("审查意见书（内部稿）-栖桐智能增资协议", [
    { heading, paragraphs: [`《中华人民共和国公司法》第二百二十七条：${STATUS}，用于问题3。`] },
  ]);
  assert.deepEqual(kinds(opinion("七、法律依据与核验状态"), "internal_term"), []);
  assert.ok(kinds(opinion("四、逐条意见"), "internal_term").length >= 1);
});

test("“分析日”“识别不全提示”“核验拦截”“任务说明”报内部用语；“分析截止日”“工作任务说明书”不报", () => {
  const answer = checkDeliverable("劳动仲裁答辩书", [{ heading: "（六）第五项请求：仅认可截至分析日已到期的9月部分2,166.67元", paragraphs: ["答辩人认可9月部分。"] }]);
  assert.ok(kinds(answer, "internal_term").some((i) => i.text.includes("分析日")), JSON.stringify(answer.issues));
  const opinion = checkDeliverable("审查意见书（内部稿）-栖桐智能增资协议", [{
    heading: "一、审查对象",
    paragraphs: [
      "目标公司律师在我方v1基础上修订。本次仅收到该份文件，已读取全部正文及文件列明的6处修订痕迹，未发现识别不全提示。",
      "所有问题均已提出首选处理方案，法律依据不存在核验拦截或无法核实的情形。",
    ],
  }]);
  const t = kinds(opinion, "internal_term").map((i) => i.text).join("|");
  assert.match(t, /识别不全提示/);
  assert.match(t, /核验拦截/);
  const ck = checkDeliverable("提交前核对清单-锐川公司诉恒岳公司", [{ heading: "核对清单", paragraphs: [], table: { columns: ["序号", "核对项", "当前状态"], rows: [["2", "上诉期", "11月4日电子送达并当日查阅，任务说明亦采用该日"]] } }], { table: true });
  assert.ok(kinds(ck, "internal_term").some((i) => i.text.includes("任务说明")), JSON.stringify(ck.issues));
  const fine = checkDeliverable("规章制度审查意见", [{ heading: "一、前提", paragraphs: ["分析截止日为2026年11月9日。申请人的岗位职责见《工作任务说明书》。"] }]);
  assert.deepEqual(kinds(fine, "internal_term"), [], JSON.stringify(fine.issues));
});

test("答辩书里“按真实日期补正”“按照实际办理日期落实”报自我声明；“按实际发生日期计算”不报", () => {
  const a = checkDeliverable("劳动仲裁答辩书", [{
    heading: "二、程序异议",
    paragraphs: [
      "针对申请人提出的工会程序异议，答辩人区分实体违纪事由与通知程序，并已决定立即按真实日期补正通知、研究工会意见及保存处理记录。",
      "依照《中华人民共和国劳动合同法》第四十三条，按照实际办理日期落实工会通知、意见研究与书面反馈程序，并依实际完成情况提交相应记录。",
      "加班费按实际发生日期逐日计算。",
    ],
  }]);
  const self = a.issues.filter((i) => i.kind === "note_to_lawyer" && /日期/.test(i.text));
  assert.equal(self.length, 2, JSON.stringify(a.issues));
});
