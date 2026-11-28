// 打开任务页：RUN MID；PICK=选项文字（回答问题）；APPROVE=1（批准计划）；TAG
import { btn, flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-runview.log`, /^runs\.(answer|approve|node_enqueue)/);
  await page.waitForTimeout(3000);
  await goto(page, `run/${process.env.RUN}/${process.env.MID}`, 5000);
  console.log("RUN PAGE:", flat(await page.locator("main").first().innerText()).slice(-1500));
  await shot(`${TAG}-before`);
  if (process.env.PICK) {
    await page.locator("button, label, [role=radio], [role=option]", { hasText: process.env.PICK }).first().click(); await page.waitForTimeout(600);
    const sub = page.locator("button:visible", { hasText: /^\s*(提交|确定|继续|发送|回答|提交回答)\s*$/ }).last();
    console.log("SUBMIT BTN:", await sub.count() ? flat(await sub.innerText()) : "none", "| buttons:", (await page.locator("main button:visible").allInnerTexts()).map(flat).filter(Boolean).slice(-12).join(" | "));
    if (await sub.count()) await sub.click();
    await page.waitForTimeout(4000);
  }
  if (process.env.APPROVE) {
    console.log("BUTTONS:", (await page.locator("main button:visible").allInnerTexts()).map(flat).filter(Boolean).slice(-15).join(" | "));
    const ok = page.locator("main button:visible", { hasText: new RegExp(process.env.APPROVE) }).first();
    if (await ok.count()) { await ok.click(); await page.waitForTimeout(4000); }
  }
  console.log("AFTER:", flat(await page.locator("main").first().innerText()).slice(-800));
  await shot(`${TAG}-after`);
};
