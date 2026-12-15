/**
 * 中继调控制面的两个服务间接口（V55）：运营动手前先问、删除执行后报告。只带编号与时刻。
 * 凭据与地址同订阅（service_secret、control_plane.url）；问不到一律按“不能做”。
 */
import type { RelayDeletedEvent, RelayOpAsk } from "@zr-legal/firm-trust";
import type { RelayControl, RelayOpAnswer } from "./index.ts";

export function relayControl(o: { baseUrl: string; serviceSecret: string; fetchImpl?: typeof fetch; timeoutMs?: number }): RelayControl {
  const post = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const r = await (o.fetchImpl ?? globalThis.fetch)(`${o.baseUrl.replace(/\/+$/, "")}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${o.serviceSecret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
      redirect: "error",
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  return {
    async authorize(q: RelayOpAsk): Promise<RelayOpAnswer> {
      const { status, json } = await post("/v1/relay-ops/authorize", q);
      if (status === 200 && json?.ok === true) return { ok: true, confirmation_id: typeof json.confirmation_id === "string" ? json.confirmation_id : null };
      const code = typeof json?.error?.code === "string" && /^[a-z_]{1,60}$/.test(json.error.code) ? (json.error.code as string) : null;
      // 控制面明确拒绝的（404 / 409）转给运营；其余（还没升级、凭据不对、出错）都是“问不到”
      if (code && (status === 409 || (status === 404 && code === "tenant_unknown"))) return { ok: false, status, code, ...(typeof json.error.message === "string" ? { message: json.error.message.slice(0, 200) } : {}) };
      return { ok: false, status: 503, code: "control_plane_unavailable" };
    },
    async report(events: RelayDeletedEvent[]): Promise<boolean> {
      const { status, json } = await post("/v1/feed/relay-events", { events });
      return status === 200 && json?.ok === true;
    },
  };
}
