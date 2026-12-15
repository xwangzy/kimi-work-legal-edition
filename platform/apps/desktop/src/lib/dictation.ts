/**
 * 系统听写（V55 恢复第 9 项）。只用操作系统自带的听写：本应用不取麦克风、不收录音。
 * - macOS：客户端能请系统对着当前光标开始听写（等同菜单“编辑 › 开始听写”），按钮真的会开始；
 * - Windows：语音输入只能由人按 Win + H 唤起，应用代按不可靠，这里只给按键提示，不放按钮；
 * - 网页形态：只给按键提示。
 * 缺省不提供：律所允许、本人在这台电脑上打开，两个都有才出现。
 */
export const DICTATION_KEY = "kwl.dictation";
export const DICTATION_CHANGED = "kwl:dictation-changed";
export type DictationWay = { kind: "button" } | { kind: "hint"; text: string };

export function dictationWay(platform: string | undefined, canStart: boolean): DictationWay {
  if (platform === "darwin") return canStart ? { kind: "button" } : { kind: "hint", text: "听写：光标放在输入框里，按电脑上设的听写快捷键" };
  if (platform === "win32") return { kind: "hint", text: "听写：光标放在输入框里，按 Win + H" };
  return { kind: "hint", text: "听写：光标放在输入框里，用电脑自带的听写" };
}
/** 打开处写清语音去哪里。 */
export const DICTATION_NOTE = "语音由电脑的操作系统转成文字，Kimi Work 不录音、不上传；有的系统会把语音发给系统厂商处理，请先看系统里的听写设置。";
export function dictationSetup(platform: string | undefined): string {
  if (platform === "win32") return "光标放在输入框里，按 Win + H 开始，再按一次停止。";
  if (platform === "darwin") return "先在“系统设置 › 键盘 › 听写”里打开听写；之后点输入框旁的“听写”就开始，按 Esc 停止。";
  return "光标放在输入框里，用电脑自带的听写快捷键开始。";
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function readDictation(s?: Store): boolean {
  try {
    return (s ?? window.localStorage).getItem(DICTATION_KEY) === "1";
  } catch {
    return false;
  }
}
export function writeDictation(on: boolean, s?: Store): void {
  const st = s ?? window.localStorage;
  if (on) st.setItem(DICTATION_KEY, "1");
  else st.removeItem(DICTATION_KEY);
}
