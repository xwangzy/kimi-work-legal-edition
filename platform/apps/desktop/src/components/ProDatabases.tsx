/**
 * 设置 · 专业数据库（第 78 批，D-378）：对照 Kimi 客户端“插件”页的两栏卡片（图标、名称、一句话、状态、操作）。
 *
 * - 本所订阅（北大法宝、威科先行）：律师本人用本所订阅账号授权——点“连接”在系统浏览器打开数据库自己的登录授权页（口令只在那里输入，
 *   本程序看不到），授权后令牌只存在这台电脑本账号的加密工作区；可“检查连接”“重新授权”“断开”。插件可用 ≠ 已订阅：没有本所订阅账号的连不上。
 * - 平台数据库（天眼查、华宇元典）：由本所在云端开通，经中软检索服务与月之暗面托管智能体调用，这里只显示开通情况。
 * 每次查询仍要律师在确认卡上同意。
 */
import { useEffect, useRef, useState } from "react";
import { api, onKernelEvent, openAuthPage, type ProdbSourceId, type ProdbStatus } from "../api.ts";
import { fmtTime } from "../lib/labels.ts";
import { prodbExpiryLine } from "../lib/prodb.ts";
import "../styles-prodb.css";
// 第 79 批：四家数据库用官方标识（与 Kimi 客户端插件页同一套图；威科先行取自其官网图标），深色主题用各家的深色版
import pkulawLight from "../assets/prodb/pkulaw-light.png";
import pkulawDark from "../assets/prodb/pkulaw-dark.png";
import wkinfoLight from "../assets/prodb/wkinfo-light.png";
import tycLight from "../assets/prodb/tianyancha-light.png";
import tycDark from "../assets/prodb/tianyancha-dark.png";
import ydLight from "../assets/prodb/yuandian_law-light.png";
import ydDark from "../assets/prodb/yuandian_law-dark.png";

const STATE_LABEL: Record<ProdbStatus["state"], string> = { not_connected: "未连接", connecting: "等待授权", connected: "已连接", needs_reauth: "须重新授权" };
const TONE: Record<ProdbStatus["state"], string> = { not_connected: "off", connecting: "warn", connected: "ok", needs_reauth: "bad" };

/** 卡片里的一句话：每家能做什么（与 prodb.query 的操作一致）。 */
const CAPS: Record<ProdbSourceId, string> = {
  pkulaw: "法规条文与法条原文、条文历次修改与版本、类案检索、引用核验",
  wkinfo: "法规与法条检索、类案检索、引用识别与核验",
};

const LOGO: Record<string, { light: string; dark: string }> = {
  pkulaw: { light: pkulawLight, dark: pkulawDark },
  wkinfo: { light: wkinfoLight, dark: wkinfoLight },
  tianyancha: { light: tycLight, dark: tycDark },
  yuandian_law: { light: ydLight, dark: ydDark },
};

function DbMark({ id }: { id: string }) {
  const logo = LOGO[id];
  return (
    <span className="pdb-mark" aria-hidden="true">
      {logo ? (
        <>
          <img className="pdb-logo pdb-logo-light" src={logo.light} alt="" draggable={false} />
          <img className="pdb-logo pdb-logo-dark" src={logo.dark} alt="" draggable={false} />
        </>
      ) : (
        "库"
      )}
    </span>
  );
}

/**
 * 平台数据库的开通情况（第 79 批）：原先云端没回话时写“未知”。分开说：正在读取、本机版不连云端（没有平台数据库）、
 * 云端暂时连不上（开通情况以云端为准，稍后再看）、已读到。
 */
export type PlatformDbState = { state: "loading" } | { state: "local" } | { state: "unreachable" } | { state: "ready"; sources: string[] };

function platformChip(p: PlatformDbState, id: string): { label: string; tone: "ok" | "off" | "warn"; action: string } {
  if (p.state === "loading") return { label: "读取中", tone: "off", action: "正在向云端读取开通情况" };
  if (p.state === "local") return { label: "本机版未接入", tone: "off", action: "平台数据库经本所云端调用，本机版不含" };
  if (p.state === "unreachable") return { label: "暂时读不到", tone: "warn", action: "云端暂时连不上，开通情况以云端为准；稍后重新打开本页再看" };
  return p.sources.includes(id) ? { label: "本所已开通", tone: "ok", action: "每次查询在确认卡上同意" } : { label: "未开通", tone: "off", action: "管理员可在云端控制台开通" };
}

