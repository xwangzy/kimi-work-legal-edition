import { flat, goto, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  await page.waitForTimeout(3000);
  await goto(page, "", 5000);
  const t = flat(await text(page));
  console.log("HOME:", (t.match(/.{0,60}(等你复核|交给你复核|待你复核|等.{1,4}复核).{0,120}/g) || ["(无)"]).join(" || "));
  await shot(`${TAG}-home`);
  await goto(page, "matter/" + process.env.MID, 5000);
  const t2 = flat(await page.locator("main").innerText());
  console.log("MATTER:", (t2.match(/.{0,40}(等你复核|交给你复核|待你复核|等.{1,4}复核).{0,120}/g) || ["(无)"]).join(" || "));
  await shot(`${TAG}-matter-board`);
  if (process.env.ART) { await goto(page, "review/" + process.env.ART, 6000); const t3 = flat(await page.locator("main").innerText()); console.log("REVIEW:", t3.slice(0, 700)); await shot(`${TAG}-review`); }
};
