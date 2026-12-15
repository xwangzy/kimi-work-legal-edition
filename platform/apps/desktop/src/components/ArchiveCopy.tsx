/**
 * 签发后另存到律所的文件夹（V55 恢复第 8 项）。
 * - ArchivePanel：签发页上，签发之后出现；没设过文件夹的在这里当场选；
 * - ArchiveSetting：设置 → 文书与写作。每台电脑各自设；律所只给怎么分文件夹的建议。
 */
import { useCallback, useEffect, useState } from "react";
import { archiveApi, type ArchiveCopy, type ArchiveForm, type ArchiveLayout, type ArchiveSettings } from "../api-archive.ts";
import { layoutOptions, copyLine, saveLabel, toRetry } from "../lib/archive.ts";
import { ask } from "../lib/ask.ts";
import { savePlaceText } from "../api.ts";
import { BusyLabel } from "./Loading.tsx";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { Select } from "./Select.tsx";
import { SettingRow } from "./SettingRow.tsx";

const NO_DIALOG = "选文件夹要在电脑客户端里做。";

/** 选一个文件夹并记下。同步盘、共享盘先说明后果；不选返回 null。 */
async function pickArchiveFolder(): Promise<ArchiveSettings | null> {
  for (let i = 0; i < 3; i++) {
    const f = await archiveApi.pick();
    if (!f) return null;
    if (f.risk && !(await ask({ title: "存放位置提示", body: `${savePlaceText(f.risk)}：签发的文书会以原文（含当事人真实名称）存在那里，能打开那个文件夹的人都看得到。`, yes: "就用这个文件夹", no: "换一个文件夹" }))) continue;
    return archiveApi.set({ folder_handle: f.handle });
  }
  return null;
}

export function ArchivePanel({ artifactId, canWrite, justSigned }: { artifactId: string; canWrite: boolean; /** 就是在这一页刚签发的：设了“自动存”就接着存 */ justSigned: boolean }) {
  const [s, setS] = useState<ArchiveSettings | null>(null);
  const [copies, setCopies] = useState<ArchiveCopy[]>([]);
  const [forms, setForms] = useState<ArchiveForm[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = useCallback(
    async (which: ArchiveForm[]): Promise<void> => {
      setBusy(true);
      setErr("");
      try {
        const r = await archiveApi.save(artifactId, which);
        setCopies((old) => [...old.filter((c) => !r.results.some((x) => x.form === c.form)), ...r.results].sort((a, b) => (a.form === b.form ? 0 : a.form === "internal" ? -1 : 1)));
      } catch (e) {
        setErr((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [artifactId],
  );
  useEffect(() => {
    let on = true;
    archiveApi
      .list(artifactId)
      .then((r) => {
        if (!on) return;
        setS(r.settings);
        setCopies(r.copies);
        setForms(r.forms);
        if (justSigned && canWrite && r.settings.auto && r.settings.dir && r.copies.length === 0) void save(r.forms);
      })
      .catch((e) => on && setErr((e as Error).message));
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId, justSigned]);
  // 只看的成员不能往外存；存过的结果照样给看
  if (!s || (!canWrite && copies.length === 0)) return err ? <div className="banner banner-red" role="alert">{err}</div> : null;
  const rest = toRetry(copies, forms);
  const choose = async (): Promise<void> => {
    setErr("");
    if (!archiveApi.canPick()) return setErr(NO_DIALOG);
    try {
      const v = await pickArchiveFolder();
      if (!v) return;
      setS(v);
      await save(forms);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return (
    <section className="cw-sec arc" aria-label="另存到律所的文件夹">
      <h2 className="section-title h-sub">另存到律所的文件夹</h2>
      {s.dir ? (
        <p className="arc-dir" title={s.dir}>
          {s.dir}
        </p>
      ) : (
        <p className="cw-lead">选一个文件夹，签发的内部稿和对外版各存一份过去，不覆盖已有的文件。这台电脑选一次就行，可以在设置里改。</p>
      )}
      {copies.length > 0 && (
        <ul className="arc-list" aria-live="polite">
          {copies.map((c) => (
            <li key={c.form} className={c.state === "failed" ? "arc-bad" : undefined}>
              {copyLine(c)}
            </li>
          ))}
        </ul>
      )}
      {err && <div className="banner banner-red" role="alert">{err}</div>}
      {canWrite && (
        <div className="arc-acts">
          {s.dir ? (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} aria-busy={busy} onClick={() => void save(rest.length > 0 ? rest : forms)}>
              <BusyLabel busy={busy} busyText="正在存…">
                {saveLabel(copies, forms)}
              </BusyLabel>
            </button>
          ) : (
            <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void choose()}>
              选文件夹并存过去…
            </button>
          )}
          {s.dir && copies.some((c) => c.state === "failed") && (
            <button type="button" className="btn-link" disabled={busy} onClick={() => void choose()}>
              换一个文件夹…
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function ArchiveSetting() {
  const [s, setS] = useState<ArchiveSettings | null>(null);
  const [state, setState] = useState<{ ok: boolean; message: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const check = useCallback((): void => {
    setState(null);
    archiveApi
      .check()
      .then(setState)
      .catch(() => {});
  }, []);
  useEffect(() => {
    archiveApi
      .settings()
      .then((v) => {
        setS(v);
        if (v.dir) check();
      })
      .catch((e) => setErr((e as Error).message));
  }, [check]);
  const run = async (f: () => Promise<ArchiveSettings | null>, again = false): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const v = await f();
      if (v) setS(v);
      if (v?.dir && again) check();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow label="签发后另存" hint="把签发的文书另存到律所的文件夹（例如文档管理系统的同步目录）：内部稿和对外版各一份，不覆盖已有的文件。只在这台电脑上生效。">
      {s && (
        <div className="arc">
          {s.dir && (
            <p className="arc-dir" title={s.dir}>
              {s.dir}
            </p>
          )}
          {s.dir && state && !state.ok && (
            <p className="arc-bad" role="alert">
              {state.message}
              <button type="button" className="btn-link" onClick={check}>
                再看一次
              </button>
            </p>
          )}
          <div className="arc-acts">
            {archiveApi.canPick() ? (
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void run(pickArchiveFolder, true)}>
                {s.dir ? "换一个文件夹…" : "选文件夹…"}
              </button>
            ) : (
              !s.dir && <span className="muted">{NO_DIALOG}</span>
            )}
            {s.dir && <ConfirmButton label="不再另存" className="btn-link" danger={false} disabled={busy} question="以后签发不再另存。已经存过去的文件不动。" confirmLabel="不再另存" onConfirm={() => void run(() => archiveApi.clear())} />}
          </div>
          {s.dir && (
            <>
              <div className="arc-row">
                <span>子文件夹</span>
                <Select aria-label="子文件夹怎么分" value={s.layout ?? ""} options={layoutOptions(s)} onChange={(v) => void run(() => archiveApi.set({ layout: (v || null) as ArchiveLayout | null }))} />
                <span className="muted">例：{s.sample}</span>
              </div>
              <div className="notify-switch">
                <span className="notify-switch-text">
                  <b>签发后自动存</b>
                  <span>在这台电脑上签发完就存过去；存不成会在签发页说明，可以重试。</span>
                </span>
                <button role="switch" aria-checked={s.auto} aria-label="签发后自动存" className="switch" disabled={busy} onClick={() => void run(() => archiveApi.set({ auto: !s.auto }))} />
              </div>
            </>
          )}
        </div>
      )}
      {err && <p className="activate-error" role="alert">{err}</p>}
    </SettingRow>
  );
}
