// QA-A 驱动：node run.mjs <端口> <脚本> [宽] [主题] ；截图前把手机号（含掩码）与验证码替换掉
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
const require = createRequire("/Users/wangzeyu/.nvm/versions/node/v26.8.1/lib/node_modules/");
const { chromium } = require("playwright");
const [, , port, script, vw = "1440", theme = "light"] = process.argv;
const outDir = process.env.OUT || "/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/b74-qa/research/2026-11-28-V48-团队协作闭环与离所交接/evidence/qa-a";
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: Number(vw), height: Number(process.env.VH || 900) }, deviceScaleFactor: Number(process.env.DPR || 1.5), colorScheme: theme });
page.on("console", (m) => { if (m.type() === "error") console.log("console:", m.text().slice(0, 300)); });
page.on("pageerror", (e) => console.log("pageerror:", String(e).slice(0, 300)));
const sanitize = () => page.evaluate(() => {
  const re = /(\+?86\s?)?1[3-9]\d[\d*]{4}\d{4}|1[3-9]\d\s?\*{2,4}\s?\d{4}|验证码是\s*\d{4,8}/g;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n; while ((n = w.nextNode())) if (re.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(re, (m) => (m.startsWith("验证码") ? "验证码是 ******" : "1**·****·****"));
  for (const i of document.querySelectorAll("input")) if (/1[3-9]\d{9}/.test(i.value)) i.value = "1**********";
}).catch(() => {});
const shot = async (name, o = {}) => { await sanitize(); const dir = o.gallery ? outDir + "/gallery" : outDir; mkdirSync(dir, { recursive: true }); const f = `${dir}/${name}.png`; await page.screenshot({ path: f, fullPage: !!o.full }); console.log("shot", f.replace(outDir, "…")); return f; };
await page.goto(`http://127.0.0.1:${port}/`);
await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
const mod = await import(resolve(script));
try { await mod.default({ page, shot, theme, vw: Number(vw), port }); } catch (e) { console.log("ERR", e.message.slice(0, 800)); await shot("error-" + script.replace(/\W+/g, "_")); }
await browser.close();
