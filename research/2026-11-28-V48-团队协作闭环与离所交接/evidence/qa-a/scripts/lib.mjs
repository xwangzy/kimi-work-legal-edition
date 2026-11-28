// QA-A 公共小工具
import { writeFileSync, appendFileSync } from "node:fs";
export const RAW = "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/b74-qa/research/2026-11-28-V48-团队协作闭环与离所交接/evidence/qa-a/raw";
export const btn = (page, re) => page.locator("button:visible").filter({ hasText: re });
export const text = (page) => page.evaluate(() => document.body.innerText).catch(() => "");
export const flat = (s) => String(s).replace(/\s+/g, " ").trim();
export const ts = () => new Date().toISOString();
export async function waitText(page, re, ms = 60000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await text(page); if (re.test(t)) return (Date.now() - t0) / 1000; await page.waitForTimeout(400); } return -1; }
export async function goto(page, hash, wait = 3500) { const base = page.url().split("#")[0]; await page.goto(base + "#/" + hash.replace(/^#?\/?/, "")); await page.waitForTimeout(wait); }
/** 记录页面里经开发桥发出的内核调用（方法、参数、应答）到 RAW/<file> */
export function logInvokes(page, file, filter = /./) {
  page.on("response", async (r) => {
    if (!r.url().includes("/invoke")) return;
    try { const b = JSON.parse(r.request().postData() || "{}"); if (!filter.test(b.method)) return; const body = await r.text(); appendFileSync(`${RAW}/${file}`, `${ts()} ${b.method} ${JSON.stringify(b.params)} → ${body.slice(0, 4000)}\n`); } catch {}
  });
}
export const mask = (s) => String(s).replace(/1[3-9]\d{9}/g, "1**********").replace(/验证码是\s*\d+/g, "验证码是 ******");
export function save(file, s) { writeFileSync(`${RAW}/${file}`, typeof s === "string" ? s : JSON.stringify(s, null, 1)); }
