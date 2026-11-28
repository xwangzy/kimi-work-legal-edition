import { text, mask, flat, goto } from "./lib.mjs";
export default async ({ page, shot }) => {
  await page.waitForTimeout(Number(process.env.W || 4000));
  if (process.env.H) await goto(page, process.env.H, 4000);
  console.log("URL", page.url());
  console.log("TEXT", mask(flat(await text(page))).slice(0, Number(process.env.N || 3000)));
  if (process.env.TAG) await shot(process.env.TAG, { full: !!process.env.FULL });
};
