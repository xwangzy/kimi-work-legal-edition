// 新建事项弹窗：TITLE CLIENT CP(相对方) SCOPE=team PICK=姓名,姓名 BASIS=engagement_team|client_consent|other NOTE REF SUBMIT=1 TAG
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
const BL = { engagement_team: "委托合同", client_consent: "已另行告知", other: "其他" };
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-create.log`, /^(matters\.create|matters\.members|matters\.update|matters\.share_basis)/);
  await page.waitForTimeout(3000);
  await goto(page, "", 3000);
  await page.evaluate(() => document.querySelector('button.section-act[aria-label="新建事项"]').click());
  await page.waitForSelector(".modal, [role=dialog]", { timeout: 15000 }); await page.waitForTimeout(2000);
  const dlg = page.locator(".modal, [role=dialog]").filter({ hasText: "新建事项" }).last();
  const sf = dlg.locator(".scope-field");
  if (process.env.TITLE) await dlg.locator('input[placeholder^="例如"]').fill(process.env.TITLE);
  if (process.env.CLIENT) await dlg.locator('input[placeholder^="委托人"]').fill(process.env.CLIENT);
  if (process.env.CP) await dlg.locator('input[placeholder^="多个以顿号"]').fill(process.env.CP);
  if (process.env.SCOPE === "team") {
    await sf.locator("button[role=radio]", { hasText: /团队共享|和同事一起办/ }).click(); await page.waitForTimeout(1200);
    console.log("SCOPE (team, no basis):", flat(await sf.innerText()));
    console.log("CREATE disabled before basis:", await dlg.locator("button.btn-primary", { hasText: "创建事项" }).isDisabled(), "| note:", flat(await dlg.locator(".authz-wait-note").allInnerTexts().then((a) => a.join("|"))));
    await shot(`${TAG}-form-team-nobasis`);
    if (process.env.PICK) {
      await sf.locator(".cp-toggle").first().click(); await page.waitForTimeout(600);
      console.log("LIST:", flat(await sf.locator(".cp-list").innerText()));
      for (const n of process.env.PICK.split(",")) await sf.locator(".cp-row", { hasText: n }).locator("input").check();
    }
    if (process.env.BASIS) {
      await sf.locator(".share-basis button[role=radio]", { hasText: BL[process.env.BASIS] }).click(); await page.waitForTimeout(300);
      if (process.env.NOTE) await sf.locator('input[aria-label="共享依据的说明"]').fill(process.env.NOTE);
      if (process.env.REF) await sf.locator('input[aria-label="共享依据的出处"]').fill(process.env.REF);
    }
    await page.waitForTimeout(500);
    console.log("SCOPE (filled):", flat(await sf.innerText()));
  }
  await shot(`${TAG}-form`);
  if (!process.env.SUBMIT) return;
  await dlg.locator("button.btn-primary", { hasText: "创建事项" }).click();
  await page.waitForTimeout(6000);
  console.log("URL:", page.url());
  console.log("ALERTS:", flat((await page.locator("[role=alert]").allInnerTexts()).join(" | ")));
  console.log("MAIN:", flat(await page.locator("main").first().innerText().catch(() => "")).slice(0, 600));
  await shot(`${TAG}-created`);
};
