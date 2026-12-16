/**
 * 提示点过“不用”就不再出现（只记在这台电脑、按账号分开）：任务里填过而没登记的日期、阶段与材料对不上的提示。
 * 浏览器存储不加密，编号里又带着事项编号和开庭、送达日期：只存它的摘要，看不出是哪件事、哪一天。
 * 读写失败时当作没点过——多提示一次，好过把该提醒的吞掉。
 */
import { scopedKey } from "./profile-scope.ts";

const KEY = "kwl.hints.dismissed";
const MAX = 300;

/** 53 位散列（cyrb53）：只用来认“是不是同一条”，不当安全用途。 */
export function hintDigest(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const all = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(KEY)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
export const dismissed = (key: string): boolean => all().includes(hintDigest(key));
export function dismiss(key: string): void {
  const d = hintDigest(key);
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify([...all().filter((k) => k !== d), d].slice(-MAX)));
  } catch {
    /* 存不上时下次还会提示 */
  }
}
