// 事项成员页：MID；ROLES="姓名:角色文字,…"；TAG
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
export async function openTab(page, mid, tabRe) {
  await goto(page, "matter/" + mid, 4500);
  const later = page.locator("[role=dialog], .modal").filter({ hasText: "后到期" }).locator("button", { hasText: "以后再说" });
  if (await later.count()) { await later.first().click(); await page.waitForTimeout(500); }
  await page.locator("[role=tablist][aria-label=事项] [role=tab]", { hasText: tabRe }).first().click();
  await page.waitForTimeout(2500);
}
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-members.log`, /^(matters\.members|matters\.owner|matters\.relay|team\.refresh)/);
  await page.waitForTimeout(3000);
  await openTab(page, process.env.MID, /事项成员/);
  console.log("MEMBERS:", flat(await page.locator("main").first().innerText()).replace(/^[\s\S]*?事项成员/, "").slice(0, 1500));
  await shot(`${TAG}-members`);
  for (const pair of (process.env.ROLES || "").split(",").filter(Boolean)) {
    const [name, role] = pair.split(":");
    await page.locator(`.select-trigger[aria-label^="${name}的角色"]`).click(); await page.waitForTimeout(400);
    if (process.env.SHOTOPTS) await shot(`${TAG}-role-options`);
    console.log("OPTIONS:", flat(await page.locator("[role=listbox]").last().innerText()));
    await page.locator("[role=listbox] [role=option]").filter({ hasText: new RegExp("^\\s*" + role.replace(/[·]/g, ".") ) }).first().click();
    await page.waitForTimeout(3000);
    console.log("ROLE SET", name, role, "→", flat(await text(page)).match(/已把[^。]*。/)?.[0]);
  }
  if (process.env.ROLES) { await page.waitForTimeout(1500); console.log("MEMBERS AFTER:", flat(await page.locator(".mm-list").innerText())); await shot(`${TAG}-members-after`); }
};
