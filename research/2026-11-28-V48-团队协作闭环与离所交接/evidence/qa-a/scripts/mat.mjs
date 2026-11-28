// 事项页加材料：MID FILE TAG
import { flat, logInvokes } from "./lib.mjs";
import { openTab } from "./members.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, `${process.env.TAG}-materials.log`, /^materials\.(import|triage)/);
  await page.waitForTimeout(3000);
  await openTab(page, process.env.MID, /^\s*材料/);
  await page.locator("input[type=file]").first().setInputFiles(process.env.FILE);
  await page.waitForTimeout(8000);
  console.log("AFTER:", flat(await page.locator("main").first().innerText()).slice(0, 900));
  await shot(process.env.TAG);
};
