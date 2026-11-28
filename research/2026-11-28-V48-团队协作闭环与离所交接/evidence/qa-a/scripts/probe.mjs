export default async ({ page }) => {
  await page.waitForTimeout(5000);
  try { await page.locator('button.section-act[aria-label="新建事项"]').first().click({ timeout: 5000 }); } catch (e) { console.log(e.message.slice(0, 1500)); }
  await page.waitForTimeout(1500);
  console.log("dialogs:", await page.locator(".modal, [role=dialog]").count());
};
