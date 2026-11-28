import { flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-sign.log`, /^(review\.|artifacts\.citations|ai_authorization)/);
  await page.waitForTimeout(3000);
  await goto(page, "review/" + process.env.ART, 7000);
  const m = page.locator("main");
  const n = await m.locator("button:visible", { hasText: /^\s*确认支持\s*$/ }).count();
  for (let i = 0; i < n; i++) { await m.locator("button:visible", { hasText: /^\s*确认支持\s*$/ }).first().click(); await page.waitForTimeout(700); }
  console.log("CONFIRMED citations:", n);
  for (const c of await m.locator("label:has(input[type=checkbox]) input[type=checkbox]").all()) if (!(await c.isChecked())) { await c.check(); await page.waitForTimeout(300); }
  const go = m.locator("button:visible", { hasText: /^\s*确认签发\s*$/ });
  console.log("SIGN disabled:", await go.isDisabled());
  await shot(`${TAG}-ready`);
  await go.click(); await page.waitForTimeout(2000);
  const dlg = page.locator("[role=dialog], .modal, [role=alertdialog]").last();
  if (await dlg.count()) { console.log("DIALOG:", flat(await dlg.innerText()).slice(0, 800)); await shot(`${TAG}-dialog`); const b = dlg.locator("button.btn-primary").last(); if (await b.count()) await b.click(); }
  await page.waitForTimeout(5000);
  console.log("AFTER:", flat(await m.innerText()).slice(0, 600));
  await shot(`${TAG}-after`);
};
