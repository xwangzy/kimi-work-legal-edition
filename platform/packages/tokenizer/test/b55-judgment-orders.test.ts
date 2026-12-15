/** V55 R-15：裁判文书主文里“被告于本判决生效之日起……”不读成姓名；姓于的真名照常认出。名字全部虚构。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { recognizeNames } from "../src/names.ts";

const names = (t: string): string[] => [...recognizeNames(t)];
test("主文里的“于本判决 / 于本裁决书 / 于本调解书”不是姓名", () => {
  for (const t of ["一、被告于本判决生效之日起十日内偿还原告借款", "被申请人于本裁决书生效之日起七日内支付", "被告石桥重工有限公司于本判决生效之日起十五日内支付", "申请人于本案审理中撤回", "被告于本调解书签收后付款"]) assert.deepEqual(names(t), [], t);
});
test("姓于的真名照常认出", () => {
  assert.deepEqual(names("被告：于本善，男，1980年出生。"), ["于本善"]);
  assert.ok(names("被告于志强于2025年3月借款").some((x) => x.startsWith("于志强")));
});
