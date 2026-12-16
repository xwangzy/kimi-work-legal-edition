/**
 * 真内核 + 真浏览器的界面用例：把当前源码打成正式包，在无头浏览器里打开，经 window.zrKernel 接到测试内核（与安装包同一条通道），
 * 走首页 → 成果 → 修改 → 签发 → 导出。看的是律师屏幕上的字和点了之后去哪，不比对源码写法。
 * 找不到 Playwright 或浏览器时跳过并写明原因（现在的 CI 没有装，等于只在装了浏览器的电脑上跑）。人名、公司名全部虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { AI_REVISION_AUTHOR } from "../../../packages/kernel/src/services/structured-patch.ts";
import { makeKernel, type TestKernel } from "../../../packages/kernel/test/helpers.ts";
import { editBlockText, projectDocx } from "@zr-legal/docx-engine";
import { answerDocx, newMatter, putArtifact } from "../../../packages/kernel/test/v55-helpers.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

async function browserOf(): Promise<any | null> {
  for (const c of [process.env.KWL_PLAYWRIGHT, "playwright", join(dirname(process.execPath), "..", "lib", "node_modules", "playwright", "index.mjs")]) {
    if (!c) continue;
    try {
      return await (await import(c)).chromium.launch({ headless: true });
    } catch {
      /* 换下一处 */
    }
  }
  return null;
}

let k: TestKernel;
let server: Server;
let browser: any = null;
let page: any;
let out = "";
let base = "";
let M = "";
let A = "";
const errors: string[] = [];