export function ProDatabases({ platform: platformDb }: { platform: PlatformDbState }) {
  const [items, setItems] = useState<ProdbStatus[] | null>(null);
  const [configured, setConfigured] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ source: string; tone: "ok" | "bad" | "info"; text: string; url?: string } | null>(null);
  const waiting = useRef<ProdbSourceId | null>(null);
  const load = () =>
    api
      .prodbStatus()
      .then((r) => {
        setConfigured(r.configured);
        setItems(r.items);
        const w = waiting.current;
        const it = w ? r.items.find((x) => x.source === w) : null;
        if (w && it && it.state !== "connecting") {
          waiting.current = null;
          setMsg(it.state === "connected" ? { source: w, tone: "ok", text: `${it.label}已连接。` } : { source: w, tone: "bad", text: "授权没有完成：可以再点一次“连接”。" });
        }
      })
      .catch(() => setItems([]));
  useEffect(() => {
    void load();
    return onKernelEvent((m) => {
      if (m?.type === "prodb.changed") void load();
    });
  }, []);

  const connect = async (s: ProdbStatus) => {
    setBusy(s.source);
    setMsg(null);
    try {
      const r = await api.prodbConnect(s.source);
      waiting.current = s.source;
      const opened = await openAuthPage(r.authorize_url);
      setMsg(
        opened
          ? { source: s.source, tone: "info", text: `已在浏览器打开${s.label}的登录授权页：用本所订阅账号登录并同意授权，完成后回到这里（10 分钟内有效）。` }
          : { source: s.source, tone: "info", text: `请在浏览器打开下面的地址，用本所订阅账号登录并同意授权（10 分钟内有效）：`, url: r.authorize_url },
      );
      await load();
    } catch (e) {
      setMsg({ source: s.source, tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const cancel = async (s: ProdbStatus) => {
    waiting.current = null;
    await api.prodbCancel(s.source).catch(() => {});
    setMsg(null);
    await load();
  };
  const check = async (s: ProdbStatus) => {
    setBusy(s.source);
    setMsg(null);
    try {
      const r = await api.prodbCheck(s.source);
      setMsg(r.state === "connected" && !r.last_error ? { source: s.source, tone: "ok", text: "连接正常（只确认了授权有效，没有发出检索，不占用数据库的查询次数）。" } : { source: s.source, tone: "bad", text: r.last_error ?? "授权已失效：请重新授权。" });
      await load();
    } catch (e) {
      setMsg({ source: s.source, tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const disconnect = async (s: ProdbStatus) => {
    setBusy(s.source);
    setMsg(null);
    try {
      const r = await api.prodbDisconnect(s.source);
      setMsg({ source: s.source, tone: "ok", text: r.revoked ? `已断开，并已在${s.label}一侧撤销授权；这台电脑不再保存这份授权。` : `已断开：这台电脑不再保存这份授权（${s.label}一侧的撤销没有成功，可在其账号设置里移除授权）。` });
      await load();
    } catch (e) {
      setMsg({ source: s.source, tone: "bad", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };

  const platform: { id: string; name: string; line: string }[] = [
    { id: "tianyancha", name: "天眼查", line: "企业工商、股东、司法与经营风险核查（只查企业与机构）" },
    { id: "yuandian_law", name: "华宇元典", line: "法规与案例检索（检索词只写一般性法律问题）" },
  ];

  return (
    <section className="pdb no-print" aria-labelledby="pdb-title">
      <div className="pdb-head">
        <h2 className="h-sub" id="pdb-title">本所订阅</h2>
        <p className="muted">需要你本人用本所的订阅账号连接（在数据库自己的页面登录授权）。连上后助手可以查法条现行原文与效力、找类案、核验拟引用的条文；检索词由这台电脑直接发给北大法宝或威科先行，不经中软。授权凭证加密存在这台电脑、只给你这个账号用。本所没有订阅的连不上。</p>
      </div>
      {!configured && <div className="banner banner-gray">这台电脑的程序版本还不支持连接专业数据库。</div>}
      <div className="pdb-grid">
        {(items ?? []).map((s) => {
          const exp = prodbExpiryLine(s);
          const m = msg?.source === s.source ? msg : null;
          return (
            <article key={s.source} className={`pdb-card${s.allowed ? "" : " pdb-off"}`} aria-label={s.label}>
              <div className="pdb-card-top">
                <DbMark id={s.source} />
                <div className="pdb-card-title">
                  <b>{s.label}</b>
                  <span className={`pdb-state pdb-${s.allowed ? TONE[s.state] : "off"}`}>{s.allowed ? STATE_LABEL[s.state] : "本所未允许"}</span>
                </div>
              </div>
              <p className="pdb-line">{CAPS[s.source]}</p>
              <ul className="pdb-facts">
                {s.state === "connected" && s.connected_at && <li>授权于 {fmtTime(s.connected_at)}</li>}
                {exp && <li>{exp}</li>}
                {s.state !== "not_connected" && <li>{s.last_used_at ? `最近一次查询 ${fmtTime(s.last_used_at)}，这台电脑累计 ${s.calls} 次` : "还没有查询过"}</li>}
                <li className="muted">{s.billing_note}</li>
                {s.last_error && <li className="pdb-err">{s.last_error}</li>}
              </ul>
              {m && (
                <div className={`pdb-msg pdb-msg-${m.tone}`} role="status">
                  {m.text}
                  {m.url && <code className="pdb-url">{m.url}</code>}
                </div>
              )}
              <div className="pdb-actions">
                {!s.allowed ? (
                  <span className="muted">由本所管理员在云端控制台设置</span>
                ) : s.state === "connecting" ? (
                  <>
                    <span className="muted">等你在浏览器里完成授权…</span>
                    <button className="btn-ghost btn-sm" onClick={() => void cancel(s)}>
                      取消
                    </button>
                  </>
                ) : s.state === "connected" ? (
                  <>
                    <button className="btn-ghost btn-sm" disabled={busy === s.source} onClick={() => void check(s)}>
                      检查连接
                    </button>
                    <button className="btn-ghost btn-sm" disabled={busy === s.source} onClick={() => void connect(s)}>
                      重新授权
                    </button>
                    <button className="btn-ghost btn-sm pdb-danger" disabled={busy === s.source} onClick={() => void disconnect(s)}>
                      断开
                    </button>
                  </>
                ) : (
                  <>
                    <button className="btn-primary btn-sm" disabled={busy === s.source || !configured} onClick={() => void connect(s)}>
                      {s.state === "needs_reauth" ? "重新授权" : "连接"}
                    </button>
                    {s.state === "needs_reauth" && (
                      <button className="btn-ghost btn-sm pdb-danger" disabled={busy === s.source} onClick={() => void disconnect(s)}>
                        断开
                      </button>
                    )}
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>

      <div className="pdb-head pdb-head-2">
        <h2 className="h-sub">平台数据库</h2>
        <p className="muted">由本所开通，每次查询前你在确认卡上同意。查询经中软转给 Kimi 的检索助手（月之暗面托管），再由它查天眼查或华宇元典：只发查询词，不带事项编号和案卷文件；结果取回后删除托管会话，中软只记录用量。不单独计费，按实际用量计入本所额度。</p>
      </div>
      <div className="pdb-grid">
        {platform.map((p) => {
          const chip = platformChip(platformDb, p.id);
          return (
            <article key={p.id} className={`pdb-card${chip.tone === "ok" ? "" : " pdb-off"}`} aria-label={p.name}>
              <div className="pdb-card-top">
                <DbMark id={p.id} />
                <div className="pdb-card-title">
                  <b>{p.name}</b>
                  <span className={`pdb-state pdb-${chip.tone}`}>{chip.label}</span>
                </div>
              </div>
              <p className="pdb-line">{p.line}</p>
              <ul className="pdb-facts">
                <li className="muted">不单独计费，按实际用量计入本所额度</li>
              </ul>
              <div className="pdb-actions">
                <span className="muted">{chip.action}</span>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
