/** 事项登记的阶段比材料显示的早：提示一句，改不改由律师点（V55 四视角评审 D-2）。点过“不用”同一阶段不再提示。 */
import { useCallback, useEffect, useState } from "react";
import { api, type Matter } from "../api.ts";
import { casework, type StageHint as Hint } from "../api-casework.ts";
import { notifyDataChanged, onDataChanged } from "../lib/events.ts";
import { dismiss, dismissed } from "../lib/hint-dismiss.ts";
import { STAGE_LABELS, type Stage } from "../lib/matter-stage.ts";

export function StageHint({ matter, onChanged }: { matter: Matter; onChanged: () => void }) {
  const [hint, setHint] = useState<Hint | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const id = matter.matter_id;
  const load = useCallback(() => {
    casework
      .stageHint(id)
      .then((r) => setHint(r.hint && r.hint.stage in STAGE_LABELS && !dismissed(`stage|${id}|${r.hint.stage}`) ? r.hint : null))
      .catch(() => setHint(null));
  }, [id]);
  useEffect(load, [load, matter.stage, matter.stance]);
  useEffect(() => onDataChanged(load), [load]);
  if (!hint) return null;
  const to = STAGE_LABELS[hint.stage as Stage];
  const now = matter.stage && matter.stage in STAGE_LABELS ? `事项阶段还写着“${STAGE_LABELS[matter.stage as Stage]}”` : "事项阶段还没填";
  const apply = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await api.updateMatter(id, { stage: hint.stage });
      setHint(null);
      notifyDataChanged();
      onChanged();
    } catch (e) {
      setErr(`没有改成：${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="banner banner-gray banner-inline stage-hint" role="note">
      <span>
        《{hint.filename}》像是说明案子{hint.why}，{now}。是的话可以改过来，下一步的建议和期限提示按阶段给。{err}
      </span>
      <button type="button" className="btn-link" disabled={busy} onClick={() => void apply()}>
        改为“{to}”
      </button>
      <button
        type="button"
        className="btn-link"
        onClick={() => {
          dismiss(`stage|${id}|${hint.stage}`);
          setHint(null);
        }}
      >
        不用
      </button>
    </div>
  );
}
