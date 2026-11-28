import { flat, goto } from "./lib.mjs";
export default async ({ page }) => {
  await page.waitForTimeout(3000);
  await goto(page, "review/" + process.env.ART, 7000);
  const m = page.locator("main");
  console.log("BUTTONS:", (await m.locator("button:visible").allInnerTexts()).map(flat).filter(Boolean).join(" | "));
  console.log("CHECKS:", (await m.locator("label:has(input[type=checkbox])").allInnerTexts()).map(flat).join(" | "));
  console.log("TAIL:", flat(await m.innerText()).slice(-1500));
};
