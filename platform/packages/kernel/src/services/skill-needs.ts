/**
 * 方法的前置条件（V55 §4.2、03 方案 §3.2）：方法前言写需要事项记录里的哪些对象，内核在启动前查一次。
 * 只查不拦：缺的写进任务说明让助手先补，并在开始面板上告诉律师这次会先做什么。没有别的编排逻辑。
 */
import type { KernelDb } from "../db.ts";

export interface NeedState {
  key: string;
  met: boolean;
  /** 开始面板上给律师看的一句 */
  text: string;
  /** 任务说明里给助手的一句 */
  line: string;
}

const NEEDS: Readonly<Record<string, { sql: string; args: number; text: string; line: string }>> = {
  materials: {
    sql: `SELECT 1 AS x FROM document_versions WHERE matter_id = ? AND quarantined_at IS NULL LIMIT 1`,
    args: 1,
    text: "这个事项里还没有材料，先导入材料再开始，结果会好很多",
    line: "事项里还没有材料：先用提问工具请律师导入，不凭空起草。",
  },
  facts: {
    sql: `SELECT 1 AS x FROM matter_facts WHERE matter_id = ? AND status <> 'rejected' LIMIT 1`,
    args: 1,
    text: "还没有整理过事实，这次会先从材料里逐条摘出来",
    line: "事实时间线还是空的：动笔前先读材料，用 facts.submit 把要用到的事实逐条提交（带原句）。",
  },
  opponent_claims: {
    sql: `SELECT 1 AS x FROM work_records WHERE matter_id = ? AND kind = 'issue.set' AND json_extract(payload, '$.body.type') = 'opponent' LIMIT 1`,
    args: 1,
    text: "还没有列出对方的主张，这次会先逐项列出来，请你在争点页定怎么回应",
    line: "争点页还没有对方主张：动笔前先读对方文书，用 issues.submit 逐项列出；律师还没定的项照样可以先起草，系统会留空。",
  },
  risk_cards: {
    sql: `SELECT 1 AS x FROM risk_cards WHERE matter_id = ? LIMIT 1`,
    args: 1,
    text: "审查工作台里还没有风险卡，先做一次合同审查再开始",
    line: "本事项还没有风险卡：告诉律师先做合同审查，不要自己编修改内容。",
  },
};

export function needsOf(db: KernelDb, matterId: string, keys: readonly string[] | undefined): NeedState[] {
  return (keys ?? []).flatMap((key) => {
    const n = NEEDS[key];
    return n ? [{ key, met: !!db.get(n.sql, [matterId]), text: n.text, line: n.line }] : [];
  });
}

export function needsPromptLine(states: readonly NeedState[]): string {
  const miss = states.filter((s) => !s.met);
  return miss.length > 0 ? `【还缺的】${miss.map((s) => s.line).join("")}\n` : "";
}
