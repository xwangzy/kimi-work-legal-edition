import { test } from "node:test";
import assert from "node:assert/strict";
import { sameStory } from "../src/services/same-story.ts";

const A = "本案诉讼费用应由被告承担，不能成立。诉讼费用负担并非由原告单方主张确定，而应取决于案件处理结果。依《诉讼费用交纳办法》第二十九条，诉讼费用由败诉方负担。原告第一至三项诉讼请求均缺乏依据，其要求答辩人承担全部诉讼费用，没有依据。";
const B = "本案诉讼费用应依《诉讼费用交纳办法》第二十九条由败诉方负担。原告第一至三项诉讼请求均缺乏依据，其要求答辩人承担本案诉讼费用亦不能成立。";
const C = "被告收到函件后拒不处理，与事实不符。服务记录载明，报修链条异响后次日进行临时张紧并订购配件，其后免费更换主传动链条，当日修复并由客户签字，不存在收到函件后拒不处理的情形，原告应当举证。";

test("两段讲同一件事：换了说法也认得出，只看刚写的段落，答辩请求的列项不算", () => {
  assert.deepEqual(sameStory([A, B, C], () => true), [[0, 1]]);
  assert.deepEqual(sameStory([A, B, C], (i) => i === 2), [], "两段都不是这次写的，不重提");
  assert.deepEqual(sameStory([`（四）${B}`, A], () => true), []);
  assert.deepEqual(sameStory([A, C], () => true), []);
});
