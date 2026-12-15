/**
 * 这台电脑传给中软客服的诊断包（V55 恢复第 8 项）：看有哪些还在云端、自己删掉。
 * 云端是准的（客服那边还留着哪几份、哪天自动删）；本机的上传记录另列（没送到的、结果不明的只在那里）。
 * 关了“上传诊断包”以后照样能看、能删。经闸门的支持通道，凭据只限支持服务。
 */
import { DomainError } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";

export interface SupportPackage {
  ticket: string;
  uploaded_at: string;
  bytes: number | null;
  expires_at: string;
}
type Reply = { ok: true; status: number; body: string } | { ok: false; reason: string };
export interface SupportPackagesDeps {
  /** 没有接通客服（没配置或没接入云端）：null */
  support: (() => { token: () => Promise<string>; send: (r: { step: "list"; credential: string } | { step: "delete"; credential: string; ticket: string }) => Promise<Reply> } | null);
  audit: (id: Identity, action: string, objectId: string) => void;
}

const TICKET_RE = /^SUP-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const json = (s: string): any => {
  try {
    return JSON.parse(s) ?? {};
  } catch {
    return {};
  }
};
const iso = (x: unknown): string | null => (typeof x === "string" && !Number.isNaN(Date.parse(x)) ? x : null);

function listOf(body: string): SupportPackage[] {
  const raw = json(body).packages;
  if (!Array.isArray(raw)) throw new DomainError("provider_unavailable", "客服那边的清单读不懂，请稍后再试", 502, { reason: "bad_reply" });
  return raw.slice(0, 200).flatMap((x: any) => {
    const at = iso(x?.uploaded_at);
    const end = iso(x?.expires_at);
    return at && end && typeof x?.ticket === "string" && TICKET_RE.test(x.ticket) ? [{ ticket: x.ticket, uploaded_at: at, bytes: Number.isSafeInteger(x.bytes) ? x.bytes : null, expires_at: end }] : [];
  });
}

export function createSupportPackagesApi(d: SupportPackagesDeps): Record<string, (p: any, id: Identity) => any> {
  const call = async (req: { step: "list" } | { step: "delete"; ticket: string }): Promise<{ status: number; body: string }> => {
    const s = d.support();
    if (!s) throw new DomainError("provider_unavailable", "这台电脑没有接通客服", 503, { reason: "not_configured" });
    let credential: string;
    try {
      credential = await s.token();
    } catch {
      throw new DomainError("provider_unavailable", "连不上云端，看不到客服那边还留着哪些。联网后再试", 502, { reason: "offline" });
    }
    const r = await s.send({ ...req, credential });
    if (!r.ok) throw new DomainError("provider_unavailable", req.step === "delete" ? "没连上客服，不确定删掉没有。请刷新清单再看" : "没连上客服，看不到那边还留着哪些。请稍后再试", 502, { reason: r.reason });
    return r;
  };
  return {
    /** 云端还留着的。旧的支持服务没有这个接口：supported = false，界面只列本机记录。 */
    "diagnostics.packages": async () => {
      if (!d.support()) return { supported: false, reason: "not_configured", packages: [] };
      const r = await call({ step: "list" });
      if (r.status === 404 || r.status === 405) return { supported: false, reason: "old_service", packages: [] };
      if (r.status !== 200) throw new DomainError("provider_unavailable", "客服那边现在查不了，请稍后再试", 502, { reason: `http_${r.status}` });
      return { supported: true, reason: null, packages: listOf(r.body) };
    },
    /** 删掉自己传的一份：不可恢复，界面先确认。 */
    "diagnostics.package_delete": async (p, id) => {
      const ticket = String(p?.ticket ?? "");
      if (!TICKET_RE.test(ticket)) throw new DomainError("validation", "工单号不对", 422);
      const r = await call({ step: "delete", ticket });
      // 已经不在了（到期自动删、客服删过）：结果一样，是没有了
      const gone = r.status === 404 && json(r.body).error === "ticket_unknown";
      if (r.status !== 200 && !gone) throw new DomainError("provider_unavailable", "没有删掉，请稍后再试", 502, { reason: `http_${r.status}` });
      d.audit(id, "diagnostics.package_deleted", ticket);
      return { deleted: true, already_gone: gone };
    },
  };
}
