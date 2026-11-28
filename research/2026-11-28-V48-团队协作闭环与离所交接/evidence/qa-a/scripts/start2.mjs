// 发起任务并真正开始：MID GOAL TAG KIND=委托合同中的 AI 条款
import { btn, flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-start.log`, /^(runs\.(start|estimate|approve|answer)|ai_authorization|matters\.suspects|matters\.consent)/);
  await page.waitForTimeout(3000);
  await goto(page, "matter/" + process.env.MID, 4500);
  await btn(page, /^\s*发起任务\s*$/).first().click(); await page.waitForTimeout(1500);
  if (process.env.PLANOFF) { const t = page.locator("button:visible", { hasText: "先给我看计划" }).first(); if (await t.count()) { await t.click(); await page.waitForTimeout(500); console.log("PLAN TOGGLE:", await t.getAttribute("aria-pressed"), await t.getAttribute("aria-checked")); } }
  await page.locator("textarea:visible").first().fill(process.env.GOAL);
  await page.locator("textarea:visible").first().press("Enter"); await page.waitForTimeout(5000);
  const dlg = page.locator(".modal, [role=dialog]").last();
  if (process.env.KIND) {
    await dlg.locator("button, [role=radio]", { hasText: process.env.KIND }).first().click(); await page.waitForTimeout(800);
    const ref = dlg.locator("label.authz-ref input, .authz-ref input").first();
    if (await ref.count()) { await ref.fill(process.env.REF || "委托代理合同第 9 条（AI 辅助条款）"); await page.waitForTimeout(400); }
    console.log("CARD AFTER KIND:", flat(await dlg.innerText()).slice(0, 2500));
  }
  // 把授权卡第二段滚进来拍一张
  const sec = dlg.locator("text=选团队共享时已发生").first();
  if (await sec.count()) { await sec.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); await shot(`${TAG}-authz-team-section`); }
  const go = dlg.locator("button.btn-primary").last();
  console.log("GO:", flat(await go.innerText()), "disabled:", await go.isDisabled());
  if (process.env.NOGO) return;
  await go.click(); await page.waitForTimeout(2500);
  const notice = page.locator("button", { hasText: "我知道了，继续" });
  if (await notice.count()) { console.log("AI NOTICE shown:", flat(await page.locator(".ai-notice").innerText())); await shot(`${TAG}-ai-notice`); await notice.click(); }
  await page.waitForTimeout(8000);
  console.log("URL:", page.url());
  console.log("AFTER GO:", flat(await text(page)).slice(0, 1500));
  await shot(`${TAG}-started`);
};
