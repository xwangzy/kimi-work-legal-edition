/** 内置方法的几项事实（V55 03 §6.3“不做认证徽章，只展示事实”）：哪一版、谁维护、来源、有没有律师审定。 */
export interface MethodFacts {
  version: string;
  origin: string | null;
  license: string | null;
  not_for: string[];
}
export function methodFacts(m: MethodFacts): string {
  // “（结构改编，正文重写；见 …）”里的文件名对律师没有用，只留来源
  const from = (m.license ?? "").replace(/（.*$/, "");
  return [`${m.version} 版`, "中软编写和维护", m.origin === "adapted" && from ? `部分结构参考外部方法（${from}）` : "", "还没有请执业律师审定"].filter(Boolean).join(" · ");
}
