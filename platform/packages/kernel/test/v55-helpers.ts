/** V55 成果页用例共用：在事项里放一份 Word 成果，按文字找段落。人名、公司名全部虚构。 */
import { createDocx } from "@zr-legal/docx-engine";
import { newId, sha256Hex } from "@zr-legal/domain";
import type { TestKernel } from "./helpers.ts";
import { SoftwareSigner } from "@zr-legal/keys";
import { join } from "node:path";
import { getDeviceKeys } from "../src/devices.ts";
import type { FlowDeps } from "../src/services/review-flow.ts";

export const FULL_BASIS = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };

export const answerDocx = (): Buffer =>
  createDocx("答辩状", [
    { heading: "一、关于付款条件", paragraphs: ["合同第5.2条约定，买方在验收合格后三十日内付款。", "原告主张已交付全部货物，显然与事实不符。"] },
    { heading: "二、关于违约金", paragraphs: ["违约金按日万分之五计算，约定标准过高，应予调减。", "原告未举证证明实际损失。"] },
  ]);

export async function newMatter(k: Pick<TestKernel, "inv">, extra: Record<string, unknown> = {}): Promise<string> {
  return (await k.inv("matters.create", { title: "买卖合同纠纷（虚构）", stance: "被告", basis: FULL_BASIS, basis_source: "engagement_terms", basis_ref: "委托代理合同 第 9 条", ...extra })).matter.matter_id;
}

export function putArtifact(k: { kernel: any }, matterId: string, bytes: Buffer, o: { tenant: string; user: string; filename?: string; kind?: string; lineage?: string | null; manifest?: unknown; baseline?: string }): string {
  const id = newId("artifactVersion");
  const put = k.kernel.blobs.put(bytes, matterId);
  const kind = o.kind ?? "agent_report";
  const v = k.kernel.db.get(`SELECT COALESCE(MAX(version), 0) + 1 AS n FROM artifact_versions WHERE matter_id = ? AND kind = ?`, [matterId, kind]).n;
  k.kernel.db.run(
    `INSERT INTO artifact_versions (artifact_version_id, tenant_id, matter_id, run_id, kind, version, baseline_id, audience, status, filename, sha256, storage_uri, open_items, manifest, created_by, lineage)
     VALUES (?,?,?,NULL,?,?,?,'internal','draft',?,?,?,'[]',?,?,?)`,
    [id, o.tenant, matterId, kind, v, o.baseline ?? null, o.filename ?? "答辩状.docx", sha256Hex(bytes), put.storage_uri, JSON.stringify(o.manifest ?? { tool: "docx.memo" }), o.user, o.lineage ?? "l1"],
  );
  return id;
}

export const blockWith = (page: any, t: string): any => {
  const b = page.blocks.find((x: any) => x.text.includes(t) || x.base.includes(t));
  if (!b) throw new Error(`找不到段落：${t}`);
  return b;
};
export async function until(f: () => Promise<boolean>, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) throw new Error("等待超时");
    await new Promise((r) => setTimeout(r, 30));
  }
}

/** 直接写事项记录用的依赖：本机设备的签名与律所根公钥（和内核里同一套）。 */
export function depsOf(k: Pick<TestKernel, "kernel" | "dir">, tenantId: string, userId: string): FlowDeps {
  const db = k.kernel.db;
  const dev = db.get<any>(`SELECT device_id, cert_json FROM devices WHERE member_id = ? AND role <> 'node' AND status = 'active' ORDER BY rowid DESC LIMIT 1`, [userId])!;
  const root = db.get<any>(`SELECT root_public_key_pem FROM firm_identity WHERE tenant_id = ?`, [tenantId])!;
  const signer = new SoftwareSigner(getDeviceKeys(join(k.dir, tenantId.replace(/^ten_/, ""), "keys")).signPrivateKeyPem);
  return { db, tenantId, keyctx: { device: { deviceId: dev.device_id, memberId: userId, cert: JSON.parse(dev.cert_json), signer }, firm: { rootPublicKeyPem: root.root_public_key_pem } } } as unknown as FlowDeps;
}
