import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { modalEscape } from "../lib/escape-keys.ts";
import { initialFocusTarget, modalTab, restoreFocusTarget } from "../lib/modal-focus.ts";
import { Icon } from "./Icons.tsx";

/** 打开着的弹窗（后开的在上）。Esc 只关最上面一个：弹窗里的两步确认对话框按 Esc 不能把外面的弹窗也关掉（第 26 批）。 */
const openStack: object[] = [];

/** Esc 是否该由这个弹窗处理（纯函数，供用例）。 */
export function isTopModal(stack: readonly object[], me: object): boolean {
  return stack[stack.length - 1] === me;
}

/**
 * size：wide = 760px；xl = 1040px（第 66 批开始面板两栏）；card = 840px（第 67 批开始面板单栏）。subtitle：标题下一行小字（例如这张卡得到什么）。
 * headExtra：标题栏右侧、关闭按钮之前的小操作（第 67 批：开始面板的“怎么做”）。
 */
export function Modal({ title, onClose, children, wide, size, subtitle, icon, headExtra }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; size?: "xl" | "card"; subtitle?: ReactNode; icon?: ReactNode; headExtra?: ReactNode }) {
  const me = useRef({}).current;
  const box = useRef<HTMLDivElement>(null);
  // 第 76 批（N-U9）：打开它的控件——在首次渲染时记下（提交时弹窗里 autoFocus 的控件会先抢走焦点，到 effect 里再取就晚了）
  const [opener] = useState<Element | null>(() => (typeof document === "undefined" ? null : document.activeElement));
  useEffect(() => {
    openStack.push(me);
    return () => {
      const i = openStack.lastIndexOf(me);
      if (i >= 0) openStack.splice(i, 1);
    };
  }, [me]);
  // 第 76 批（N-U9）：打开时焦点移进弹窗（已有 autoFocus 的不动），关闭时还给打开它的控件（控件已不在、焦点已被别处接走就不还）。见 lib/modal-focus.ts
  useEffect(() => {
    const el = box.current;
    if (el) initialFocusTarget(el, document.activeElement)?.focus();
    return () => {
      const back = restoreFocusTarget(opener as HTMLElement | null, document.activeElement, document.body, el);
      back?.focus();
    };
  }, [opener]);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      // 第 75 批第四轮复核 P2-1（R8）：标记这次 Esc 已被弹窗用掉——上手面板等也在 window 上听 Esc，React 在两次监听之间就会把弹窗卸载，
      // 它们查不到弹窗了，只能看这个标记（不靠监听的注册先后）。见 lib/escape-keys.ts
      modalEscape(e, isTopModal(openStack, me), onClose);
      // 第 76 批（N-U9）：Tab / Shift+Tab 在弹窗里循环；嵌套时只有最上面的弹窗处理
      modalTab(e, isTopModal(openStack, me), box.current, document.activeElement);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose, me]);
  // 挂到 document.body（第 26 批走查）：弹窗原来渲染在触发它的元素里，表格单元格、名称胶囊等祖先样式会改掉弹窗里的按钮
  // （例如 `.alias-chip button` 把“确定停用”染成蓝色文字）；React 事件仍沿组件树冒泡，行为不变
  return createPortal(
    <div className="modal-mask"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // 评分第一轮 3-1：点遮罩关闭时阻止 mousedown 的默认聚焦——否则弹窗卸载、焦点还给打开它的控件之后，浏览器又把焦点挪到 body
        e.preventDefault();
        onClose();
      }}
    >
      <div className={`modal${wide ? " modal-wide" : ""}${size === "xl" ? " modal-xl" : ""}${size === "card" ? " modal-xl modal-card" : ""}`} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}>
        <div className={`modal-head${subtitle ? " modal-head-2" : ""}`}>
          {subtitle || icon ? (
            <span className="modal-titles">
              {icon && <span className="modal-icon" aria-hidden="true">{icon}</span>}
              <span className="modal-title-text">
                <span className="modal-title">{title}</span>
                {subtitle && <span className="modal-subtitle">{subtitle}</span>}
              </span>
            </span>
          ) : (
            <span>{title}</span>
          )}
          <span className="modal-head-actions">
            {headExtra}
            <button className="icon-btn" aria-label="关闭" onClick={onClose}><Icon.x /></button>
          </span>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
