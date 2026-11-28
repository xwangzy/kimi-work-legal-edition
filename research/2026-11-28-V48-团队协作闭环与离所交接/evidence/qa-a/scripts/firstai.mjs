import { btn, flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, `${process.env.TAG}-start.log`, /^(runs\.|ai_authorization|account\.onboarding)/);
  await page.waitForTimeout(3000);
  await goto(page, "matter/" + process.env.MID, 5000);
  const t = flat(await text(page));
  console.log("FIRSTAI:", t.match(/开始用 AI 之前.{0,700}/)?.[0]);
  await shot(`${process.env.TAG}-firstai`);
  const d = page.locator(".modal, [role=dialog]").last();
  if (await d.count()) { console.log("DLG BUTTONS:", (await d.locator("button").allInnerTexts()).join(" | ")); }
};
