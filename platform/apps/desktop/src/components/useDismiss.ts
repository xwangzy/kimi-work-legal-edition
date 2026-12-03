/**
 * 弹层收起（第 75 批，V49 评审 §4 第 5 条）：开着时点外面或按 Esc 收起；Esc 在 document 的捕获阶段截住，
 * 不把外面的模态框（开始面板等）一起关掉。规则见 lib/dismiss.ts。返回挂到弹层根元素（含触发按钮）的 ref。
 */
import { useEffect, useRef } from "react";
import { bindDismiss } from "../lib/dismiss.ts";

export function useDismiss<T extends HTMLElement>(open: boolean, close: () => void) {
  const ref = useRef<T>(null);
  // close 常是每次渲染新建的箭头函数：用 ref 取最新的，不因它变而反复解绑重绑
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) return;
    return bindDismiss(document, (t) => !ref.current || ref.current.contains(t as Node), () => closeRef.current());
  }, [open]);
  return ref;
}
