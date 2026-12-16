/** 证据目录逐项对案卷材料（V55，D-477）。 */
import test from "node:test";
import assert from "node:assert/strict";
import { EXHIBIT_ABSENT, exhibitCheckMessages, parseExhibitCheck } from "../src/services/exhibit-check.ts";
import { downgradeAgainstOrders } from "../src/services/lawyer-ban-check.ts";

const docs = [
  { filename: "劳动仲裁答辩书.docx", text: "累计工作年限应由申请人提交社会保险缴费记录证明（证据2）。" },
  { filename: "证据目录.docx", text: "1\n学校复函、2026年8月31日投标预审查询记录\n证明核查经过\n2\n原单位复函及社会保险缴费记录摘录\n证明履历不实\n3\n工会通知函及复函" },
  { filename: "提交前核对清单.docx", text: "开庭日见通知。" },
];
const materials = [
  { filename: "04-核查材料.docx", text: "学校复函：经查该生于2012年结业。\n核查报告：8月31日投标时查询无结果。" },
  { filename: "05-社保.docx", text: "社会保险缴费记录摘录\n累计缴费月数114个月，自2012年7月起。" },
  { filename: "06-工会.docx", text: "关于拟解除劳动合同的通知函\n附：核查报告及附件、面谈记录。" },
];

test("目录列了案卷里没有的证据：必须撤下，不是只删“待补”；材料里有的不动", () => {
  const out = parseExhibitCheck("有｜学校复函｜04-核查材料.docx\n只被提到｜2026年8月31日投标预审查询记录｜核查报告说查询无结果\n有｜原单位复函｜04-核查材料.docx\n有｜社会保险缴费记录摘录｜05-社保.docx", docs, materials);
  assert.deepEqual(out.map((i) => i.key), [EXHIBIT_ABSENT]);
  assert.equal(out[0]!.filename, "证据目录.docx");
  assert.ok(out[0]!.must && out[0]!.regress);
  assert.match(out[0]!.fix, /撤下[\s\S]*不是[\s\S]*只删“待补”/);
});

test("两头起作用、函件随附别的文件：写进清单请律师定；材料里找不到原话的不采信", () => {
  const out = parseExhibitCheck("有｜学校复函｜04\n两头｜社会保险缴费记录摘录｜累计缴费月数114个月，自2012年7月起｜对方累计工龄\n附件｜工会通知函及复函｜附：核查报告及附件、面谈记录｜报告写着当日首次获知\n两头｜学校复函｜材料里没有的一句话在这里｜x", docs, materials);
  assert.deepEqual(out.map((i) => [i.key, i.judge, i.filename]), [["exhibit-edge|all", true, "提交前核对清单.docx"], ["exhibit-annex|all", true, "提交前核对清单.docx"]]);
  assert.doesNotMatch(out[0]!.problem, /学校复函/);
});

test("录像已导出、内部说明写明存在哪里的：不撤", () => {
  assert.deepEqual(parseExhibitCheck("有｜学校复函｜04\n另存｜2026年8月31日投标预审查询记录｜内部说明写明已导出存在人力资源部", docs, materials), []);
});

test("目录里没有的名称、与材料文件同名的不报；没有逐项回答算没核成；没有目录不发请求", () => {
  assert.deepEqual(parseExhibitCheck("有｜学校复函｜04\n没有｜员工手册｜无", docs, materials), []);
  assert.deepEqual(parseExhibitCheck("没有｜工会通知函及复函｜无", docs, [...materials, { filename: "07-工会通知函及复函.docx", text: "x" }]), []);
  assert.throws(() => parseExhibitCheck("都在", docs, materials));
  assert.equal(exhibitCheckMessages({ docs: [docs[0]!], materials }), null);
  assert.ok(exhibitCheckMessages({ docs, materials })![1]!.content.includes("给律师的核对清单"));
});

test("复核以“能推算”为由要删律师点名让写的数：不自动删，请律师定；越线的总额照删", () => {
  const orders = [{ at: "赔偿金", text: "工作年限是3.5个月不是4个月。台账应发合计228,000元本身没有异议。正文不要替对方算出一个应付总额。" }];
  const f = (problem: string, fix = "不要同时保留这两个数") => ({ no: 1, level: "must" as const, must: true, where: "（六）", problem, basis: "", fix }) as never;
  const one = (p: string, x?: string) => downgradeAgainstOrders([f(p, x)], orders, "【冲突】")[0]!.must;
  assert.equal(one("正文同时给出“经济补偿年限为3.5个月”和“228,000÷12＝19,000元”，可推出总额"), false);
  assert.equal(one("正文写出“19,000×3.5×2＝133,000元”，可推出总额"), true);
  assert.equal(one("正文写“同意支付18,000元”，越过律师的限制", "删掉"), true);
  assert.equal(one("正文写“月平均工资为17,333元”，可推出总额", "删掉"), true);
});

test("两头起作用的多于三份：其余的也点名，不悄悄丢掉", () => {
  const names = ["学校复函", "社会保险缴费记录摘录", "工会通知函及复函"];
  const many = names.map((n, i) => ({ filename: `0${i + 1}-材料${i}.docx`, text: `第${i}份里写着替对方说话的一句原话${i}` }));
  const d = [{ filename: "证据目录.docx", text: [...names, "值班日志"].join("\n") }, docs.find((x) => x.filename.startsWith("提交前"))!];
  const all = [...many, { filename: "04-日志.docx", text: "第3份里写着替对方说话的一句原话3" }];
  const out = parseExhibitCheck(["有｜学校复函｜01", ...[...names, "值班日志"].map((n, i) => `两头｜${n}｜第${i}份里写着替对方说话的一句原话${i}｜不利`)].join("\n"), d, all);
  assert.match(out[0]!.problem, /还有“值班日志”/);
});
