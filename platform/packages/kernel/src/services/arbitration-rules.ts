/**
 * 商事仲裁机构规则参数包（V55 04 §3.6，首批 2 家）。期限天数与条号逐条对照官方发布的规则全文（来源与核对日期写在包里）；
 * 没有覆盖的机构提示人工确认，不硬算。纯数据加一个计算函数。
 *
 * 两家的期限条款相同，且与诉讼期间不同：期限开始之次日是公共假日或非工作日的，从其后第一个工作日开始计算；届满日逢休息日顺延到其后第一个工作日。
 */
import { DomainError } from "@zr-legal/domain";
import { holidayYear, isRestDay } from "../tools/tools/cn-holidays.ts";
import { notCollectedWarning } from "../tools/tools/deadline.ts";

export interface ArbPeriod {
  key: "defense" | "counterclaim" | "counterclaim_defense" | "arbitrator" | "presiding" | "sole";
  label: string;
  days: number;
  start_means: string;
  basis: string;
  /** 对应争点页的程序性事项 */
  proc_key?: "counterclaim" | "arbitrator";
}

export interface ArbPack {
  id: string;
  name: string;
  rules: string;
  effective: string;
  source_url: string;
  verified_on: string;
  period_basis: string;
  objection: string;
  ordinary: readonly ArbPeriod[];
  simple: readonly ArbPeriod[];
  notes: readonly string[];
}

const N1 = "收到答辩通知（仲裁通知）之日";
export const ARB_PACKS: readonly ArbPack[] = [
  {
    id: "bac-2026",
    name: "北京仲裁委员会（北京国际仲裁院）",
    rules: "国内仲裁规则（2026 年）",
    effective: "2026-01-01",
    source_url: "https://sfj.beijing.gov.cn/sfj/sfdt/ywdt82/flfw93/743819566/2025110309443552716.pdf",
    verified_on: "2026-12-15",
    period_basis: "第七条",
    objection: "首次开庭前书面提出；书面审理的，首次答辩期限届满前（第十一条）",
    ordinary: [
      { key: "defense", label: "仲裁答辩期", days: 15, start_means: N1, basis: "第十七条第（一）款" },
      { key: "counterclaim", label: "仲裁反请求期限", days: 30, start_means: N1, basis: "第十八条第（一）款", proc_key: "counterclaim" },
      { key: "arbitrator", label: "选定仲裁员期限", days: 15, start_means: "收到仲裁通知之日", basis: "第三十条第（一）款", proc_key: "arbitrator" },
      { key: "presiding", label: "共同选定首席仲裁员期限", days: 15, start_means: "最后一方当事人收到仲裁通知之日", basis: "第三十条第（三）款" },
    ],
    simple: [
      { key: "defense", label: "仲裁答辩期（简易程序）", days: 10, start_means: N1, basis: "第七十五条第（一）款" },
      { key: "counterclaim", label: "仲裁反请求期限（简易程序）", days: 30, start_means: N1, basis: "第七十五条第（二）款、第十八条第（一）款", proc_key: "counterclaim" },
      { key: "sole", label: "共同选定独任仲裁员期限", days: 10, start_means: "最后一方当事人收到仲裁通知之日", basis: "第七十四条第（一）款、第二十九条第（一）款", proc_key: "arbitrator" },
    ],
    notes: ["争议金额不超过 500 万元且没有特别约定的适用简易程序（第七十三条）", "国际案件适用该会另一部《国际仲裁规则》，这里的天数不适用"],
  },
  {
    id: "shiac-2024",
    name: "上海国际经济贸易仲裁委员会（上海国际仲裁中心）",
    rules: "仲裁规则（2024 年）",
    effective: "2024-01-01",
    source_url: "https://fgw.sh.gov.cn/cmsres/9d/9dfaa1727ba3428ab1a79bf445c8eaf6/ea428261bfc9bea3136d0fb294d33627.pdf",
    verified_on: "2026-12-15",
    period_basis: "第八十六条",
    objection: "仲裁庭首次开庭前书面提出；书面审理的，收到书面审理通知之日起 10 日内或者首次答辩期限届满前（第六条第（五）款）",
    ordinary: [
      { key: "defense", label: "仲裁答辩期", days: 30, start_means: "收到仲裁通知之日", basis: "第十七条第（一）款" },
      { key: "counterclaim", label: "仲裁反请求期限", days: 30, start_means: "收到仲裁通知之日", basis: "第十八条第（一）款", proc_key: "counterclaim" },
      { key: "arbitrator", label: "选定仲裁员期限", days: 20, start_means: "收到受理通知或者仲裁通知之日", basis: "第三十二条第（一）款", proc_key: "arbitrator" },
      { key: "presiding", label: "共同选定首席仲裁员期限", days: 20, start_means: "被申请人收到仲裁通知之日", basis: "第三十二条第（三）款" },
    ],
    simple: [
      { key: "defense", label: "仲裁答辩期（简易程序）", days: 15, start_means: "收到仲裁通知之日", basis: "第七十一条第（一）款" },
      { key: "counterclaim", label: "仲裁反请求期限（简易程序）", days: 15, start_means: "收到仲裁通知之日", basis: "第七十一条第（二）款", proc_key: "counterclaim" },
      { key: "sole", label: "就独任仲裁员人选达成一致的期限", days: 15, start_means: "被申请人收到仲裁通知之日", basis: "第七十条第（二）款", proc_key: "arbitrator" },
    ],
    notes: ["争议金额不超过 500 万元的适用简易程序（第六十九条）"],
  },
];
export const arbPack = (id: string | null | undefined): ArbPack | null => ARB_PACKS.find((p) => p.id === id) ?? null;

const DAY = 86_400_000;
const add = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/** 按机构规则的期限条款计算。 */
export function arbDeadline(received: string, days: number): { due: string; steps: string[]; warnings: string[] } {
  if (!/^\d{4}-\d\d-\d\d$/.test(received) || Number.isNaN(Date.parse(`${received}T00:00:00Z`)) || new Date(`${received}T00:00:00Z`).toISOString().slice(0, 10) !== received) throw new DomainError("validation", "收到日期不对", 422);
  const years = new Set<number>();
  const roll = (d: string): string => {
    let x = d;
    years.add(Number(x.slice(0, 4)));
    while (isRestDay(x)) {
      x = add(x, 1);
      years.add(Number(x.slice(0, 4)));
    }
    return x;
  };
  const next = add(received, 1);
  const first = roll(next);
  const nominal = add(first, days - 1);
  const due = roll(nominal);
  return {
    due,
    steps: [
      `收到之日 ${received} 不计入，自次日起算`,
      first === next ? `次日 ${next} 是工作日，为第 1 日` : `次日 ${next} 是休息日，从其后第一个工作日 ${first} 开始计算，为第 1 日`,
      due === nominal ? `第 ${days} 日为 ${nominal}，是工作日` : `第 ${days} 日 ${nominal} 是休息日，顺延至其后第一个工作日 ${due}`,
    ],
    warnings: [...years].filter((y) => !holidayYear(y)).map((y) => notCollectedWarning(y, "civil")),
  };
}
