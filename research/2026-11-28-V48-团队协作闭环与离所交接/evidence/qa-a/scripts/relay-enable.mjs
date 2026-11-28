import { btn, flat, goto, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, "a1-jia-relay-enable.log", /share_relay|firm_policy/);
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 4500);
  const row = page.locator("#row-share-relay"); await row.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  console.log("ROW BEFORE:", flat(await row.innerText()));
  await row.locator("button", { hasText: /开通|续期/ }).first().click(); await page.waitForTimeout(1200);
  const m = page.locator(".modal, [role=dialog]").last();
  console.log("MODAL:", flat(await m.innerText()));
  await shot("a1-jia-relay-enable-modal");
  await m.locator("button.btn-primary").click();
  await page.waitForTimeout(5000);
  console.log("ROW AFTER:", flat(await row.innerText()));
  await row.scrollIntoViewIfNeeded(); await shot("a1-jia-relay-row-after");
};
