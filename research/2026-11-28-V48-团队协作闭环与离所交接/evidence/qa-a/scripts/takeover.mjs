import { flat, logInvokes, text } from "./lib.mjs";
import { openTab } from "./members.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-takeover.log`, /^(matters\.relay_takeover|matters\.members|team\.refresh)/);
  await page.waitForTimeout(3000);
  await openTab(page, process.env.MID, /事项成员/);
  console.log("BEFORE:", flat(await page.locator("main").innerText()).replace(/^[\s\S]*?事项成员 ⋯/, "").slice(0, 900));
  await shot(`${TAG}-before`);
  if (process.env.NOGO) return;
  const notice = page.locator(".mm-notice", { hasText: "接手" }).first();
  await notice.locator("button").first().click(); await page.waitForTimeout(600);
  console.log("CONFIRM:", flat(await page.locator('[role=alertdialog][aria-label="由你接手同步管理"]').innerText()));
  await shot(`${TAG}-confirm`);
  await page.locator('[role=alertdialog][aria-label="由你接手同步管理"] button.btn-primary, [role=alertdialog][aria-label="由你接手同步管理"] button').filter({ hasText: /接手/ }).last().click();
  await page.waitForTimeout(6000);
  console.log("AFTER:", flat(await page.locator("main").innerText()).replace(/^[\s\S]*?事项成员 ⋯/, "").slice(0, 900));
  await shot(`${TAG}-after`);
};
