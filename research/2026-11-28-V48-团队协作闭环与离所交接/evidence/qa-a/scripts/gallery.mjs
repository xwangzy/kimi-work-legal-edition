// 设计评分截图：STATE=<名>；每个状态拍 亮 1440 / 暗 1440 / 亮 960
import { btn, flat, goto, text } from "./lib.mjs";
import { openTab } from "./members.mjs";
import { openMore } from "./parties.mjs";
const M1 = "mat_85636ca1-618f-49b4-9c87-c91998d5997b";
const setTheme = async (page, t) => { await page.emulateMedia({ colorScheme: t }); await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, t); await page.waitForTimeout(500); };
const S = {
  "relay-reminder-modal": async (page) => { await goto(page, "connections/team", 6000); await page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).last().waitFor({ timeout: 15000 }); },
  "new-matter-share-basis": async (page) => { await goto(page, "", 4000); await page.evaluate(() => document.querySelector('button.section-act[aria-label="新建事项"]').click()); await page.waitForSelector(".modal, [role=dialog]", { timeout: 15000 }); await page.waitForTimeout(2000); const d = page.locator(".modal, [role=dialog]").filter({ hasText: "新建事项" }).last(); await d.locator('input[placeholder^="例如"]').fill("示例：海岳贸易二期合同审查"); await d.locator('input[placeholder^="委托人"]').fill("杭州云栖新材料有限公司"); await d.locator(".scope-field button[role=radio]", { hasText: /团队共享/ }).click(); await page.waitForTimeout(800); const sb = d.locator(".share-basis"); await sb.scrollIntoViewIfNeeded(); },
  "matter-members-owner": async (page) => { await openTab(page, M1, /事项成员/); },
  "matter-members-role-options": async (page) => { await openTab(page, M1, /事项成员/); await page.locator('.select-trigger[aria-label^="方承泽的角色"]').click(); await page.waitForTimeout(500); },
  "transfer-owner-dialog-pick": async (page) => { await openTab(page, M1, /事项成员/); await page.locator('button[aria-label="事项成员的更多操作"]').click(); await page.waitForTimeout(400); await page.locator(".mm-more-menu [role=menuitem], .mm-more-menu button").filter({ hasText: "把负责人交给" }).first().click(); await page.waitForTimeout(800); },
  "transfer-owner-dialog-confirm": async (page) => { await S["transfer-owner-dialog-pick"](page); const d = page.locator("[role=dialog], .modal").last(); await d.locator("button.btn-primary").click(); await page.waitForTimeout(600); },
  "matter-members-waiting-sync": async (page) => { await openTab(page, process.env.MID, /事项成员/); },
  "start-confirm-authz-team": async (page) => { await goto(page, "matter/" + M1, 4500); await btn(page, /^\s*发起任务\s*$/).first().click(); await page.waitForTimeout(1200); await page.locator("textarea:visible").first().fill("请核对合同第四条违约金条款并给出修改建议。"); await page.locator("textarea:visible").first().press("Enter"); await page.waitForTimeout(4500); const d = page.locator("[role=dialog], .modal").last(); await d.locator("button, [role=radio]", { hasText: "委托合同中的 AI 条款" }).first().click(); await page.waitForTimeout(500); const sec = d.locator("text=选团队共享时已发生").first(); await sec.scrollIntoViewIfNeeded(); },
  "matter-dataflow-share-basis": async (page) => { await openMore(page, M1, "数据去向记录"); },
  "settings-dataflow": async (page) => { await goto(page, "connections/visibility", 4500); },
  "review-reviewer-picker": async (page) => { await goto(page, "review/" + process.env.ART, 6000); const s = page.locator('.select-trigger[aria-label^="交给谁复核"]').first(); await s.scrollIntoViewIfNeeded(); await s.click(); await page.waitForTimeout(600); },
  "review-page": async (page) => { await goto(page, "review/" + process.env.ART, 7000); },
  "team-remove-dialog-handover": async (page) => { await goto(page, "connections/team", 5000); await page.locator(`button[aria-label="${process.env.WHO}的更多操作"]`).first().click(); await page.waitForTimeout(400); await page.locator("[role=menu] [role=menuitem], [role=menu] button").filter({ hasText: "移出团队" }).first().click(); await page.waitForTimeout(800); },
  "team-page": async (page) => { await goto(page, "connections/team", 6000); if (process.env.ANCHOR) { const a = page.locator(process.env.ANCHOR).first(); if (await a.count()) await a.scrollIntoViewIfNeeded(); } },
  "home": async (page) => { await goto(page, "", 5000); },
  "offboarding-panel": async (page) => { await goto(page, "connections/team", 5000); const t = page.locator("summary", { hasText: "点开查看" }).first(); await t.scrollIntoViewIfNeeded(); await t.click(); await page.waitForTimeout(1500); await t.scrollIntoViewIfNeeded(); await page.waitForTimeout(1500); },
  "relay-renew-modal": async (page) => { await goto(page, "connections/team", 5000); const row = page.locator("#row-share-relay"); await row.scrollIntoViewIfNeeded(); await row.locator("button", { hasText: /续期/ }).first().click(); await page.waitForTimeout(1200); },
  "matter-page": async (page) => { await goto(page, "matter/" + process.env.MID, 6000); },
  "remove-local-copy-dialog": async (page) => { await goto(page, "matter/" + process.env.MID, 6000); await page.locator("button", { hasText: "从我的电脑移除" }).first().click(); await page.waitForTimeout(1000); },
  "register-team-code-hint": async (page) => { await page.waitForSelector("[data-auth-page]", { timeout: 60000 }); await page.locator("[data-auth-page] button.btn-link").filter({ hasText: /^\s*注册\s*$/ }).first().click(); await page.waitForTimeout(400); await page.locator('input[type="tel"]:visible').fill("13900000000"); await page.locator('input[autocomplete="one-time-code"]:visible').fill("000000"); await page.locator("button:visible", { hasText: /^\s*下一步\s*$/ }).click(); await page.waitForTimeout(400); await page.locator('input[autocomplete="name"]:visible').fill("示例律师"); await page.locator('input[type="email"]:visible').fill("example@kwl-local.example"); await page.locator("button:visible", { hasText: /律所名称 \/ 邀请码/ }).click(); await page.waitForTimeout(300); await page.locator("input.activate-code:visible").fill("ABCD-EFGH-JKMN-PQRS"); await page.waitForTimeout(400); },
  "matter-more-tab": async (page) => { await openMore(page, process.env.MID, process.env.LABEL); },
};
export default async ({ page, shot }) => {
  const name = process.env.STATE, prefix = process.env.NAME || name;
  await page.waitForTimeout(2500);
  await setTheme(page, "light");
  if (name !== "relay-reminder-modal") {
    await page.waitForTimeout(3000);
    const later = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).locator("button", { hasText: "以后再说" });
    if (await later.count()) { await later.first().click(); await page.waitForTimeout(600); console.log("dismissed relay reminder modal"); }
  }
  await S[name](page);
  if (name !== "relay-reminder-modal") { const later = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).locator("button", { hasText: "以后再说" }); if (await later.count()) { await later.first().click(); await page.waitForTimeout(600); await S[name](page); } }
  await page.waitForTimeout(800);
  console.log("STATE", name, ":", flat(await text(page)).slice(0, 300));
  await shot(`${prefix}-light-1440`, { gallery: true });
  await setTheme(page, "dark"); await page.waitForTimeout(600);
  await shot(`${prefix}-dark-1440`, { gallery: true });
  await setTheme(page, "light");
  await page.setViewportSize({ width: 960, height: 900 }); await page.waitForTimeout(900);
  await shot(`${prefix}-light-960`, { gallery: true });
};
