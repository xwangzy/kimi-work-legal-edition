// 账号页输入邀请码加入 → 进团队空间
import { readFileSync } from "node:fs";
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
const SEC = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/secret";
export default async ({ page, shot }) => {
  logInvokes(page, `${process.env.TAG}-join.log`, /team|workspace|join/);
  const code = readFileSync(`${SEC}/${process.env.INVF}`, "utf8").trim();
  await page.waitForTimeout(3000);
  await goto(page, "connections/account", 3500);
  await page.locator(".ws-join-input").fill(code);
  await btn(page, /^\s*加入\s*$/).click();
  const t0 = Date.now(); let ok = -1;
  while (Date.now() - t0 < 120000) { await page.waitForTimeout(500); const t = await text(page); if (/新建任务/.test(t) && !(await page.locator(".ws-switching").count().catch(() => 1))) { ok = (Date.now() - t0) / 1000; break; } }
  console.log("in team after", ok, "s");
  await page.waitForTimeout(3000);
  await shot(`${process.env.TAG}-joined`);
  console.log("CARD:", flat(await page.locator(".sidebar-foot").innerText().catch(() => "")));
};
