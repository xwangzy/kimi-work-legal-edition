/**
 * 方法模板（Kimi Code Skills）签名构建（Kimi Code 集成核查 P0-5；历史 Demo 评估 §3.4–3.5）。
 *
 * 源：content/skills/AGENTS.md（产品工作准则，作为可信区指令）+ content/skills/<id>/SKILL.md（及同目录 references/）。
 * 产物：content/skills/dist/trusted/{AGENTS.md, skills/<id>/...} + dist/skills.manifest.json
 *   （逐文件 sha256；content_sha256 = 规范化文件清单的 sha256；Ed25519 签名，复用法规库同一把内容签名密钥）。
 * 构建检查：name 与目录名一致且为小写连字符；description 不超过 250 字（Kimi Code 列表截断长度）；
 *   kwl.tools_required 必须是对 Agent 开放的法律工具（LEGAL_MCP_TOOLS）——声明了 Agent 调不到的工具即构建失败。
 * 用法：npm run build:skills
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseContentSigningKey } from "../../scripts/lib/dev-content-keys.mjs";
import { sha256B64, signBytes } from "@zr-legal/keys";
import { signerKeyId } from "@zr-legal/lawdb";
import { LEGAL_MCP_TOOLS } from "@zr-legal/domain";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
// 第 60 批 H2：设 KWL_CONTENT_SIGNING_KEY_FILE 时用生产内容签名密钥
const key = releaseContentSigningKey(root) ?? JSON.parse(readFileSync(join(root, "content", "keys", "content-signing-dev.json"), "utf8"));
const dist = join(here, "dist");
const trusted = join(dist, "trusted");

/** 执行画像：起草与分析、改稿、批量映射、外部检索（快答不经方法）。 */
const PROFILES = ["draft", "revise", "map", "research"];
/** 前置条件与写回对象：内核按这些名字查事项记录（packages/kernel/src/services/skill-needs.ts、write-back.ts）。 */
const NEEDS = ["materials", "facts", "opponent_claims", "risk_cards"];
const WRITES = ["instructions", "authorities", "reasons", "facts"];

/** 读 frontmatter 中需要校验的字段（只认本仓库 SKILL.md 的写法：顶层键、`>-` 折叠块、kwl 下一层的行内数组）。 */
function frontmatter(text, file) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!m) throw new Error(`${file}：缺少 frontmatter`);
  const lines = m[1].split("\n");
  const out = { kwl: {} };
  for (let i = 0; i < lines.length; i++) {
    const top = /^([a-z_-]+):\s*(.*)$/.exec(lines[i]);
    if (top) {
      const [, k, v] = top;
      if (v === ">-" || v === "|") {
        const buf = [];
        while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) buf.push(lines[++i].trim());
        out[k] = buf.join(v === ">-" ? "" : "\n");
      } else if (k !== "kwl") out[k] = v;
      continue;
    }
    const sub = /^\s{2}([a-z_]+):\s*(.*)$/.exec(lines[i]);
    if (sub) out.kwl[sub[1]] = sub[2].startsWith("[") ? sub[2].replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean) : sub[2];
  }
  return out;
}

