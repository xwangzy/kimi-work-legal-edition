/** 测试用：真实控制面（账号体系）上的一支团队——管理员开团队、同事凭邀请加入、管理员逐台确认电脑。用例只写要验的事。 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { exportRootBackup } from "./helpers.ts";
import { createKernel, type Kernel } from "../src/index.ts";
import type { ProfileHandoff } from "../src/profiles.ts";

const PW = "Lawyer2026secure";
export const call = (k: Kernel, m: string, p?: unknown) => k.invoke(m, p) as Promise<any>;
const next = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((r) => k.onBroadcast((m) => m.type === type && r(m)));

export interface Member {
  dir: string;
  k: Kernel;
  uid: string;
  name: string;
}
export class TeamCloud {
  cloud: CloudCp;
  seed: string;
  admin!: Member;
  private open: Kernel[] = [];
  private constructor(cloud: CloudCp, seed: string) {
    this.cloud = cloud;
    this.seed = seed;
  }
  static async start(seed: string, o: { cp?: Record<string, unknown> } = {}): Promise<TeamCloud> {
    const t = new TeamCloud(await startCloudCp({ tenant: `${seed}seed`, accountCa: true, ...(o.cp ? { cp: o.cp } : {}) }), seed);
    const dir = mkdtempSync(join(tmpdir(), `kwl-${seed}-admin-`));
    const k = await t.register(dir, "admin", "管理员甲");
    assert.equal((await call(k, "workspace.upgrade", { name: "演示律师事务所" })).ok, true);
    await exportRootBackup(k);
    assert.equal((await call(k, "firm_policy.share_relay_enable")).published, true);
    t.admin = { dir, k, uid: k.identity.userId, name: "管理员甲" };
    return t;
  }
  get tenant(): any {
    return this.cloud.cp.ops.tenant(this.admin.k.identity.tenantId)!;
  }
  async boot(dir: string, o: { keySlot?: "legacy" | "pending" | "profile"; handoff?: unknown } = {}): Promise<Kernel> {
    const env: Record<string, string | undefined> = { ...process.env, ...this.cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_RELAY_SYNC_MS: "off", ZR_BACKUP_TIMER: "off", ZR_SESSION_CHECK_MS: "off", ZR_MODEL_CATALOG_MS: "off", ZR_RELAY_PROBE_MS: "0", ZR_HANDOVER_REPORT_MS: "off" };
    for (const x of ["ZR_FIRM_SLUG", "ZR_USER_SLUG", "ZR_SEAT_TOKEN"]) delete env[x];
    const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv, ...(o.keySlot ? { keySlot: o.keySlot } : {}), ...(o.handoff ? { handoff: o.handoff } : {}) });
    this.open.push(k);
    return k;
  }
  async shut(k: Kernel): Promise<void> {
    await k.close();
    this.open.splice(this.open.indexOf(k), 1);
  }
  private async register(dir: string, mail: string, name: string): Promise<Kernel> {
    let k = await this.boot(dir);
    const r = next(k, "kernel.restart_for_identity");
    await call(k, "account.register", { email: `${mail}-${this.seed}@example.cn`, password: PW, name });
    await r;
    await this.shut(k);
    k = await this.boot(dir);
    assert.equal((await call(k, "control_plane.sync")).report.steps.seat, "accepted");
    return k;
  }
  /** 加入团队；confirm = 管理员确认这台电脑（换成律所根签的证书，能收团队共享事项）。 */
  async join(mail: string, name: string, role: "partner" | "lawyer" | "assistant" = "lawyer", confirm = true): Promise<Member> {
    const inv = await call(this.admin.k, "team.invites.create", { name, role });
    const dir = mkdtempSync(join(tmpdir(), `kwl-${this.seed}-${mail}-`));
    let k = await this.register(dir, mail, name);
    const sw = next(k, "kernel.switch_profile");
    await call(k, "teams.join", { code: inv.code });
    const h = (await sw).handoff as ProfileHandoff;
    await this.shut(k);
    k = await this.boot(dir, { keySlot: "pending", handoff: h });
    await next(k, "kernel.restart_for_identity");
    await this.shut(k);
    k = await this.boot(dir, { keySlot: "profile" });
    assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
    if (confirm) k = await this.confirm(dir, k);
    return { dir, k, uid: k.identity.userId, name };
  }
  async confirm(dir: string, k: Kernel): Promise<Kernel> {
    const rq = await call(k, "team.deviceShare.request");
    assert.equal(rq.state, "pending", JSON.stringify(rq));
    await this.shut(k);
    await call(this.admin.k, "control_plane.sync");
    await call(this.admin.k, "members.list");
    assert.equal((await call(this.admin.k, "members.approve", { join_request_id: rq.request_id, check_code: rq.check_code, verified_how: "in_person" })).ok, true);
    k = await this.boot(dir, { keySlot: "profile" });
    const r = next(k, "kernel.restart_for_identity");
    await call(k, "control_plane.sync");
    await r;
    await this.shut(k);
    k = await this.boot(dir, { keySlot: "profile" });
    assert.equal((await call(k, "control_plane.sync")).report.steps.register, "ok");
    return k;
  }
  async syncAll(...ms: Member[]): Promise<void> {
    await this.cloud.feed.refresh();
    for (const m of ms) await call(m.k, "control_plane.sync");
    await this.cloud.feed.refresh();
    for (const m of ms) await call(m.k, "team.roster");
  }
  /** 任命风控：直接写控制面状态（两人任命的控制台流程由控制面自己的用例覆盖；这里要验的是内核收到之后怎么用）。 */
  appointRisk(uid: string, by: string, confirmedBy: string): void {
    const t = this.tenant;
    t.governance = { ...(t.governance ?? {}), risk: [...(t.governance?.risk ?? []), { uid, appointed_by: by, confirmed_by: confirmedBy, at: new Date().toISOString() }] };
  }
  async close(): Promise<void> {
    for (const k of this.open) await k.close().catch(() => {});
    await this.cloud.close();
  }
}
