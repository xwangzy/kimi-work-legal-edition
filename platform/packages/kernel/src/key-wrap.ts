/**
 * 包密钥的唯一出口（V55 G0⑧（b））。
 *
 * 内核里只有这个文件可以调用 @zr-legal/keys 的 wrapMatterKey；别处一出现，test/v55-key-wrap-gate.test.ts 即失败（随持续集成跑）。
 * 三个目标各一个函数，没有“包给任意公钥”的入口（所内节点设备不进目录，启用门控的租户自然包不到；没启用的按设备表选）：
 * - 同事的设备：只给成员编号，由本机设备目录表选设备（device-directory.ts wrappableDevices）——调用方传不进公钥；
 * - 本机自己：本机设备的加密公钥；
 * - 恢复托管：本机律所身份里的托管公钥（来自律所根签名的律所公钥包）。没有可信的托管公钥时拒绝（第二次分发之前不许建团队事项）。
 */
import { wrapMatterKey, type WrappedKey } from "@zr-legal/keys";
import { DomainError } from "@zr-legal/domain";
import type { KernelDb } from "./db.ts";
import { wrappableDevices } from "./device-directory.ts";

export interface DeviceWrap {
  device_id: string;
  member_id: string;
  wrapped_key: WrappedKey;
}

/**
 * 给这些成员名下、登记在设备目录里且未吊销的设备逐台包一份。`skip` 排除的设备不包；`reuse` 给出已有且仍有效的包裹时沿用（不重包）。
 */
export function wrapForMembers(
  db: KernelDb,
  tenantId: string,
  users: readonly string[],
  key: Uint8Array,
  o: { skip?: (deviceId: string) => boolean; reuse?: (deviceId: string) => string | null } = {},
): DeviceWrap[] {
  return wrappableDevices(db, tenantId, users)
    .filter((d) => !o.skip?.(d.device_id))
    .map((d) => ({ device_id: d.device_id, member_id: d.member_id, wrapped_key: o.reuse?.(d.device_id) ?? wrapMatterKey(key, d.enc_pub_pem) }));
}

/** 包给本机自己（事项密钥、事项工作区密钥、设备恢复时的改包）。 */
export function wrapForSelf(key: Uint8Array, ownEncPublicKeyPem: string): WrappedKey {
  return wrapMatterKey(key, ownEncPublicKeyPem);
}

/** 包给恢复托管公钥。 */
export function wrapForEscrow(key: Uint8Array, firm: { recoveryPublicKeyPem: string }): WrappedKey {
  if (!firm.recoveryPublicKeyPem) throw new DomainError("escrow_not_ready", "这台电脑还没有可用的恢复托管公钥：请用原来的托管公钥恢复，或重新分发一次恢复份额", 409, { reason: "escrow_key_missing" });
  return wrapMatterKey(key, firm.recoveryPublicKeyPem);
}
