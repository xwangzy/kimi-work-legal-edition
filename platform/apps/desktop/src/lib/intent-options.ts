/**
 * 一句话认方法时给模型看的清单（V55 B5；触发测试 eval/triggers）。
 * 先用一次小调用从清单里挑，连不上、太慢或这个事项还不能发给模型时才退回本机关键词——
 * 12-16 实测：同一批句子关键词选对约六成、另有一成多选错，小调用选对九成半以上，中位 1.5 秒。
 */
import type { MethodItem, SharedMethod } from "../api-learned.ts";
import { getsPlain, SCENARIOS, type BusinessLine, type ScenarioCard } from "./scenarios.ts";

/** 卡片名看不出来的适用范围：只写给模型挑选用，不显示。 */
const COVERS: Readonly<Record<string, string>> = {
  pleading: "含反诉状、变更诉讼请求申请",
  defense: "含二审答辩、反诉答辩、商事仲裁答辩；劳动仲裁答辩另有一项",
  appeal: "写上诉状",
  "ruling-digest": "读已收到的判决、裁定、裁决，评估要不要上诉",
  procedure: "管辖、时效、各种法定期限的核查",
  "suit-received": "刚收到传票或仲裁通知，第一步做什么",
  amount: "算本金、利息、违约金、滞纳金、迟延履行利息",
  "litigation-budget": "诉讼费、律师费、保全费、审理时长、能收回多少",
  preservation: "含诉前、诉中、续行保全和证据保全",
  enforcement: "含恢复执行",
  "demand-lit": "律师函、催告函、解除通知、回函",
  "demand-inhouse": "催告函、解除通知、回函",
  "corporate-resolutions": "股东会、董事会的通知、决议、会议纪要、表决票",
  "closing-checklist": "付款或交割的先决条件、交割后义务",
  performance: "已签合同履行到哪一步、有没有违约",
  "labor-termination": "解除、裁员前",
  "citation-audit": "核对法条和案例引用、找论证漏洞",
  "audience-pack": "打码、脱敏、给客户看的版本",
  "contract-draft": "含补充协议、和解协议、保密协议",
  "doc-revise": "按律师说的内容直接改现成的文书或合同",
  "casefile-deep": "材料多、要逐份读的案卷整理",
};
/** 同一个方法在两条业务线各有一张卡：只留事项所在线的那张。 */
const TWINS: readonly (readonly [string, string])[] = [
  ["contract-review", "contract-review-inhouse"],
  ["rules-from-template", "rules-from-template-inhouse"],
  ["case-report-lit", "case-report"],
  ["labor-arb-defense-lit", "labor-arb-defense"],
  ["demand-lit", "demand-inhouse"],
];

export function intentOptions(line: BusinessLine | null = null): { id: string; title: string; gets: string }[] {
  const drop = new Set(TWINS.map(([outside, inhouse]) => (line === "inhouse" ? outside : inhouse)));
  return SCENARIOS.filter((c) => !drop.has(c.id)).map((c) => ({ id: c.id, title: c.title, gets: [COVERS[c.id] ?? "", getsPlain(c).slice(0, 2).join("、")].filter(Boolean).join("；") }));
}

/** 自己的、知识库里的方法也进清单（V55 R-29、R-31）；名字后写明是谁的，免得与内置的混。 */
export function ownOptions(r: { mine: readonly MethodItem[]; shared: readonly SharedMethod[] }): { id: string; title: string; gets: string }[] {
  const one = (id: string, b: { title: string; purpose: string }, who: string) => ({ id: `my-${id}`, title: `${b.title}（${who}）`, gets: b.purpose.slice(0, 80) });
  return [
    ...r.mine.filter((m) => m.status === "active").map((m) => one(m.item_id, m.body, "律师自己的做法")),
    ...r.shared.map((m) => one(m.item_id, m.body, m.library.scope === "firm" ? "本所的做法" : "团队的做法")),
  ].slice(0, 60);
}
/** 说的就是某个自己的、共用的方法的名字：不用问模型，也先于同名的内置方法。 */
export function exactOwn(text: string, r: { mine: readonly MethodItem[]; shared: readonly SharedMethod[] }): string | null {
  const want = bare(text);
  if (want.length < 2) return null;
  return r.mine.find((m) => m.status === "active" && bare(m.body.title) === want)?.item_id ?? r.shared.find((m) => bare(m.body.title) === want)?.item_id ?? null;
}

const bare = (s: string): string => s.replace(/[\s，。！!.]/g, "").replace(/^(?:请|帮我|麻烦)*(?:起草|草拟|出具|按|用|写|做|出|拟)?(?:一份|一个|份|个)?/, "");

/** 只写了卡片名（“答辩状”“起草答辩状”“写一份质证意见”）：不用问模型。 */
export function exactCard(text: string, line: BusinessLine | null = null): ScenarioCard | null {
  const want = bare(text);
  if (want.length < 2) return null;
  const ids = new Set(intentOptions(line).map((o) => o.id));
  return SCENARIOS.find((c) => ids.has(c.id) && bare(c.title) === want) ?? null;
}
