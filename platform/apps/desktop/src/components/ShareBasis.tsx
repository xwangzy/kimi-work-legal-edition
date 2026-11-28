/**
 * 第 74 批（V48，D-324）：团队共享的“共享依据”零件（文字与判断在 lib/share-basis.ts，用例 b74-share-basis-ui）。
 * - ShareBasisField：三项依据（与客户授权同一种选择卡，没有缺省）+“其他”的说明（必填）+ 出处（可空）+ 边界四句。
 *   新建事项两处表单（“谁能看到”选团队共享时）、个人事项改为团队共享的确认框、补记弹窗共用。
 * - ShareBasisDialog：已有的团队共享事项补记（负责人）。
 * - ShareSyncSection：数据去向记录页“同事之间同步”一段（同事电脑、中软作为同步服务方、依据、出处、记录人、时间、停止同步的边界）。
 * 不是客户授权：AI 用前仍要按事项记录客户授权依据（D-216）；是否同步由律所规则决定。
 */
import { useState } from "react";
import { api, type DataFlowEntry, type Matter, type ShareBasisView } from "../api.ts";
import { Modal } from "./Modal.tsx";
import { fmtTime } from "../lib/labels.ts";
import {
  EMPTY_SHARE_BASIS,
  SHARE_BASIS_NOTE_MAX,
  SHARE_BASIS_NOTE_PLACEHOLDER,
  SHARE_BASIS_OPTIONS,
  SHARE_BASIS_REF_MAX,
  SHARE_BASIS_REF_PLACEHOLDER,
  SYNC_STOP_TEXT,
  shareBasisMissing,
  shareBasisText,
  shareBasisToSubmit,
  shareBoundaryLines,
  type ShareBasisDraft,
} from "../lib/share-basis.ts";
import { authzFlowRows } from "../lib/team-matters.ts";
import "../styles-authz.css";
import "../styles-team-matters.css";

/** 选依据（必选、无缺省）。compact：首页浮层里不写每项的小字说明。boundary：在下面列出边界四句（确认框里已列过时关掉）。 */
export function ShareBasisField({ value, onChange, compact = false, boundary = true }: { value: ShareBasisDraft; onChange: (v: ShareBasisDraft) => void; compact?: boolean; boundary?: boolean }) {
  return (
    <div className={`share-basis${compact ? " share-basis-compact" : ""}`} role="group" aria-label="共享依据">
      <div className="share-basis-k">
        共享依据<span className="share-basis-req">必选 · 为什么可以让同事看到</span>
      </div>
      <div className="authz-kinds" role="radiogroup" aria-label="共享依据">
        {SHARE_BASIS_OPTIONS.map((o) => (
          <button key={o.v} type="button" role="radio" aria-checked={value.kind === o.v} className={`authz-kind${value.kind === o.v ? " on" : ""}`} onClick={() => onChange({ ...value, kind: o.v })}>
            <span className="authz-kind-radio" aria-hidden="true" />
            <span className="authz-kind-text">
              <b>{o.label}</b>
              {!compact && <small>{o.hint}</small>}
            </span>
          </button>
        ))}
      </div>
      {value.kind === "other" && (
        <label className="authz-ref">
          <span>说明</span>
          <input value={value.note} maxLength={SHARE_BASIS_NOTE_MAX} placeholder={SHARE_BASIS_NOTE_PLACEHOLDER} onChange={(e) => onChange({ ...value, note: e.target.value })} aria-label="共享依据的说明" autoFocus />
        </label>
      )}
      {value.kind && (
        <label className="authz-ref">
          <span>出处</span>
          <input value={value.ref} maxLength={SHARE_BASIS_REF_MAX} placeholder={SHARE_BASIS_REF_PLACEHOLDER} onChange={(e) => onChange({ ...value, ref: e.target.value })} aria-label="共享依据的出处" />
        </label>
      )}
      {boundary && (
        <ul className="acd-lines share-basis-lines">
          {shareBoundaryLines().map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 补记共享依据（负责人；第 73 批建的团队共享事项没有依据——同步照常，补记一次即可）。 */
export function ShareBasisDialog({ matter, onClose, onDone }: { matter: Pick<Matter, "matter_id" | "title">; onClose: () => void; onDone: (text: string) => void }) {
  const [v, setV] = useState<ShareBasisDraft>(EMPTY_SHARE_BASIS);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const need = shareBasisMissing(v);
  const go = async () => {
    const sub = shareBasisToSubmit(v);
    if (!sub) return;
    setBusy(true);
    setErr("");
    try {
      const r = await api.setShareBasis(matter.matter_id, sub);
      onDone(r.lawyer_note ?? "已记下共享依据");
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`补记共享依据「${matter.title}」`} onClose={() => !busy && onClose()}>
      <div className="acd">
        <p className="acd-k">这个事项已是团队共享。记下为什么可以让同事看到全部材料与成果：记录随事项同步给同事（只读），写进事项日志。它不是客户授权，用 AI 前仍按事项记录客户授权。</p>
        <ShareBasisField value={v} onChange={setV} />
      </div>
      <div className="modal-actions modal-actions-sticky">
        {err && (
          <div className="banner banner-red" role="alert">
            {err}
          </div>
        )}
        {!err && need && v.kind && <span className="authz-wait-note">{need}</span>}
        <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !!need} onClick={() => void go()}>
          {busy ? "正在记录…" : "记下依据"}
        </button>
      </div>
    </Modal>
  );
}

/**
 * 数据去向记录页的“同事之间同步”一段（团队共享事项）：选团队共享时已发生的去向（同事电脑、中软作为同步服务方）+ 共享依据四行
 * （依据、出处、记录人、时间）+ 停止同步的边界。依据没有记录时如实写（负责人：请补记；同事：负责人还没补记）。
 */
export function ShareSyncSection({ flows, basis, isOwner, onRecord }: { flows: readonly DataFlowEntry[] | null | undefined; basis: ShareBasisView | null | undefined; isOwner: boolean; onRecord?: () => void }) {
  const rows = authzFlowRows(flows, { team: true }).rows.filter((f) => f.when === "on_team_share");
  return (
    <section className="authz-scope share-sync" aria-labelledby="share-sync-h">
      <p className="authz-scope-cap" id="share-sync-h">
        同事之间同步 · 选团队共享时已发生
      </p>
      <dl className="authz-scope-list">
        {rows.map((f) => (
          <div key={f.key}>
            <dt>{f.label}</dt>
            <dd>{f.text}</dd>
          </div>
        ))}
        <div>
          <dt>共享依据</dt>
          <dd>
            {basis ? (
              shareBasisText(basis)
            ) : basis === null ? (
              isOwner ? (
                <>
                  还没记录{" "}
                  {onRecord && (
                    <button type="button" className="btn-link" onClick={onRecord}>
                      补记共享依据…
                    </button>
                  )}
                </>
              ) : (
                "负责人还没补记"
              )
            ) : (
              "—"
            )}
          </dd>
        </div>
        {basis && (
          <>
            <div>
              <dt>出处</dt>
              <dd>{basis.ref ?? "没有填写"}</dd>
            </div>
            <div>
              <dt>记录人</dt>
              <dd>{basis.recorded_by_name ?? "负责人"}</dd>
            </div>
            <div>
              <dt>时间</dt>
              <dd>{fmtTime(basis.recorded_at)}</dd>
            </div>
          </>
        )}
      </dl>
      <p className="authz-always">{SYNC_STOP_TEXT}</p>
    </section>
  );
}
