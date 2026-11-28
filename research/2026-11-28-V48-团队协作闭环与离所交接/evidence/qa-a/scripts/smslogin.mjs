import { btn, flat, text, logInvokes } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-login.log`, /^(account\.(login|status|me)|workspaces)/);
  await page.waitForTimeout(4000);
  const tel = page.locator('input[type="tel"]:visible').first();
  if ((await tel.count()) && !(await tel.inputValue()).replace(/\D/g, "").match(/^1\d{10}$/)) await tel.fill(process.env.P);
  await btn(page, /^\s*获取验证码\s*$/).first().click();
  await page.waitForFunction(() => /测试环境：验证码是\s*\d+/.test(document.body.innerText), null, { timeout: 30000 });
  const code = (await text(page)).match(/测试环境：验证码是\s*(\d+)/)[1];
  await page.locator('input[autocomplete="one-time-code"]:visible').fill(code);
  await btn(page, /^\s*登录\s*$/).last().click();
  const t0 = Date.now(); let ok = false;
  while (Date.now() - t0 < 120000) { await page.waitForTimeout(800); const t = await text(page); if (/新建任务/.test(t)) { ok = true; break; } }
  console.log(ok ? "IN after " + (Date.now() - t0) / 1000 + " s" : "NOT IN: " + flat(await text(page)).replace(/1[3-9]\d{9}/g, "1**").slice(0, 600));
  await page.waitForTimeout(4000);
  console.log("SIDEBAR:", flat(await page.locator(".sidebar-foot").innerText().catch(() => "")), "| BODY:", flat(await text(page)).slice(0, 600));
  await shot(`${TAG}-home`);
};
