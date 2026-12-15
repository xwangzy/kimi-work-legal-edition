/**
 * 用例辅助（V55 G0⑧）：接控制面的内核只按设备目录表认设备。直接往 devices 表塞行模拟“同事的电脑”的用例，
 * 用这里把它写进目录表——相当于控制面签名的目录里列着它。走真实控制面目录（applyDirectory）的用例不需要。
 */
import type { KernelDb } from "../src/db.ts";
import { upsertDirectoryDevice } from "../src/device-directory.ts";
import { syncExport, syncImport, type SyncDeps } from "../src/sync-engine.ts";

export function listInDirectory(db: KernelDb, tenantId: string, ...deviceIds: string[]): void {
  for (const id of deviceIds) {
    const d = db.get<{ member_id: string; role: string; sign_pub_pem: string; enc_pub_pem: string; cert_json: string; status: string }>(`SELECT member_id, role, sign_pub_pem, enc_pub_pem, cert_json, status FROM devices WHERE device_id = ?`, [id]);
    if (!d) throw new Error(`没有这台设备：${id}`);
    const cert = JSON.parse(d.cert_json) as Record<string, unknown>;
    upsertDirectoryDevice(
      db,
      tenantId,
      { certId: "crt_test", issuedAt: "", expiresAt: "", signature: "", ...cert, deviceId: id, memberId: d.member_id, role: d.role, signPublicKeyPem: d.sign_pub_pem, encPublicKeyPem: d.enc_pub_pem } as never,
      { trust: "firm_root", source: "directory", status: d.status === "revoked" ? "revoked" : "active", at: new Date().toISOString() },
    );
  }
}

/**
 * 共享文件夹介质的导出与摄取（直接调引擎）。启用设备目录的律所在接口上不提供共享文件夹同步（V55 G0⑧ d），
 * 但“事项以前经文件夹同步过、后来开了中继”的存量数据仍在，这些用例验的是引擎对存量状态的处理。
 */
type FolderKernel = { kernel: { syncDeps(): SyncDeps } };
export async function folderExport(k: FolderKernel, p: { share_dir: string; matter_id?: string }) {
  return syncExport(k.kernel.syncDeps(), { shareDir: p.share_dir, ...(p.matter_id ? { matterId: p.matter_id } : {}) });
}
export async function folderImport(k: FolderKernel, p: { share_dir: string }) {
  return syncImport(k.kernel.syncDeps(), { shareDir: p.share_dir });
}
