/**
 * 第 74 批真实端到端验收 A P1-1（FX6）：材料《云栖-海岳采购合同及履约情况说明》里“仓库管理员赵丽娟（以下简称“赵姐”）”“业务员孙浩然”
 * “采购部 王晓雯”以真名发给了模型，二次检测也是空的；“法定代表人：陈思远”“证人周卫东（……以下简称“老周”）”换成了代号。
 * 根因：角色词表只有诉讼、合同与公司治理角色，没有岗位与部门（自第一版起如此，不是回退）；简称定义只对已知当事人学别名。
 * 修法：职务、岗位、部门称谓后的姓名（比角色词收得严）、“全名（以下简称“X姐 / 老X”）”的同姓绑定；不确定的列为疑似姓名（job_title）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MatterTokenizer, findTokens, recognizeNames, suspectedNames } from "../src/index.ts";

const KEY = Buffer.alloc(32, 74);
const tz = () => new MatterTokenizer({ matterKey: KEY });
const tok = (s: string) => tz().tokenize(s).text;
const names = (s: string) => [...recognizeNames(s)].sort();
const jobSuspects = (s: string) => suspectedNames(tz().tokenize(s).text).filter((x) => x.cue === "job_title").map((x) => x.value);

// 验收原材料（research/2026-11-28-V48-团队协作闭环与离所交接/evidence/qa-a/materials/ 的同一份文本；人物与公司均为虚构）
const MATERIAL = fileURLToPath(new URL("./fixtures/b74-yunqi-haiyue-material.txt", import.meta.url));

test("验收原材料：八处自然人（含“赵姐”“老周”）全部换成代号；公司名称保留；二次检测无残留", () => {
  const text = readFileSync(MATERIAL, "utf8");
  const r = tz().tokenize(text);
  for (const n of ["陈思远", "林国栋", "周卫东", "老周", "赵丽娟", "赵姐", "孙浩然", "王晓雯"]) assert.ok(!r.text.includes(n), `${n} 仍以原文出现`);
  assert.ok(r.text.includes("杭州云栖新材料有限公司") && r.text.includes("宁波海岳贸易有限公司"), "机构名称按设计保留");
  assert.deepEqual(suspectedNames(r.text), []);
  // 同一人同一代号：孙浩然两处、赵姐两处
  const values = new Map(r.entries.map((e) => [e.value, e.token]));
  assert.equal(r.text.split(values.get("孙浩然")!).length - 1, 2);
  assert.equal(r.text.split(values.get("赵姐")!).length - 1, 2);
});

test("职务、岗位、部门称谓之后的姓名：各种右边界", () => {
  const cases: [string, string[]][] = [
    ["甲方仓库管理员赵丽娟负责现场签收。", ["赵丽娟"]],
    ["当场向乙方业务员孙浩然电话核实，孙浩然未否认。", ["孙浩然"]],
    ["履约情况说明（甲方采购部 王晓雯 整理，2026 年 9 月 10 日）", ["王晓雯"]],
    ["会计王磊签字确认。", ["王磊"]],
    ["出纳：李慧敏，", ["李慧敏"]],
    ["门卫张伟称当天没有车辆进出。", ["张伟"]],
    ["致澄远集团法务部赵启明总监", ["赵启明"]],
    ["请转给财务陶敏看，一审判决刚收到。", ["陶敏"]],
    ["用律所管理员张明登录。", ["张明"]],
    ["部门负责人王磊当日 18:22 点击同意", ["王磊"]],
    ["业务员方承泽，", ["方承泽"]],
    ["乙方司机刘建国当场表示货已卖给别人。", ["刘建国"]],
  ];
  for (const [s, want] of cases) assert.deepEqual(names(s), want, s);
  // 同一份材料里此后没有上下文的出现也换
  const out = tok("乙方业务员孙浩然电话核实。经核，孙浩然未否认，孙浩然的微信也有记录。");
  assert.doesNotMatch(out, /孙浩然/, out);
  assert.equal(findTokens(out).length, 1, out);
});

test("“全名（以下简称“X姐 / 老X / 小X”）”：简称与括号前的全名同姓时绑定；简称在同一事项后续文字里也换", () => {
  for (const s of [
    "张建华（以下简称“老张”）于 2026 年 3 月入职。老张称当时没有签合同。",
    "周卫东（甲方原物流主管，以下简称“老周”）称：货已卖给别人。",
    "王丽娟（下称‘王姐’）负责对账，王姐于次日回复。",
    "李明（以下简称“小李”）",
  ]) {
    const out = tok(s);
    assert.doesNotMatch(out, /张建华|老张|周卫东|老周|王丽娟|王姐|李明|小李/, out);
  }
  const t = tz();
  t.tokenize("仓库管理员赵丽娟（以下简称“赵姐”）负责现场签收。");
  const later = t.tokenize("4. 赵姐于 2026 年 7 月 20 日签收 12 吨。").text;
  assert.doesNotMatch(later, /赵姐/, "已识别的姓氏 + 称谓（赵姐 ↔ 赵丽娟）在后续文字里也换");
});

test("简称不是同姓昵称、或括号前不是姓名：不绑定", () => {
  for (const s of [
    "杭州云栖新材料有限公司（以下简称“云栖”）",
    "宁波海岳贸易有限公司（以下简称“海岳”）",
    "原告王某（以下简称“老王”）",
    "《中华人民共和国民法典》（以下简称“民法典”）",
    "张建华（以下简称“老李”）",
  ]) assert.deepEqual(names(s), [], s);
});

test("误报：职务后接普通词、动词、机构名、地名、法条名，职务本身", () => {
  const negatives = [
    // 职务本身、职务后接普通名词与动词
    "乙方业务员负责签收。", "业务员提成按月结算。", "业务员工资另行约定。", "业务员管理办法第三条", "仓库管理员应当当场清点。", "会计核算按准则执行。",
    "司机师傅说路上堵车。", "采购部门负责人签字。", "管理员权限由系统分配。", "管理员成功登录后修改密码。", "会计查明，", "管理员任意修改记录。",
    "发给本人而非管理员明文。", "工作人员陈述，", "会计确认后付款。", "主管部门已备案。", "财务费用由甲方承担。", "财务管理制度", "财务明细见附件。",
    "职员明确表示不同意。", "业务员向客户推销。", "会计应当如实记账。", "乙方司机曾表示货已卖出。", "主管全面负责。", "业务员乐意配合。",
    "出纳和会计不得由一人兼任。", "门卫室在东侧。", "保安公司派员值守。",
    // 机构名与地名
    "会计师事务所出具审计报告。", "公司机构设置另行规定。", "确保安全生产。", "司法务必公正。", "业务员张家港市华盛贸易有限公司", "采购部宁波分公司",
    "会计杭州分所", "司机江苏常州人", "销售部金华市场",
    // 法条名、文件名
    "依据《会计法》第十条", "《会计基础工作规范》", "财务会计报告", "人事部门规章",
  ];
  for (const s of negatives) {
    assert.deepEqual(names(s), [], s);
    assert.equal(tok(s), s, s);
  }
});

test("二次检测（job_title，中档）：规则拿不准的列为疑似姓名，而非直接放过", () => {
  assert.deepEqual(jobSuspects("08-21 门卫刘海代签、次日微信确认入库。"), ["刘海"]);
  assert.deepEqual(jobSuspects("法律科技委员会主任卫新明确表示同意。"), ["卫新"]);
  // 词头型姓氏的两字名：规则不认（“业务员方明”与“业务员方面”难分），列为疑似
  assert.deepEqual(names("业务员方明，"), []);
  assert.deepEqual(jobSuspects("业务员方明，"), ["方明"]);
  // 已换成代号的、常用词与地名不提示
  assert.deepEqual(jobSuspects("乙方业务员孙浩然电话核实。"), []);
  for (const s of ["管理员任意修改记录。", "保安黄山景区值守。", "会计查明，", "业务员提成按月结算。", "司机师傅说路上堵车。"]) assert.deepEqual(jobSuspects(s), [], s);
});

test("只收紧：原有角色词、称谓与当事人词典的识别不变", () => {
  assert.deepEqual(names("法定代表人：陈思远"), ["陈思远"]);
  assert.deepEqual(names("证人周卫东（甲方原物流主管，以下简称“老周”）称"), ["周卫东"]);
  assert.deepEqual(names("被告王明，男，汉族"), ["王明"]);
  const t = new MatterTokenizer({ matterKey: KEY, parties: [{ name: "赵丽娟", kind: "person", aliases: ["赵姐"] }] });
  assert.doesNotMatch(t.tokenize("赵姐于 7 月 20 日签收，赵丽娟在场。").text, /赵姐|赵丽娟/);
});
