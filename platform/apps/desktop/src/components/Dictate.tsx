/** 听写（V55 恢复第 9 项）：输入框旁的按钮或按键提示，和设置里的开关。做法与边界见 lib/dictation.ts。 */
import { useEffect, useState, type RefObject } from "react";
import { api } from "../api.ts";
import { DICTATION_CHANGED, DICTATION_NOTE, dictationSetup, dictationWay, readDictation, writeDictation } from "../lib/dictation.ts";
import { Icon } from "./Icons.tsx";
import { SettingRow } from "./SettingRow.tsx";

/** 律所允不允许只问一次（规则变了要重启或重开设置页才看得到，收紧时输入框里至多多出一个按钮，语音仍归系统管）。 */
let allowed: Promise<boolean> | null = null;
const isAllowed = (fresh = false): Promise<boolean> => {
  if (!allowed || fresh)
    allowed = api
      .kernelStatus()
      .then((s) => s?.dictation_allowed === true)
      .catch(() => {
        allowed = null;
        return false;
      });
  return allowed;
};

const way = () => dictationWay(window.zrKernel?.platform, typeof window.zrKernel?.startDictation === "function");

export function DictateButton({ target, disabled = false }: { target: RefObject<HTMLTextAreaElement | null>; disabled?: boolean }) {
  const [on, setOn] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const check = (): void => {
      if (!readDictation()) return setOn(false);
      void isAllowed().then((a) => live && setOn(a));
    };
    check();
    window.addEventListener(DICTATION_CHANGED, check);
    return () => {
      live = false;
      window.removeEventListener(DICTATION_CHANGED, check);
    };
  }, []);
  if (!on || disabled) return null;
  const w = way();
  if (w.kind === "hint") return <span className="dictate-hint">{w.text}</span>;
  return (
    <>
      <button
        type="button"
        className="icon-btn"
        aria-label="听写"
        title="听写（由电脑系统转成文字；按 Esc 停止）"
        onClick={() => {
          target.current?.focus();
          void window.zrKernel!.startDictation!()
            .then((r) => setFailed(!r.started))
            .catch(() => setFailed(true));
        }}
      >
        <Icon.mic />
      </button>
      {failed && (
        <span className="dictate-hint" role="status">
          没能开始。光标放在输入框里，按电脑上设的听写快捷键
        </span>
      )}
    </>
  );
}

export function DictationSetting() {
  const [allow, setAllow] = useState<boolean | null>(null);
  const [on, setOn] = useState(readDictation());
  useEffect(() => {
    void isAllowed(true).then(setAllow);
  }, []);
  if (allow === null) return null;
  return (
    <SettingRow label="听写" hint={allow ? DICTATION_NOTE : "律所还没有允许使用系统听写。管理员可以在“团队策略”里打开。"}>
      {allow && (
        <div className="notify-switch">
          <span className="notify-switch-text">
            <b>在输入框旁显示听写</b>
            <span>{dictationSetup(window.zrKernel?.platform)}</span>
          </span>
          <button
            role="switch"
            aria-checked={on}
            aria-label="在输入框旁显示听写"
            className="switch"
            onClick={() => {
              writeDictation(!on);
              setOn(!on);
              window.dispatchEvent(new Event(DICTATION_CHANGED));
            }}
          />
        </div>
      )}
    </SettingRow>
  );
}
