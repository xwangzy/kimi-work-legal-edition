import { flat, logInvokes } from "./lib.mjs";
import { openTab } from "./members.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-rm.log`, /^matters\.members\.(remove|add)/);
  await page.waitForTimeout(3000);
  await openTab(page, process.env.MID, /事项成员/);
  const row = page.locator(".mm-list > li", { hasText: process.env.WHO }).first();
  await row.locator("button", { hasText: /移出/ }).first().click(); await page.waitForTimeout(600);
  const c = page.locator(`[role=alertdialog][aria-label="移出${process.env.WHO}"]`);
  console.log("ASK:", flat(await c.innerText()));
  await shot(`${TAG}-ask`);
  await c.locator("button", { hasText: /确定|移出/ }).first().click(); await page.waitForTimeout(6000);
  console.log("AFTER:", flat(await page.locator("main").innerText()).replace(/^[\s\S]*?事项成员 ⋯/, "").slice(0, 600));
  await shot(`${TAG}-after`);
};
