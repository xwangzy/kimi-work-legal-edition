// 甲：账号页 → 升级为团队（TEAM）→ 团队页 → 依次邀请 INVS（逗号分隔姓名），码写 secret/inv-<姓名>.txt
import { writeFileSync } from "node:fs";
import { btn, text, flat, goto, logInvokes } from "./lib.mjs";
const SEC = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/secret";
export default async ({ page, shot }) => {
  logInvokes(page, "a1-jia-upgrade-invite.log", /team|workspace|upgrade|invite/);
  await page.waitForTimeout(3000);
  if (process.env.TEAM) {
    await goto(page, "connections/account", 3500);
    await btn(page, /把工作室升级为团队/).click();
    await page.waitForTimeout(500);
    await page.locator(".ws-upgrade input:not([type=checkbox])").fill(process.env.TEAM);
    await page.locator(".ws-upgrade input[type=checkbox]").check();
    await shot("a1-jia-upgrade-confirm");
    await btn(page, /^\s*升级为团队\s*$/).click();
    await page.waitForSelector(".ws-done", { timeout: 30000 });
    await page.waitForTimeout(2500);
    console.log("DONE:", flat(await page.locator(".ws-done").innerText()));
    await shot("a1-jia-upgraded");
  }
  await goto(page, "connections/team", 4500);
  for (const name of (process.env.INVS || "").split(",").filter(Boolean)) {
    await btn(page, /邀请成员/).first().click();
    await page.waitForTimeout(400);
    await page.locator(".invite-form input").first().fill(name);
    await page.locator(".role-opt").filter({ hasText: "律师" }).first().click();
    await btn(page, /^\s*生成邀请码\s*$/).click();
    await page.waitForSelector(".invite-code", { timeout: 20000 });
    const code = (await page.locator(".invite-code").innerText()).trim();
    writeFileSync(`${SEC}/inv-${name}.txt`, code);
    console.log("INVITE", name, "len", code.replace(/[^0-9A-Za-z]/g, "").length);
    console.log("MODAL:", flat(await page.locator(".modal, [role=dialog]").last().innerText()).replace(code, "<码>"));
    await btn(page, /^\s*完成\s*$/).click();
    await page.waitForTimeout(1200);
  }
  await page.waitForTimeout(1500);
  console.log("TEAM PAGE:", flat(await page.locator("main").first().innerText()).slice(0, 2500));
  await shot("a1-jia-team-after-invites", { full: true });
};
