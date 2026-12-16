/**
 * 新电脑登录的二次确认（V55 恢复第 8 项，缺省关闭）：打开以后，同一账号在没登录过的电脑上登录，要在已登录的电脑上点“是我”才进得去。
 * 只对个人工作室；团队由管理员确认电脑，另有规则。
 *
 * 云端在 /v1/meta 的 features 里报出 new_device_confirm 才有这一项；旧云端一律回“没有这项能力”，界面不出现：
 *   GET  /v1/auth/new-device-confirm                      → { on, pending: [{ device_id（这次请求的编号）, name, platform, code（两边对得上的登录确认码）, requested_at }] }
 *   PUT  /v1/auth/new-device-confirm            { on }    → { on }
 *   POST /v1/auth/new-device-confirm/<请求编号>  { allow } → { ok }
 */
import { validation } from "@zr-legal/domain";
import type { Identity } from "../identity.ts";

export const NEW_DEVICE_CONFIRM = "new_device_confirm";
export interface PendingDevice {
  device_id: string;
  name: string | null;
  platform: string | null;
  code: string | null;
  requested_at: string;
}
export type NewDeviceConfirmView = { supported: false } | { supported: true; on: boolean; pending: PendingDevice[] };

export interface NewDeviceConfirmDeps {
  features: () => Promise<readonly string[] | null>;
  personal: () => boolean;
  account: (method: "GET" | "PUT" | "POST", path: string, body?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  audit: (id: Identity, action: string, objectId: string) => void;
}

const DEV_RE = /^[A-Za-z0-9_-]{1,128}$/;
const text = (x: unknown, max: number): string | null => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : null);

export function createNewDeviceConfirmApi(d: NewDeviceConfirmDeps): Record<string, (p: any, id: Identity) => any> {
  const able = async (): Promise<boolean> => d.personal() && ((await d.features().catch(() => null)) ?? []).includes(NEW_DEVICE_CONFIRM);
  const need = async (): Promise<void> => {
    if (!(await able())) throw validation("云端还没有开通这一项");
  };
  return {
    "account.new_device_confirm": async (): Promise<NewDeviceConfirmView> => {
      if (!(await able())) return { supported: false };
      const j = await d.account("GET", "/v1/auth/new-device-confirm");
      const pending = (Array.isArray(j.pending) ? j.pending : []).slice(0, 20).flatMap((x: any) => (typeof x?.device_id === "string" && DEV_RE.test(x.device_id) && typeof x.requested_at === "string" ? [{ device_id: x.device_id, name: text(x.name, 40), platform: text(x.platform, 20), code: /^\d{6}$/.test(String(x.code ?? "")) ? String(x.code) : null, requested_at: x.requested_at }] : []));
      return { supported: true, on: j.on === true, pending };
    },
    "account.set_new_device_confirm": async (p, id) => {
      if (typeof p?.on !== "boolean") throw validation("要说明是打开还是关掉");
      await need();
      const j = await d.account("PUT", "/v1/auth/new-device-confirm", { on: p.on });
      d.audit(id, p.on ? "account.new_device_confirm_on" : "account.new_device_confirm_off", id.userId);
      return { on: j.on === true };
    },
    "account.decide_new_device": async (p, id) => {
      const dev = String(p?.device_id ?? "");
      if (!DEV_RE.test(dev)) throw validation("设备编号不合法");
      if (typeof p?.allow !== "boolean") throw validation("要说明是不是本人");
      await need();
      await d.account("POST", `/v1/auth/new-device-confirm/${dev}`, { allow: p.allow });
      d.audit(id, p.allow ? "account.new_device_allowed" : "account.new_device_denied", dev);
      return { ok: true };
    },
  };
}
