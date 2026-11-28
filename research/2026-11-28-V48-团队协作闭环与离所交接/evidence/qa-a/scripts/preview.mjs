import { flat, goto, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  logInvokes(page, `${process.env.TAG}-preview.log`, /^(artifacts\.render_html|matters\.tokens\.restore)/);
  await page.waitForTimeout(3000);
  await goto(page, "review/" + process.env.ART, 8000);
  const fr = page.frameLocator("iframe").first();
  let t = "";
  try { t = flat(await fr.locator("body").innerText({ timeout: 8000 })); } catch { t = "(no iframe) " + flat(await page.locator("main").innerText()); }
  const names = ["陈思远","林国栋","周卫东","老周","赵丽娟","赵姐","孙浩然","王晓雯"];
  console.log("PREVIEW names:", JSON.stringify(Object.fromEntries(names.filter((n) => t.includes(n)).map((n) => [n, t.split(n).length - 1]))), "tokens:", (t.match(/〔[^〕]{1,30}〕/g) || []).length);
  console.log("PREVIEW head:", t.slice(0, 400));
  const pv = page.locator("iframe").first(); if (await pv.count()) await pv.scrollIntoViewIfNeeded();
  await shot(`${process.env.TAG}-preview`);
};
