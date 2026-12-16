/**
 * 提示点过“不用”就不再出现（只记在这台电脑）：任务里填过而没登记的日期、阶段与材料对不上的提示。
 * 读写失败时当作没点过——多提示一次，好过把该提醒的吞掉。
 */
const KEY = "kwl.hints.dismissed";
const MAX = 300;

const all = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
export const dismissed = (key: string): boolean => all().includes(key);
export function dismiss(key: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([...all().filter((k) => k !== key), key].slice(-MAX)));
  } catch {
    /* 存不上时下次还会提示 */
  }
}
