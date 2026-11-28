// 甲（负责人）：旧团队事项的补记提示；新建团队事项选共享依据并创建
export default async ({ page, shot, base }) => {
  const old = process.env.MID;
  await page.waitForTimeout(5000);
  await page.goto(base + "#/matter/" + old);
  await page.waitForTimeout(3500);
  await shot("01-owner-old-matter-prompt");
  await page.goto(base + "#/matters");
  await page.waitForTimeout(2500);
  await page.getByRole("button", { name: "新建事项" }).first().click();
  await page.waitForTimeout(1200);
  await page.locator('input[placeholder^="例如：甲公司"]').fill("海川科技股权转让纠纷（共享依据验收）");
  await page.getByRole("radio", { name: "团队共享" }).click();
  await page.waitForTimeout(1500);
  await shot("02-new-matter-team-no-basis");
  await page.getByRole("radio", { name: /委托合同 \/ 授权委托书约定由本所律师团队承办/ }).click();
  await page.getByLabel("共享依据的出处").fill("委托代理合同（2026）沪律字第 128 号");
  // 选同事（许清和）
  const pick = page.getByRole("button", { name: /^选同事$/ });
  if (await pick.count()) { await pick.first().click(); await page.waitForTimeout(600); await page.getByText("许清和").first().click(); }
  await page.waitForTimeout(600);
  await page.locator(".modal-body").evaluate((el) => (el.scrollTop = 400));
  await shot("03-new-matter-team-basis-chosen");
  await page.getByRole("button", { name: "创建事项" }).click();
  await page.waitForTimeout(4000);
  console.log("URL", page.url());
  await shot("04-created");
};
