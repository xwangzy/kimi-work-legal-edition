import type { LearnedChoice } from "./learned-page.ts";
import type { LengthTarget, ViewingRef } from "../api-matter-ask.ts";

/** 事项里发起时另带的几样（V55 恢复第 3、9 项）。 */
export interface StartExtras {
  viewing?: ViewingRef | null;
  followOf?: string;
  length?: LengthTarget | null;
  stay?: (runId: string) => void;
}
export const startExtras = (o: StartExtras): StartExtras => ({ ...(o.viewing ? { viewing: o.viewing } : {}), ...(o.followOf ? { followOf: o.followOf } : {}), ...(o.length ? { length: o.length } : {}), ...(o.stay ? { stay: o.stay } : {}) });

/**
 * 重新估价时沿用原发起的全部选项（第 61 批，真实验收 v35-L2-caselaw 抓包：经“发送什么、发给谁”确认页重新估价的两处漏了主交付物，
 * 场景卡指定的主交付物（类案检索报告、尽调报告、法律意见书、致对方的修订说明……）被丢掉，内核按方法缺省交付物执行）。纯函数。
 */
export function pendingOptions(cur: { skill?: string; label?: string; skillArgs?: Record<string, string>; reviewRules?: boolean; primaryOutput?: string; docNames?: string[]; model?: string; fast?: boolean; learned?: LearnedChoice; methodId?: string } & StartExtras): { skill?: string; label?: string; skillArgs?: Record<string, string>; reviewRules?: boolean; primaryOutput?: string; docNames?: string[]; model?: string; fast?: boolean; learned?: LearnedChoice; methodId?: string } & StartExtras {
  return {
    ...(cur.skill ? { skill: cur.skill } : {}),
    ...(cur.label ? { label: cur.label } : {}),
    ...(cur.skillArgs ? { skillArgs: cur.skillArgs } : {}),
    ...(cur.reviewRules !== undefined ? { reviewRules: cur.reviewRules } : {}),
    ...(cur.primaryOutput ? { primaryOutput: cur.primaryOutput } : {}),
    ...(cur.docNames ? { docNames: cur.docNames } : {}),
    // 第 66 批：首页选的模型（重新估价后照样按它发起）
    ...(cur.model ? { model: cur.model } : {}),
    ...(cur.fast ? { fast: true } : {}),
    ...(cur.learned ? { learned: cur.learned } : {}),
    ...(cur.methodId ? { methodId: cur.methodId } : {}),
    ...startExtras(cur),
  };
}

