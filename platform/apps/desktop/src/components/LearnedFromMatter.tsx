/** 删除事项之前：它留下了哪些写法、要点、方法，逐条决定留不留（V55 04 §6.3、§6.5）。没有就不显示。 */
import { useCallback, useEffect, useState } from "react";
import { learnedApi, type LearnedItem } from "../api-learned.ts";

const KIND: Readonly<Record<string, string>> = { style: "写法", point: "办案要点", method: "方法" };

export function LearnedFromMatter({ matterId }: { matterId: string }) {
  const [items, setItems] = useState<LearnedItem[]>([]);
  const [err, setErr] = useState("");
  const load = useCallback(() => void learnedApi.fromMatter(matterId).then((r) => setItems(r.items)).catch((e) => setErr((e as Error).message)), [matterId]);
  useEffect(() => load(), [load]);
  if (items.length === 0 && !err) return null;
  return (
    <div className="lk-from">
      {err ? (
        <p className="lk-err" role="alert">没有读到这个事项留下的写法和要点：{err}</p>
      ) : (
        <>
          <p>你从这个事项记下的 {items.length} 条还会留着（里面没有案情）。不想留的先删：</p>
          <ul className="lk-rows">
            {items.map((i) => (
              <li key={i.item_id}>
                <span className="lk-k">{KIND[i.kind]}</span>
                {i.kind === "method" ? i.body.title : i.body.text}
                <button type="button" className="btn-link" onClick={() => void learnedApi.setStatus(i.item_id, "retired").then(load).catch((e) => setErr((e as Error).message))}>删</button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
