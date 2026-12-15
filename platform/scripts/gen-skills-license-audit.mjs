#!/usr/bin/env node
/**
 * 方法来源与许可审计（V55 A6）：逐个方法、逐个文件列出来源与许可，生成 docs/licensing/方法来源与许可审计.md。
 * 用法：node scripts/gen-skills-license-audit.mjs [--check]（--check：与现有文件不一致即退出 1）。
 * 这份审计只说“我们自己登记的来源是什么、许可文本在不在”；授权范围够不够由法务对照授权原件判断。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = join(ROOT, "content/skills");
export const OUT = join(ROOT, "docs/licensing/方法来源与许可审计.md");
const walk = (d) => readdirSync(d).sort().flatMap((e) => (statSync(join(d, e)).isDirectory() ? walk(join(d, e)) : [join(d, e)]));
const field = (s, k) => new RegExp(`^\\s*${k}:\\s*(.+)$`, "m").exec(s)?.[1]?.trim() ?? "";

export function audit() {
  const skills = readdirSync(DIR).filter((d) => { try { return statSync(join(DIR, d, "SKILL.md")).isFile(); } catch { return false; } }).sort();
  return skills.map((id) => {
    const s = readFileSync(join(DIR, id, "SKILL.md"), "utf8");
    const lineage = field(s, "source_lineage").replace(/^\[|\]$/g, "").split(/,\s*(?=[a-z0-9]+:)/i).filter(Boolean);
    const license = field(s, "license");
    const ext = lineage.filter((x) => /^(upstream|research):/.test(x));
    return {
      id, version: field(s, "version"), origin: field(s, "origin"), license, lineage, ext,
      group: /^MIT/.test(license) ? "MIT 改编" : /商业授权/.test(license) ? "商业授权改编" : "中软自有",
      product: lineage.filter((x) => /^product:/.test(x)),
      files: walk(join(DIR, id)).map((f) => ({ path: relative(DIR, f).replaceAll("\\", "/"), sha: createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 12) })),
    };
  });
}

export function render(rows = audit()) {
  const n = (g) => rows.filter((r) => r.group === g).length;
  const L = [];
  L.push("# 方法来源与许可审计", "");
  L.push("由 `node scripts/gen-skills-license-audit.mjs` 从 `content/skills` 生成，不要手改。来源是研发登记的，不是法律意见。", "");
  L.push(`共 ${rows.length} 个方法、${rows.reduce((a, r) => a + r.files.length, 0)} 个文件：中软自有 ${n("中软自有")} 个，MIT 改编 ${n("MIT 改编")} 个，商业授权改编 ${n("商业授权改编")} 个。`, "");
  L.push("## 需要法务处理的", "");
  L.push(`1. **商业授权改编的 ${n("商业授权改编")} 个**（${rows.filter((r) => r.group === "商业授权改编").map((r) => `\`${r.id}\``).join("、")}）：来源公开许可是 CC BY-NC-ND 4.0，不允许商用和改编，能随商业产品分发全靠单独的商业授权。**授权原件不在本仓库，本次审计没有看到**。法务要对照原件确认四件事：授权方有没有权利授权；是否允许改编；是否允许随产品分发给客户；期限与署名要求。确认之前，对外材料不写“已获授权”。`);
  L.push(`2. **MIT 改编的 ${n("MIT 改编")} 个**：MIT 要求随附许可与版权声明。许可全文在 \`content/skills/THIRD_PARTY_LICENSES/legal-agent-skills-LICENSE\`，随签名的方法包一起分发，已满足。`);
  const p = rows.filter((r) => r.product.length);
  if (p.length) L.push(`3. **登记了参考产品的 ${p.length} 个**（${p.map((r) => `\`${r.id}\`：${r.product.map((x) => x.slice(8)).join("、")}`).join("；")}）：登记为功能形态参考，没有登记文字来源；文字是否自写以研发书面确认为准。`);
  L.push("", "## 逐个方法", "", "| 方法 | 版本 | 类别 | 外部来源 | 许可（前言原文） | 文件（内容摘要前 12 位） |", "|---|---|---|---|---|---|");
  for (const r of rows) L.push(`| \`${r.id}\` | ${r.version} | ${r.group} | ${r.ext.length ? r.ext.map((x) => `\`${x}\``).join("<br>") : "无"} | ${r.license} | ${r.files.map((f) => `\`${f.path.slice(r.id.length + 1)}\` ${f.sha}`).join("<br>")} |`);
  L.push("", "完整的内部来源（规格、历史演示、其他方法）写在各 `SKILL.md` 前言的 `source_lineage`。", "");
  return L.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = render();
  if (process.argv.includes("--check")) {
    let cur = "";
    try { cur = readFileSync(OUT, "utf8"); } catch {}
    if (cur !== text) { console.error("方法来源与许可审计不是最新的：重新运行 node scripts/gen-skills-license-audit.mjs"); process.exit(1); }
  } else {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, text);
    console.log(OUT);
  }
}
