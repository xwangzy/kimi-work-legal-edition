import { useEffect, useState } from "react";
import { api, type AiAuthorization, type Matter, type MatterBasis } from "../api.ts";
import { BasisEditor, basisComplete } from "./MatterHeader.tsx";
import { AuthorizationRecord } from "./Consent.tsx";
import { BASIS_REF_MAX, basisAfterConfirm, confirmNeeds, detailReady, detailSource, initialRecord, recordReady, type AuthRecord } from "../lib/authorization.ts";
import { Modal } from "./Modal.tsx";
import { authzScopeReady, reconfirmReason } from "../lib/team-matters.ts";

/**
 * 记录客户授权（第 48 批；第 51 批与“开始前确认”同一个记录表单：依据类型 + 出处，敏感事项另勾单独同意，四项收在“逐项记录”）；
 * 已齐备时“调整”直接给四项编辑（撤回某一项、改成不适用等）。改动都有记录。
 */
export function BasisDialog({ matter, basis, endpoint, onClose, onSave }: { matter: Matter; basis: MatterBasis; endpoint: string; onClose: () => void; onSave: (b: MatterBasis, rec: { kind: string; ref: string }) => void }) {
  // 第二轮复评 T12（41b）：待重新确认 / 待补记出处时，事项头“去重新确认 →”打开的是与开始前确认同一张记录卡（按事项范围列出数据去向），不是四项编辑
  const again = matter.basis_state === "reconfirm" || matter.basis_state === "needs_ref";
  const complete = basisComplete(basis) && !again;
  const [b, setB] = useState(basis);
  const [defaults, setDefaults] = useState<AiAuthorization | null>(null);
  const [record, setRecord] = useState<AuthRecord>(() => initialRecord(null, matter));
  const [touched, setTouched] = useState(false);
  // 已有出处时沿用（调整四项也要带上出处，D-225）；没有出处时按常用条款预填，律师看到并点确认
  const [adjustRef, setAdjustRef] = useState(matter.basis_ref ?? "");
  // 产品评分 G5-1（失败即收紧）：团队共享事项按事项范围的数据去向没读到时不能记录（与开始前确认同一判断）
  const [authzState, setAuthzState] = useState<"loading" | "ok" | "failed">("loading");
  const [authzTick, setAuthzTick] = useState(0);
  useEffect(() => {
    setAuthzState("loading");
    api
      .aiAuthorization(matter.matter_id)
      .then((a) => {
        setDefaults(a);
        setAuthzState("ok");
        if (!touched) setRecord(initialRecord(a, matter));
        if (!matter.basis_ref && a.engagement_terms && a.default_ref) setAdjustRef((v) => v || a.default_ref || "");
      })
      .catch(() => {
        setDefaults(null);
        setAuthzState("failed");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authzTick]);
  const scopeReady = authzScopeReady({ team: matter.collab_scope === "team", flows: matter.data_flows ?? defaults?.data_flows ?? null, state: authzState });
  const [detail, setDetail] = useState<MatterBasis | null>(complete ? basis : null);
  const need = confirmNeeds(basis);
  // D-225：逐项记录、调整四项都须写出处
  const ready = complete ? detailReady(adjustRef) : detail ? detailReady(record.ref) : recordReady(record, need.sensitive);
  const scopeVersion = matter.subprocessors?.version ?? defaults?.subprocessors?.version;
  return (
    <Modal title={complete ? "客户授权" : again ? "重新确认客户授权" : "记录客户授权"} onClose={onClose} wide>
      {complete ? (
        <>
          <p className="muted">
            四项分别记录；任一项改为“待确认”后，本事项只能用不需要联网的本机功能。改动都有记录。
            {matter.basis_state === "needs_ref" ? " 这是早期记录，缺少出处，请补记一次。" : ""}
          </p>
          <BasisEditor basis={b} endpoint={endpoint} onChange={setB} />
          <label className="authz-ref">
            <span>出处</span>
            <input value={adjustRef} maxLength={BASIS_REF_MAX} placeholder="委托合同名称或编号、条款号；或客户书面同意的日期与方式" onChange={(e) => setAdjustRef(e.target.value)} aria-label="授权依据的出处" />
          </label>
        </>
      ) : (
        <AuthorizationRecord
          matterTitle={matter.title}
          clientName={matter.client_name}
          value={record}
          onChange={(v) => {
            setTouched(true);
            setRecord(v);
          }}
          sensitive={need.sensitive}
          reconfirm={matter.basis_state === "reconfirm"}
          reconfirmWhy={reconfirmReason(matter, scopeVersion)}
          needsRef={matter.basis_state === "needs_ref"}
          processors={matter.subprocessors ?? defaults?.subprocessors ?? null}
          dataFlows={matter.data_flows ?? defaults?.data_flows ?? null}
          team={matter.collab_scope === "team"}
          shareBasis={matter.share_basis !== undefined ? matter.share_basis : defaults?.share_basis}
          isOwner={matter.my_role ? matter.my_role === "owner" : null}
          detail={detail}
          onDetail={setDetail}
          endpoint={endpoint}
          basis={basis}
        />
      )}
      <div className="modal-actions">
        {/* 13b：读不到数据去向时的原因与“重试”放在按钮旁边 */}
        {!complete && !scopeReady.ready && scopeReady.note && (
          <span className="authz-wait-note" role="status">
            {scopeReady.note}
            {scopeReady.retry && (
              <button type="button" className="btn-link" onClick={() => setAuthzTick((t) => t + 1)}>
                重试
              </button>
            )}
          </span>
        )}
        <button className="btn-ghost" onClick={onClose}>取消</button>
        <button
          className="btn-primary"
          disabled={!ready || (!complete && !scopeReady.ready)}
          onClick={() =>
            complete
              ? onSave(b, { kind: detailSource(record, matter), ref: adjustRef })
              : detail
                ? onSave(detail, { kind: detailSource(record, matter), ref: record.ref })
                : onSave(basisAfterConfirm(basis, { general: true, sensitive: record.sensitive }), { kind: record.kind!, ref: record.ref })
          }
        >
          {complete ? "保存" : again ? "重新确认" : "记录授权"}
        </button>
      </div>
    </Modal>
  );
}
