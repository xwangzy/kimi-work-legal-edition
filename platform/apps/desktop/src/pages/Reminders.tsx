/**
 * 期限（V55 06 §2：原“期限提醒”，并入各事项登记的期限与待办）：登记的期限、收到的提醒、我设的提醒合成一张日程；页首先列要你处理的。
 * 登记的期限为主：同一项期限只列一行，它带出来的提醒并到这一行里；日期只在事项的“期限与分工”里改。
 * 到时由本机提醒；配置了中软通知服务时，电脑关机也会送到本人的其他设备与事项成员——中软只知道提醒时间与接收设备，内容在本机加密。
 *
 * 第 49 批信息架构精修（在第 48 批“日程”基础上）：
 * - 一份日程：我设的提醒与收到的提醒合成一张日程（lib/reminders.ts agendaEntries），不再另起“新到的提醒”块重复列同一条；
 *   新到的就地标“新”（圆点 + 读屏文字），页首摘要旁一个“全部标为已读”，逐条“知道了”悬停出现；
 * - 远近只用一种强信号：今天 / 7 天内 / 以后分组 + 倒计时文字颜色；去掉左侧色条与倒计时胶囊底色；
 * - 行更紧凑：左列“月日 / 周几”两行小字；主行“类型 · 事由”，次行“事项 · 提醒规则”；右侧倒计时，悬停时换成操作（键盘聚焦同样出现）；
 * - 已过期与看过的提醒仍收在页底。
 */
import { useEffect, useState } from "react";
import { dismissed } from "../lib/hint-dismiss.ts";
import { casework, type InboxItem } from "../api-casework.ts";
import { attention, attentionText, mergeAgenda, type AgendaDeadline } from "../lib/deadline-page.ts";
import { onDataChanged } from "../lib/events.ts";
import { api, onKernelEvent, type Matter, type ReminderInboxItem, type ReminderInput, type ReminderItem } from "../api.ts";
import { nav } from "../App.tsx";
import { Modal } from "../components/Modal.tsx";
import { ConfirmButton } from "../components/ConfirmButton.tsx";
import { notifyDataChanged } from "../lib/events.ts";
import { agendaEntries, agendaGroups, audienceText, bjToday, cloudStateText, countPill, dayMarks, daysUntil, defaultForm, dueText, entryTitle, importCandidates, leafParts, monthGrid, monthsFrom, PERIOD_PRESETS, REMINDER_KINDS, reminderKindLabel, rejectReasonText, reminderLine, scheduleHuman, scheduleLine, dueDateText, type AgendaEntry, type ImportCandidate } from "../lib/reminders.ts";
import { Select } from "../components/Select.tsx";
import { Icon } from "../components/Icons.tsx";
import { BusyLabel, ListSkeleton, LoadError } from "../components/Loading.tsx";
import { countProgress } from "../lib/waiting.ts";
import "../styles-reminders.css";

const DAYS_CHOICES = [0, 1, 2, 3, 5, 7, 10, 14, 30];

type ListData = Awaited<ReturnType<typeof api.reminders>>;
type Entry = AgendaEntry<ReminderItem, ReminderInboxItem> & { deadline?: AgendaDeadline };

