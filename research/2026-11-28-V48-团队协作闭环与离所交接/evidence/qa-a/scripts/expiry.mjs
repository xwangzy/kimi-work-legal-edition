import { flat, goto, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 6000);
  const t = flat(await page.locator("main").innerText());
  console.log("TEAM:", (t.match(/.{0,30}(到期|续期|过期).{0,140}/g) || ["(无)"]).join(" || "));
  const row = page.locator("#row-share-relay, .device-row:has(.device-k:text('团队共享'))").first();
  if (await row.count()) { await row.scrollIntoViewIfNeeded(); }
  await shot(`${TAG}-team`);
  await goto(page, "", 5000);
  const h = flat(await text(page));
  console.log("HOME:", (h.match(/.{0,30}(到期|续期).{0,120}/g) || ["(无)"]).join(" || "));
  await shot(`${TAG}-home`);
};
