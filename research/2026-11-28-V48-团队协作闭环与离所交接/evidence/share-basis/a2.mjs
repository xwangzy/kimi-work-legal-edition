// 甲（负责人）：旧团队事项的补记提示与补记弹窗；新事项“记录授权”授权卡两段
export default async ({ page, shot, base }) => {
  await page.waitForTimeout(5000);
  if (!process.env.ONLY_CARD) {
    await page.goto(base + "#/matter/" + process.env.OLD);
    await page.waitForTimeout(3500);
    await shot("07-owner-old-matter-prompt");
    await page.getByRole("button", { name: "补记共享依据…" }).first().click();
    await page.waitForTimeout(800);
    await page.getByRole("radio", { name: /^其他/ }).click();
    await page.waitForTimeout(400);
    await shot("08-owner-backfill-dialog-other-needs-note");
    await page.getByLabel("共享依据的说明").fill("客户在首次会谈纪要中同意由本所团队承办");
    await page.getByLabel("共享依据的出处").fill("2026-11-20 首次会谈纪要");
    await page.getByRole("button", { name: "记下依据" }).click();
    await page.waitForTimeout(2500);
    await shot("09-owner-backfilled");
    console.log("BANNER_GONE", (await page.locator(".share-basis-note").count()) === 0);
  }
  await page.goto(base + "#/matter/" + process.env.NEW);
  await page.waitForTimeout(3500);
  await page.locator("details.protect summary").first().click();
  await page.waitForTimeout(400);
  await page.getByRole("button", { name: "记录授权" }).first().click();
  await page.waitForTimeout(2500);
  await page.locator(".modal-body").evaluate((el) => (el.scrollTop = 260));
  await page.waitForTimeout(400);
  await shot(process.env.TAG || "10-owner-authz-card-two-sections");
  console.log("CARD", (await page.locator(".authz-record").innerText()).replace(/\n/g, " | ").slice(0, 900));
};