const ids = readdirSync(here).filter((d) => existsSync(join(here, d, "SKILL.md"))).sort();
if (ids.length === 0) throw new Error("没有任何 SKILL.md");
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(trusted, "skills"), { recursive: true });
cpSync(join(here, "AGENTS.md"), join(trusted, "AGENTS.md"));
// 第三方许可（v9.4 评审 S1 §3：融合上游 MIT 方法骨架须随分发保留版权与许可声明），一并签名
if (existsSync(join(here, "THIRD_PARTY_LICENSES"))) cpSync(join(here, "THIRD_PARTY_LICENSES"), join(trusted, "THIRD_PARTY_LICENSES"), { recursive: true });
const skills = [];
for (const id of ids) {
  const file = join(here, id, "SKILL.md");
  // 换行归一：Windows 检出可能带 CRLF（autocrlf），frontmatter 与标题解析只按 LF 写
  const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const fm = frontmatter(text, file);
  if (fm.name !== id || !/^[a-z][a-z0-9-]{1,47}$/.test(id)) throw new Error(`${file}：name 必须与目录名一致且为小写连字符`);
  if (!fm.description || [...fm.description].length > 250) throw new Error(`${file}：description 必填且不超过 250 字（现 ${[...(fm.description ?? "")].length} 字）`);
  // 第 56 批（Skills 集成核查 P0-1）：正文不得含上游 expandSkillParameters 会替换的占位符（`$参数名`、`$ARGUMENTS`、`$0`……）——
  // 上游按 Skill 工具 args 按位置替换，没传 args 就替换成空串（“受诉法院（``）”）。方法参数一律写成“方法参数 `name`”，
  // 值只由内核提示词里“方法参数：name=…”一行给出（executor.ts methodPromptLine）。用例 packages/kernel/test/b56-skill-params.test.ts 按上游同一规则复核
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "");
  const placeholder = /\$(?:ARGUMENTS|\d|[A-Za-z_])[A-Za-z_0-9[\]]*/.exec(body);
  if (placeholder) throw new Error(`${file}：正文含会被上游按 Skill 参数替换的占位符 ${placeholder[0]}，请改写成“方法参数 \`名称\`”`);
  const req = fm.kwl.tools_required ?? [];
  const bad = req.filter((t) => !LEGAL_MCP_TOOLS.includes(t));
  if (bad.length) throw new Error(`${file}：tools_required 含 Agent 调不到的工具：${bad.join("、")}`);
  cpSync(join(here, id), join(trusted, "skills", id), { recursive: true, filter: (s) => !/[\\/](evals|examples)([\\/]|$)/.test(s) });
  // 主交付物（第 28 批）：outputs 的第一项。是 Word（.docx）时内核按它核对任务有没有交出文书，没有就不记“完成”——
  // 所以这类方法必须把出 Word 的工具列为必需（第 28 批全量用例查出顾问答复、访谈纪要、研究备忘录三处只列为可选）
  const primary = Array.isArray(fm.kwl.outputs) && fm.kwl.outputs.length > 0 ? String(fm.kwl.outputs[0]) : "";
  if (/\.docx$/i.test(primary) && !req.some((t) => t === "docx.render_report" || t === "docx.revise")) throw new Error(`${file}：主交付物是 Word（${primary}），tools_required 须含 docx.render_report 或 docx.revise`);
  // 主交付物是 Excel（第 31 批，审查 B-12）：内核同样核对有没有交出表，出表工具须是必需（金额测算、引用核验原先只列为可选）
  // 第 57 批：calc.ledger 给 title 时直接成表，也是能交出 Excel 的工具
  // 第 65 批：calc.litigation_budget 给 title 时同样直接成表
  if (/\.xlsx$/i.test(primary) && !req.includes("xlsx.render_table") && !req.includes("calc.ledger") && !req.includes("calc.litigation_budget")) throw new Error(`${file}：主交付物是 Excel（${primary}），tools_required 须含 xlsx.render_table、calc.ledger 或 calc.litigation_budget`);
  // 全部交付物（第 29 批）：同一方法的不同场景卡可以指定其中一项为主交付物（尽调“清单”与“发现与报告”共用一个方法；卡上指定的 Word 主交付物由桌面端用例核对必需工具）
  // V55 B5（03 方案 §3.2）：前言五类信息必须齐——不适用于什么、执行画像、前置条件 / 写回 / 下一步、来源与许可
  const list = (k) => (Array.isArray(fm.kwl[k]) ? fm.kwl[k] : []);
  const oops = (why) => { throw new Error(`${file}：${why}`); };
  if (!fm.when_to_use) oops("when_to_use 必填");
  if (list("not_for").length === 0) oops("not_for 必填：写明不适用于什么");
  if (!PROFILES.includes(fm.kwl.profile)) oops(`profile 须是 ${PROFILES.join("、")} 之一`);
  for (const n of list("needs")) if (!NEEDS.includes(n)) oops(`needs 里的 ${n} 没有登记`);
  for (const w of list("writes")) if (!WRITES.includes(w)) oops(`writes 里的 ${w} 没有登记`);
  for (const n of list("next")) if (n === id || !ids.includes(n)) oops(`next 里的 ${n} 不是别的方法`);
  if (!["original", "adapted"].includes(fm.kwl.origin) || !fm.kwl.license) oops("origin（original / adapted）与 license 必填");
  if (/upstream:|research:R/.test(list("source_lineage").join(" ")) !== (fm.kwl.origin === "adapted")) oops("origin 与 source_lineage 对不上：吸收了外部来源的写 adapted");
  if (fm.kwl.origin === "adapted" && !fm.kwl.license.includes("THIRD_PARTY_LICENSES")) oops("改编自外部来源的，license 须指向 THIRD_PARTY_LICENSES");
  const outputs = Array.isArray(fm.kwl.outputs) ? fm.kwl.outputs.map(String).slice(0, 12) : [];
  skills.push({ id, version: fm.kwl.version ?? "0.0.0", tier: fm.kwl.tier ?? "beta", lines: fm.kwl.lines ?? [], tools_required: req, ...(fm.kwl.requires_outline === "true" ? { requires_outline: true } : {}), ...(primary ? { primary_output: primary } : {}), ...(outputs.length > 0 ? { outputs } : {}), profile: fm.kwl.profile, not_for: list("not_for"), ...Object.fromEntries(["needs", "writes", "next"].filter((k) => list(k).length > 0).map((k) => [k, list(k)])), origin: fm.kwl.origin, license: fm.kwl.license, title: (/^# (.+)$/m.exec(text) ?? [])[1] ?? id, description: fm.description });
}

function list(dir) {
  const out = [];
  for (const e of readdirSync(dir).sort()) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...list(p));
    else out.push(p);
  }
  return out;
}
const files = list(trusted)
  .map((p) => ({ path: relative(trusted, p).split("\\").join("/"), sha256: sha256B64(new Uint8Array(readFileSync(p))) }))
  .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
const canonical = files.map((f) => `${f.sha256}  ${f.path}`).join("\n");
const contentSha256 = sha256B64(new TextEncoder().encode(canonical));
const manifest = {
  kind: "kwl-skills",
  schema: 1,
  built_at: new Date().toISOString(),
  files,
  skills,
  content_sha256: contentSha256,
  signature: signBytes(key.privateKeyPem, new TextEncoder().encode(contentSha256)),
  signer_key_id: signerKeyId(key.publicKeyPem),
};
writeFileSync(join(dist, "skills.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(`[build:skills] ${skills.length} 个方法模板、${files.length} 个文件 → ${dist}（签名者 ${manifest.signer_key_id}）`);
