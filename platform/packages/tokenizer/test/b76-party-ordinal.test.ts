/**
 * 第 76 批 L 回归（L-cr4 增资协议回稿 v2，评分 15 未通过）：合同把丁方（原股东）分作“丁一　沈拂柳；丁二　杭州……；丁三　宁波……”，
 * 签字栏写“丁一（签字）：　　丁二：……”。角色词“丁方”后的“丁一”被读成姓名学进事项令牌表，签字栏与助手写的“丁一未列入股权表”
 * 都成了〔自然人〕：独立复核造出一个不存在的主体，修订稿把“丁一”序号删了。
 * 修法：天干字加单个数字、后面不再接名字，且本段另有“丁方”或同一天干的其他序号时是合同方内的序号，不读姓名；单独出现的“丁一”仍按真名认。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { MatterTokenizer, recognizeNames } from "../src/index.ts";

const KEY = randomBytes(32);
const PARTY = "丁方（原股东）：丁一　沈拂柳（身份证号码：330102198707261281）；丁二　杭州栖梧企业管理合伙企业（有限合伙）（统一社会信用代码：91330108MA2H0R6WXM）；丁三　宁波岚汐创业投资有限公司（统一社会信用代码：91330212MA2AJ5P9X9）";
const SIGN = "丁一（签字）：　　丁二：杭州栖梧企业管理合伙企业（有限合伙）（盖章）　　丁三：宁波岚汐创业投资有限公司（盖章）";

test("合同方内序号“丁一 / 丁二 / 丁三”不读成姓名，序号后的真名照常认（L-cr4 原句）", () => {
  assert.deepEqual([...recognizeNames(PARTY)], ["沈拂柳"]);
  assert.deepEqual([...recognizeNames(SIGN)], []);
  const tk = new MatterTokenizer({ matterKey: KEY });
  const a = tk.tokenize(PARTY).text;
  assert.match(a, /丁一　/);
  assert.match(a, /丁二　/);
  assert.doesNotMatch(a, /沈拂柳/, "真名仍令牌化");
  // 同一事项后来的文字：签字栏、助手写的说明里的“丁一”保持原样（没有学进令牌表）
  assert.equal(tk.tokenize(SIGN).text, SIGN);
  assert.equal(tk.tokenize("丁一未列入股权表，应核对。").text, "丁一未列入股权表，应核对。");
});

test("单独出现、或后面还接名字的“丁一”照常按真名认", () => {
  assert.deepEqual([...recognizeNames("原告：丁一，男，1990年生。")], ["丁一"]);
  assert.deepEqual([...recognizeNames("证人丁一明出庭作证。")], ["丁一明"]);
  assert.deepEqual([...recognizeNames("甲方：丁一明，身份证号见附件；乙方：杭州某公司。")], ["丁一明"]);
});
