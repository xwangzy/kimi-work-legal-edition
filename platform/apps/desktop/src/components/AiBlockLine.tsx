/** “现在不能用 AI”的一行：原因与下一步（V55 恢复第 6 项）。事项页输入框、成果页、分析台、方法学习共用。 */
import { useState } from "react";
import { api } from "../api.ts";
import { nav } from "../App.tsx";
import { aiBlockTarget, type AiBlock } from "../lib/ai-block.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";

function go(b: AiBlock, matterId: string): void {
  const t = aiBlockTarget(b, matterId);
  if (!t) return;
  if (t.path) nav(t.path);
  if (t.refreshAccount) window.dispatchEvent(new Event("kwl:account-changed"));
  if (!t.anchor) return;
  const sel = t.anchor;
  setTimeout(() => {
    const el = document.querySelector<HTMLElement>(sel);
    el?.scrollIntoView({ block: "center" });
    if (el instanceof HTMLInputElement) el.focus();
  }, t.path ? 300 : 0);
}

export function AiBlockLine(p: {
  block: AiBlock;
  matterId: string;
  /** 只看、已结案：只说原因，不给按钮。 */
  readOnly?: boolean;
  /** 就在事项页上时直接打开记录框，不换页。 */
  onBasis?: (() => void) | null;
  onChanged?: () => void;
  after?: string;
}) {
  const [err, setErr] = useState("");
  const { block: b } = p;
  return (
    <span className="ai-block" role="status" data-code={b.code}>
      {b.text}
      {p.after}
      {!p.readOnly &&
        b.next &&
        (b.next.to === "matter" ? (
          <ConfirmButton
            label={b.next.label}
            className="btn-link"
            danger={false}
            confirmLabel="改为使用 AI"
            question="客户同意用 AI 时才改。改了以后还要记录使用依据；记录之前，什么都不会发出去。"
            onConfirm={async () => {
              setErr("");
              try {
                await api.updateMatter(p.matterId, { model_endpoint: "standard" });
                notifyDataChanged();
                p.onChanged?.();
              } catch (e) {
                setErr((e as Error).message);
              }
            }}
          />
        ) : (
          <button type="button" className="btn-link" onClick={() => (b.next!.to === "basis" && p.onBasis ? p.onBasis() : go(b, p.matterId))}>
            {b.next.label}
          </button>
        ))}
      {err && <span className="ai-block-err" role="alert">{err}</span>}
    </span>
  );
}
