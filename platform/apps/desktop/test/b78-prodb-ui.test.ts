/**
 * 第 78 批（D-378）：设置 · 专业数据库——页签与旧地址、到期说明、渲染进程只经 openAuth 打开授权页、开始前确认的可选重新记录。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (f: string) => readFileSync(join(import.meta.dirname, "../src", f), "utf8");

test("页签：专业数据库在套餐与用量之后；prodb / plugins 旧地址落到这里", async () => {
  const c = src("pages/Connections.tsx");
  assert.match(c, /usage: "套餐与用量",\n  databases: "专业数据库",\n  backup:/);
  assert.match(c, /tab === "databases" && <ProDatabases platform=\{platformDbs\} \/>/);
  assert.match(src("App.tsx"), /if \(a === "prodb" \|\| a === "plugins"\) return "databases";/);
});

test("到期说明：只在已连接时写；刷新期限两天内提醒", async () => {
  const { prodbExpiryLine } = await import("../src/lib/prodb.ts");
  const now = Date.parse("2026-12-08T00:00:00Z");
  assert.equal(prodbExpiryLine({ state: "needs_reauth", access_expires_at: null, refresh_expires_at: null }, now), null);
  assert.match(prodbExpiryLine({ state: "connected", access_expires_at: null, refresh_expires_at: "2026-12-09T00:00:00Z" }, now)!, /将于 .* 失效/);
  assert.match(prodbExpiryLine({ state: "connected", access_expires_at: null, refresh_expires_at: "2027-01-08T00:00:00Z" }, now)!, /自动续期（最迟/);
  assert.equal(prodbExpiryLine({ state: "connected", access_expires_at: "2026-12-08T01:00:00Z", refresh_expires_at: null }, now), "授权有效，用到时自动续期");
});

test("页面不经手口令、不自己开网址：授权页只经 openAuthPage（主进程再核一遍）；页面不出现令牌字段", () => {
  const p = src("components/ProDatabases.tsx");
  assert.match(p, /openAuthPage\(r\.authorize_url\)/);
  assert.doesNotMatch(p, /window\.open|location\.href\s*=|<input[^>]*password|access_token|refresh_token/);
  assert.match(p, /插件可用不等于已订阅/);
});

test("开始前确认：清单旧时给可选的“按新清单重新记录”，不拦开始；选了走同一张重新确认卡，可退回照常开始", () => {
  const r = src("components/RunSheet.tsx");
  assert.match(r, /external_notice\?: string/);
  assert.match(r, /\(optReconfirm && !!externalNotice\)/);
  assert.match(r, /按新清单重新记录/);
  assert.match(r, /这次不用专业数据库，照常开始/);
});

test("逐条记录：本所订阅库的检索按库名写（原先一律“法源服务”）；其余去向不变", async () => {
  const { destLabelOf } = await import("../src/lib/labels.ts");
  const note = JSON.stringify({ purpose: "prodb", query: { sent: "x" } });
  assert.equal(destLabelOf({ destination_kind: "law_source", destination_host: "apim-gateway.pkulaw.com", note }), "北大法宝（本所订阅，本机直连）");
  assert.equal(destLabelOf({ destination_kind: "law_source", destination_host: "mcp.wkinfo.com.cn", note }), "威科先行（本所订阅，本机直连）");
  assert.equal(destLabelOf({ destination_kind: "law_source", destination_host: "other.example", note }), "法源服务");
  assert.equal(destLabelOf({ destination_kind: "legal_gateway", note: null }), "Kimi AI（经中软转发）");
});

test("第 79 批：四家数据库用官方标识（深色主题换深色版）；平台数据库不再写“未知”，分读取中 / 本机版 / 读不到 / 已开通 / 未开通", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/components/ProDatabases.tsx", import.meta.url), "utf8");
  for (const id of ["pkulaw-light", "pkulaw-dark", "wkinfo-light", "tianyancha-light", "tianyancha-dark", "yuandian_law-light", "yuandian_law-dark"]) {
    assert.ok(existsSync(new URL(`../src/assets/prodb/${id}.png`, import.meta.url)), id);
    assert.match(src, new RegExp(`assets/prodb/${id}\\.png`));
  }
  assert.doesNotMatch(src, /"未知"/);
  for (const label of ["读取中", "本机版未接入", "暂时读不到", "本所已开通", "未开通"]) assert.match(src, new RegExp(`label: "${label}"`));
  const css = readFileSync(new URL("../src/styles-prodb.css", import.meta.url), "utf8");
  assert.match(css, /:root\[data-theme="dark"\] \.pdb-logo-dark \{ display: block; \}/);
});
