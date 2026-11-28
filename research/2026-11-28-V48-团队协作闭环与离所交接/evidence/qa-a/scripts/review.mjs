// 复核页：ART（artifact_id 或 artifact_version_id 路由参数）；ACT=submit|approve|reject|send|look；ASSIGNEE=姓名；NOTE=退回意见；TAG
import { btn, flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG, ACT = process.env.ACT || "look";
  logInvokes(page, `${TAG}-review.log`, /^(review\.|artifacts\.deliver|deliver)/);
  await page.waitForTimeout(3000);
  await goto(page, "review/" + process.env.ART, 6000);
  const main = page.locator("main").first();
  console.log("REVIEW:", flat(await main.innerText()).slice(0, 1600));
  await shot(`${TAG}-before`);
  if (ACT === "submit") {
    if (process.env.ASSIGNEE) {
      const sel = page.locator('.select-trigger[aria-label^="交给谁复核"]');
      console.log("SELECTS:", await sel.count(), await sel.first().getAttribute("aria-label"));
      if (await sel.count()) { await sel.first().scrollIntoViewIfNeeded(); await sel.first().click(); await page.waitForTimeout(800); if (process.env.SHOTOPTS) await shot(`${TAG}-reviewer-options`); console.log("REVIEWERS:", flat(await page.locator("[role=listbox]").last().innerText())); await page.locator("[role=listbox] [role=option]", { hasText: process.env.ASSIGNEE }).first().click(); await page.waitForTimeout(400); }
    }
    const b = page.locator("button.btn-primary", { hasText: /交给|提交复核/ }).first();
    console.log("SUBMIT BTN:", flat(await b.innerText()));
    await b.click(); await page.waitForTimeout(4000);
  }
  if (ACT === "reject") {
    if (process.env.NOTE) await page.locator('input[aria-label="退回意见"]').fill(process.env.NOTE);
    await page.locator("button", { hasText: /^\s*退回\s*$/ }).click(); await page.waitForTimeout(1500);
    const c = page.locator("[role=alertdialog] button, .modal button", { hasText: /确定退回|退回/ }).last();
    if (await c.count()) { await c.click(); }
    await page.waitForTimeout(4000);
  }
  if (ACT === "send") { await page.locator("button", { hasText: "登记已发出" }).click(); await page.waitForTimeout(4000); }
  console.log("AFTER:", flat(await main.innerText()).slice(0, 1600));
  await shot(`${TAG}-after`);
};
