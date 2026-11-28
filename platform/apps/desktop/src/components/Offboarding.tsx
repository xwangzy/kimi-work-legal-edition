/**
 * 设置 → 团队 → 离所交接（v9.3 第 14 批续 B-10；第 72 批移到“团队”页签、只在团队空间显示）：要离开团队的人，在自己电脑上把负责的事项交接好，再退出团队或请管理员移出。
 * 只在这台电脑上的事项：导出归档交给律所。同事一起办的事项：交给一位同事做负责人（同事之间同步的管理权一并交出）。
 * 每台电脑只知道自己参与的事项，所以这一步只能本人做；平时收起，点开才查。
 */
import { useEffect, useRef, useState } from "react";
import { api, members, type OffboardingItem } from "../api.ts";
import { handedLine, memberLabel, offboardArchiveName, offboardingRow, offboardingSummary } from "../lib/offboarding.ts";
import { transferErrorText } from "../lib/team-matters.ts";
import { fmtTime } from "../lib/labels.ts";
import { Select } from "./Select.tsx";
import { useWorkspace } from "./WorkspaceSwitch.tsx";

export function Offboarding() {
  // 第 74 批（D-317，U-5）：交接完以后怎么离开——还有没有别的工作空间、云端会不会开个人工作室（旧内核 / 取不到时照原来的说法）
  const ws = useWorkspace();
  // 第 74 批 FX2（D-329）：trial = 工作室带不带试用额度（云端 person.exit_studio_trial；不知道为 null）
  const how = { back: ws.list?.supported ? (ws.list.workspaces ?? []).some((w) => !w.current && w.status === "active") : null, studio: ws.list?.supported ? ws.list.exit_studio === true : null, trial: typeof ws.list?.person?.exit_studio_trial === "boolean" ? ws.list.person.exit_studio_trial : null };
  const [data, setData] = useState<{ matters: OffboardingItem[]; pending: number; personal?: { writing_prefs: boolean; qa_conversations: number } } | null>(null);
  const [personalNote, setPersonalNote] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [pick, setPick] = useState<Record<string, string>>({});
  // 第 74 批（D-314）：交接完成后本人不再是负责人、这一行从清单里消失——本次交接过的留在清单下面（✓ 已交给谁）
  const [handed, setHanded] = useState<{ matter_id: string; title: string; note: string }[]>([]);
  const load = () =>
    members
      .offboarding()
      .then((d) => {
        setData(d);
        setErr("");
      })
      .catch((e: Error) => setErr(e.message));
  const act = async (matterId: string, fn: () => Promise<string | null>) => {
    setBusy(matterId);
    try {
      const note = await fn();
      if (note) setNotes((n) => ({ ...n, [matterId]: note }));
      await load();
    } catch (e) {
      // 第 74 批（U-6）：按真实原因说（他已不在团队里、同步异常、连不上），律师层不讲同步机制
      setNotes((n) => ({ ...n, [matterId]: transferErrorText(e) }));
    } finally {
      setBusy(null);
    }
  };
  const archive = (it: OffboardingItem) =>
    act(it.matter_id, async () => {
      const r = await api.archiveMatter(it.matter_id, offboardArchiveName(it.matter_id));
      return r ? `已导出：${r.filename}（里面是明文案卷）。请交给律所或接手的同事保管，不要存到个人网盘。` : null;
    });
  const handoff = (it: OffboardingItem, to: string) =>
    act(it.matter_id, async () => {
      const r = await members.offboardHandoff(it.matter_id, to);
      if (r.state === "done") setHanded((h) => [...h.filter((x) => x.matter_id !== it.matter_id), { matter_id: it.matter_id, title: it.title, note: r.note }]);
      return r.note;
    });
  const clearPersonal = async () => {
    setBusy("personal");
    try {
      setPersonalNote((await members.offboardClearPersonal()).note);
      await load();
    } catch (e) {
      setPersonalNote((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  // 第 72 批：“退出团队”的确认框里点“去离所交接”——展开这里并滚到眼前（事件名与 TeamSpace.tsx 的 OPEN_OFFBOARDING 相同；用字面量免得循环引用）
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const on = () => {
      if (ref.current) ref.current.open = true;
      void load();
      setTimeout(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    };
    window.addEventListener("kwl:open-offboarding", on);
    return () => window.removeEventListener("kwl:open-offboarding", on);
  }, []);
  return (
    <div className="device-row" id="offboarding">
      <div className="device-k">离所交接</div>
      <div>
        <details ref={ref} onToggle={(e) => (e.target as HTMLDetailsElement).open && !data && void load()}>
          <summary className="muted">要离开团队？离开前在这里把你负责的事项交接好（点开查看）</summary>
          {err && <p className="activate-error">{err}</p>}
          {data && <p>{offboardingSummary(data, how)}</p>}
          {data && data.matters.length > 0 && (
            <table className="members-table">
              <thead>
                <tr>
                  <th>事项</th>
                  <th>现在</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.matters.map((it) => {
                  const row = offboardingRow(it);
                  const to = pick[it.matter_id] ?? row.candidates[0]?.user_id ?? "";
                  return (
                    <tr key={it.matter_id}>
                      <td>{it.title}</td>
                      <td>
                        {row.action === "none" ? "✓ " : ""}
                        {row.state}
                        {it.archived_at && row.action === "none" && <span className="muted">（{fmtTime(it.archived_at)}）</span>}
                        {notes[it.matter_id] && <div className="muted" role="status">{notes[it.matter_id]}</div>}
                      </td>
                      <td>
                        {row.action === "archive" && (
                          <button className="btn-ghost btn-sm" disabled={busy !== null} onClick={() => void archive(it)}>
                            {busy === it.matter_id ? "正在导出…" : "导出归档"}
                          </button>
                        )}
                        {row.action === "handoff" &&
                          (row.candidates.length === 0 ? (
                            <span className="muted">没有可以接手的负责人：请先在事项里把一位同事设为负责人</span>
                          ) : (
                            <span className="settings-choice">
                              <Select
                                aria-label="交给谁"
                                value={to}
                                onChange={(v) => setPick((p) => ({ ...p, [it.matter_id]: v }))}
                                options={row.candidates.map((c) => ({ value: c.user_id, label: memberLabel({ name: c.name, member_id: c.user_id, is_me: false }) }))}
                              />
                              <button className="btn-ghost btn-sm" disabled={busy !== null || !to} onClick={() => void handoff(it, to)}>
                                {busy === it.matter_id ? "正在交接…" : "交给他"}
                              </button>
                            </span>
                          ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {handed.length > 0 && (
            <ul className="team-lines" aria-label="本次已交接的事项">
              {handed.map((h) => (
                <li key={h.matter_id}>{handedLine(h.title, h.note)}</li>
              ))}
            </ul>
          )}
          {/* 最后一步：按人存在这台电脑上的写作偏好与问答记录（复核 Q4 建议 3）。事项的材料与成果按律所留存规则处理，这里不删 */}
          {data && (() => {
            const p = data.personal;
            const what = [p?.writing_prefs ? "写作偏好（落款、法条引用写法等）" : "", p && p.qa_conversations > 0 ? `${p.qa_conversations} 个问答记录` : ""].filter(Boolean);
            return (
              <p>
                {what.length > 0 ? (
                  <>
                    你的{what.join("和")}还在这台电脑上。交还电脑前请清除：{" "}
                    <button className="btn-ghost btn-sm" disabled={busy !== null} onClick={() => void clearPersonal()}>
                      {busy === "personal" ? "正在清除…" : "清除"}
                    </button>
                    {personalNote && <span className="muted" role="status"> {personalNote}</span>}
                  </>
                ) : (
                  <span className="muted">{personalNote || "这台电脑上没有你的写作偏好和问答记录。"}</span>
                )}
              </p>
            );
          })()}
        </details>
      </div>
    </div>
  );
}
