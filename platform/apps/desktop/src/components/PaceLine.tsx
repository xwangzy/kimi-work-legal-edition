/** 多快（V55 06 §4.1）：标准 / 快一点，各省了什么、没省什么写清楚。 */
import { expectText, expectTip, quotaText, type Expect } from "../lib/quick-start.ts";

export function PaceLine({ fast, onFast, expect }: { fast: boolean; onFast: (v: boolean) => void; expect: Expect | null }) {
  return (
    <div className="lk-pace">
      <div role="radiogroup" aria-label="多快" className="lk-row-actions">
        {([[false, "标准"], [true, "快一点"]] as const).map(([v, label]) => (
          <label key={label} className="lk-check">
            <input type="radio" name="lk-pace" checked={fast === v} onChange={() => onFast(v)} /> {label}
          </label>
        ))}
        {expect && <span className="lk-hint" title={expectTip(expect)}>{fast ? `按标准${expectText(expect)}` : expectText(expect)}{quotaText(expect) ? `，${quotaText(expect)}` : ""}</span>}
      </div>
      {fast && <p className="lk-hint">推理更快、写得更短，细节会少一些；核对原文、核验引用和交付前检查不省。</p>}
    </div>
  );
}
