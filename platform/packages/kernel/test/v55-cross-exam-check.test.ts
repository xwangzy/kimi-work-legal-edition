/** V55 真实复验 m13：质证意见三处连续三轮没被拦住的毛病，由程序查出并作为“必须改”交回。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkClaimedEvidence, checkCrossExam, checkPrincipal, checkOwnBelow, checkLaborAnswer, checkLateNotice, checkWhoseClaim, checkMixedNames, checkTwiceTold, checkSelfLimit, noticeBases, theirsOnly } from "../src/services/cross-exam-check.ts";
import { checkAfterItself, checkFilingForm, checkInternalCited, checkJurisdictionSide, checkOwnWords, repealedRulesIn } from "../src/services/filing-form-check.ts";
import { checkUnseenClaims } from "../src/services/unseen-claim-check.ts";
import { checkReviewOpinion } from "../src/services/review-opinion-check.ts";
import { checkOutlineBasis } from "../src/services/outline-basis-check.ts";
import { checkDeliverable, leftoverWording } from "../src/services/deliverable-check.ts";
import { blocksOfSections, blocksOfSheets, type AmountDoc } from "../src/services/amount-check.ts";

const doc = (sections: { heading: string; paragraphs: string[] }[]): AmountDoc => ({ filename: "质证意见.docx", kind: "docx", ...blocksOfSections(sections) });
const LEAD = { heading: "", paragraphs: ["我方保留核对原件后补充、变更质证意见的权利。"] };
const V = { heading: "证据1《设备验收单》", paragraphs: ["真实性：无异议，载明2025年11月3日验收合格。"] };
const kinds = (d: AmountDoc) => checkCrossExam([d]).map((i) => i.key.split("|")[0]);

test("对方拿异议函作证据、又是质量争议：没写提得晚的报；写了相隔多久的不报；不是质量争议、检测报告不报", () => {
  const letter = (t: string) => ({ heading: "证据7《关于设备质量问题的函》", paragraphs: [t] });
  assert.deepEqual(kinds(doc([V, letter("证明目的：仅凭该函不能证明设备不符合约定。")])), ["xexam-late"]);
  for (const ok of ["证明目的：验收八个月后才书面提出，恰能证明原告迟延提出异议。", "2025年11月3日验收，2026年7月15日才书面提出，已超过约定的异议期间。", "距验收近8个月后提出。"]) assert.deepEqual(kinds(doc([V, letter(ok)])), []);
  assert.deepEqual(kinds(doc([{ heading: "证据1《借条》", paragraphs: ["真实性：无异议。"] }, { heading: "证据2《催款函》", paragraphs: ["关联性：不认可。"] }])), []);
  assert.deepEqual(kinds(doc([V, { heading: "证据4《质量检测报告》及送达通知", paragraphs: ["设备不符合约定的结论不能成立。"] }])), []);
});

test("保留语：开头写过、又在三组以上重复的报一次；只有一组点明缺什么的不报；开头没写的不报", () => {
  const g = (n: number, t: string) => ({ heading: `证据${n}《材料》`, paragraphs: [t] });
  const r = "真实性：无异议，应以原件核对为准。";
  assert.deepEqual(kinds(doc([LEAD, g(1, r), g(2, r), g(3, r)])), ["xexam-reserve"]);
  assert.deepEqual(kinds(doc([LEAD, g(1, "真实性：无异议。"), g(2, "真实性：不予认可。"), g(3, r)])), []);
  assert.deepEqual(kinds(doc([g(1, r), g(2, r), g(3, r)])), []);
});

test("对法庭写“文本尚未提供”：没写是谁没提供的报；写明原告未提交的不报", () => {
  const g = (t: string) => doc([{ heading: "证据1《补充协议》", paragraphs: [t] }]);
  assert.deepEqual(kinds(g("合同及技术协议完整文本尚未提供，仅凭证据1不能证明原告的主张。")), ["xexam-notext"]);
  assert.deepEqual(kinds(g("原告对该协议文本没有提交，我方无法核对。")), []);
  assert.deepEqual(kinds(g("原告仅提交摘录，合同全文未提供。")), []);
});

test("真实性写了无异议，证明目的里又引“存有疑点的电子数据”：报；真实性本就不认可的不报", () => {
  const g = (truth: string) => doc([{ heading: "证据6《微信聊天记录截图》", paragraphs: [truth, "证明目的：不予认可。依据民事证据规定第九十条第四项，存有疑点的电子数据不能单独作为认定案件事实的根据。"] }]);
  assert.deepEqual(kinds(g("真实性：对截图所载文字的真实性无异议，对截图的完整性不予认可。")), ["xexam-both"]);
  assert.deepEqual(kinds(g("真实性：对真实性不予认可，截图没有账号信息。")), []);
});

test("只看质证意见；标题没有用标题样式、自成一段的也认得出", () => {
  const plain = doc([{ heading: "", paragraphs: ["质证意见", "证据1 设备验收单", "真实性：无异议，验收合格。", "证据2 关于质量问题的函", "证明目的：不能证明设备不符合约定。"] }]);
  assert.deepEqual(kinds(plain), ["xexam-late"]);
  assert.deepEqual(checkCrossExam([{ ...plain, filename: "答辩状.docx" }]), []);
});

test("答辩状、代理词：写了验收合格与对方书面异议日期却没点明相隔多久的报；点明了、对方没提质量、不是诉讼文书的不报", () => {
  const at = (filename: string, ...paragraphs: string[]): AmountDoc => ({ filename, kind: "docx", ...blocksOfSections([{ heading: "一、设备已验收合格", paragraphs }]) });
  const claims = ["设备投入使用后产能持续不足，存在质量问题。"];
  const V1 = "2024年8月15日双方签署验收单，确认验收合格。";
  const N = "对被告于2025年5月12日书面通知原告设备产能问题这一事实无异议。";
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N)], claims).map((i) => [i.key, i.must]), [["late-notice|代理词.docx", true]]);
  assert.equal(checkLateNotice([at("民事答辩状.docx", V1, "首次以书面函件提出，为其2026年7月15日《关于设备质量问题的函》。")], claims).length, 1);
  for (const ok of ["该函在验收合格九个月后才提出。", "此时距验收已时隔近九个月。", "被告怠于提出异议。", "已超过约定的异议期间。"]) assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N, ok)], claims), []);
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, N)], ["律师费不应由被告承担。"]), []);
  assert.deepEqual(checkLateNotice([at("提交前核对.docx", V1, N)], claims), []);
  assert.deepEqual(checkLateNotice([at("代理词.docx", V1, "被告逾期付款，原告多次催告。")], claims), []);
});

test("劳动仲裁答辩书：坚持旷工又认年假天数、自认制度未公示、工会一项没有规则回应的各报一条；改对了的不报", () => {
  const at = (...paragraphs: string[]): AmountDoc => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", ...blocksOfSections([{ heading: "答辩意见", paragraphs }]) });
  const k = (d: AmountDoc, claims: string[] = []) => checkLaborAnswer([d], claims).map((i) => i.key.split("|")[0]);
  const A = "申请人连续三日旷工，构成严重违纪，答辩人依法解除劳动合同。";
  assert.deepEqual(k(at(A, "答辩人对申请人主张的2025年度未休年休假6天、2026年度未休年休假1天，以及计算方式无异议。")), ["labor-leave"]);
  assert.deepEqual(k(at(A, "按申请人主张的天数计算，答辩人对未休年休假工资该项金额不另提异议。")), []);
  assert.deepEqual(k(at("双方协商解除劳动合同。", "对未休年休假2天无异议。")), []);
  assert.deepEqual(k(at(A, "对于未经依法制定并公示的版本及其中废止旧版的表述，亦不单独作为依据。")), ["labor-own-defect"]);
  assert.deepEqual(k(at(A, "关于解除前的工会通知事项，答辩人将另行提交说明。"), ["解除前没有通知工会。"]), ["labor-union"]);
  assert.deepEqual(k(at(A, "关于工会一项，依照劳动争议解释（一）第四十七条，用人单位在起诉前已经补正有关程序的，不支付赔偿金。"), ["解除前没有通知工会。"]), []);
  assert.deepEqual(checkLaborAnswer([{ ...at(A, "对未休年休假1天无异议。"), filename: "提交前核对.docx" }], []), []);
});

test("答辩状里把对方的主张写成自己的主张要报；主语写对了的不报", () => {
  const n = (t: string, filename = "民事答辩状.docx") => checkWhoseClaim([{ filename, kind: "docx", ...blocksOfSections([{ heading: "一", paragraphs: [t] }]) }]).length;
  assert.equal(n("答辩人拒不处理的主张与事实不符。答辩人已于2026年7月28日免费更换主传动链条。"), 1);
  assert.equal(n("被答辩人关于答辩人拒不处理的主张与事实不符。"), 0);
  assert.equal(n("答辩人关于管辖的主张不能成立。"), 0);
  assert.equal(n("答辩人拒不处理的主张与事实不符。", "核对清单.docx"), 0);
});

test("查漏提示写成复核意见时不带机器核对标识：回看由复核人核不改的理由；写错的硬伤仍由系统重跑", async () => {
  const { docFindings } = await import("../src/executor/doc-reconcile.ts");
  const { isMachineFinding } = await import("../src/executor/amount-reconcile.ts");
  const hint = checkCrossExam([doc([V, { heading: "证据7《关于设备质量问题的函》", paragraphs: ["证明目的：不能证明设备不符合约定。"] }])]);
  const hard = checkWhoseClaim([{ filename: "民事答辩状.docx", kind: "docx", ...blocksOfSections([{ heading: "一", paragraphs: ["答辩人拒不处理的主张与事实不符。"] }]) }]);
  const f = docFindings([...hint, ...hard], 3);
  assert.deepEqual(f.map((x) => [x.no, x.must, isMachineFinding(x), x.machine_key !== undefined, x.hint_key !== undefined]), [[3, true, true, true, false], [4, true, false, false, true]]);
});

test("第四轮 m13：真实性没表态、同组表态相反、替对方补证、对方摘录的聊天漏了回应", () => {
  const list = "证据6：截图5张，内容为2025-11-20“3号机这两天老卡纸”、2026-05-08“老板说3号机还是不稳定”、2026-06-23“配件什么时候到”及被告回复“链条厂家缺货，我在催”。";
  const chat = (truth: string, aim: string) => ({ heading: "证据6《微信聊天记录截图》", paragraphs: [truth, aim] });
  const full = "证明目的：2025年11月20日一条系原纸含水率超标所致；2026年5月8日一条为笼统转述；“链条厂家缺货，我在催”仅说明配件供应情况。";
  const k = (...g: { heading: string; paragraphs: string[] }[]) => checkCrossExam([doc(g)], [list]).map((i) => i.key.split("|")[0]);
  assert.deepEqual(k(chat("真实性：对截图所列对话不持异议，但截图不完整。", full)), []);
  assert.deepEqual(k(chat("真实性：对截图所列对话不持异议；存有疑点的电子数据不能单独作为根据。", full)), ["xexam-both"]);
  const miss = checkCrossExam([doc([chat("真实性：对截图所列对话不持异议。", "证明目的：“链条厂家缺货，我在催”仅说明配件供应情况。")])], [list]);
  assert.equal(miss.length, 1);
  assert.match(miss[0]!.problem, /2025-11-20“3号机这两天老卡纸”；2026-05-08“老板说3号机还是不稳定”/);
  assert.doesNotMatch(miss[0]!.problem, /2026-06-23/, "同一天的一问一答回应了其中一句就算");
  assert.deepEqual(k({ heading: "证据3《现场照片》", paragraphs: ["真实性：照片无拍摄时间、地点，应核对原始手机。"] }, { heading: "证据4《报告》", paragraphs: ["真实性：不予认可。"] }), ["xexam-stance"]);
  assert.deepEqual(k({ heading: "证据7《催告函》", paragraphs: ["真实性：无异议。", "证明目的：此前双方已有多次报修与处理，该函亦不能被表述为首次质量异议。"] }), ["xexam-forthem"]);
});

test("第四轮 m25：两版制度引了规则没写哪一版、旧版被废止没回应；写明了的不报", () => {
  const ans = (...paragraphs: string[]): AmountDoc => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", ...blocksOfSections([{ heading: "一、解除合法", paragraphs }]) });
  const base = ["申请人连续三日旷工。解除通知援引《员工手册（2023版）》第5.3条，同一事实符合《员工手册（2021版）》第5.3条。"];
  const k = (d: AmountDoc) => checkLaborAnswer([d], []).map((i) => i.key.split("|")[0]);
  assert.deepEqual(k(ans(...base, "员工手册所载请假程序要求经部门负责人和人力资源部审批。")), ["labor-rule-version", "labor-repeal"]);
  // 回放 52 套真实成果时的误报：引的是法条里的“规章制度”，或者写了“该版手册”
  assert.deepEqual(k(ans(...base, "《中华人民共和国劳动法》第二十五条第（二）项对严重违反用人单位规章制度的情形，亦规定用人单位可以解除。")), ["labor-repeal"]);
  assert.deepEqual(k(ans(...base, "申请人已阅知该版员工手册并同意遵守其规定。")), ["labor-repeal"]);
  assert.deepEqual(k(ans(...base, "《员工手册（2023版）》第4.7条规定请假须经两级审批。申请人既主张新版不能约束双方，其中废止旧版的条款同样不能约束。")), []);
  assert.deepEqual(k(ans("申请人连续三日旷工，违反《员工手册（2021版）》。", "员工手册规定请假须经审批。")), [], "只有一版的不报");
  assert.deepEqual(k(ans("申请人连续三日旷工。", "申请人主张年休假工资。答辩人对2025年6天及2026年本案请求范围内的1天不持异议。")), ["labor-leave"]);
});

test("律师确认过的依据正文没引到的合成一条提示；引到的、写简称的、整份不引法条的不报", () => {
  const d = (filename: string, ...paragraphs: string[]): AmountDoc => ({ filename, kind: "docx", ...blocksOfSections([{ heading: "一、答辩意见", paragraphs }]) });
  const b = [
    { claim: "上传代码违反劳动纪律", law: "中华人民共和国劳动法", article: 25 },
    { claim: "解除合法", law: "中华人民共和国劳动合同法", article: 39 },
  ];
  const r = checkOutlineBasis([d("答辩书.docx", "依据《中华人民共和国劳动合同法》第三十九条第（二）项解除。")], b);
  assert.equal(r.length, 1);
  assert.match(r[0]!.problem, /劳动法》第二十五条（用于“上传代码违反劳动纪律/);
  assert.doesNotMatch(r[0]!.problem, /三十九/);
  assert.deepEqual(checkOutlineBasis([d("答辩书.docx", "依据劳动合同法第三十九条、《劳动法》第二十五条解除。")], b), []);
  assert.deepEqual(checkOutlineBasis([d("情况说明.docx", "申请人连续三日未到岗。")], b), []);
  assert.deepEqual(checkOutlineBasis([d("答辩书.docx", "依据《劳动合同法》第三十九条。")], [b[0]!, b[0]!]).length, 1);
});

test("讲“答辩怎么写”的话进了答辩书要报；对仲裁庭说的备位意见不报", () => {
  const hit = (t: string) => checkDeliverable("劳动仲裁答辩书", [{ heading: "一、加班费", paragraphs: [t] }]).issues.some((i) => /答辩怎么写/.test(i.fix));
  for (const t of ["公司已安排补休的时数不在其计算范围内，答辩亦不以此另作抗辩。", "答辩按剔除加班费的口径作备位计算。", "扣发3,310.34元，算术与工资台账一致。"]) assert.ok(hit(t), t);
  for (const t of ["即使认定解除违法，赔偿金也应按剔除加班费的月平均工资计算，为369,189.72元。", "答辩人的答辩意见与证据一致。"]) assert.ok(!hit(t), t);
});

test("第四轮 m07：修改轮补进去的段落换了称谓、把同一串日期又讲一遍，要报；首部身份说明、引号原话、只提一两个日期的不报", () => {
  const ans = (...paragraphs: string[]): AmountDoc => ({ filename: "民事答辩状.docx", kind: "docx", ...blocksOfSections([{ heading: "一、答辩意见", paragraphs }]) });
  const own = [1, 2, 3, 4].map((n) => `对被答辩人第${n}项主张的事实与理由，答辩人逐一回应如下，请求依法不予采信。`);
  const names = (...extra: string[]) => checkMixedNames([ans(...own, ...extra)]);
  const r = names("原告首次反映卡纸时已经超过合同约定的验收期限，其主张不能成立。", "原告未区分两类故障，减价比例没有依据，请求不应支持。");
  assert.equal(r.length, 1);
  assert.match(r[0]!.problem, /多数段落写“被答辩人”，这几段写“原告”/);
  assert.deepEqual(names("被答辩人（一审原告）：嘉兴某某包装科技有限公司，住所地某某路某某号。", "起诉状写“原告多次催告，被告拒不处理”，与服务记录不符，不能采信。", "原告证据3的照片没有拍摄时间，也看不出拍的是哪一台设备。"), []);
  assert.deepEqual(names("原告首次反映卡纸时已经超过合同约定的验收期限，其主张不能成立。"), [], "只有一段的不报");
  const told = "3号机于2025年11月3日验收，对方首次反映卡纸为2025年11月20日，距验收17天；首次书面要求更换或减价为2026年7月15日，距验收254天，此期间双方仍有付款、付款安排和维修沟通，应当一并审查。";
  const t = checkTwiceTold([ans(told, `关于减价请求：${told}因此减价没有依据。`)]);
  assert.equal(t.length, 1);
  assert.match(t[0]!.problem, /2025年11月3日、2025年11月20日、17天/);
  assert.deepEqual(checkTwiceTold([ans(told, "3号机已于2025年11月3日验收合格，合同第5.4条约定原纸不合格造成的故障不属于质保范围；2025年11月20日的卡纸正是原纸含水率超标所致，减价请求没有事实与合同依据，应予驳回。")]), []);
});

test("第四轮 m13 复评：文件本身与所载内容不分、替对方写出很短的间隔、引出对方没交的不利原话、报告自限声明没用上；写对了的不报", () => {
  const list = "证据4：检测报告载明“本报告仅对委托方提供的样品及现场条件负责”。\n证据6：截图内容为2026-05-08“老板说3号机还是不稳定”。";
  const k = (...g: { heading: string; paragraphs: string[] }[]) => checkCrossExam([doc(g)], [list]).map((i) => i.key.split("|")[0]);
  const paper = (truth: string) => ({ heading: "证据5《委托加工合同》、加工费发票及付款凭证", paragraphs: [truth] });
  assert.deepEqual(k(paper("真实性：对原告实际履行外协加工并形成损失的真实性不予认可。")), ["xexam-blanket"]);
  assert.deepEqual(k(paper("真实性：对合同、发票的形式真实性无异议，对实际履行及损失不予认可。")), []);
  assert.deepEqual(k(paper("真实性：不予认可。合同上的印章与公司名称不一致，且为复印件。")), [], "写明了具体疑点的不报");
  const chat = (t: string) => ({ heading: "证据6《微信聊天记录截图》", paragraphs: ["真实性：对截图所列对话不持异议。", t] });
  assert.deepEqual(k(chat("证明目的：2026年5月8日一条为笼统转述。对方首次反映距2025年11月3日验收17日，只能证明售后沟通。")), ["xexam-early"]);
  assert.deepEqual(k(chat("证明目的：2026年5月8日一条为笼统转述。减价要求距验收254日才首次提出，其间照常付款。")), []);
  assert.deepEqual(k(chat("证明目的：2026年5月8日“老板说3号机还是不稳定”为笼统转述；“等彻底弄好再付尾款”应一并审查。")), ["xexam-leak"]);
  assert.deepEqual(k(chat("证明目的：2026年5月8日“老板说3号机还是不稳定”为笼统转述；对方同期说过“年底资金紧”。")), [], "对我方有利的引语可以引");
  const rep = (t: string) => ({ heading: "证据4《检测报告》", paragraphs: ["真实性：对形式真实性无异议，对检测结论不予认可。", t] });
  assert.deepEqual(k(rep("证明目的：检测仅40分钟，不能证明不符合约定。")), ["xexam-selflimit"]);
  assert.deepEqual(k(rep("证明目的：报告载明“仅对委托方提供的样品及现场条件负责”，不能推及整机。")), []);
  const ans = (t: string): AmountDoc => ({ filename: "民事答辩状.docx", kind: "docx", ...blocksOfSections([{ heading: "三、检测", paragraphs: [t] }]) });
  assert.equal(checkSelfLimit([ans("原告的单方检测结论不能证明3号机不符合约定。")], [list]).length, 1);
  assert.equal(checkSelfLimit([ans("原告的检测报告仅对委托方提供的样品负责，不能证明3号机不符合约定。")], [list]).length, 0);
  assert.equal(checkSelfLimit([ans("原告的单方检测结论不能证明3号机不符合约定。")], ["没有检测报告"]).length, 0);
});

test("质证：我方测出、低于约定而对方没提交的数；出卖人“知道”的例外；“未见完整文本”", () => {
  const theirs = ["证据六：维修服务记录。2025年4月15日到场处理。"];
  const of = (t: string) => doc([{ heading: "证据6《维修服务记录》", paragraphs: ["真实性：对形式真实性无异议。", t] }]);
  const bad = of("证明目的：4月15日实测产能17.5箱/分钟，低于约定的18箱/分钟，经调整后恢复。依照规定，出卖人知道或者应当知道标的物不符合约定的除外。");
  const keys = (d: any, t = theirs) => checkCrossExam([d], t).map((i) => i.key.split("|")[0]);
  assert.ok(keys(bad).includes("xexam-below"));
  assert.ok(keys(bad).includes("xexam-exception"));
  assert.ok(!keys(bad, ["4月15日实测17.5箱/分钟，约定18箱/分钟"]).includes("xexam-below"), "对方自己提交的数要正面回应");
  assert.ok(keys(of("证明目的：对本次未见完整文本的其余条款不作确认。")).includes("xexam-notext"));
});

test("质证：“达到不低于约定”不算低于约定；自己算出修了多少天；把摘录叫成连续记录（真实复验 m13）", () => {
  const theirs = ["微信聊天记录截图。2026年6月23日“配件什么时候到”。"];
  const keys = (t: string, ex: string[] = ["我方微信聊天记录摘录.docx"]) => checkCrossExam([doc([{ heading: "证据6《微信聊天记录截图》", paragraphs: ["真实性：对真实性无异议。", t] }])], theirs, ex).map((i) => i.key.split("|")[0]);
  assert.ok(!keys("证明目的：两台设备连续运行2小时平均产能18.4箱/分钟，达到不低于18箱/分钟的约定。").includes("xexam-below"));
  assert.ok(keys("证明目的：4月15日实测17.5箱/分钟，低于约定。").includes("xexam-below"));
  assert.ok(keys("证明目的：自6月21日报修至7月28日更换为37天，该期间仅涉及此次链条故障。").includes("xexam-slow"));
  assert.ok(!keys("证明目的：6月21日接报，次日到场，7月28日免费更换后试运行18.6箱/分钟。").includes("xexam-slow"));
  assert.ok(!keys("证明目的：7月28日修复后51天才检测，不能倒推交付时的状态。").includes("xexam-slow"));
  assert.ok(keys("证明目的：我方留存的连续记录还显示，原告承诺付款。").includes("xexam-excerpt"));
  assert.ok(!keys("证明目的：我方留存的连续记录还显示，原告承诺付款。", []).includes("xexam-excerpt"));
});

test("质证：我方记录里低于约定的数没提醒律师——列进核对表的、对方自己提交过的、达到约定的不报", () => {
  const d = doc([V]);
  const inner = (t: string): AmountDoc => ({ filename: "质证意见表.xlsx", kind: "xlsx", rows: [{ where: "提交前核对 第 2 行", cells: ["1", t] }] });
  const mats = (theirs = "起诉状：合同约定产能不低于 18箱/分钟。") => [
    { filename: "民事起诉状.docx", content: theirs },
    { filename: "售后服务记录（3号机）.xlsx", content: "序号 | 日期 | 结果\n3 | 2026-02-25 | 已修复，产能18.2箱/分钟\n4 | 2026-04-13报修，04-14到场 | 产能下降至约14箱/分钟 | 恢复至17.5箱/分钟" },
  ];
  const run = (t: string, m = mats()) => checkOwnBelow([d, inner(t)], m).map((i) => i.problem).join("");
  const p = run("核对原件");
  assert.match(p, /约14箱\/分钟/);
  assert.match(p, /2026-04-13/);
  assert.match(p, /17\.5箱/);
  assert.doesNotMatch(p, /18\.2/);
  assert.doesNotMatch(run("服务记录载 17.5箱/分钟"), /恢复至17\.5/);
  assert.equal(run("4月13日约14箱/分钟，后恢复至17.5箱/分钟，均有对方签字"), "");
  assert.equal(run("核对原件", mats("约定不低于18箱/分钟，维修单载14箱/分钟、17.5箱/分钟")), "");
  assert.equal(run("核对原件", mats("没有约定产能")), "");
  assert.deepEqual(checkOwnBelow([d], mats()), [], "没有内部核对表时不报");
});

test("仲裁答辩：通知当时写明的依据漏了一项、没有请假审批的依据、核对清单没写最要紧的弱点", () => {
  const notice = "上述行为违反《员工手册（2023版）》第5.3条第（6）项及《劳动合同》第五条约定。根据《中华人民共和国劳动合同法》第三十九条第（二）项，决定解除。";
  assert.deepEqual(noticeBases(notice), ["员工手册", "劳动合同"]);
  const answer = (extra: string[]) => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", paragraphs: ["部门负责人表示同意不等于完成审批，人力资源部没有批准该次休假申请，连续三天未到岗构成旷工。", "对未休年休假工资按申请人主张的天数计算。", ...extra].map((text, i) => ({ where: `第 ${i + 1} 段`, text })), rows: [] }) as any;
  const list = (text: string) => ({ filename: "提交前核对清单.docx", kind: "docx", paragraphs: [{ where: "风险", text }], rows: [] }) as any;
  const keys = (docs: any[]) => checkLaborAnswer(docs, [], [notice]).map((i) => i.key.split("|")[0]);
  const bad = keys([answer(["解除通知虽援引《员工手册（2023版）》第5.3条，但事实相同。"]), list("期限：2026年11月9日。")]);
  for (const k of ["labor-notice-basis", "labor-leave-rule", "labor-weak"]) assert.ok(bad.includes(k), k);
  const good = keys([
    answer(["解除通知援引《员工手册（2023版）》第5.3条及《劳动合同》第五条。", "依《员工手册（2021版）》第3.2条，请假须经人力资源部批准。"]),
    list("部门负责人已同意，旷工可能不被认定，届时赔偿金为 369,189.72 元。坚持旷工的，2026 年未休年休假余 4 天，申请人只主张 1 天。"),
  ]);
  for (const k of ["labor-notice-basis", "labor-leave-rule", "labor-weak"]) assert.ok(!good.includes(k), k);
});

test("只讲谁举证的条文不提示“没引到”；其余的只请核、不是必须改", () => {
  const d = doc([{ heading: "", paragraphs: ["依照《中华人民共和国劳动合同法》第三十九条，解除合法。"] }]);
  assert.deepEqual(checkOutlineBasis([d], [{ claim: "加班费", law: "最高人民法院关于审理劳动争议案件适用法律问题的解释（一）", article: 42, text: "劳动者主张加班费的，应当就加班事实的存在承担举证责任。" }]), []);
  const [i] = checkOutlineBasis([d], [{ claim: "上传代码", law: "中华人民共和国劳动法", article: 25, text: "劳动者有下列情形之一的，用人单位可以解除劳动合同" }]);
  assert.equal(i!.must, false);
});

// ─── 第六轮 m13 与复审
const THEIRS6 = "证据6 微信聊天记录截图：2026-05-08 “老板说3号机还是不稳定”。2026-06-23 “链条厂家缺货，我在催”。\n证据7 质量问题的函及EMS签收记录";
const k6 = (sections: { heading: string; paragraphs: string[] }[], extra: AmountDoc[] = []) => checkCrossExam([doc(sections), ...extra], [THEIRS6]).map((i) => i.key.split("|")[0]);
const CHAT_OK = "真实性：对聊天内容真实性无异议。证明目的：2026年5月8日一句是转述，没有具体故障；2026年6月23日一句只说明配件在采购。";

test("自己签过的文件、自己收没收到的函件写“不予确认”：报；说出了文件哪里有问题、分清形式与内容的不报", () => {
  const g = (head: string, t: string) => k6([{ heading: head, paragraphs: [`真实性：${t}`] }]);
  assert.ok(g("证据2《设备验收单》", "对原告提交件与我方留存件是否一致，现不予确认。").includes("xexam-unsure"));
  assert.ok(g("证据7《关于质量问题的函》", "对函件的形式真实性与送达情况现不予确认。").includes("xexam-unsure"));
  assert.ok(!g("证据2《设备验收单》", "页码不一致，真实性不予确认。").includes("xexam-unsure"));
  assert.ok(!g("证据7《关于质量问题的函》", "对形式真实性无异议，对所载内容不予认可。").includes("xexam-unsure"));
  assert.ok(!g("证据3《现场照片》", "拍摄时间无法确认，真实性不予认可。").includes("xexam-unsure"));
});

test("函件证据带签收记录：内部核对表没有提醒核实签收的报；写了的、没有内部表的不报", () => {
  const g = [{ heading: "证据7《关于质量问题的函》及EMS签收记录", paragraphs: ["真实性：对形式真实性无异议。"] }];
  const sheet = (t: string): AmountDoc => ({ filename: "质证意见表.xlsx", kind: "xlsx", rows: [{ where: "提交前核对 第 2 行", cells: ["1", t] }] });
  assert.ok(k6(g, [sheet("核对验收单原件")]).includes("xexam-receipt"));
  assert.ok(!k6(g, [sheet("向委托人核实该函是否签收、何时签收")]).includes("xexam-receipt"));
  assert.ok(!k6(g).includes("xexam-receipt"));
});

test("向对方要自己签过的合同、自己写出没修好、把手上的材料范围说给法庭听：各报一条；对方与案外人的合同、对方的主张不报", () => {
  const both = { heading: "证据1《设备买卖合同》", paragraphs: ["真实性：对双方签订的合同无异议。", "证明目的：请原告提交完整合同及全部附件。"] };
  assert.ok(k6([both]).includes("xexam-ownpaper"));
  assert.ok(!k6([{ heading: "证据5《委托加工合同》", paragraphs: ["真实性：对原告与案外人的合同，请原告提交完整合同。"] }]).includes("xexam-ownpaper"));
  const w = (t: string) => k6([{ heading: "证据6《微信聊天记录》", paragraphs: [CHAT_OK, t] }]);
  assert.ok(w("6月22日到场临时张紧，该次未彻底修复。").includes("xexam-ownfail"));
  assert.ok(!w("原告主张故障未彻底修复，与签字记录不符。").includes("xexam-ownfail"));
  assert.ok(!w("该组聊天不能证明故障未修复。").includes("xexam-ownfail"));
  assert.ok(k6([{ heading: "证据1《验收单》", paragraphs: ["合法性：现有摘录未反映违法情形。", "关联性：现有摘录未显示关联。"] }]).includes("xexam-desk"));
});

test("对方摘录里的聊天漏了回应：标成“修改时删没了也要报”，标识带日期；写短日期也算回应", () => {
  const at = (t: string) => checkCrossExam([doc([{ heading: "证据6《微信聊天记录》", paragraphs: [t] }])], [THEIRS6]).find((i) => i.key.startsWith("xexam-chat"));
  const miss = at("证明目的：2026年6月23日一句只说明配件在采购。");
  assert.equal(miss?.regress, true);
  assert.match(miss!.key, /\|2026-05-08$/);
  assert.equal(at(CHAT_OK), undefined);
  assert.equal(at("证明目的：5月8日一句是转述；6月23日一句只说明配件在采购。"), undefined);
});

test("复审误报：共同被告、反诉里的不同称谓不要求统一；反诉答辩里对方的主张不当成我方的；列事实又逐笔说理的只提示", () => {
  const at = (name: string, ...paragraphs: string[]): AmountDoc => ({ filename: name, kind: "docx", ...blocksOfSections([{ heading: "答辩意见", paragraphs }]) });
  const own = Array.from({ length: 5 }, (_, n) => `答辩人按照合同约定的第${n + 1}项义务及时履行完毕，没有任何违约行为。`);
  const two = ["被告一签收了货物并确认数量，有送货单为证，与其他人无关。", "被告一出具欠条载明的金额与送货单一致，其应自行承担责任。"];
  assert.deepEqual(checkMixedNames([at("民事答辩状.docx", ...own, ...two)]), []);
  assert.deepEqual(checkMixedNames([at("反诉答辩状.docx", ...own, ...two.map((t) => t.replace("被告一", "被告")))]), []);
  assert.deepEqual(checkWhoseClaim([at("反诉答辩状.docx", "被告要求减少价款五万元的主张没有依据。")]), []);
  const days = "2026年1月5日支付第一笔，2026年2月5日支付第二笔，2026年3月5日支付第三笔，2026年4月5日支付第四笔，各笔均附有银行回单，收款人为被答辩人，金额与合同一致，没有任何拖欠，";
  assert.equal(checkTwiceTold([at("民事答辩状.docx", `${days}以上为付款经过。`, `${days}每一笔都在约定日期之前，不存在逾期。`)])[0]?.judge, true);
});

test("复审误报：合同没有附加条件不是“文本尚未提供”；主语写在前面的也认得出", () => {
  const g = (t: string) => kinds(doc([{ heading: "证据1《补充协议》", paragraphs: [t] }]));
  for (const ok of ["该合同没有附加任何付款前提条件。", "合同未附解除条件，原告无权单方解除。", "原告据以主张减价的依据，是其提交的摘录，该份技术附件的全文未提供。"]) assert.deepEqual(g(ok), [], ok);
});

test("对方的证据材料：写明是我方的不算；按文书里我方的身份排除；分不清的照旧留下", () => {
  const f = (...n: string[]) => n.map((filename) => ({ filename }));
  const d = doc([{ heading: "", paragraphs: ["质证人（被告）：某公司"] }, V]);
  assert.deepEqual(theirsOnly(f("02-原告证据清单.docx", "我方证据摘录.docx", "被告证据目录.docx", "证据材料.docx"), [d]).map((x) => x.filename), ["02-原告证据清单.docx", "证据材料.docx"]);
  assert.deepEqual(theirsOnly(f("原告证据清单.docx", "被告证据目录.docx"), [doc([{ heading: "", paragraphs: ["质证人（原告）：某公司"] }, V])]).map((x) => x.filename), ["被告证据目录.docx"]);
});

test("夹杂英文与重复：产品名只提示、小写英文仍算确定；只差一个对象的两项义务只提示并写明都留下", () => {
  const w = (t: string) => leftoverWording("技术服务合同", [{ heading: "一、交付", paragraphs: [t] }], () => false);
  assert.equal(w("乙方以Docker镜像交付全部程序。")[0]?.judge, true);
  assert.equal(w("与各次故障对应的 evidence 如下所列。")[0]?.judge, undefined);
  const two = w("接收方不得向任何第三方披露本协议项下的保密信息，接收方不得向任何关联方披露本协议项下的保密信息。");
  assert.ok(two.length === 0 || (two[0]!.judge === true && /都留下/.test(two[0]!.fix)));
});

test("一次交回的意见有上限：复核人的必须改先留，系统判得出对错的其次，提示再次；放不下的列出来不静默丢", async () => {
  const { mergeFindings, docFindings, FINDINGS_MAX } = await import("../src/executor/doc-reconcile.ts");
  const f = (no: number, must: boolean, more: object = {}) => ({ no, where: `第${no}处`, problem: "p", basis: "b", fix: "x", must, ...more });
  const reviewer = [f(1, true), f(2, false), f(3, true), f(4, false)];
  const amount = Array.from({ length: 8 }, (_, i) => f(10 + i, true, { machine_key: `eq|${i}` }));
  const issue = (key: string, judge: boolean) => ({ key, filename: "a.docx", where: "", text: "", problem: key, fix: "", must: true, ...(judge ? { judge: true } : {}) });
  const doc8 = docFindings([...Array.from({ length: 8 }, (_, i) => issue(`hint${i}`, true)), issue("role|x", false)], 20);
  assert.equal(doc8[0]!.machine_key, "role|x", "前后矛盾不能被八条提示挤掉");
  const { findings, dropped } = mergeFindings(reviewer, amount, doc8);
  assert.equal(findings.length, FINDINGS_MAX);
  assert.ok([1, 3].every((no) => findings.some((x) => x.no === no)));
  assert.ok(findings.some((x) => x.machine_key === "role|x"));
  assert.equal(findings.length + dropped.length, 20);
  assert.ok(dropped.every((x) => !x.machine_key && !reviewer.filter((r) => r.must).includes(x as never)));
  const { reviewNote } = await import("../src/services/independent-review.ts");
  assert.match(reviewNote("答辩状", findings, "", true, 0, dropped.map((x) => x.where)), /还有 5 条这次放不下/);
});

test("确认过的论点用到的约定，约定写明的后果没进正文要提示；写了、没用到、太短的文书不提示（真实任务 m25）", async () => {
  const { checkAgreedEffect } = await import("../src/services/outline-basis-check.ts");
  const fact = { claim: "上传源代码构成严重违反劳动纪律", statement: "劳动合同约定未经书面同意不得将源代码上传至公司以外网络存储空间，违反该约定视为严重违反劳动纪律，公司可以解除合同。" };
  const body = (t: string) => [{ filename: "劳动仲裁答辩书.docx", kind: "docx" as const, ...blocksOfSections([{ heading: "一", paragraphs: [t, "答辩人的意见如下。".repeat(60)] }]) }];
  const n = (t: string, f = [fact]) => checkAgreedEffect(body(t), f).length;
  assert.equal(n("未经书面同意上传源代码亦违反劳动合同第五条，答辩人据此解除劳动合同具有依据。"), 1);
  assert.equal(n("劳动合同第5.2条约定，违反前款约定的，视为严重违反劳动纪律，甲方可以解除本合同。"), 0);
  assert.equal(n("未经书面同意上传源代码。", [{ claim: "x", statement: "劳动合同约定月工资24,000元。" }]), 0);
  assert.equal(checkAgreedEffect(body("未经书面同意上传源代码。"), [fact])[0]!.judge, true);
});

test("诉请本金没写怎么来的：材料里总价减已付正好是主张的数，正文缺其一才报（真实复验 m14）", () => {
  const mats = ["原告与被告签订合同，总价760,000元。被告已付532,000元，尚欠尾款。"];
  const at = (t: string) => checkPrincipal([{ filename: "代理词.docx", kind: "docx", ...blocksOfSections([{ heading: "一", paragraphs: [t] }]) } as AmountDoc], mats);
  assert.match(at("被告应支付尾款30%即228,000元。")[0]!.problem, /总价 760000 元、已付 532000 元.*缺了总价和已付款/);
  assert.match(at("合同总价760,000元，被告应支付尾款228,000元。")[0]!.problem, /缺了已付款/);
  assert.deepEqual(at("合同总价760,000元，被告已付532,000.00元，尚欠228,000.00元。"), []);
  assert.deepEqual(at("被告应支付违约金60,762元。"), []);
});

test("正文说我方提交了某份材料，证据目录里却没有的报；都在目录里、没有一起出目录、说对方没提交的不报", () => {
  const ans = (t: string): AmountDoc => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", ...blocksOfSections([{ heading: "五、绩效工资", paragraphs: [t] }]) });
  const cat: AmountDoc = { filename: "证据目录.xlsx", kind: "xlsx", ...blocksOfSheets([{ name: "证据目录", rows: [["编号", "名称"], ["证据一", "请假流程记录"], ["证据二", "考勤与工资明细"]] }]) };
  const T = "答辩人提交流程、考勤、考核结果及工资明细证明工资结算依据。";
  const r = checkClaimedEvidence([ans(T), cat]);
  assert.deepEqual(r.map((i) => i.key), ["claimed-evidence|劳动仲裁答辩书.docx"]);
  assert.match(r[0]!.problem, /“考核结果”/);
  assert.deepEqual(checkClaimedEvidence([ans(T)]), []);
  assert.deepEqual(checkClaimedEvidence([ans("答辩人提交流程、考勤及工资明细证明工资结算依据。"), cat]), []);
  assert.deepEqual(checkClaimedEvidence([ans("申请人提交的录音、照片及聊天记录均无原件。"), cat]), []);
  // 以后才交的，不是已经交了（第 5 轮真实成果里的误报）
  assert.deepEqual(checkClaimedEvidence([ans("答辩人将依法另行提交情况说明及处理材料。"), cat]), []);
  // 换了叫法的是同一份
  const bank: AmountDoc = { filename: "证据目录.xlsx", kind: "xlsx", ...blocksOfSheets([{ name: "证据目录", rows: [["编号", "名称"], ["证据一", "银行电子回单"], ["证据二", "打卡明细及考勤表"]] }]) };
  assert.deepEqual(checkClaimedEvidence([ans("答辩人提交付款凭证、考勤记录证明已足额支付。"), bank]), []);
  assert.equal(checkClaimedEvidence([ans("答辩人提交付款凭证、考核结果证明已足额支付。"), bank]).length, 1);
});

test("规则登记表和代码对得上：每个规则编号都登记了，登记了的代码里都有", () => {
  // 由 runCrossExamIssues 汇总的几个文件：看它引用了谁，不写死名单
  const entry = readFileSync(new URL("../src/services/cross-exam-check.ts", import.meta.url), "utf8");
  const files = ["cross-exam-check.ts", ...[...entry.matchAll(/^import \{ check[^}]*\} from "\.\/([a-z-]+-check\.ts)"/gm)].map((m) => m[1]!)];
  assert.ok(files.length >= 5, files.join("、"));
  const src = files.map((f) => readFileSync(new URL(`../src/services/${f}`, import.meta.url), "utf8")).join("\n");
  const ids = new Set([...src.matchAll(/key: `([a-z][a-z-]+)[|`]/g), ...src.matchAll(/"((?:xexam|labor|own)-[a-z-]+)"/g), ...src.matchAll(/\bpush\(\s*"([a-z][a-z-]+)"/g)].map((m) => m[1]!));
  const listed = new Set([...readFileSync(new URL("../src/services/cross-exam-check.rules.md", import.meta.url), "utf8").matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]!));
  assert.deepEqual([...ids].filter((x) => !listed.has(x)), [], "代码里有、没登记");
  assert.deepEqual([...listed].filter((x) => !ids.has(x)), [], "登记了、代码里没有");
  // 由模型判断的不进上表，写在表后的说明里：同样要两头对得上
  const orderSrc = readFileSync(new URL("../src/services/lawyer-order-check.ts", import.meta.url), "utf8");
  const judged = new Set([...(src + orderSrc).matchAll(/const key = `([a-z][a-z-]+)\|/g)].map((m) => m[1]!));
  const noted = new Set([...readFileSync(new URL("../src/services/cross-exam-check.rules.md", import.meta.url), "utf8").split("由模型判断的核对")[1]!.matchAll(/（`((?:ban|order)-[a-z-]+)`/g)].map((m) => m[1]!));
  assert.deepEqual([...judged].filter((x) => !listed.has(x)).sort(), [...noted].sort(), "模型判断的核对项与说明对不上");
});

test("审查意见书：决定事项与逐条意见的底线是两个数、改了服务期起算而第 3.1 条没改，都交复核判断", () => {
  const contract = "3.1 服务期自2027年1月1日起至2027年12月31日止。\n4.3 甲方应于本合同签订之日起10日内预付50%。";
  const doc = (floor: string, decide: string, extra: string[] = []): AmountDoc[] => [
    {
      filename: "审查意见书（内部稿）-平台服务合同.docx",
      kind: "docx",
      // 与真实解析一致：标题在 where 里，段落里只有正文
      paragraphs: [
        ["问题6：付款过于前置", "原文：“甲方应于本合同签订之日起10日内预付50%。”"],
        ["问题6：付款过于前置", "首选修改：服务期及经常性费用自最终验收合格之日起算，按月后付。"],
        ["问题6：付款过于前置", `建议底线（待客户决定）：预付款不超过合同总价20%，${floor}费用与最终验收挂钩。`],
        ...extra.map((t) => ["问题3：服务期写死", t]),
        ["五、需客户决定事项", `付款（问题6）：首选按月后付；如接受预付，不超过20%，并保留${decide}与验收挂钩。`],
      ].map(([head, text], i) => ({ where: `${head} 第 ${i + 1} 段`, text: text! })),
    } as AmountDoc,
  ];
  const keys = (d: AmountDoc[]) => checkReviewOpinion(d, [contract]).map((x) => x.key);
  assert.deepEqual(keys(doc("至少40%", "至少20%")), ["review-floor|6|20", "review-start|服务期|2027年1月1日"]);
  assert.ok(checkReviewOpinion(doc("至少40%", "至少20%"), [contract]).every((x) => x.judge));
  // 数对得上、第 3.1 条也出了意见的不报
  assert.deepEqual(keys(doc("至少40%", "至少40%", ["原文：“服务期自2027年1月1日起至2027年12月31日止。”", "首选修改：服务期自最终验收合格之日起算，为期十二个月。"])), []);
  // 没有改起算点的不报
  assert.deepEqual(checkReviewOpinion(doc("至少40%", "至少40%"), ["租赁期限自2027年1月1日起至2027年12月31日止。"]), []);
});

test("没看过全文的函，不能断言它没写计价依据；看过的、把话说窄的、说起诉状的不报", () => {
  const doc = (line: string): AmountDoc[] => [{ filename: "质证意见（草稿）.docx", kind: "docx", paragraphs: [{ where: "证据7《关于RC-F860设备质量问题的函》及EMS签收记录 第 3 段", text: line }] } as AmountDoc];
  const bad = "该函既未证明3号机交付时不符合约定，也未说明115,800元的计价基数、减价比例。";
  const listed = { filename: "02-原告证据清单及证据摘录.docx", content: "证据7《关于RC-F860设备质量问题的函》：要求减价115,800元", selected: true };
  const letter = { filename: "05-质量异议函（2026-07-15）.docx", content: "关于RC-F860设备质量问题的函", selected: true };
  const [x] = checkUnseenClaims(doc(bad), [listed]);
  assert.equal(x?.key, "unseen-claim|证据7");
  assert.match(x!.problem, /没有它的全文/);
  assert.ok(x!.judge);
  assert.match(checkUnseenClaims(doc(bad), [listed, { ...letter, selected: false }])[0]!.problem, /没有勾进这次任务/);
  assert.deepEqual(checkUnseenClaims(doc(bad), [listed, letter]), [], "看过全文的不管");
  assert.deepEqual(checkUnseenClaims(doc("从原告提交的摘录看，该函未说明计价基数，以原件为准。"), [listed]), []);
  assert.deepEqual(checkUnseenClaims(doc("起诉状未说明该金额的计算方法。"), [listed]), []);
});

test("对外文书的自损声明、没归到第三十九条、目录填错列与重号、没引过的证据、解除竞业限制的代价；改好了都不报", () => {
  const para = (text: string) => ({ where: "答辩意见 第 1 段", text });
  const answer = (...t: string[]): AmountDoc => ({ filename: "劳动仲裁答辩书.docx", kind: "docx", paragraphs: t.map(para) }) as AmountDoc;
  const table = (filename: string, columns: string[], rows: string[][]): AmountDoc => ({ filename, kind: "xlsx", rows: rows.map((cells, i) => ({ where: `表 第 ${i + 2} 行`, cells, columns })) }) as AmountDoc;
  const keys = (...d: AmountDoc[]) => checkFilingForm(d).map((x) => x.key.split("|")[0]);
  const told = "通知依据劳动合同法第三十九条第（二）项解除劳动合同。用人单位应当在起诉前补正（证据一至证据三）。";
  const C = ["证据编号", "证据名称", "页数", "原件或复印件"];
  const bad = [
    answer(told, "被答辩人连续旷工三日，严重违反制度。", "本案亦不以2023版新增的处分条件作为依据。"),
    table("证据目录.xlsx", C, [["证据一", "劳动合同", "5", "原件"], ["证据二", "手册", "20", "原件"], ["证据三", "考勤", "2", "原件"], ["证据十三", "考核结果", "原件待补", ""]]),
    table("提交前核对清单.xlsx", ["序号", "核对项"], [["1", "公司可以书面解除竞业限制"], ["2", "签章"], ["1", "重新编"], ["2", "追加"]]),
  ];
  assert.deepEqual(keys(...bad).sort(), ["disclaim", "evidence-unused", "labor-article", "noncompete-cost", "table-column", "table-seq"]);
  const good = [
    answer(told, "被答辩人连续旷工三日，属于劳动合同法第三十九条第（二）项规定的严重违反规章制度的情形（证据十三）。", "原告并非以合同约定作为依据。", "仲裁时效不以当事人主观认识作为起算依据。"),
    table("证据目录.xlsx", C, [["证据一", "劳动合同", "5", "原件"], ["证据二", "手册", "20", "原件"], ["证据三", "考勤", "2", "原件"], ["证据十三", "考核结果", "", "待取得"]]),
    table("提交前核对清单.xlsx", ["序号", "核对项"], [["1", "公司可以书面解除竞业限制：另付三个月补偿 7,500 元"], ["2", "签章"]]),
  ];
  assert.deepEqual(keys(...good), []);
});

test("答辩状没写请求怎么判、证据目录的一项掉在表外：报；写了结语、都在表里的不报", () => {
  const doc = (tail: string[], loose: string[]): AmountDoc =>
    ({
      filename: "民事答辩状.docx",
      kind: "docx",
      paragraphs: [...Array.from({ length: 9 }, (_, i) => ({ where: `答辩意见 第 ${i + 1} 段`, text: "原告主张的质量问题没有证据证明。" })), ...tail.map((text) => ({ where: "结尾 第 1 段", text })), ...loose.map((text) => ({ where: "证据目录 第 1 段", text }))],
      rows: [1, 2].map((n) => ({ where: `证据目录 表格第 ${n} 行`, cells: [`证据${n}`, "合同"], columns: ["编号", "证据名称"] })),
    }) as AmountDoc;
  const keys = (d: AmountDoc) => checkFilingForm([d]).map((x) => x.key.split("|")[0]);
  assert.deepEqual(keys(doc([], ["证据5：《质量异议函》及签收记录。"])), ["answer-no-ask", "catalog-loose"]);
  assert.deepEqual(keys(doc(["综上，请求驳回原告的全部诉讼请求。"], ["以下证据均为拟提交证据。"])), []);
});

test("对外文书引了写给法务、律师的内部说明：报；引证据、清单里提到、抬头不是写给律师的不报", () => {
  const inner = [{ filename: "07-人事部情况说明（2026-11-02）.docx", content: "人事部情况说明（虚构）\n致：公司法务部／外聘律师\n一、……" }];
  const doc = (filename: string, text: string): AmountDoc => ({ filename, kind: "docx", paragraphs: [{ where: "二 第 1 段", text }], rows: [] }) as AmountDoc;
  const said = "根据《人事部情况说明（2026年11月2日）》，部门负责人虽口头承认点过同意。";
  const keys = (d: AmountDoc, m = inner) => checkInternalCited([d], m).map((x) => x.key.split("|")[0]);
  assert.deepEqual(keys(doc("劳动仲裁答辩书.docx", said)), ["internal-cited"]);
  assert.deepEqual(keys(doc("劳动仲裁答辩书.docx", "审批记录显示人力资源部驳回（证据十一）。")), []);
  assert.deepEqual(keys(doc("提交前核对清单.docx", said)), []);
  assert.deepEqual(keys(doc("民事答辩状.docx", "住所为某市（被告证据1第7.1条、当事人信息材料）。"), []), ["internal-cited"]);
  assert.deepEqual(keys(doc("民事答辩状.docx", "原告提交的《检测报告》未载明含水率。"), [{ filename: "检测报告.docx", content: "检测报告\n致：某公司\n" }]), []);
});

test("管辖权异议把约定的连接点说成对方住所地：报；说对的、没写明谁是卖方的不报", () => {
  const doc = (...t: string[]): AmountDoc => ({ filename: "管辖权异议申请书.docx", kind: "docx", paragraphs: t.map((text, i) => ({ where: `事实与理由 第 ${i + 1} 段`, text })), rows: [] }) as AmountDoc;
  const keys = (d: AmountDoc) => checkJurisdictionSide([d]).map((x) => x.key.split("|")[0]);
  const head = ["申请人（本案被告）：甲机械有限公司。", "被申请人（本案原告）：乙包装有限公司。", "申请人系合同卖方，住所为苏州市。"];
  assert.deepEqual(keys(doc(...head, "协议所选卖方住所地即买方提起诉讼时的原告住所地，与争议有实际联系。")), ["jurisdiction-side"]);
  assert.deepEqual(keys(doc(...head, "协议所选买方住所地即本案被告住所地。")), ["jurisdiction-side"]);
  assert.deepEqual(keys(doc(...head, "协议所选卖方住所地即本案被告住所地，与争议有实际联系。")), []);
  assert.deepEqual(keys(doc(...head, "买方住所地即本案原告住所地，双方没有约定。")), []);
  assert.deepEqual(keys(doc(...head.slice(0, 2), "协议所选卖方住所地即原告住所地。")), []);
});

test("“发生担保效力的风险较高”漏了“不”：正文、表格里都报；写对的不报", () => {
  const doc = (cell: string): AmountDoc => ({ filename: "法律意见书（草稿）.docx", kind: "docx", paragraphs: [{ where: "一、简要结论 第 1 段", text: "结论如下。" }], rows: [{ where: "一、简要结论 表格第 1 行", cells: ["合同效力", cell], columns: ["问题", "结论"] }] }) as AmountDoc;
  const keys = (d: AmountDoc) => checkFilingForm([d]).map((x) => x.key.split("|")[0]);
  assert.deepEqual(keys(doc("保证合同对甲公司发生担保效力的风险较高，直接要求全额保证责任的把握不大。")), ["effect-reversed"]);
  for (const ok of ["保证合同对甲公司不发生担保效力的风险较高。", "发生担保效力的可能性较小。", "合同未产生约束效力的风险较高。"]) assert.deepEqual(keys(doc(ok)), [], ok);
});

test("自我约束的话外露、用了已废止的制度没提：报；承诺书、提过废止、认不准版本的不报", () => {
  const docx = (name: string, ...t: string[]): AmountDoc => ({ filename: name, kind: "docx", paragraphs: t.map((text, i) => ({ where: `第 ${i + 1} 段`, text })), rows: [] }) as AmountDoc;
  const xlsx = (cell: string): AmountDoc => ({ filename: "测算表.xlsx", kind: "xlsx", paragraphs: [], rows: [{ where: "请求项 第 5 行", cells: ["付款日", cell] }] }) as unknown as AmountDoc;
  const keys = (docs: AmountDoc[], mats: { filename: string; content: string }[] = []) => checkOwnWords(docs, mats).map((x) => x.key.split("|")[0]);
  assert.deepEqual(keys([xlsx("未见付款凭证，不虚构付款日")]), ["self-rule"]);
  assert.deepEqual(keys([xlsx("未见付款凭证，由财务补")]), []);
  assert.deepEqual(keys([docx("承诺书.docx", "本人承诺所述属实，不虚构事实。")]), []);
  const book = [{ filename: "员工手册（2023版）.docx", content: "本手册自2023年6月1日起施行，原《员工手册（2021版）》同时废止。" }];
  assert.deepEqual(repealedRulesIn(book[0]!.content), [{ title: "员工手册", version: "2021版" }]);
  assert.deepEqual(keys([docx("解除风险备忘录.docx", "2021版手册的连续旷工条款可作补充依据。")], book), ["rule-repealed"]);
  assert.deepEqual(keys([docx("解除风险备忘录.docx", "2021版手册已由2023版宣告废止，能否再用取决于2023版是否依法制定。")], book), []);
  assert.deepEqual(keys([docx("解除风险备忘录.docx", "2023版手册第4.7条规定了请假流程。")], book), []);
  assert.deepEqual(keys([docx("劳动仲裁答辩书.docx", "2021版手册第5.3条。")], book), []);
  assert.deepEqual(repealedRulesIn("原《中华人民共和国合同法》同时废止。"), []);
});

test("先后写反：7月15日发的函，不能说是7月28日维修之后才提的；顺序对的、说别的事的不报", () => {
  const doc = (t: string) => [{ filename: "民事答辩状.docx", kind: "docx" as const, paragraphs: [{ where: "第 1 段", text: t }] }] as never;
  const bad = "原告于2026年7月15日书面致函被告，要求更换或减价，属实。但书面提出更换或减价要求距验收已8个月余，且系在2026年2月27日、4月15日及7月28日维修记录所载修复之后提出。";
  const hit = checkAfterItself(doc(bad));
  assert.equal(hit.length, 1);
  assert.match(hit[0]!.problem, /2026年7月15日.*7月28日/);
  assert.deepEqual(checkAfterItself(doc(bad.replace("4月15日及7月28日", "4月15日"))), []);
  assert.deepEqual(checkAfterItself(doc("设备于2025年11月3日验收。原告首次书面提出减价要求系在验收合格8个月之后提出。")), []);
  assert.deepEqual(checkAfterItself(doc("被告于2026年7月28日更换链条。原告于2026年9月17日委托检测，系在2026年7月28日修复之后委托。")), []);
});

test("合同审查意见书：标“可谈判”却放进必争、“可换”却没写退到哪一步，各报一条；对得上的不报", () => {
  const doc = (group: string, items: [string, string[]][]): AmountDoc[] => [
    {
      filename: "审查意见书（致客户）.docx",
      kind: "docx",
      paragraphs: [["二、总体意见", group] as const, ...items.flatMap(([head, ts]) => ts.map((t) => [head, t] as const))].map(([head, text], i) => ({ where: `${head} 第 ${i + 1} 段`, text })),
    } as AmountDoc,
  ];
  const items: [string, string[]][] = [
    ["问题1｜第2.1条｜建议修改｜一般", ["首选修改：列明清单。"]],
    ["问题2｜第3.2条｜可谈判｜重大", ["首选修改：不自动续期。", "可退让：提前30日通知。"]],
    ["问题3｜第4.1条｜必须修改｜重大", ["首选修改：设上限。"]],
  ];
  const keys = (g: string) => checkReviewOpinion(doc(g, items), []).map((x) => x.key);
  assert.deepEqual(keys("谈判分组如下：必争为问题2—3；可换为问题1；可让为问题9。"), ["review-tier|2", "review-trade|1"]);
  assert.deepEqual(keys("谈判分组如下：必争为问题3；可换为问题2；可让为问题1。"), []);
  assert.deepEqual(keys("本轮必争的是会员数据。"), [], "没有列问题号的不猜");
  assert.ok(checkReviewOpinion(doc("必争为问题2", items), []).every((x) => x.judge));
});