export function RemindersPage({ newForMatter }: { newForMatter?: string }) {
  const [data, setData] = useState<ListData | null>(null);
  const [err, setErr] = useState("");
  const [work, setWork] = useState<InboxItem[] | null>(null);
  const [workErr, setWorkErr] = useState("");
  const [exporting, setExporting] = useState<"xlsx" | "ics" | null>(null);
  const [saved, setSaved] = useState("");
  const [editing, setEditing] = useState<{ reminder?: ReminderItem; matterId?: string } | null>(newForMatter ? { matterId: newForMatter } : null);
  const loadWork = () =>
    void casework
      .inbox(366)
      // 点过“不用”的不再列（与首页同一口径）
      .then((r) => (setWork(r.items.filter((x) => x.kind !== "date" || !x.key || !dismissed(x.key))), setWorkErr("")))
      .catch((e) => setWorkErr((e as Error).message));
  useEffect(() => {
    loadWork();
    return onDataChanged(loadWork);
  }, []);
  const exportAll = async (format: "xlsx" | "ics") => {
    setExporting(format);
    setErr("");
    setSaved("");
    try {
      const r = await casework.exportDeadlines(format);
      if (r) setSaved(`已导出 ${r.rows} 项期限：《${r.filename}》。`);
    } catch (e) {
      setErr(`没有导出成功：${(e as Error).message}`);
    } finally {
      setExporting(null);
    }
  };
  const load = () =>
    api
      .reminders()
      .then((r) => {
        setData(r);
        setErr("");
      })
      .catch((e) => setErr((e as Error).message));
  useEffect(() => {
    void load();
    return onKernelEvent((m) => (m?.type === "reminder.due" ? void load() : undefined));
  }, []);
  useEffect(() => {
    if (newForMatter) setEditing({ matterId: newForMatter });
  }, [newForMatter]);
  // 操作失败要让律师看见（复核 S10B-13：原先撤销与标为已读失败时界面毫无反应）
  const markRead = async (items: ReminderInboxItem[] | "all") => {
    try {
      await api.remindersMarkRead(items === "all" ? "all" : items.map((i) => ({ reminder_id: i.reminder_id, version: i.version })));
    } catch (e) {
      setErr(`没能标为已读：${(e as Error).message}`);
    }
    notifyDataChanged();
    void load();
  };
  /** 先刷新列表，再在后台巡检一次、完成后再刷新（复核 S10B-09：网络不通时界面不停住）。 */
  const refreshThenSync = () => {
    void load();
    void api
      .remindersSync()
      .catch(() => {})
      .finally(() => void load());
  };
  // 从事项导入（v9.4 第 20 批，V9.4 主文 §3.1“期限提醒：从事项关键日期一键导入”）：关键日期与待办期限，逐条勾选后创建
  const [importing, setImporting] = useState<(ImportCandidate & { pick: boolean })[] | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  // 汇总各事项日期要逐个读事项待办（最多 100 个），期间按钮显示“正在汇总…”、防连点（第 51 批）
  const [gathering, setGathering] = useState(false);
  // 逐条创建时的真实计数（第 51 批：有总量才给 n/m）
  const [importDone, setImportDone] = useState(0);
  const openImport = async () => {
    if (gathering) return;
    setGathering(true);
    try {
      const ms = (await api.listMatters()).matters.filter((m) => (m.lifecycle ?? "active") === "active");
      const todos = new Map<string, { title: string; due_date?: string | null; status: string }[]>();
      for (const m of ms.slice(0, 100)) {
        try {
          todos.set(m.matter_id, (await api.todos(m.matter_id)).open);
        } catch {
          // 读不到某个事项的待办：只导入它的关键日期
        }
      }
      const existing = new Set((data?.reminders ?? []).map((r) => `${r.matter_id}|${r.due_date}|${r.note}`));
      setImporting(importCandidates(ms, todos, existing, bjToday()).map((c) => ({ ...c, pick: true })));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setGathering(false);
    }
  };
  const doImport = async () => {
    if (!importing) return;
    setImportBusy(true);
    setImportDone(0);
    let n = 0;
    try {
      for (const c of importing.filter((x) => x.pick)) {
        await api.reminderCreate({ matter_id: c.matter_id, ...defaultForm(), kind: c.kind, due_date: c.due_date, note: c.label });
        n += 1;
        setImportDone(n);
      }
      setImporting(null);
      refreshThenSync();
    } catch (e) {
      setErr(`导入了 ${n} 条后出错：${(e as Error).message}`);
    } finally {
      setImportBusy(false);
    }
  };
  // 一份日程（第 49 批）：我设的 + 收到的合成；新到的就地标“新”；已读且没有对应行的进页底“看过的提醒”
  const own = agendaEntries(data?.reminders ?? [], data?.inbox ?? []);
  const { history, unread } = own;
  const merged = mergeAgenda(own.entries, work ?? []);
  const entries = merged.rows as Entry[];
  const todo = attention(work ?? []);
  const todos = (work ?? []).filter((i) => i.kind === "todo");
  const loose = todo.filter((i) => i.kind === "date").length;
  // 第 56 批：日程分组（已过期 / 本周 / 本月 / 以后），右栏两个小月历；点月历上的某天滚到那天并高亮
  const groups = agendaGroups(entries);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const jumpTo = (date: string) => {
    setFocusDate(date);
    document.getElementById(`rm-day-${date}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => setFocusDate((d) => (d === date ? null : d)), 2400);
  };
  const read = history.slice(0, 20);
  const retry = (id: string) => void api.reminderRetry(id).then(refreshThenSync, (e) => setErr((e as Error).message));
  const cancel = async (id: string) => {
    try {
      await api.reminderCancel(id);
    } catch (e) {
      setErr(`没能撤销：${(e as Error).message}`);
      return;
    }
    refreshThenSync();
  };
  const upcoming = groups.filter((b) => b.key !== "past");
  const next = upcoming[0]?.items[0] ?? null;
  const within7 = upcoming.filter((b) => b.key === "week").reduce((n, b) => n + b.items.length, 0);
  const rowProps = { cloudConfigured: data?.cloud.configured ?? false, focusDate, onEdit: (r: ReminderItem) => setEditing({ reminder: r }), onRetry: retry, onCancel: cancel, onRead: (items: ReminderInboxItem[]) => void markRead(items) };
  const marks = dayMarks(entries);
  return (
    <main className="main">
      <div className="main-wide rm-page">
        <div className="rm-head">
          <div className="rm-head-text">
            <h1 className="page-title">期限</h1>
            {data && (
              <p className="rm-sub">
                <span>{agendaSummary(within7, next)}</span>
                {loose > 0 && <span>另有 {loose} 个日期在任务里填过、还没登记，见下面“要你处理的”。</span>}
                {unread.length > 0 && (
                  <span className="rm-sub-new">
                    <span className="rm-new-dot" aria-hidden="true" />
                    {unread.length} 条新提醒
                    <button className="btn-link" onClick={() => void markRead("all")}>
                      全部标为已读
                    </button>
                  </span>
                )}
              </p>
            )}
            {data && (
              <div className="rm-delivery">
                {/* Z3 #18 / 3.6：按是否连接各写一句，机制说明收进折叠；第 48 批收成页首下的一行 */}
                <span className={`rm-delivery-dot${data.cloud.configured ? " on" : ""}`} aria-hidden="true" />
                <span>{reminderLine(data.cloud.configured)}</span>
                <details className="rm-how">
                  <summary>提醒是怎么送到的</summary>
                  <div className="rm-how-pop">
                    {data.cloud.configured
                      ? "电脑关机时，由提醒服务送到你的其他设备（选了“事项成员”的也送到他们的设备）。服务方只知道提醒时间和接收设备，期限类型、事项和备注在这台电脑上加密，服务方看不到。"
                      : "只在这台电脑上提醒：关机或没打开 Kimi Work 时不会提醒。"}
                    {/* 复核 S10B-06：提醒只保存在建立它的电脑上 */}
                    {" 提醒保存在这台电脑上：换电脑要重新设置；这台电脑停用后，它设的提醒在其他设备上也不再响。"}
                  </div>
                </details>
              </div>
            )}
          </div>
          <div className="page-head-actions">
            {(work ?? []).some((i) => i.kind === "deadline") && (
              <>
                <button className="btn-ghost" disabled={!!exporting} onClick={() => void exportAll("ics")}>
                  <BusyLabel busy={exporting === "ics"} busyText="正在导出…">导出日历</BusyLabel>
                </button>
                <button className="btn-ghost" disabled={!!exporting} onClick={() => void exportAll("xlsx")}>
                  <BusyLabel busy={exporting === "xlsx"} busyText="正在导出…">导出表格</BusyLabel>
                </button>
              </>
            )}
            <button className="btn-ghost" disabled={gathering} aria-busy={gathering} onClick={() => void openImport()}>
              <BusyLabel busy={gathering} busyText="正在汇总各事项日期…">从事项导入</BusyLabel>
            </button>
            <button className="btn-primary" onClick={() => setEditing({})}>
              设提醒
            </button>
          </div>
        </div>
        {/* 取数三态（第 51 批）：首次没读到时说清楚“没读到”并给重试，不显示成“还没有设提醒”；载入中给形状接近日程的骨架 */}
        {err && !data && <LoadError what="期限" message={err} onRetry={() => void load()} />}
        {err && data && <div className="banner banner-red">{err}</div>}
        {!data && !err && <ListSkeleton rows={5} cards={2} label="正在载入期限" />}
        {data?.cloud.configured && data.cloud.last && !data.cloud.last.ok && <p className="rm-notice">发到其他设备的提醒暂时没送出，稍后自动再试；这台电脑照常提醒。</p>}
        {data && data.rejected.length > 0 && (
          <p className="rm-notice">
            另有 {data.rejected.reduce((n, r) => n + r.count, 0)} 条别的设备送来的提醒因核对不通过没有显示（{[...new Set(data.rejected.map((r) => rejectReasonText(r.reason)))].join("；")}）。
          </p>
        )}

        {saved && <div className="banner banner-green" role="status">{saved}</div>}
        {workErr && (
          <div className="banner banner-orange banner-inline" role="alert">
            <span>各事项登记的期限没有读出来：{workErr}。下面只有提醒。</span>
            <button className="btn-link" onClick={loadWork}>重试</button>
          </div>
        )}
        {todo.length > 0 && (
          <section className="cw rm-attention" aria-label="要你处理的">
            <h2 className="rm-bucket-h">
              要你处理的<span className="rm-bucket-n">{todo.length}</span>
            </h2>
            <ul className="cw-list">
              {todo.map((i, n) => {
                const t = attentionText(i);
                return (
                  <li key={n} className="cw-item">
                    <div className="cw-line">
                      <div className="cw-body">
                        <p className="cw-text">{t.text}</p>
                        <p className="cw-sub">{i.matter_title}</p>
                      </div>
                      <div className="cw-act">
                        <button className="btn-ghost btn-sm" onClick={() => nav(t.path)}>{t.go}</button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {(merged.undated.length > 0 || todos.length > 0) && (
          <section className="cw rm-attention" aria-label="待办与还没有日期的期限">
            <h2 className="rm-bucket-h">
              待办<span className="rm-bucket-n">{merged.undated.length + todos.length}</span>
            </h2>
            <ul className="cw-list">
              {[...merged.undated, ...todos].map((i) => (
                <li key={i.todo_id ?? i.deadline_id} className="cw-item">
                  <div className="cw-line">
                    <div className="cw-body">
                      <p className="cw-text">{i.kind === "todo" ? i.text : `${i.text ?? "期限"}：要人工确定日期`}</p>
                      <p className="cw-sub">
                        {i.matter_title}
                        {i.due && <span className={`dl-${countPill(i.due).tone}`}>{dueDateText(i.due)} · {dueText(i.due)}</span>}
                      </p>
                    </div>
                    <div className="cw-act">
                      <button className="btn-link" onClick={() => nav(`/matter/${encodeURIComponent(i.matter_id)}/deadlines`)}>去看</button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}
        {/* 按到期日看期限（第 27 批，评审 U2-36）：今天 / 7 天内 / 以后在前，已过期收起——律师按日程看，不按提醒来源看 */}
        {data && entries.length === 0 && (
          <div className="rm-empty">
            <span className="rm-empty-icon" aria-hidden="true">{Icon.calendar()}</span>
            <div className="rm-empty-title">还没有期限</div>
            <p className="rm-empty-text">在事项的“期限与分工”里登记收到的文书，系统算出答辩、举证、上诉等期限，列在这里并提醒你。也可以单独设一条提醒。</p>
            <div className="rm-empty-actions">
              <button className="btn-ghost btn-sm" disabled={gathering} aria-busy={gathering} onClick={() => void openImport()}>
                <BusyLabel busy={gathering} busyText="正在汇总各事项日期…">从事项的开庭日、待办期限导入</BusyLabel>
              </button>
              <button className="btn-primary btn-sm" onClick={() => setEditing({})}>
                设提醒
              </button>
            </div>
          </div>
        )}
        {importing && (
          <Modal title="从事项导入期限" onClose={() => setImporting(null)}>
            {importing.length === 0 ? (
              <p className="muted">事项里没有还没设提醒的未来日期（关键日期或待办期限）。</p>
            ) : (
              <div className="reminder-import">
                {importing.map((c, i) => (
                  <label key={`${c.matter_id}${c.due_date}${c.label}`} className="lifecycle-check">
                    <input type="checkbox" checked={c.pick} onChange={(e) => setImporting(importing.map((x, j) => (j === i ? { ...x, pick: e.target.checked } : x)))} />
                    {c.due_date} · {reminderKindLabel(c.kind)} · {c.label} <span className="muted">（{c.matter_title}{c.source === "todo" ? " · 待办" : ""}）</span>
                  </label>
                ))}
              </div>
            )}
            <p className="muted">按“提前 3 天、上午 9 点、只提醒我”创建，之后可以逐条修改。日期以事项里填的为准，请核对。</p>
            <div className="modal-actions">
              <button className="btn-ghost" onClick={() => setImporting(null)}>取消</button>
              <button className="btn-primary" disabled={importBusy || !importing.some((x) => x.pick)} aria-busy={importBusy} onClick={() => void doImport()}>
                <BusyLabel busy={importBusy} busyText={`正在导入 ${countProgress(importDone, importing.filter((x) => x.pick).length)?.text ?? ""} 条…`}>
                  导入 {importing.filter((x) => x.pick).length} 条
                </BusyLabel>
              </button>
            </div>
          </Modal>
        )}
        {data && entries.length > 0 && (
          <div className="rm-layout">
            <div className="rm-col">
              {upcoming.length === 0 && <p className="muted">没有还没到期的期限。</p>}
              {/* 已过期的（如有）放最前：过了期还没撤销的，往往正是要处理的 */}
              {groups.map((b) => (
                <section key={b.key} className={`rm-bucket rm-bucket-${b.key}`} aria-label={b.label}>
                  <h2 className="rm-bucket-h">
                    {b.label}
                    <span className="rm-bucket-n">{b.items.length}</span>
                  </h2>
                  <AgendaList items={b.items} {...rowProps} />
                </section>
              ))}
              {read.length > 0 && (
                <details className="rm-fold">
                  <summary>看过的提醒（{read.length}）</summary>
                  <AgendaList items={read.map((i) => ({ key: `h:${i.reminder_id}:${i.version}`, due_date: i.due_date, reminder: null, received: i, fresh: [] }))} {...rowProps} anchors={false} />
                </details>
              )}
            </div>
            <aside className="rm-aside" aria-label="月历">
              {monthsFrom(bjToday()).map((m) => (
                <MiniMonth key={`${m.year}-${m.month}`} year={m.year} month={m.month} today={bjToday()} marks={marks} focus={focusDate} onPick={jumpTo} />
              ))}
              <p className="rm-legend">
                <span className="rm-mk rm-mk-red" aria-hidden="true" />3 天内
                <span className="rm-mk rm-mk-orange" aria-hidden="true" />7 天内
                <span className="rm-mk rm-mk-plain" aria-hidden="true" />以后
              </p>
            </aside>
          </div>
        )}
        {data && entries.length === 0 && read.length > 0 && (
          <details className="rm-fold">
            <summary>看过的提醒（{read.length}）</summary>
            <AgendaList items={read.map((i) => ({ key: `h:${i.reminder_id}:${i.version}`, due_date: i.due_date, reminder: null, received: i, fresh: [] }))} {...rowProps} anchors={false} />
          </details>
        )}
      </div>
      {editing && (
        <ReminderForm
          reminder={editing.reminder}
          matterId={editing.matterId}
          onClose={() => {
            setEditing(null);
            if (newForMatter) nav("/reminders");
          }}
          onSaved={() => {
            setEditing(null);
            if (newForMatter) nav("/reminders");
            refreshThenSync();
          }}
        />
      )}
    </main>
  );
}

/** 页首一句话：7 天内几个期限、最近的是哪个（第 48 批）。 */
function agendaSummary(within7: number, next: Entry | null): string {
  const n = next?.deadline ? null : (next?.reminder ?? next?.received ?? null);
  if (!next || (!n && !next.deadline)) return "没有临近的期限。";
  const head = within7 > 0 ? `7 天内有 ${within7} 个期限` : "7 天内没有期限";
  return `${head}；最近的是 ${dueDateText(next.due_date)} ${next.deadline?.name ?? reminderKindLabel(n!.kind)}，${dueText(next.due_date)}。`;
}

/** 日历叶（第 56 批）：上“11月”小字（跨年“2027 · 1月”）、中大号日、下“周二”；固定宽度，永不折行。读屏读整句日期。 */
function DateLeaf({ due }: { due: string }) {
  const p = leafParts(due);
  return (
    <span className="rm-leaf" title={dueDateText(due)}>
      <span className="sr-only">{dueDateText(due)}</span>
      <span className="rm-leaf-m" aria-hidden="true">{p.top}</span>
      <span className="rm-leaf-d" aria-hidden="true">{p.day}</span>
      <span className="rm-leaf-w" aria-hidden="true">{p.week}</span>
    </span>
  );
}

const WEEK_HEAD = ["一", "二", "三", "四", "五", "六", "日"];

/** 小月历（第 56 批）：周一开头；有期限的日子带点（3 天内红、7 天内橙、其余灰蓝、已过灰），今天有圈；点有期限的日子滚到日程里那一天。 */
function MiniMonth({ year, month, today, marks, focus, onPick }: { year: number; month: number; today: string; marks: Map<string, string>; focus: string | null; onPick: (date: string) => void }) {
  const g = monthGrid(year, month);
  return (
    <section className="rm-cal" aria-label={g.label}>
      <h3 className="rm-cal-h">{g.label}</h3>
      <table className="rm-cal-grid" role="grid">
        <thead>
          <tr>
            {WEEK_HEAD.map((w) => (
              <th key={w} scope="col">{w}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {g.weeks.map((wk, i) => (
            <tr key={i}>
              {wk.map((c, j) => {
                if (!c) return <td key={j} />;
                const mk = marks.get(c.date);
                const cls = `rm-cal-day${c.date === today ? " is-today" : ""}${c.date < today ? " is-past" : ""}${mk ? " has-due" : ""}${focus === c.date ? " is-focus" : ""}`;
                return (
                  <td key={j}>
                    {mk ? (
                      <button className={cls} onClick={() => onPick(c.date)} aria-label={`${dueDateText(c.date)}，有期限`}>
                        {c.day}
                        <span className={`rm-mk rm-mk-${mk}`} aria-hidden="true" />
                      </button>
                    ) : (
                      <span className={cls} aria-current={c.date === today ? "date" : undefined}>
                        {c.day}
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

/**
 * 一组日程行（第 49 批）。我设的提醒：修改、撤销；收到的提醒（事项成员设的、别的设备送来的）：只有“知道了”。
 * 新到的：类型前一个圆点 + 读屏文字“新到的提醒”，“知道了”把这一行的未读版本标为已读。
 */
function AgendaList(props: { items: Entry[]; cloudConfigured: boolean; focusDate?: string | null; anchors?: boolean; onEdit: (r: ReminderItem) => void; onRetry: (id: string) => void; onCancel: (id: string) => Promise<void>; onRead: (items: ReminderInboxItem[]) => void }) {
  const { cloudConfigured, onEdit, onRetry, onCancel, onRead } = props;
  const seen = new Set<string>();
  return (
    <div className="rm-list" role="list">
      {props.items.map((e) => {
        // 每天的第一条带锚点，月历点那天时滚到这里
        const anchor = props.anchors !== false && !seen.has(e.due_date) ? `rm-day-${e.due_date}` : undefined;
        seen.add(e.due_date);
        const r = e.reminder;
        const i = e.received;
        const dl = e.deadline;
        const kind = r?.kind ?? i?.kind ?? "";
        const note = r?.note ?? i?.note ?? "";
        const matterId = dl?.matter_id ?? r?.matter_id ?? i?.matter_id ?? "";
        const matterTitle = dl?.matter_title ?? r?.matter_title ?? i?.matter_title ?? null;
        const isNew = e.fresh.length > 0;
        // 没连提醒服务时每行“电脑关机时”都是同一句：不写，页首已说一次（第 27 批，评审 U3-28 / 规则 5）
        const cs = r && cloudConfigured ? cloudStateText(r.cloud_state, cloudConfigured, { targets: r.cloud_targets, audience: r.audience }) : null;
        // 已结案的事项、期限已过的提醒只能撤销（复核 S10B-08）
        const editable = !!r && r.matter_lifecycle === "active" && daysUntil(r.due_date) >= 0;
        const pill = countPill(e.due_date);
        const title = dl ? dl.name : entryTitle(kind, note);
        return (
          <div key={e.key} id={anchor} className={`rm-row${isNew ? " is-new" : ""}${props.focusDate === e.due_date ? " is-focus" : ""}`} role="listitem">
            <DateLeaf due={e.due_date} />
            <div className="rm-main">
              <div className="rm-line1">
                {isNew && (
                  <>
                    <span className="rm-new-dot" aria-hidden="true" />
                    <span className="sr-only">新到的提醒：</span>
                  </>
                )}
                <span className="rm-title" title={title}>{title}</span>
                <span className={`rm-pill rm-pill-${pill.tone}`} title={dueDateText(e.due_date)}>
                  {pill.text}
                </span>
              </div>
              <div className="rm-meta">
                {matterTitle ? (
                  <button className="btn-link rm-matter" onClick={() => nav(dl ? `/matter/${encodeURIComponent(matterId)}/deadlines` : `/matter/${matterId}`)} title={matterTitle}>
                    {matterTitle}
                  </button>
                ) : (
                  <span>（这台电脑上没有这个事项）</span>
                )}
                {dl && !r && <span>没有设提醒</span>}
                {dl && dl.confirm_state !== "n/a" && <span className={dl.confirm_state === "ok" ? undefined : "reminder-warn"} title={dl.confirm_state === "ok" ? undefined : "请同时在本所期限登记中登记"}>{dl.confirm_state === "ok" ? "已由两人确认" : dl.confirm_state === "mismatch" ? "两人填的不一致" : "未经第二人确认"}</span>}
                {r && <span title={scheduleLine(r)}>{scheduleHuman(r)}</span>}
                {i && !i.from_me && <span>{i.from_name ?? "事项成员"}设的提醒</span>}
                {/* “只提醒我”是缺省，每行都写就成了噪音：只在也提醒事项成员时写（第 27 批，评审 U3-28） */}
                {r && r.audience !== "me" && <span>{audienceText(r.audience, r.collab_scope === "team")}</span>}
                {cs && (
                  <span className={cs.tone === "warn" ? "reminder-warn" : undefined}>
                    电脑关机时：{cs.text}
                    {r!.cloud_state === "failed" && (
                      <button className="btn-link" onClick={() => onRetry(r!.reminder_id)}>
                        重试
                      </button>
                    )}
                  </span>
                )}
              </div>
            </div>
            <div className="rm-side">
              <div className="rm-actions">
                {isNew && (
                  <button className="btn-ghost btn-sm" onClick={() => onRead(e.fresh)}>
                    知道了
                  </button>
                )}
                {r && editable && (
                  <button className="btn-ghost btn-sm" onClick={() => onEdit(r)}>
                    {dl ? "改提醒" : "修改"}
                  </button>
                )}
                {dl && (
                  <button className="btn-ghost btn-sm" onClick={() => nav(`/matter/${encodeURIComponent(matterId)}/deadlines`)}>
                    去看
                  </button>
                )}
                {r && <ConfirmButton label={dl ? "撤销提醒" : "撤销"} question="撤销后这条提醒不再响；已发到其他设备的也一并撤回。" confirmLabel="撤销提醒" onConfirm={() => onCancel(r.reminder_id)} />}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ReminderForm({ reminder, matterId, onClose, onSaved }: { reminder?: ReminderItem | undefined; matterId?: string | undefined; onClose: () => void; onSaved: () => void }) {
  const [matters, setMatters] = useState<Matter[]>([]);
  const [f, setF] = useState<ReminderInput & { matter_id: string }>(() =>
    reminder
      ? { matter_id: reminder.matter_id, kind: reminder.kind, due_date: reminder.due_date, days_before: reminder.days_before, remind_time: reminder.remind_time, note: reminder.note, audience: reminder.audience }
      : { matter_id: matterId ?? "", ...defaultForm() },
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    api
      .listMatters()
      .then((r) => {
        const active = r.matters.filter((m) => (m.lifecycle ?? "active") === "active");
        setMatters(active);
        setF((x) => (x.matter_id ? x : { ...x, matter_id: active[0]?.matter_id ?? "" }));
      })
      .catch(() => {});
  }, []);
  const matter = matters.find((m) => m.matter_id === f.matter_id);
  // 只读成员只能提醒自己（复核 S10B-12）；事项信息没取到时不改动原来的通知对象（不悄悄降级）
  const role = reminder?.my_role ?? matter?.my_role ?? null;
  const team = matter ? matter.collab_scope === "team" && role !== "viewer" : reminder ? reminder.collab_scope === "team" && role !== "viewer" : false;
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const input = { ...f, audience: team || (!matter && reminder) ? f.audience : "me" } as const;
      if (reminder) await api.reminderUpdate(reminder.reminder_id, input);
      else await api.reminderCreate(input);
      onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // 按法定期间推算（v9.4 第 20 批）：起算日 + 常用期间 → 内核 calc.deadline 算出届满日并附过程，律师点“用这个日期”才填入
  const [calc, setCalc] = useState<{ start: string; preset: string; result: Awaited<ReturnType<typeof api.computeDeadline>> | null; err: string }>({ start: "", preset: PERIOD_PRESETS[0]!.id, result: null, err: "" });
  const runCalc = async () => {
    const p = PERIOD_PRESETS.find((x) => x.id === calc.preset)!;
    try {
      const r = await api.computeDeadline(calc.start.trim(), { unit: p.unit, n: p.n });
      setCalc({ ...calc, result: r, err: "" });
    } catch (e) {
      setCalc({ ...calc, result: null, err: (e as Error).message });
    }
  };
  const noteLen = [...f.note].length;
  return (
    <Modal title={reminder ? "修改提醒" : "设提醒"} onClose={onClose}>
      <div className="form-grid">
        <label className="field field-wide">
          <span>事项</span>
          <Select value={f.matter_id} disabled={!!reminder} onChange={(v) => setF({ ...f, matter_id: v })} placeholder={matters.length === 0 ? "（没有进行中的事项）" : "请选择事项"} options={matters.map((m) => ({ value: m.matter_id, label: m.title }))} />
        </label>
        <label className="field">
          <span>期限类型</span>
          <Select value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={REMINDER_KINDS.map((k) => ({ value: k.value, label: k.label }))} />
        </label>
        <label className="field">
          <span>期限日</span>
          <input type="date" min={bjToday()} value={f.due_date} disabled={!!reminder?.deadline_id} onChange={(e) => setF({ ...f, due_date: e.target.value })} />
          {reminder?.deadline_id && <span className="muted">日期跟着登记的期限走，要改请到事项的“期限与分工”。</span>}
        </label>
        {!reminder && f.matter_id && (
          <p className="field field-wide muted">
            收到法院或仲裁委的文书，到事项里登记送达日，各项期限一次算出来，并可以请同事核对。
            <button type="button" className="btn-link" onClick={() => nav(`/matter/${encodeURIComponent(f.matter_id)}/deadlines`)}>去登记送达</button>
          </p>
        )}
        {!reminder && (
          <details className="field field-wide deadline-calc">
            <summary>按法定期间推算期限日</summary>
            <div className="deadline-calc-row">
              <input value={calc.start} onChange={(e) => setCalc({ ...calc, start: e.target.value, result: null })} placeholder="起算日，如 2026-11-03（送达日等）" aria-label="起算日" />
              <Select aria-label="期间" value={calc.preset} onChange={(v) => setCalc({ ...calc, preset: v, result: null })} options={PERIOD_PRESETS.map((p) => ({ value: p.id, label: p.label }))} />
              <button className="btn-ghost btn-sm" disabled={!calc.start.trim()} onClick={() => void runCalc()}>推算</button>
            </div>
            {calc.err && <div className="banner banner-red">{calc.err}</div>}
            {calc.result && (
              <div className="deadline-calc-result">
                {calc.result.deadline ? (
                  <p>
                    届满日 <b>{calc.result.deadline}</b>{" "}
                    {calc.result.deadline > bjToday() ? (
                      <button className="btn-link" onClick={() => { const p = PERIOD_PRESETS.find((x) => x.id === calc.preset)!; setF({ ...f, due_date: calc.result!.deadline!, kind: p.kind, note: f.note || p.label.replace(/（.*）/, "") }); }}>
                        用这个日期
                      </button>
                    ) : (
                      <span className="muted">已经过了</span>
                    )}
                  </p>
                ) : (
                  <p>起算日只到月：届满日在 {calc.result.range?.earliest} 至 {calc.result.range?.latest} 之间，查清具体日期后再推算。</p>
                )}
                <ul className="muted">
                  {calc.result.steps.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
                {(calc.result.warnings ?? []).map((w, i) => (
                  <div key={i} className="banner banner-orange">{w}</div>
                ))}
                <p className="muted">期间规则以法律规定为准；不含在途时间、中止与中断。起算事实请你确认。</p>
              </div>
            )}
          </details>
        )}
        <label className="field">
          <span>提前几天提醒</span>
          <Select value={String(f.days_before)} onChange={(v) => setF({ ...f, days_before: Number(v) })} options={DAYS_CHOICES.map((d) => ({ value: String(d), label: d === 0 ? "当天" : `提前 ${d} 天` }))} />
        </label>
        <label className="field">
          <span>几点提醒（北京时间）</span>
          <input type="time" value={f.remind_time} onChange={(e) => setF({ ...f, remind_time: e.target.value })} />
        </label>
        <label className="field field-wide">
          <span>备注（可不填，{noteLen}/200 字）</span>
          <textarea rows={2} maxLength={200} value={f.note} placeholder="例如：带齐证据原件；提交补充证据目录" onChange={(e) => setF({ ...f, note: e.target.value })} />
        </label>
        <div className="field field-wide" role="radiogroup" aria-label="提醒谁">
          <span>提醒谁</span>
          <label className="consent-opt">
            <input type="radio" name="aud" checked={f.audience === "me" || !team} onChange={() => setF({ ...f, audience: "me" })} /> 只提醒我
          </label>
          <label className={`consent-opt${team ? "" : " disabled"}`}>
            <input type="radio" name="aud" disabled={!team} checked={team && f.audience === "team"} onChange={() => setF({ ...f, audience: "team" })} /> 提醒事项全体成员
            {!team && <span className="muted">{role === "viewer" ? "（你在这个事项里是只读成员，只能提醒自己）" : "（个人事项只有你一人）"}</span>}
          </label>
        </div>
      </div>
      {reminder?.fired && <div className="banner banner-orange">这条提醒已经响过：保存后会按新的时间再提醒一次{reminder.audience === "team" ? "（事项成员也会再收到）" : ""}。</div>}
      <p className="muted">期限日由你核对填写；用“按法定期间推算”时，系统按民法典的期间规则算并顺延节假日，过程列在上面。提醒保存在这台电脑上，换电脑需要重新设置。</p>
      {err && <div className="banner banner-red">{err}</div>}
      <div className="modal-actions">
        <button className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button className="btn-primary" disabled={busy || !f.matter_id || !f.due_date} aria-busy={busy} onClick={() => void save()}>
          <BusyLabel busy={busy} busyText="正在保存…">保存</BusyLabel>
        </button>
      </div>
    </Modal>
  );
}
