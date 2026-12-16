/**
 * 设置 → 账号：新电脑登录要不要在已登录的电脑上点一下（V55 恢复第 8 项；个人工作室，缺省关）。
 * 云端没有这项能力时整行不出现。
 */
import { useCallback, useEffect, useState } from "react";
import { newDeviceApi, type NewDeviceConfirm as View } from "../api-diag.ts";
import { platformLabel } from "../lib/account.ts";
import { fmtTime } from "../lib/labels.ts";
import { SettingRow } from "./SettingRow.tsx";

export function NewDeviceConfirm({ onChanged }: { onChanged: () => void }) {
  const [v, setV] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const load = useCallback(() => newDeviceApi.get().then(setV, (e) => setMsg((e as Error).message)), []);
  useEffect(() => void load(), [load]);
  if (!v?.supported) return null;
  const act = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg("");
    try {
      await f();
      setMsg(ok);
      await load();
      onChanged();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingRow label="新电脑登录" hint="打开后，你的账号在没用过的电脑上登录，要在这里核对登录确认码、点“是我”才进得去。">
      <div className="notify-switch">
        <span className="notify-switch-text">
          <b>先在已登录的电脑上确认</b>
        </span>
        <button role="switch" aria-checked={v.on} aria-label="新电脑登录先在已登录的电脑上确认" className="switch" disabled={busy} onClick={() => void act(() => newDeviceApi.set(!v.on), v.on ? "已关掉。" : "已打开。")} />
      </div>
      {v.pending.map((d) => (
        <div key={d.device_id} className="ndc-row">
          <span>
            {d.name ?? platformLabel(d.platform)} · {fmtTime(d.requested_at)} 想登录
            {d.code && (
              <>
                ，登录确认码 <b>{d.code}</b>
              </>
            )}
          </span>
          <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => void act(() => newDeviceApi.decide(d.device_id, true), "已放行。")}>
            是我
          </button>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => void act(() => newDeviceApi.decide(d.device_id, false), "已拒绝，请马上改密码。")}>
            不是我
          </button>
        </div>
      ))}
      {msg && (
        <div className="muted" role="status">
          {msg}
        </div>
      )}
    </SettingRow>
  );
}
