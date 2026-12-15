/**
 * 在这个页面上动手的时间（V55 §12.3）：有输入、点击、滚动才算；停手超过 2 分钟的那一段不算，成果页在滚动的放宽到 5 分钟（在读稿）。
 * 只报给本机账本，不上报。这里是纯计算，接页面的部分在 useWorkTime。
 */
import { useEffect } from "react";
import { api } from "../api.ts";
import { parseDocTarget } from "./doc-page.ts";

export type TimePage = "run" | "doc" | "issues" | "facts" | "evidence" | "elements" | "risk" | "signoff" | "signoff_own" | "export";
export interface TimeTarget { page: TimePage; matter_id?: string; run_id?: string; artifact_version_id?: string }
export const IDLE_MS = 120_000;
export const READ_IDLE_MS = 300_000;

export class WorkClock {
  private last: number | null = null;
  private lastScroll = false;
  private ms = 0;
  private readonly reading: boolean;
  constructor(reading = false) {
    this.reading = reading;
  }
  /** 有一次操作。两次操作之间隔得不久，中间这段算在做事。 */
  touch(now: number, kind: "input" | "scroll" = "input"): void {
    if (this.last !== null && now > this.last) {
      const gap = now - this.last;
      if (gap <= (this.reading && (kind === "scroll" || this.lastScroll) ? READ_IDLE_MS : IDLE_MS)) this.ms += gap;
    }
    this.last = now;
    this.lastScroll = kind === "scroll";
  }
  /** 切走：之后回来重新起算，离开的时间不算。 */
  leave(): void {
    this.last = null;
  }
  get seconds(): number {
    return Math.round(this.ms / 1000);
  }
}

/** 当前地址对应哪一类页面；不在这几类里的不计时。 */
export function timeTarget(r: { page: string; [k: string]: unknown }): TimeTarget | null {
  const s = (k: string): string | undefined => (typeof r[k] === "string" && r[k] ? (r[k] as string) : undefined);
  if (r.page === "run" && s("runId")) return { page: "run", run_id: s("runId")! };
  if (r.page === "review" && s("artifactId")) return { page: "doc", artifact_version_id: s("artifactId")! };
  if (r.page === "doc") {
    const t = r.target as ReturnType<typeof parseDocTarget> | undefined;
    return t?.artifactId ? { page: "doc", artifact_version_id: t.artifactId } : null;
  }
  if (r.page === "signoff" && s("artifactId")) return { page: "signoff", artifact_version_id: s("artifactId")! };
  if (r.page === "export" && s("artifactId")) return { page: "export", artifact_version_id: s("artifactId")! };
  if (r.page === "matter" && s("matterId") && ["issues", "facts", "evidence", "elements", "risk"].includes(String(r.tab))) return { page: r.tab as TimePage, matter_id: s("matterId")! };
  return null;
}

const newSession = (): string => `wt_${[...crypto.getRandomValues(new Uint8Array(18))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

/** 每半分钟把累计秒数报给本机账本；切走、关窗时再报一次。签发页“需要你本人确认的取舍”一区（data-time="own"）单独计。 */
export function useWorkTime(target: TimeTarget | null): void {
  const key = target ? JSON.stringify(target) : "";
  useEffect(() => {
    if (!key) return;
    const t = JSON.parse(key) as TimeTarget;
    const parts = new Map<TimePage, { id: string; clock: WorkClock; sent: number }>();
    const part = (p: TimePage) => {
      let x = parts.get(p);
      if (!x) parts.set(p, (x = { id: newSession(), clock: new WorkClock(p === "doc"), sent: 0 }));
      return x;
    };
    let at: TimePage = t.page;
    const on = (kind: "input" | "scroll") => (e: Event): void => {
      if (document.hidden) return;
      const own = t.page === "signoff" && e.target instanceof Element && e.target.closest('[data-time="own"]') !== null;
      // 滚动不换区：一路滚下来不算在看哪一区
      const next: TimePage = t.page !== "signoff" ? t.page : kind === "scroll" ? at : own ? "signoff_own" : "signoff";
      const now = Date.now();
      // 到这一次操作为止的时间算在刚才那一区
      part(at).clock.touch(now, kind);
      if (next !== at) {
        part(at).clock.leave();
        part(next).clock.touch(now, kind);
        at = next;
      }
    };
    const send = (): void => {
      for (const [page, x] of parts) {
        const s = x.clock.seconds;
        if (s <= x.sent) continue;
        x.sent = s;
        void api.metricsTime({ ...t, page, session_id: x.id, seconds: s }).catch(() => undefined);
      }
    };
    const hide = (): void => {
      if (!document.hidden) return;
      for (const x of parts.values()) x.clock.leave();
      send();
    };
    const input = on("input");
    const scroll = on("scroll");
    const opt = { capture: true, passive: true } as const;
    for (const n of ["pointerdown", "keydown", "wheel"]) window.addEventListener(n, n === "wheel" ? scroll : input, opt);
    window.addEventListener("scroll", scroll, opt);
    document.addEventListener("visibilitychange", hide);
    const timer = window.setInterval(send, 30_000);
    return () => {
      for (const n of ["pointerdown", "keydown", "wheel"]) window.removeEventListener(n, n === "wheel" ? scroll : input, opt);
      window.removeEventListener("scroll", scroll, opt);
      document.removeEventListener("visibilitychange", hide);
      window.clearInterval(timer);
      send();
    };
  }, [key]);
}
