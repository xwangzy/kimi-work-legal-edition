#!/usr/bin/env node
/** 出站面总表 → 给人看的说明（V55 §4.6）。用法：node scripts/gen-egress-surfaces.mjs [--check]；--check 只核对文件是不是最新。 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const STATUS = { live: "现状", planned: "未上线", retired: "已停用", local: "不出网" };
const RECORDS = { matter: "事项的去向记录", personal: "本人的去向记录", separate: "单列，不进事项账本", none: "无记录" };
const cell = (x) => String(x ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");

export function renderSurfaces(d, purposes) {
  const receivers = new Map(d.receivers.map((r) => [r.id, r.name]));
  const rows = d.rows.filter((r) => r.status !== "local");
  return `# 数据出站说明

截至 ${d.as_of}。本文件由 \`docs/privacy/egress-surfaces.json\` 生成，请不要手改。

客户端把内容发往电脑之外，只有下面这些情形。“状态”一栏写“现状”的是已在客户端里的，写“未上线”的是登记了但客户端还不提供的。

${table(["#", "名称", "状态", "发出什么", "走哪条路", "识别与替换", "须事项依据齐备", "用途", "记在哪里", "缺省", "费用", "谁收到", "涉及的个人信息", "说明"], rows.map((r) => [r.id, r.name, STATUS[r.status], r.what, r.path, r.recognition, r.needs_basis, r.uses.map((u) => purposes[u]).join("、") || "—", RECORDS[r.records], r.default, r.cost, r.receivers.map((x) => receivers.get(x)).join("、") || "—", r.personal_info, r.note]))}

## 接收方、处理地点与留存

写“待核”“待书面确认”“未取得”的，是还没有拿到依据的，不要当作已经确认。

${table(["接收方", "收到什么", "处理地点", "留存"], d.receivers.map((r) => [r.name, r.gets, r.place, r.retention]))}
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { EGRESS_PURPOSES } = await import("@zr-legal/firm-trust/purposes");
  const text = renderSurfaces(JSON.parse(readFileSync(at("docs/privacy/egress-surfaces.json"), "utf8")), EGRESS_PURPOSES);
  const out = at("docs/privacy/egress-surfaces.md");
  if (process.argv.includes("--check")) {
    if (readFileSync(out, "utf8") !== text) {
      console.error("docs/privacy/egress-surfaces.md 不是最新：运行 node scripts/gen-egress-surfaces.mjs");
      process.exit(1);
    }
  } else writeFileSync(out, text);
}
