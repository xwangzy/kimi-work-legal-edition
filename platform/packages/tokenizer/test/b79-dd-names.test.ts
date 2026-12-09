/**
 * 第 79 批：尽调材料里的姓名与住址（两套真实尽调案例 47 页双人独立标注，κ 0.989；自然人提及召回 23.4% → 93.8%、人级泄露 77.8% → 3.7%，
 * 替换精确率 100%；同一批规则在法规库 4,719 条与方法正文、评测材料上新旧对照，新增认出 0 个）。用例全部虚构。
 * - 股东会 / 董事会决议：任免动词或职务在左、“为 + 职务 / 担任 / 辞去 / 职务 / 先生”在右；
 * - 签字栏一串空格分隔的姓名；“由某某负责”；英文“Signed by:”；
 * - 扫描件表格（“格 | 格 | 格”，两头没有竖线）：长表头格尾是“姓名”、对方户名、岗位列旁边一列；表中夹一行小计；
 * - 折在两行的姓名与住址；“楼-单元-室”写法的门牌。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { MatterTokenizer, joinWrappedLines } from "../src/index.ts";

const people = (s: string) => new MatterTokenizer({ matterKey: Buffer.alloc(32, 7) }).tokenize(s).entries.filter((e) => e.category === "person").map((e) => e.value).sort();
const out = (s: string) => new MatterTokenizer({ matterKey: Buffer.alloc(32, 7) }).tokenize(s).text;

test("决议里的任免：左边任免动词或职务、右边职务或辞去 / 担任 / 先生", () => {
  assert.deepEqual(people("1. 选举柯明远为董事长，免去祁晓峰董事长职务；"), ["柯明远", "祁晓峰"]);
  assert.deepEqual(people("2. 免去詹心经理职务，聘任柯明远为经理。"), ["柯明远", "詹心"]);
  assert.deepEqual(people("会议由公司董事长祁向东先生主持。"), ["祁向东"]);
  assert.deepEqual(people("同意原董事蔺晗辞去董事职务，同意栾声淦担任监事一职。"), ["栾声淦", "蔺晗"]);
  assert.deepEqual(people("2017年2月20日，甲公司批准邬长山辞职。"), ["邬长山"]);
  // “蔺晗辞去”不再读成“蔺晗辞”（送出去的是“〔自然人〕去董事职务”）
  assert.match(out("同意原董事蔺晗辞去董事职务"), /〕辞去董事职务/);
});

test("签字栏、由某某负责、英文签署", () => {
  assert.deepEqual(people("董事签字：\n柯明远 孙屹 石培军 任悦亮 汪娇燕"), ["任悦亮", "孙屹", "柯明远", "汪娇燕", "石培军"]);
  assert.deepEqual(people("本案秘书工作由简丹负责。"), ["简丹"]);
  assert.deepEqual(people("Signed by: Tan Wei\nPartner"), ["Tan Wei"]);
});

test("扫描件表格：长表头、对方户名、岗位列旁一列、表中夹小计行", () => {
  const holders = "股东（发起人）、外国投资者 名称或姓名 | 国别（地区） | 证件类型 | 出资比例\n某某科技有限公司 | 中国 | 营业执照 | 80%\n屈雁秋 | 中国 | 居民身份证 | 10%\n梁远 | 中国 | 居民身份证 | 10%";
  assert.deepEqual(people(holders), ["屈雁秋", "梁远"]);
  const bank = "日期 | 摘要 | 对方户名 | 金额\n12-24 | 报销 | 晏帅文 | 100.00\n12-25 | 货款 | 某某机械设备有限公司 | 960.00";
  assert.deepEqual(people(bank), ["晏帅文"]);
  const staff = "模块 | 岗位 | 名称 | 月人天数\nPMO | 项目经理 | 韦一铭 | 21\nMDM | 数据顾问 | 杜炜 | 21\n现场人天汇总：42\nABAP | 技术顾问 | 伍家超 | 远程";
  assert.deepEqual(people(staff), ["伍家超", "杜炜", "韦一铭"]);
});

test("折在两行的姓名与住址；楼-单元-室门牌", () => {
  const t = "被告于2017年1月18日向原告时任法定代表人邰\n立仁发送邮件，称双方签订的合同终止。同日，邰立仁回复：好。";
  assert.deepEqual(people(t), ["邰立仁"]);
  assert.doesNotMatch(out(t), /立仁/);
  assert.equal(joinWrappedLines("短行\n下一行"), "短行\n下一行");
  const a = out("出生日期 1980年3月12日\n住址 河东市青山区白杨道新\n星城3-2-402\n公民身份号码");
  assert.match(a, /住址 河东市青山区〔地址·[0-9A-Z]+〕\n公民身份号码/);
});

test("反例：不是姓名、不是住址的不换", () => {
  for (const s of ["同意由双方协商确定。", "由公司负责组织实施。", "由甲方负责验收。", "选举产生董事会。", "同意公司为董事提供担保。", "董事签字：\n（盖章）", "整改建议写对应发现 / 整改事项 / 由谁完成 / 交割前", "合同编号HT-2021-001，签约期间2021-12-20 至 2022-01-05"]) {
    assert.deepEqual(people(s), [], s);
    assert.doesNotMatch(out(s), /〔地址/, s);
  }
});
