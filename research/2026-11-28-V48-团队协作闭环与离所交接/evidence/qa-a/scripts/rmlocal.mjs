import { flat, goto, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, `${process.env.TAG}-rmlocal.log`, /^matters\.remove_local_copy/);
  await page.waitForTimeout(3000);
  const later = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).locator("button", { hasText: "以后再说" });
  if (await later.count()) await later.first().click();
  await goto(page, "matter/" + process.env.MID, 6000);
  await page.locator("button", { hasText: "从我的电脑移除" }).first().click(); await page.waitForTimeout(1000);
  const d = page.locator("[role=dialog], .modal").filter({ hasText: "从我的电脑移除" }).last();
  console.log("DIALOG:", flat(await d.innerText()));
  const inp = d.locator("input"); if (await inp.count()) await inp.first().fill(process.env.TITLE);
  await d.locator("button.btn-primary, button.btn-danger-solid, button", { hasText: /^\s*从我的电脑移除\s*$/ }).last().click(); await page.waitForTimeout(6000);
  console.log("AFTER:", flat(await page.locator("main").innerText()).slice(0, 800));
  await shot(`${process.env.TAG}-after`, { full: true });
};
