import { flat, goto, text } from "./lib.mjs";
import { openMore } from "./parties.mjs";
export default async ({ page, shot }) => {
  await page.waitForTimeout(3000);
  await openMore(page, process.env.MID, "数据去向记录");
  console.log("EGRESS TAB:", flat(await page.locator("main").first().innerText()).replace(/^[\s\S]*?数据去向记录 ⋯/, "").slice(0, 1800));
  await shot(`${process.env.TAG}-matter-dataflow`, { full: true });
  await goto(page, "connections/visibility", 4000);
  console.log("SETTINGS DATAFLOW:", flat(await page.locator("main").first().innerText()).slice(0, 1800));
  await shot(`${process.env.TAG}-settings-dataflow`, { full: true });
};
