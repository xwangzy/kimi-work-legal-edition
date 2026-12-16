/**
 * 事项数据生命周期（结案 → 保留期 → 删除；法律保全）。事项页“结案与删除”标签与已删除事项页共用。
 * 动作均由事项负责人执行，内核再核对一次；删除不可恢复，出具本机签名的删除回执。
 */
import { LearnedFromMatter } from "./LearnedFromMatter.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { useEffect, useRef, useState } from "react";
import { api, type DeletionReceiptView, type Matter, type MatterLifecycle } from "../api.ts";
import { fmtTime } from "../lib/labels.ts";
import { notifyDataChanged } from "../lib/events.ts";
import { Select } from "./Select.tsx";
import type { SecondPerson } from "../api-trust.ts";
import { daysText, gateView, retentionOptions } from "../lib/trust.ts";
import { SecondPersonGate } from "./SecondPerson.tsx";
import { receiptOwnerDeleted, receiptPlain, receiptRelayNote, receiptRestoreText, receiptRows, receiptTitle, shortReceiptId } from "../lib/deletion-receipt.ts";

const YEAR_CHOICES = [1, 3, 5, 10, 15, 20, 30];
const COPY_STATUS: Record<string, string> = { deleted: "已删除", pending: "待处理", irrevocable: "不可撤回", kept: "保留（未删除）", none: "不涉及" };
const INVENTORY_LABELS: Record<string, string> = {
  document_versions_imported: "导入的材料副本",
  document_versions_mounted: "挂载的原件（未删除）",
  parse_texts: "解析文本",
  artifacts: "成果",
  tokens: "代号对照",
  risk_cards: "风险卡",
  facts: "事实行",
  // v9.4：此前这几项在删除清单里直接露出英文键名（第 20 批补齐）
  outlines: "论点提纲",
  review_tables: "审阅表",
  review_cells: "审阅表格子",
  todos: "待办",
  reminders: "期限提醒",
  reminders_cloud: "提醒服务上可能有副本的提醒",
  reminders_elsewhere: "可能已送到其他设备的提醒",
  relay: "团队共享里的事项",
  exports: "已导出或下载过的文件（在你保存的位置，需自行删除）",
  key_wrappings: "加密钥匙（已销毁）",
  egress_records: "数据去向记录（只留时间、去向和字数，不含内容）",
  egress_sent: "已发出的请求",
  // 复核 Q8-05：清除的是带防篡改链的任务过程事件与数据去向记录里的内容，不是成果的签发记录
  redacted_signed_rows: "任务过程与数据去向记录里已清除内容的条目（防篡改链保留）",
};

const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : "—");

