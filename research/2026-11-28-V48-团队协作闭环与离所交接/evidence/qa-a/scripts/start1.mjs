// 发起任务到“开始前确认”：MID GOAL TAG（只看，不开跑）
import { btn, flat, goto, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-start.log`, /^(runs\.|ai_authorization|matters\.suspects|matters\.consent)/);
  await page.waitForTimeout(3000);
  await goto(page, "matter/" + process.env.MID, 4500);
  await btn(page, /^\s*发起任务\s*$/).first().click(); await page.waitForTimeout(1500);
  console.log("AFTER CLICK:", flat(await page.locator("main").first().innerText()).slice(0, 800));
  await shot(`${TAG}-compose`);
  await page.locator("textarea:visible").first().fill(process.env.GOAL);
  await page.locator("textarea:visible").first().press("Enter"); await page.waitForTimeout(5000);
  console.log("SHEET:", flat(await page.locator("body").innerText()).slice(0, 3000));
  await shot(`${TAG}-confirm`, { full: true });
};
