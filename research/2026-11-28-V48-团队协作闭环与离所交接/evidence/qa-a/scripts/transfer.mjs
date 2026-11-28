// 事项成员页 ⋯ → 把负责人交给…：MID TO（姓名）AFTER（一起办|只看）TAG
import { flat, logInvokes } from "./lib.mjs";
import { openTab } from "./members.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-transfer.log`, /^(matters\.owner_transfer|matters\.members\.list)/);
  await page.waitForTimeout(3000);
  await openTab(page, process.env.MID, /事项成员/);
  await page.locator('button[aria-label="事项成员的更多操作"]').click(); await page.waitForTimeout(500);
  console.log("MENU:", flat(await page.locator(".mm-more-menu").innerText()));
  await shot(`${TAG}-menu`);
  await page.locator(".mm-more-menu [role=menuitem], .mm-more-menu button").filter({ hasText: "把负责人交给" }).first().click(); await page.waitForTimeout(800);
  const dlg = page.locator("[role=dialog], .modal").last();
  console.log("DIALOG1:", flat(await dlg.innerText()));
  const sel = dlg.locator('.select-trigger[aria-label^="交给谁"]');
  await sel.click(); await page.waitForTimeout(400);
  console.log("CANDIDATES:", flat(await page.locator("[role=listbox]").last().innerText()));
  await page.locator("[role=listbox] [role=option]", { hasText: process.env.TO }).first().click(); await page.waitForTimeout(300);
  await dlg.locator("button[role=radio]", { hasText: process.env.AFTER || "一起办" }).click(); await page.waitForTimeout(300);
  await shot(`${TAG}-dialog-pick`);
  await dlg.locator("button.btn-primary").click(); await page.waitForTimeout(600);
  console.log("DIALOG2:", flat(await dlg.innerText()));
  await shot(`${TAG}-dialog-confirm`);
  await dlg.locator("button.btn-primary").click(); await page.waitForTimeout(5000);
  console.log("AFTER:", flat(await page.locator("main").innerText()).replace(/^[\s\S]*?事项成员 ⋯/, "").slice(0, 900));
  await shot(`${TAG}-after`);
};
