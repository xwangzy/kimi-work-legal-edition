// 甲：团队页 → WHO 行 ⋯ → 移出团队… → 确认框（交接状态）→ 勾选 → 移出；NOGO=1 只看确认框
import { flat, goto, logInvokes, text } from "./lib.mjs";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG, WHO = process.env.WHO;
  logInvokes(page, `${TAG}-kick.log`, /^team\.members\.(remove|list)/);
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 5000);
  await page.locator(`button[aria-label="${WHO}的更多操作"]`).first().click(); await page.waitForTimeout(500);
  console.log("MENU:", flat(await page.locator("[role=menu]").last().innerText()));
  await shot(`${TAG}-menu`);
  await page.locator("[role=menu] [role=menuitem], [role=menu] button").filter({ hasText: "移出团队" }).first().click(); await page.waitForTimeout(800);
  const dlg = page.locator("[role=dialog], .modal").last();
  console.log("DIALOG:", flat(await dlg.innerText()));
  const go = dlg.locator("button", { hasText: /^\s*移出团队\s*$/ });
  console.log("GO disabled before ack:", await go.isDisabled());
  await shot(`${TAG}-dialog`);
  if (process.env.NOGO) return;
  await dlg.locator("input[type=checkbox]").check(); await page.waitForTimeout(300);
  await shot(`${TAG}-dialog-acked`);
  await go.click(); await page.waitForTimeout(5000);
  console.log("AFTER:", (flat(await text(page)).match(/已把[^。]{0,200}/) || [""])[0]);
  await shot(`${TAG}-after`, { full: true });
};
