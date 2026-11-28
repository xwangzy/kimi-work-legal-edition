// 事项 ⋯ → 当事人名单；ADD="姓名:别名、别名;姓名:"（自然人）；TAG
import { flat, goto, logInvokes } from "./lib.mjs";
export async function openMore(page, mid, label) {
  await goto(page, "matter/" + mid, 4500);
  await page.locator("button.tab-more").click(); await page.waitForTimeout(500);
  await page.locator("[role=menu] button, [role=menuitem]", { hasText: label }).first().click(); await page.waitForTimeout(2500);
}
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-parties.log`, /^matters\.parties/);
  await page.waitForTimeout(3000);
  await openMore(page, process.env.MID, "当事人名单");
  for (const item of (process.env.ADD || "").split(";").filter(Boolean)) {
    const [name, aliases = ""] = item.split(":");
    await page.locator('input[placeholder^="名称（关联方"]').fill(name);
    await page.locator('input[placeholder^="别名"]').fill(aliases);
    await page.locator("button", { hasText: "加入词典" }).click(); await page.waitForTimeout(1500);
  }
  console.log("PARTIES:", flat(await page.locator("main").first().innerText()).replace(/^[\s\S]*?当事人名单/, "").slice(0, 1500));
  await shot(`${TAG}-parties`);
};
