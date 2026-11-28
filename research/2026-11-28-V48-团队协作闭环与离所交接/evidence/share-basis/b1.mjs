// 乙（同事）：旧团队事项“负责人还没补记共享依据”、侧栏状态；新事项 ⋯ → 数据去向记录 的“同事之间同步”一段
export default async ({ page, shot, base }) => {
  await page.waitForTimeout(5000);
  if (!process.env.ONLY_FLOW) {
    await page.goto(base + "#/matter/" + process.env.OLD);
    await page.waitForTimeout(3500);
    await shot("05-peer-old-matter-no-basis");
  }
  await page.goto(base + "#/matter/" + process.env.NEW);
  await page.waitForTimeout(3500);
  await page.locator("button.tab-more").click();
  await page.waitForTimeout(500);
  await page.getByText("数据去向记录", { exact: true }).last().click();
  await page.waitForTimeout(2500);
  await shot(process.env.TAG || "06-peer-dataflow-share-basis");
  console.log("TEXT", (await page.locator(".share-sync").innerText()).replace(/\n/g, " | "));
};
