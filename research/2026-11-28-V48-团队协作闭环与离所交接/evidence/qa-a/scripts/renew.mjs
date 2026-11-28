import { flat, goto, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, "a9-jia-renew-ui.log", /share_relay/);
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 6000);
  const m = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).last();
  await m.waitFor({ timeout: 15000 });
  await m.locator("button", { hasText: "确认续期" }).click(); await page.waitForTimeout(5000);
  const row = page.locator("#row-share-relay"); await row.scrollIntoViewIfNeeded();
  console.log("ROW AFTER:", flat(await row.innerText()));
  await shot("a9-jia-renewed");
};
