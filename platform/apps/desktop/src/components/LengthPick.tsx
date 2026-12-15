/** 目标篇幅（V55 恢复第 9 项）：不限、别再变长、不超过多少字。做完由内核按正文实际字数核对，超出如实显示。 */
import { useState } from "react";
import { Select } from "./Select.tsx";
import type { LengthTarget } from "../api-matter-ask.ts";
import { customTarget, LENGTH_PRESETS, targetOf, targetText, valueOf } from "../lib/length-target.ts";

export function LengthPick({ value, onChange, keep = false, compact = false }: { value: LengthTarget | null; onChange: (t: LengthTarget | null) => void; /** 有上一版可比时才给“别再变长” */ keep?: boolean; compact?: boolean }) {
  const [own, setOwn] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const cur = valueOf(value);
  const presets = LENGTH_PRESETS.map((x) => ({ value: String(x), label: targetText({ max: x }) }));
  const options = [
    { value: "", label: "篇幅不限" },
    ...(keep ? [{ value: "keep", label: "别再变长" }] : []),
    ...presets,
    ...(value?.max && !presets.some((o) => o.value === cur) ? [{ value: cur, label: targetText(value) }] : []),
    { value: "own", label: "自己填…" },
  ];
  const done = (): void => {
    if (own === null) return;
    const r = customTarget(own);
    if ("error" in r) return setErr(r.error);
    setErr("");
    setOwn(null);
    onChange(r.target);
  };
  return (
    <div className={`length-pick${compact ? " length-pick-sm" : ""}`}>
      {!compact && <span className="length-pick-h">篇幅</span>}
      {own === null ? (
        <Select value={cur} options={options} aria-label="目标篇幅" className="length-pick-sel" title="做完按正文实际字数核对；超出会写明，不会自动删内容" onChange={(v) => (v === "own" ? setOwn(value?.max ? String(value.max) : "") : onChange(targetOf(v)))} />
      ) : (
        <span className="length-own">
          <label>
            不超过{" "}
            <input
              autoFocus
              inputMode="numeric"
              aria-label="不超过多少字"
              aria-invalid={!!err}
              value={own}
              onChange={(e) => setOwn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  done();
                } else if (e.key === "Escape") {
                  e.stopPropagation();
                  setOwn(null);
                  setErr("");
                }
              }}
            />{" "}
            字
          </label>
          <button type="button" className="btn-link" onClick={done}>确定</button>
          <button type="button" className="btn-link" onClick={() => { setOwn(null); setErr(""); }}>取消</button>
        </span>
      )}
      {err && <span className="length-err" role="alert">{err}</span>}
    </div>
  );
}
