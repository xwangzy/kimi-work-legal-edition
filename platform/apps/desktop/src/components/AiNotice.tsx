/**
 * 首次使用 AI 的数据去向告知（第 51 批，D-216；逻辑见 lib/ai-notice.ts）。挂在 AskHost 里（App 根上），任何地方 await ensureAiNotice() 即可。
 * 内容只有三件事：数据去哪（三句要点，与“设置 · 数据去向”同一口径；第 74 批起按个人 / 团队空间如实写，lib/ai-notice.ts residencyPoint）、
 * AI 结果都是草稿须你核对、客户授权按事项另记（这不是客户授权）。
 */
import { useEffect, useState } from "react";
import { residencyPoint, residencySpaceOf, setAiNoticeHost, type AiNoticeContext } from "../lib/ai-notice.ts";
import { nav } from "../App.tsx";
import { Icon } from "./Icons.tsx";
import { Modal } from "./Modal.tsx";
import { useWorkspace } from "./WorkspaceSwitch.tsx";
import "../styles-authz.css";
import "../styles-motion.css";

export function AiNoticeHost() {
  const [cur, setCur] = useState<{ done: (v: boolean) => void; ctx: AiNoticeContext } | null>(null);
  // 第 74 批（FX5，A·P1-2）：团队空间里团队共享事项会到同事电脑、中软保存加密副本——第一条按空间如实写
  const ws = useWorkspace();
  const keep = residencyPoint(residencySpaceOf(ws.kind, ws.issuer), "notice");
  useEffect(() => {
    setAiNoticeHost((_v, ctx) => new Promise<boolean>((resolve) => setCur({ done: resolve, ctx })));
    return () => setAiNoticeHost(null);
  }, []);
  if (!cur) return null;
  const answer = (v: boolean) => {
    setCur(null);
    cur.done(v);
  };
  return (
    <Modal title="开始用 AI 之前" onClose={() => answer(false)}>
      <div className="ai-notice">
        <p className="ai-notice-lead">第一次用 AI，先说清楚数据去哪、谁来处理。之后不再提示。</p>
        <ul className="ai-notice-points">
          <li>
            <span className="ai-notice-ico keep" aria-hidden="true">{Icon.lock()}</span>
            <span>
              <b>{keep.title}</b>
              {keep.body}
            </span>
          </li>
          <li>
            <span className="ai-notice-ico" aria-hidden="true">{Icon.eye()}</span>
            <span>
              {cur.ctx === "office" ? (
                <>
                  {/* 第 79 批：通用办公不挂事项、不换代号——不能写“发出前换成代号” */}
                  <b>通用办公不换代号</b>
                  要求和附件原样经 Kimi Work 安全通道发给 Kimi 办公智能体（月之暗面托管），发出前在本机核对：写到你事项的当事人或证件号、电话等会被拦下。在事项里做的工作，发出前才换成代号。
                </>
              ) : (
                <>
                  <b>发出前换成代号</b>
                  姓名、证件号、电话等先换成代号，再经中软国际转发给月之暗面的 Kimi 模型处理；识别可能遗漏，每次发出的内容都可以在任务的“数据去向”里查看。中软的模型平台和月之暗面是否留存内容，还在取得书面确认。
                </>
              )}
            </span>
          </li>
          <li>
            <span className="ai-notice-ico" aria-hidden="true">{Icon.fileCheck()}</span>
            <span>
              <b>结果都是草稿</b>
              引用、事实与结论要由你核对，签发后才能对外。
            </span>
          </li>
        </ul>
        <p className="ai-notice-note">
          这是给你本人的说明，不代表客户已经授权。每个事项第一次用 AI 时，会请你记录这个案子的客户授权依据。
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              answer(false);
              nav("/connections/visibility");
            }}
          >
            看完整的数据去向说明
          </button>
        </p>
      </div>
      <div className="modal-actions">
        <button className="btn-ghost" onClick={() => answer(false)}>
          先不用
        </button>
        <button className="btn-primary" autoFocus onClick={() => answer(true)}>
          我知道了，继续
        </button>
      </div>
    </Modal>
  );
}
