// 成员：设置 · 团队 → 团队共享“申请接收团队共享事项” → 核对码写 secret/code-<TAG>.txt
import { writeFileSync } from "node:fs";
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
const SEC = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/secret";
export default async ({ page, shot }) => {
  const TAG = process.env.TAG;
  logInvokes(page, `${TAG}-share-req.log`, /device_share|deviceShare|team\./);
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 4500);
  const k = page.locator(".device-k", { hasText: "团队共享" }).first();
  await k.waitFor({ timeout: 30000 }); await k.scrollIntoViewIfNeeded(); await page.waitForTimeout(600);
  console.log("BEFORE:", flat(await k.locator("xpath=..").innerText()));
  await btn(page, /^\s*(申请接收团队共享事项|重新申请)\s*$/).first().click();
  await page.waitForFunction(() => /入组核对码\s*\d{3}\s\d{3}\s\d{3}\s\d{3}/.test(document.body.innerText), null, { timeout: 30000 });
  await page.waitForTimeout(800);
  const code = (await text(page)).match(/入组核对码\s*(\d{3}\s\d{3}\s\d{3}\s\d{3})/)[1];
  writeFileSync(`${SEC}/code-${TAG}.txt`, code);
  console.log("AFTER:", flat(await page.locator(".share-confirm").first().innerText()).replace(code, "<核对码>"));
  await shot(`${TAG}-share-requested`);
};
