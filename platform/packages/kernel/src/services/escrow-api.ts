/** 恢复份额的内核接口（V55 G0⑤）：界面与命令行工具都经这里；分发的判断在 services/escrow.ts。 */
import { unwrapMatterKey } from "@zr-legal/keys";
import type { KernelDb } from "../db.ts";
import { wrapForEscrow } from "../key-wrap.ts";
import type { EscrowService } from "./escrow.ts";
import { EscrowToolHost } from "./escrow-tool-host.ts";

/** 把本机能打开的每一纪元事项密钥，改用新的托管公钥再包一份（恢复托管行）。 */
export function rewrapForEscrow(db: KernelDb, tenantId: string, deviceId: string, encPrivateKeyPem: string, recoveryPublicKeyPem: string): { done: number; skipped: number } {
  const done = new Set<string>();
  const skipped = new Set<string>();
  for (const r of db.all<{ matter_id: string; epoch: number; wrapped_key: string }>(
    `SELECT k.matter_id, k.epoch, k.wrapped_key FROM matter_keys k JOIN matters m ON m.matter_id = k.matter_id WHERE m.tenant_id = ? AND k.wrapped_for = ?`,
    [tenantId, deviceId],
  )) {
    let key: Uint8Array;
    try {
      key = unwrapMatterKey(r.wrapped_key, encPrivateKeyPem);
    } catch {
      skipped.add(r.matter_id);
      continue;
    }
    db.run(`INSERT OR REPLACE INTO matter_keys (matter_id, epoch, wrapped_for, wrapped_key) VALUES (?,?,'recovery',?)`, [r.matter_id, r.epoch, wrapForEscrow(key, { recoveryPublicKeyPem })]);
    key.fill(0);
    done.add(r.matter_id);
  }
  return { done: done.size, skipped: skipped.size };
}

/** 命令行工具能调用的方法（escrow.tool_open 本身不在内：只能从这台电脑的界面上打开）。 */
export const ESCROW_TOOL_METHODS = ["escrow.status", "escrow.begin", "escrow.export_share", "escrow.verify_share", "escrow.acknowledge", "escrow.finish", "escrow.adopt", "escrow.cancel", "escrow.collect", "escrow.restore"] as const;

type Handler = (p: any, id?: any) => unknown;
export function createEscrowApi(o: {
  escrow: EscrowService;
  isAdmin: () => boolean;
  /** 命令行工具里做的事以这台电脑的本人身份执行。 */
  invoke: (method: string, params: unknown) => Promise<unknown>;
}): { api: Record<string, Handler>; host: EscrowToolHost } {
  const { escrow } = o;
  const host = new EscrowToolHost(o.invoke, ESCROW_TOOL_METHODS, () => escrow.clear());
  const status = () => {
    const s = escrow.status();
    // 托管公钥与指纹人人看得到（恢复开通电脑时要用同事电脑上的核对）；份额在谁手里、用过几次只给管理员与合伙人看
    return o.isAdmin() ? { ...s, tool_open: host.active } : { holds_root: s.holds_root, key_ready: s.key_ready, public_key_pem: s.public_key_pem, fingerprint: s.fingerprint, settled: s.settled };
  };
  return {
    host,
    api: {
      "escrow.status": status,
      "escrow.tool_open": async () => {
        const r = await host.open();
        return { ...r, text: "在这台电脑上打开“恢复份额工具”，输入这个连接码。30 分钟内有效，只能用一次；至少两人在场。" };
      },
      "escrow.tool_close": () => (host.close(), { ok: true }),
      "escrow.begin": (p) => escrow.begin(p ?? {}),
      "escrow.export_share": (p) => escrow.exportShare(p ?? {}),
      "escrow.verify_share": (p) => escrow.verifyShare(p ?? {}),
      "escrow.acknowledge": (p) => escrow.acknowledge(p ?? {}),
      "escrow.finish": (p) => escrow.finish(p ?? {}),
      "escrow.adopt": (p) => escrow.adopt(p ?? {}),
      "escrow.cancel": () => escrow.cancel(),
      // 恢复一个事项：逐份读入（介质直读或录入），凑够 3 份后 restore；都不落盘
      "escrow.collect": (p) => escrow.collect(p ?? {}),
      "escrow.restore": (p) => {
        const matter_id = String(p?.matter_id ?? "");
        const { rotate, revoke_device_ids, reason } = p ?? {};
        return o.invoke("recovery.restore_matter", { matter_id, from_collected: true, rotate, revoke_device_ids, reason });
      },
    },
  };
}
