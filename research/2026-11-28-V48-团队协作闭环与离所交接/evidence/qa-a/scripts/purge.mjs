// 负责人删除团队事项：MID TITLE TAG（⋯ → 结案与删除 → 结案 → 提前删除 → 输入名称 → 删除）
import { flat, logInvokes, text } from "./lib.mjs";
import { openMore } from "./parties.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-purge.log`, /^matters\.(close|purge|lifecycle)/);
  await page.waitForTimeout(3000);
  const later = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).locator("button", { hasText: "以后再说" });
  if (await later.count()) await later.first().click();
  await openMore(page, process.env.MID, "结案与删除");
  const main = page.locator("main");
  const close = main.locator("button.btn-primary", { hasText: /^\s*结案\s*$/ });
  if (await close.count()) { await close.click(); await page.waitForTimeout(3000); }
  await page.locator('input[aria-label="保留期未届满，仍要提前删除"]').check(); await page.waitForTimeout(300);
  await page.locator('input[aria-label="提前删除原因"]').fill("客户书面要求删除（验收）");
  await page.locator('input[aria-label="输入事项名称以确认删除"]').fill(process.env.TITLE);
  const card = main.locator(".lifecycle-danger");
  console.log("DANGER CARD:", flat(await card.innerText()).slice(0, 700));
  await card.scrollIntoViewIfNeeded(); await shot(`${TAG}-before`);
  await card.locator("button", { hasText: "删除本事项数据" }).click(); await page.waitForTimeout(8000);
  console.log("AFTER:", flat(await main.innerText()).slice(0, 1500));
  await shot(`${TAG}-receipt`, { full: true });
};
