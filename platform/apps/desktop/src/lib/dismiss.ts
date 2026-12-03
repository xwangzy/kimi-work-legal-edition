/**
 * 第 75 批（V49 评审 §4 第 5 条）：弹层（下拉、菜单、说明浮层）按 Esc 或点外面收起。
 * 模态框（components/Modal.tsx）在 window 的冒泡阶段听 Esc；开在模态框里的子弹层原来在 document 冒泡阶段听、也不拦，
 * 一次 Esc 先收起弹层、再冒泡到 window 把整个开始面板关掉，已填的内容全丢。
 * 这里在 document 的捕获阶段截住 Esc（比任何冒泡阶段的监听都早）：收起弹层并停止传播，外面的模态框不再收到这一次 Esc；
 * 弹层收起后解绑，下一次 Esc 才轮到模态框。输入法组字中的 Esc 只是取消组字，不收起。
 * 只做绑定与解绑（不依赖 React），用例按 DOM 的捕获 / 冒泡规则核对；React 里用 components/useDismiss.ts。
 */

/** document 的最小接口（用例里换成按 DOM 规则派发事件的替身）。 */
export interface DismissDoc {
  // 参数类型放宽到 any：与 DOM 的 addEventListener 重载签名兼容
  addEventListener(type: string, fn: (e: any) => void, capture?: boolean): void;
  removeEventListener(type: string, fn: (e: any) => void, capture?: boolean): void;
}

interface KeyLike {
  key: string;
  isComposing?: boolean;
  stopPropagation(): void;
  preventDefault(): void;
}

/** 绑定：inside(target) 为真的点击不算“点外面”。返回解绑函数。 */
export function bindDismiss(doc: DismissDoc, inside: (target: unknown) => boolean, close: () => void): () => void {
  const down = (e: { target: unknown }) => {
    if (!inside(e.target)) close();
  };
  const esc = (e: KeyLike) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.stopPropagation();
    e.preventDefault();
    close();
  };
  doc.addEventListener("mousedown", down);
  doc.addEventListener("keydown", esc, true);
  return () => {
    doc.removeEventListener("mousedown", down);
    doc.removeEventListener("keydown", esc, true);
  };
}
