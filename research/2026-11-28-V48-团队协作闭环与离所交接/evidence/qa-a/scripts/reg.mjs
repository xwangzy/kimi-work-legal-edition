// 注册（dry-run 短信）：P 手机 / E 邮箱 / N 姓名 / PW / CODE 邀请码（可选）/ ORG 律所名（可选）/ TAG
import { btn, text, mask, flat, waitText } from "./lib.mjs";
export default async ({ page, shot }) => {
  const { P, E, N, PW, CODE, ORG, TAG } = process.env;
  await page.waitForSelector("[data-auth-page]", { timeout: 120000 });
  await page.waitForTimeout(1200);
  await page.locator("[data-auth-page] button.btn-link").filter({ hasText: /^\s*注册\s*$/ }).first().click();
  await page.waitForTimeout(500);
  await page.locator('input[type="tel"]:visible').fill(P);
  await btn(page, /^\s*获取验证码\s*$/).first().click();
  await page.waitForFunction(() => /测试环境：验证码是\s*\d+/.test(document.body.innerText), null, { timeout: 30000 });
  const code = (await text(page)).match(/测试环境：验证码是\s*(\d+)/)[1];
  await page.locator('input[autocomplete="one-time-code"]:visible').fill(code);
  await btn(page, /^\s*下一步\s*$/).click();
  await page.waitForTimeout(400);
  await page.locator('input[autocomplete="name"]:visible').fill(N);
  await page.locator('input[type="email"]:visible').fill(E);
  await page.locator('input[type="password"]:visible').first().fill(PW);
  if (CODE || ORG) {
    await btn(page, /律所名称 \/ 邀请码/).click();
    await page.waitForTimeout(300);
    if (CODE) { await page.locator("input.activate-code:visible").fill(CODE); await page.waitForTimeout(300); }
    if (ORG && (await page.locator('input[autocomplete="organization"]:visible').count())) await page.locator('input[autocomplete="organization"]:visible').fill(ORG);
    console.log("FORM", mask(flat(await page.locator("form[data-auth-step]").innerText())));
    if (process.env.SHOTFORM) {
      // 截图前遮掉密码框与手机号按钮
      await page.evaluate(() => { for (const i of document.querySelectorAll('input[type=password]')) i.style.webkitTextSecurity = "disc"; for (const b of document.querySelectorAll('.auth-title-side .btn-link')) b.textContent = "1** **** **** · 修改"; const c = document.querySelector('input.activate-code'); if (c) c.value = c.value.replace(/[0-9A-Z]/g, '•'); });
      await shot(`${TAG}-register-form-code`);
    }
  }
  await btn(page, /^\s*注册并继续\s*$/).click();
  const t0 = Date.now(); let ok = false;
  for (let i = 0; i < 300; i++) {
    await page.waitForTimeout(500);
    const t = await text(page);
    if (/新建任务/.test(t)) { ok = true; break; }
    if (/role="alert"/.test("") ) break;
  }
  console.log(ok ? "IN after " + (Date.now() - t0) / 1000 + " s" : "NOT IN: " + mask(flat(await text(page))).slice(0, 600));
  await page.waitForTimeout(3000);
  await shot(`${TAG}-home`);
  console.log("SIDEBAR", flat(await page.locator(".sidebar-foot").innerText().catch(() => "")));
};
