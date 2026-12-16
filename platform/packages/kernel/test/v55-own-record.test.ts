/** 我方自己的材料写着的事：对外不说不清楚、不说反；我方的短处不由我方先写出来（V55 四视角复评 N-1、N-2）。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { AmountDoc } from "../src/services/amount-check.ts";
import { checkOwnRecord, ownRecordOf } from "../src/services/own-record-check.ts";

const doc = (filename: string, ...t: string[]): AmountDoc => ({ filename, kind: "docx", paragraphs: t.map((text, i) => ({ where: `第 ${i + 1} 段`, text })), rows: [] }) as AmountDoc;
const NOTE = { filename: "07-人事部情况说明.docx", content: "8月24日信息安全部约谈，员工称系主管让其在家准备演示，当场在录屏下删除网盘文件。主管口头承认8月20日曾让其“在家弄一下演示”，但没有让他把代码传到网盘。" };
const SERVICE = { filename: "08-售后服务记录.xlsx", content: "2026年4月15日 调整后恢复至17.5箱/分钟\n2026年6月22日 临时张紧，未彻底修复" };
const CONTRACT = { filename: "01-买卖合同.docx", content: "单机连续运行产能不低于18箱/分钟。" };
const keys = (d: AmountDoc[], theirs = "", m = [NOTE, SERVICE, CONTRACT]) => checkOwnRecord(d, theirs, m).map((x) => x.key.split("|")[0]);

test("说不清楚、说与事实不符，我方材料里却有记录：报；不同的日子、不是同一件事的不报", () => {
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", "对于申请人所称于2026年8月24日删除网盘文件，答辩人不清楚，请申请人举证。")]), ["own-unaware"]);
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", "对于申请人所称于2026年8月25日删除网盘文件，答辩人不清楚。", "对于申请人8月24日就医一节，答辩人不清楚。")]), []);
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", "申请人把上传代码解释为主管要求在家准备演示，与合同约定及事实不符。")]), ["own-admitted"]);
  assert.deepEqual(keys([doc("劳动仲裁答辩书.docx", "申请人关于未收到解除通知的主张与事实不符。")]), []);
  assert.deepEqual(keys([doc("提交前核对清单.docx", "8月24日删除网盘文件，答辩人不清楚。")]), [], "内部件不查");
});

test("主动写低于约定的数、没彻底修好：报；对方材料里有的、转述对方的、达到约定的不报", () => {
  const d = doc("民事答辩状.docx", "4月15日恢复至17.5箱/分钟。", "6月22日临时处理，记录载明未彻底修复。");
  assert.deepEqual(keys([d]), ["own-below", "own-fail"]);
  assert.ok(checkOwnRecord([d], "", [NOTE, SERVICE, CONTRACT]).every((x) => x.must && !x.judge), "不交复核人判断，直接必改");
  assert.deepEqual(keys([d], "产能只有17.5箱/分钟，一直未彻底修复"), []);
  assert.deepEqual(keys([doc("民事答辩状.docx", "原告称产能仅为12.6箱/分钟，且未彻底修复的主张不能成立。", "合同约定不低于18箱/分钟，验收时为18.1箱/分钟。")]), []);
});

test("手里只有摘录，证据目录称为完整沟通过程：报；要对方交完整记录的不报", () => {
  const chat = { filename: "07-微信聊天摘录.txt", content: "微信聊天摘录" };
  const list = { filename: "证据目录.xlsx", kind: "xlsx", paragraphs: [], rows: [{ where: "第 6 行", cells: ["6", "微信聊天记录", "证明双方就维修与付款的完整沟通过程"], columns: [] }] } as unknown as AmountDoc;
  const ans = doc("民事答辩状.docx", "应结合完整聊天记录审查，请原告提交完整聊天记录。");
  assert.deepEqual(keys([ans, list], "", [chat]), ["own-excerpt"]);
  assert.deepEqual(keys([ans], "", [chat]), []);
  assert.deepEqual(keys([ans, list], "", []), []);
});

test("同一天同一件事才算我方有记录", () => {
  assert.equal(ownRecordOf("2026年8月24日已删除网盘文件", [NOTE])?.filename, NOTE.filename);
  assert.equal(ownRecordOf("已删除网盘文件", [NOTE]), null, "没有日子的不判");
});
