// 甲：设置 · 团队 → 电脑待确认，按 WHO（姓名，逗号分隔）逐行输入 secret/code-<tag>.txt 并确认
import { readFileSync } from "node:fs";
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
const SEC = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/secret";
export default async ({ page, shot }) => {
  logInvokes(page, "a1-jia-confirm.log", /members|approve|join/);
  await page.waitForTimeout(3000);
  await goto(page, "connections/team", 5000);
  for (const pair of process.env.WHO.split(",")) {
    const [name, tag] = pair.split(":");
    const code = readFileSync(`${SEC}/code-${tag}.txt`, "utf8").trim();
    const input = page.locator(".members-code-input").first();
    await input.waitFor({ timeout: 30000 });
    // 找带姓名的那一行
    const rows = page.locator(":is(li,tr,div):has(> * .members-code-input), :is(li,tr):has(.members-code-input)");
    const row = page.locator(":is(li,tr,.join-row,.member-row)", { hasText: name }).filter({ has: page.locator(".members-code-input") }).last();
    await row.scrollIntoViewIfNeeded();
    await row.locator(".members-code-input").fill(code);
    await row.locator("button", { hasText: /^\s*确认\s*$/ }).click();
    await page.waitForTimeout(2500);
    console.log("CONFIRMED", name, ":", flat(await text(page)).match(/已确认[^。]{0,120}/)?.[0]);
  }
  await shot("a1-jia-confirmed-devices");
};
