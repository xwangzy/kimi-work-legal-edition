/** 传给客服的诊断包（diagnostics.packages…）与新电脑登录的二次确认（account.*new_device*）：V55 恢复第 8 项。 */
import { invoke } from "./api.ts";
import type { CloudPackage } from "./lib/diag-packages.ts";

export interface PendingDevice {
  device_id: string;
  name: string | null;
  platform: string | null;
  /** 两台电脑上显示的同一个 6 位数；旧云端没有 */
  code?: string | null;
  requested_at: string;
}
export type NewDeviceConfirm = { supported: false } | { supported: true; on: boolean; pending: PendingDevice[] };

export const diagApi = {
  packages: () => invoke<{ supported: boolean; reason: string | null; packages: CloudPackage[] }>("diagnostics.packages"),
  remove: (ticket: string) => invoke<{ deleted: true; already_gone: boolean }>("diagnostics.package_delete", { ticket }),
};
export const newDeviceApi = {
  get: () => invoke<NewDeviceConfirm>("account.new_device_confirm"),
  set: (on: boolean) => invoke<{ on: boolean }>("account.set_new_device_confirm", { on }),
  decide: (device_id: string, allow: boolean) => invoke<{ ok: true }>("account.decide_new_device", { device_id, allow }),
};