export function MatterLifecyclePanel({ matter, onChanged, deletedTitle = null }: { matter: Matter; onChanged: () => void; /** 删除当时还知道的事项名称（内核删除后名称换成占位）：回执标题用它。 */ deletedTitle?: string | null }) {
  const [lc, setLc] = useState<MatterLifecycle | null>(null);
  const [receipt, setReceipt] = useState<DeletionReceiptView | null>(null);
  // 保留期：空 = 按本所规定（V55 G1a）
  const [years, setYears] = useState("10");
  const [firmDays, setFirmDays] = useState<number | null>(null);
  const [sp, setSp] = useState<SecondPerson | undefined>(undefined);
  const [holdReason, setHoldReason] = useState("");
  const [confirmTitle, setConfirmTitle] = useState("");
  const [early, setEarly] = useState(false);
  const [reason, setReason] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const owner = matter.my_role === "owner";
  const [archived, setArchived] = useState<string | null>(null);

  /** 结案归档（开放格式 ZIP：清单签名、原件、成果、风险卡与事实、签名事件链）；保存位置由律师决定。 */
  const exportArchive = async () => {
    setBusy(true);
    setMsg("");
    try {
      // 桌面客户端由内核直接写到律师在系统对话框里选定的位置（不经浏览器下载、不进“最近使用”）；取消即不导出
      const r = await api.archiveMatter(matter.matter_id, `结案归档-${matter.title.slice(0, 40)}.zip`);
      if (!r) return;
      const miss = r.missing.length ? `；${r.missing.length} 份未收入（${r.missing.map((m) => `${m.filename}：${m.reason}`).join("；")}）` : "";
      setArchived(`已导出《${r.filename}》：${r.counts.materials ?? 0} 份原件、${r.counts.artifacts ?? 0} 份成果${miss}。可交给第三方核对是否被改动（导出已留痕）。`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const loaded = useRef("");
  const load = () =>
    api
      .matterLifecycle(matter.matter_id)
      .then((r) => {
        setLc(r.lifecycle);
        setReceipt(r.receipt);
        const firm = r.retention_default_days ?? null;
        setFirmDays(firm);
        setSp(r.second_person);
        setYears((v) => (loaded.current === matter.matter_id ? v : firm ? "" : String(r.retention_years.default)));
        loaded.current = matter.matter_id;
      })
      .catch((e) => setMsg((e as Error).message));
  useEffect(() => {
    void load();
  }, [matter.matter_id]);

  const act = async (fn: () => Promise<unknown>, note: string) => {
    setBusy(true);
    setMsg("");
    try {
      await fn();
      setMsg(note);
      await load();
      onChanged();
      notifyDataChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!lc) return <p className="muted">{msg || "载入中…"}</p>;
  if (lc.lifecycle === "purged") return receipt ? <DeletionReceipt view={receipt} title={deletedTitle} /> : <p className="muted">事项数据已删除。</p>;

  const beforeRetention = !!lc.retention_until && lc.retention_until > new Date().toISOString();
  return (
    <section className="lifecycle">
      {!owner && <div className="banner banner-orange">结案、法律保全与删除只能由事项负责人操作。</div>}
      <div className="lifecycle-status">
        <b>{lc.lifecycle === "active" ? "进行中" : "已结案（只读）"}</b>
        {lc.lifecycle === "closed" && <span className="muted">结案于 {day(lc.closed_at)}，保留至 {day(lc.retention_until)}</span>}
        {lc.legal_hold && <span className="tag tag-warn">法律保全：{lc.legal_hold_reason}</span>}
      </div>

      {lc.lifecycle === "active" && (
        <div className="card lifecycle-card">
          <h3>结案</h3>
          <p className="muted">
            结案后本事项只读：不能再发起任务或添加材料；AI 处理时留下的临时文件会清理，材料、成果与记录保留。
            保留期满后可以删除本事项数据；需要继续工作时可以重新打开。
          </p>
          <label className="field">
            <span>保留期</span>
            <Select aria-label="保留期" value={years} onChange={setYears} disabled={!owner || busy} options={retentionOptions(firmDays, YEAR_CHOICES)} />
          </label>
          <div className="modal-actions">
            <button className="btn-primary" disabled={!owner || busy} onClick={() => void act(() => api.closeMatter(matter.matter_id, years ? Number(years) : undefined), `已结案，保留 ${years ? `${years} 年` : daysText(firmDays ?? 3650)}（留痕）`)}>结案</button>
          </div>
        </div>
      )}

      <div className="card lifecycle-card">
        <h3>导出结案归档</h3>
        <p className="muted">
          一个 ZIP：导入的原件、成果（代号已还原）、审查意见与事实、操作记录（第三方不依赖本产品就能核对是否被改过）。归档含案卷原文与当事人信息，请保存到律所档案位置；导出会留痕，并写进日后的删除证明。
        </p>
        <div className="modal-actions">
          <button className="btn-ghost" disabled={!owner || busy} onClick={() => void exportArchive()}>导出归档（ZIP）</button>
        </div>
        {archived && <p className="muted">{archived}</p>}
      </div>

      {lc.lifecycle === "closed" && (
        <div className="card lifecycle-card">
          <h3>重新打开</h3>
          <p className="muted">重新打开后可以继续发起任务和添加材料，保留期作废，下次结案时重新设定。</p>
          <div className="modal-actions">
            <button className="btn-ghost" disabled={!owner || busy} onClick={() => void act(() => api.reopenMatter(matter.matter_id), "已重新打开（留痕）")}>重新打开</button>
          </div>
        </div>
      )}

      <div className="card lifecycle-card">
        <h3>法律保全</h3>
        <p className="muted">诉讼保全、监管调查或客户要求保存期间，设置法律保全：保全解除前本事项数据不能删除。</p>
        {lc.legal_hold ? (
          <>
          <SecondPersonGate matterId={matter.matter_id} action="release_hold" sp={sp} owner={owner} reason="other" onChanged={load} />
          <div className="modal-actions">
            <ConfirmButton label="解除保全" disabled={!owner || busy || !gateView(sp, "release_hold", null).go} question="解除后本事项数据可以被删除。确定解除？" confirmLabel="确定解除" onConfirm={() => act(() => api.setLegalHold(matter.matter_id, false), "已解除法律保全（留痕）")} />
          </div>
          </>
        ) : (
          <>
            <label className="field">
              <span>保全原因</span>
              <input aria-label="保全原因" value={holdReason} maxLength={300} placeholder="例如：（2026）京 01 民初 123 号诉讼保全" onChange={(e) => setHoldReason(e.target.value)} disabled={!owner || busy} />
            </label>
            <div className="modal-actions">
              <button className="btn-ghost" disabled={!owner || busy || !holdReason.trim()} onClick={() => void act(() => api.setLegalHold(matter.matter_id, true, holdReason.trim()), "已设置法律保全（留痕）")}>设置保全</button>
            </div>
          </>
        )}
      </div>

      {lc.lifecycle === "closed" && !lc.legal_hold && (
        <div className="card lifecycle-card lifecycle-danger">
          <h3>删除本事项数据</h3>
          {!archived && <div className="banner banner-orange">删除前建议先“导出结案归档”，按律所档案制度保存。</div>}
          <p>会删除这个事项在本机的全部内容（材料副本、代号对照、审查意见、事实、成果正文，以及记录里的文件名、任务目标与检索原文），删除后在这台电脑上无法恢复{matter.collab_scope === "team" ? "；中软上的加密副本 7 天内清除，备份里的旧副本再过 14 天内清除" : ""}。</p>
          <p className="muted">
            不会删除：挂载的原件（在你自己的文件夹里）。操作记录只保留“何时做过什么”（时间、去向、字数），不再含内容。
            已发给模型或检索服务的内容（均为代号化后的文字）无法撤回；团队事项在其他成员电脑上的副本须等对方上线后处理，删除证明会如实写明。
          </p>
          <LearnedFromMatter matterId={matter.matter_id} />
          {beforeRetention && (
            <>
              <label className="lifecycle-check">
                <input type="checkbox" aria-label="保留期未届满，仍要提前删除" checked={early} onChange={(e) => setEarly(e.target.checked)} disabled={!owner || busy} />
                保留期至 {day(lc.retention_until)} 尚未届满，仍要提前删除
              </label>
              {early && (
                <label className="field">
                  <span>提前删除原因（写进删除回执）</span>
                  <input aria-label="提前删除原因" value={reason} maxLength={300} placeholder="例如：客户书面要求删除（2026-10-12 函）" onChange={(e) => setReason(e.target.value)} disabled={!owner || busy} />
                </label>
              )}
            </>
          )}
          <SecondPersonGate matterId={matter.matter_id} action="delete" sp={sp} owner={owner} reason={beforeRetention ? "early" : "due"} ready={!beforeRetention || (early && !!reason.trim())} onChanged={load} />
          <label className="field">
            <span>输入事项名称“{matter.title}”以确认</span>
            <input aria-label="输入事项名称以确认删除" value={confirmTitle} onChange={(e) => setConfirmTitle(e.target.value)} disabled={!owner || busy} />
          </label>
          <div className="modal-actions">
            <button
              className="btn-ghost btn-danger"
              disabled={!owner || busy || !gateView(sp, "delete", null).go || confirmTitle !== matter.title || (beforeRetention && (!early || !reason.trim()))}
              onClick={() => void act(() => api.purgeMatter(matter.matter_id, { confirm_title: confirmTitle, early: beforeRetention && early, reason: reason.trim() }), "已删除本事项数据，删除回执已生成")}
            >
              删除本事项数据
            </button>
          </div>
        </div>
      )}
      {msg && <p className="muted" style={{ whiteSpace: "pre-line" }}>{msg}</p>}
    </section>
  );
}

export function DeletionReceipt({ view, title = null }: { view: DeletionReceiptView; title?: string | null }) {
  const r = view.receipt;
  const localCopy = r.mode === "local_copy";
  const rows = receiptRows(r.copies);
  const [saved, setSaved] = useState("");
  const download = () => {
    // 回执不含案件内容：桌面客户端经主进程写到选定位置（系统对话框，不进“最近使用”）；成功与失败都告诉律师（复核 S5B-10）
    void api
      .saveSmallText(`删除回执-${r.receipt_id}.json`, JSON.stringify({ receipt: r, signature: view.signature, signer_cert: view.signer_cert }, null, 2))
      .then((ok) => setSaved(ok ? "删除回执已保存。" : "没有保存（已取消或保存失败）。"))
      .catch((e) => setSaved(`没能保存：${(e as Error).message}`));
  };
  return (
    <section className="lifecycle receipt">
      {/* 第 73 批（11c T13）：律师语言——标题用事项名称；正文只写删了什么、副本还在谁那里、能不能恢复；实现细节收进“删除清单” */}
      <div className="lifecycle-status">
        <b>{receiptTitle(localCopy, title)}</b>
        <span className={`tag ${view.signature_valid ? "tag-ok" : "tag-warn"}`}>{view.signature_valid ? "删除证明有效" : "删除证明无法核对"}</span>
      </div>
      <p className="muted receipt-sub">
        删除于 {fmtTime(r.purged_at)}
        {r.early ? `（提前删除：${r.reason ?? ""}）` : ""} · 回执编号 {shortReceiptId(r.receipt_id)}
      </p>
      <table className="data receipt-copies">
        <thead><tr><th>副本在哪里</th><th className="receipt-st">现在</th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={c.where}>
              <td>{c.where}</td>
              <td className={`receipt-st is-${c.tone}`}>{c.status}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="receipt-restore">
        {receiptRestoreText(localCopy, receiptOwnerDeleted(r.copies))}
        {/* 第 74 批修复 FX5（A·P3-6）：中软副本 7 天软删除写在正文里（负责人已删除的同事回执已在上一句写了） */}
        {!receiptOwnerDeleted(r.copies) && receiptRelayNote(r.copies) ? ` ${receiptRelayNote(r.copies)}` : ""}
      </p>
      <details>
        <summary>删除清单</summary>
        {/* 内核签名回执的原话换成白话显示（FX9，P14-3），原话在“保存删除证明”的文件里；完整回执编号在这里（正文只写前 8 位，11d） */}
        <p className="muted receipt-full-id">回执编号：<span className="mono">{r.receipt_id}</span></p>
        <table className="data receipt-detail">
          <thead><tr><th>副本所在</th><th className="receipt-st">状态</th><th>说明</th></tr></thead>
          <tbody>
            {r.copies.map((c) => (
              <tr key={c.where}>
                {/* 第 74 批 FX9（设计评分 P14-3）：显示白话；保存的删除证明里仍是签名回执原话 */}
                <td>{receiptPlain(c.where)}</td>
                <td className="receipt-st">{COPY_STATUS[c.status] ?? c.status}</td>
                <td className="muted">{receiptPlain(c.note)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="plain-list">
          {Object.entries(r.inventory).map(([k, n]) => (
            <li key={k}>{INVENTORY_LABELS[k] ?? "其他记录"}：{n}</li>
          ))}
        </ul>
      </details>
      <div className="modal-actions">
        <button className="btn-ghost" onClick={download}>保存删除证明</button>
        {saved && <span className="muted"> {saved}</span>}
      </div>
    </section>
  );
}
