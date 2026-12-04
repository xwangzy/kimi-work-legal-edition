/**
 * 第 76 批 L 回归（审合同三卡 L-cr2、L-cr4、L-cr5 独立评分都报）：给客户法务看的《审查意见书》写了“本所覆盖层”，L-cr4 还有“文本快照”。
 * 出处是审合同方法的输出规格——“审查范围与覆盖说明：……是否适用本所覆盖层”——内部叫法被当成意见书要写的一项。
 * 改为：方法只叫写“本所审查规则”且没有的不写；交付前检查把这类内部叫法当系统用语报出。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkDeliverable } from "../src/services/deliverable-check.ts";

const SKILL = new URL("../../../content/skills/contract-review/SKILL.md", import.meta.url);

test("交付前检查：意见书里的“本所覆盖层”“文本快照”报为系统内部用语；“本所审查规则”不报", () => {
  // 原句取自 L-cr2 第一轮《审查意见书（内部稿）》第一节
  const bad = checkDeliverable("审查意见书（内部稿）-会员数据平台技术服务合同", [
    { heading: "一、审查范围与覆盖说明", paragraphs: ["我方立场为甲方（委托方），审查版本为数衡云智提供稿；本次未适用本所覆盖层。", "对方回稿以文本快照方式读入，附件三未提供。"] },
  ]);
  const hits = bad.issues.filter((i) => /覆盖层|快照/.test(i.text ?? "") || /覆盖层|快照/.test(JSON.stringify(i)));
  assert.ok(hits.length >= 2, JSON.stringify(bad.issues, null, 1));
  assert.ok(hits.every((i) => /本所审查规则|材料名称/.test(i.fix)), JSON.stringify(hits));
  const good = checkDeliverable("审查意见书（内部稿）-会员数据平台技术服务合同", [
    { heading: "一、审查范围与覆盖说明", paragraphs: ["我方立场为甲方（委托方），审查版本为数衡云智提供稿；适用本所审查规则第 3、7 条。附件三未提供。"] },
  ]);
  assert.equal(good.issues.some((i) => /覆盖层|快照/.test(JSON.stringify(i))), false, JSON.stringify(good.issues));
});

test("审合同方法的输出规格不再要求写“是否适用本所覆盖层”；内部叫法注明成果里怎么称呼", () => {
  const s = readFileSync(SKILL, "utf8");
  const spec = s.slice(s.indexOf("## 5. 输出规格"));
  assert.ok(spec.length > 100);
  assert.equal(/覆盖层/.test(spec), false, "输出规格（意见书、清单要写的内容）里没有“覆盖层”");
  assert.match(s, /成果里称“本所审查规则”，不写文件名或“覆盖层”这类内部叫法/);
  assert.match(s, /没有本所规则的不写这一项/);
});
