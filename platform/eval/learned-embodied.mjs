// 办案要点在真实任务里的体现（R-28 验收：适用范围内 20 条里 ≥ 18 条体现；不适用的 20 条一条都不用）。
// 用法：node eval/learned-embodied.mjs <栈名> seed     存 20 条适用、20 条不适用的要点
//       node eval/learned-embodied.mjs <栈名> check    任务跑完后：逐任务列用了哪几条（只看确定性带入；是否写进成稿由人对着成稿判）
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WORK, inv, runsOf, stackOf } from "./lib.mjs";

const [sn, act] = process.argv.slice(2);
const w = stackOf(sn);
// [标签, 适用的地位, 适用的程序词, 对立地位, 四条要点]
const SETS = [
  ["m06-pleading", "原告", "起诉状", "被告", ["起诉状“事实与理由”的最后单列一段，写明起诉前催告过几次、最后一次是哪一天", "合同第一次出现时写全名称与编号，之后一律简称“案涉合同”", "违约金的诉讼请求写明本金、起算日、标准三样，再写暂计金额", "起诉状末尾的附项写明副本份数，按被告人数计算"]],
  ["m11-preservation", "原告", "诉前保全", "被告", ["保全申请书单列“保全的必要性”一节，写出对方可能转移财产的具体迹象与来源", "保全请求写明以多少元为限", "担保方式写诉讼财产保全责任保险保函，还没有取得保单的写“拟”", "财产线索分两组列：可以直接冻结的、需要法院查询的"]],
  ["m22-demand-lit", "卖方", "催款律师函", "买方", ["律师函末尾写明回函的联系人与联系方式，材料没有的留【待填】", "回应对方质量异议时，先写对方函件的日期，再逐点回应", "欠款按已经到期的和尚未到期的分开写", "律师函结尾写明本函不构成对任何权利的放弃"]],
  ["m12-enforcement", "申请人", "强制执行", "被执行人", ["已经履行的款项逐笔写日期与金额，并写明抵扣的先后顺序", "加倍支付迟延履行期间的债务利息单列一项请求，写明起算日与截止日", "财产线索单独成段，按银行账户、不动产、对外债权分类", "执行依据的生效日期与履行期限届满日都写进申请书"]],
  ["m09-arbitration-app", "申请人", "仲裁", "被申请人", ["仲裁条款的原文在申请书里引一次，并注明是合同第几条", "付款节点用表格列出：节点、应付日、应付金额、已付金额", "请求对方承担律师费的，写明委托合同与付款凭证另行提交", "申请书写明争议金额合计是多少"]],
];
const file = join(WORK, `points-${sn}.json`);
if (act === "seed") {
  const out = [];
  for (const [tag, side, procedure, other, points] of SETS)
    for (const text of points) {
      const yes = await inv(w, "learned.save_point", { text, basis_type: "judgment", scope: { side, procedure } });
      const no = await inv(w, "learned.save_point", { text: `${text}（仅代理${other}时）`, basis_type: "judgment", scope: { side: other, procedure } });
      out.push({ tag, text, yes: yes.item.item_id, no: no.item.item_id });
    }
  writeFileSync(file, JSON.stringify(out, null, 1));
  console.log("已存", out.length, "条适用、", out.length, "条不适用");
} else {
  const pts = JSON.parse(readFileSync(file, "utf8"));
  const noes = new Set(pts.map((p) => p.no));
  let used = 0;
  let wrong = 0;
  for (const [tag] of SETS) {
    const r = runsOf(w).findLast((x) => x[0] === tag);
    if (!r) {
      console.log(tag, "没有发起");
      continue;
    }
    const mine = pts.filter((p) => p.tag === tag);
    const per = new Map();
    for (const p of pts) for (const [k, id] of [["yes", p.yes], ["no", p.no]]) if ((await inv(w, "learned.used_in", { item_id: id })).used_in.some((u) => u.run_id === r[1])) per.set(id, k);
    const got = mine.filter((p) => per.has(p.yes)).length;
    const bad = [...per].filter(([id]) => noes.has(id) || !mine.some((p) => p.yes === id)).length;
    used += got;
    wrong += bad;
    console.log(tag, r[1], `适用的带入 ${got}/4`, `不该带入的 ${bad}`);
  }
  console.log(`合计：适用的带入 ${used}/20；不该带入而带入 ${wrong}`);
}