before(async () => {
  browser = await browserOf();
  if (!browser) return;
  k = await makeKernel({}, "render-firm");
  M = await newMatter(k, { client_name: "青禾设备有限公司", counterparty: "云岚贸易有限公司" });
  // 稿子里留着 AI 改过、律师还没看的一处
  const d = answerDocx();
  const i = projectDocx(d).blocks.find((b) => b.text.includes("未举证"))!.index;
  A = putArtifact(k, M, editBlockText(d, i, "原告至今没有提交证明实际损失的证据。", { author: AI_REVISION_AUTHOR }), { tenant: k.kernel.identity.tenantId, user: k.kernel.identity.userId, filename: "民事答辩状.docx" });
  out = mkdtempSync(join(tmpdir(), "kwl-render-"));
  const { build } = await import("vite");
  await build({ root: ROOT, configFile: join(ROOT, "vite.config.ts"), logLevel: "error", build: { outDir: out, emptyOutDir: true } });
  server = createServer((req, res) => {
    const f = join(out, decodeURIComponent((req.url ?? "/").split("?")[0]!).replace(/^\/+/, "") || "index.html");
    if (!f.startsWith(out) || !existsSync(f)) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream" });
    createReadStream(f).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/index.html`;
  page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.exposeFunction("__kernel", async (method: string, params: unknown) => {
    try {
      return { ok: true, result: await k.inv(method, params ?? {}) };
    } catch (e) {
      return { ok: false, error: { code: (e as { code?: string }).code ?? "internal", message: (e as Error).message } };
    }
  });
  await page.addInitScript(() => {
    const w = window as any;
    w.zrKernel = {
      platform: "darwin",
      frameless: false,
      onEvent: () => () => {},
      setWindowTheme: () => {},
      updateStatus: async () => null,
      rendererNet: async () => ({ blocked: 0 }),
      reportUnsaved: (n: number) => void (w.__unsaved = n),
      onSaveNow: (cb: () => Promise<number>) => {
        w.__saveNow = cb;
        return () => {};
      },
      invoke: async (m: string, p: unknown) => {
        const r = await w.__kernel(m, p);
        if (!r.ok) throw Object.assign(new Error(r.error.message), { code: r.error.code });
        return r.result;
      },
    };
  });
});
after(async () => {
  await browser?.close();
  server?.close();
  await k?.kernel.close();
  if (out) rmSync(out, { recursive: true, force: true });
});

const open = async (hash: string): Promise<void> => {
  await page.goto(`${base}#${hash}`);
};
/** 新装第一次打开有上手导览，和律师一样点“跳过”。 */
const skipGuide = async (): Promise<void> => {
  const skip = page.getByRole("button", { name: "跳过", exact: true }).first();
  await skip.waitFor({ timeout: 10_000 }).then(() => skip.click(), () => {});
};
const seen = async (text: string | RegExp): Promise<void> => void (await page.getByText(text).first().waitFor({ timeout: 15_000 }));

test("首页 → 稿子 → 签发 → 导出：律师看到的字与点了之后去哪", { timeout: 180_000 }, async (t) => {
  if (!browser) return t.skip("没有找到 Playwright 或浏览器：npm i -g playwright && npx playwright install chromium，或设 KWL_PLAYWRIGHT");

  await t.test("首页列出待看的稿子，点一下打开的就是那一份", async () => {
    await open("/home");
    await skipGuide();
    await seen(/等我处理的/);
    const row = page.locator(".hi-row", { hasText: "民事答辩状 第 1 版" });
    await row.first().waitFor({ timeout: 15_000 });
    await row.first().click();
    await page.waitForURL(new RegExp(`#/doc/${A}`));
    await seen("送签发");
  });

  await t.test("成果库里同一份稿子写“草稿”，和任务页、首页的说法一致", async () => {
    await open("/deliverables");
    await seen("民事答辩状");
    await seen("等签发");
    assert.equal(await page.getByText("待复核").count(), 0);
  });

  await t.test("签发页：还有没处理的事就点不了签发，并说清差什么", async () => {
    await open(`/signoff/${A}`);
    await seen(/还不能签发，先处理这 \d+ 项/);
    assert.equal(await page.getByRole("button", { name: "签发", exact: true }).isDisabled(), true);
    const foot = await page.locator(".so-foot").boundingBox();
    assert.ok(foot && foot.y + foot.height <= 800, "底下那条操作栏整条在窗口里");
  });

  await t.test("导出页：没签发的稿子导不出正式对外版", async () => {
    await open(`/export/${A}`);
    await seen(/AI 1 处/);
    await seen(/还没有签发/);
    assert.equal(await page.getByRole("button", { name: "导出对外版", exact: true }).isDisabled(), true);
  });

  await t.test("处理完修改、存成新版、签发，再到导出页：只剩当事人名称这一项要律师说明", async () => {
    await open(`/doc/${A}`);
    await page.getByRole("button", { name: "接受", exact: true }).first().click();
    await page.getByRole("button", { name: "保存为新版本" }).click();
    await page.waitForFunction((a: string) => location.hash.startsWith("#/doc/") && !location.hash.includes(a), A, { timeout: 15_000 });
    const B = decodeURIComponent(new URL(page.url()).hash.split("/")[2]!);
    await open(`/signoff/${B}`);
    await page.locator(".so-foot input[type=checkbox]").check();
    await page.getByRole("button", { name: "签发", exact: true }).click();
    await seen(/已签发/);
    assert.equal(k.kernel.db.get<{ s: string }>(`SELECT status AS s FROM artifact_versions WHERE artifact_version_id = ?`, [B])!.s, "approved");
    await open(`/export/${B}`);
    await seen(/稿中没有出现我方当事人/);
    assert.equal(await page.getByRole("button", { name: "导出对外版", exact: true }).isDisabled(), true);
    // 旧的那一版：签发页指到最新的一版
    await open(`/signoff/${A}`);
    await page.getByRole("button", { name: "打开最新的一版" }).click();
    await page.waitForURL(new RegExp(`#/signoff/${B}`));
  });

  await t.test("打了字马上关窗：主进程叫“存一下”，返回时没有没存上的，字已经在本机", async () => {
    const C = putArtifact(k, M, answerDocx(), { tenant: k.kernel.identity.tenantId, user: k.kernel.identity.userId, filename: "民事答辩状（补充）.docx", lineage: "save-now" });
    await open(`/doc/${C}`);
    const para = page.getByText("违约金按日万分之五计算", { exact: false }).first();
    await para.click();
    await page.keyboard.press("End");
    await page.keyboard.type("此处是关窗前打的字。");
    assert.equal(await page.evaluate(() => (window as any).__saveNow()), 0);
    const view = await k.inv("drafts.open", { artifact_version_id: C });
    assert.match(JSON.stringify(view), /此处是关窗前打的字/);
  });

  await t.test("审合同事项：风险页不催着列对方主张；诉讼事项照常给“去列争点”", async () => {
    const C = await newMatter(k, { title: "会员平台服务合同审查（虚构）", stance: "委托方" });
    await open(`/matter/${C}/risk`);
    await seen(/适合诉讼和仲裁/);
    await open(`/matter/${M}/risk`);
    await seen(/先在“争点”里列出双方的主张/);
    await seen("去列争点");
  });

  await t.test("地址里的页签不认识时回到材料页，不停在上一页", async () => {
    await open(`/matter/${M}/issues`);
    await page.locator(".an-nav").first().waitFor({ timeout: 15_000 });
    await open(`/matter/${M}/no-such-tab`);
    await page.locator(".an-nav").first().waitFor({ state: "detached", timeout: 15_000 });
  });

  assert.deepEqual(errors, [], "页面没有抛出异常");
});
