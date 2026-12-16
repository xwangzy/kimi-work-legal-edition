/**
 * 网关订阅器（云端服务用，不在律师电脑上：法律模型网关、检索服务；v9 第 04 篇 §5.2；第 02 篇 §9.2 ⑤ 能力网关“二次检查”、§9.13 撤权）。
 *
 * 定时向控制面取签名的订阅（吊销集、事项匿名摘要、律所策略中网关执行的项），按固定的控制面公钥验信封；
 * 版本只进不退（回放的旧订阅不能撤回吊销）；取不到时保留上一份（控制面不可达时网关继续按已知吊销集与摘要工作，第 02 篇 §10）。
 * 订阅内容只有匿名编号与属性——不含事项名称与任何客户内容。
 */
import type { KeyObject } from "node:crypto";
import { isConfirmedMatterAction, openEnvelope, validateSummary, type AnonMatterSummary, type ConfirmedMatterAction, type FeedDevice, type GatewayFeedBody, type GatewayFeedView } from "@zr-legal/firm-trust";


export interface FeedSubscriberOptions {
  /** 控制面订阅地址（…/v1/feed/gateway）。 */
  url: string;
  serviceSecret: string;
  /** 控制面信封公钥（随服务部署固定）。 */
  keys: ReadonlyMap<string, KeyObject>;
  fetchImpl?: typeof fetch;
  /** 按需刷新的最小间隔（缺省 1 秒）。 */
  minRefreshMs?: number;
  timeoutMs?: number;
  /** 放宽类判定要求订阅在这么久之内成功取得过（缺省 10 分钟；复核 S9B-07）。 */
  maxStaleMs?: number;
}

export class GatewayFeedSubscriber implements GatewayFeedView {
  private readonly o: FeedSubscriberOptions;
  private version = 0;
  private revDevices = new Set<string>();
  private revSeats = new Set<string>();
  private matters = new Map<string, AnonMatterSummary>();
  private policies = new Map<string, "deny" | "allow">();
  private supportUpload = new Set<string>();
  private shareRelay = new Set<string>();
  /** 暂停的设备（第 44 批）：每份订阅整体替换（不粘滞：重新登录即移出）。 */
  private suspended = new Set<string>();
  private credentialCutoffs = new Map<string, number>();
  /** 第 74 批（D-315）：离开团队的成员（租户 + 成员编号）；每份订阅整体替换（重新启用即撤出）。 */
  private departed = new Set<string>();
  /** V55：团队清单、律所根、设备目录、删除确认、不使用 AI 的事项、要求成员链的团队——每份订阅整体替换。 */
  private teams: Set<string> | null = null;
  private roots = new Map<string, string>();
  private devs = new Map<string, FeedDevice>();
  private devKeys = new Map<string, string | null>();
  private confirmations = new Map<string, ConfirmedMatterAction>();
  private aiBlocked = new Set<string>();
  private chainRequired = new Set<string>();
  private isolated = new Map<string, { allowed: ReadonlySet<string>; released_by: string | null }>();
  private lastOkAt = 0;
  private lastFetch = 0;
  private inflight: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** 统计（运维）：成功、失败、拒收（信封无效或版本回退）、丢弃的不合法摘要条目。 */
  readonly stats = { ok: 0, failed: 0, rejected: 0, droppedSummaries: 0 };

  constructor(o: FeedSubscriberOptions) {
    this.o = o;
  }

  ready(): boolean {
    return this.version > 0;
  }

  get currentVersion(): number {
    return this.version;
  }

  revokedDevice(tid: string, deviceId: string): boolean {
    return this.revDevices.has(`${tid}\u0000${deviceId}`);
  }

  revokedSeat(seatId: string): boolean {
    return this.revSeats.has(seatId);
  }

  suspendedDevice(tid: string, deviceId: string): boolean {
    return this.suspended.has(`${tid}\u0000${deviceId}`);
  }

  staleDeviceCredential(tid: string, deviceId: string, issuedAt: number): boolean {
    const cutoff = this.credentialCutoffs.get(`${tid}\u0000${deviceId}`);
    return cutoff !== undefined && (!Number.isSafeInteger(issuedAt) || issuedAt < cutoff);
  }

  /** 订阅此刻是否新鲜（最近一次成功取得在 maxStaleMs 之内，缺省 10 分钟）。 */
  fresh(): boolean {
    return this.lastOkAt !== 0 && Date.now() - this.lastOkAt <= (this.o.maxStaleMs ?? 10 * 60_000);
  }

  /**
   * 第 74 批（D-315）：这位成员已离开团队（中继据此开放接手控制——放宽类判定，与 shareRelayAllowed 同一新鲜度要求：订阅过旧即按“没离开”）。
   */
  departedMember(tid: string, uid: string): boolean {
    if (!this.fresh()) return false;
    return this.departed.has(`${tid}\u0000${uid}`);
  }

  governanceKnown(): boolean {
    return this.teams !== null;
  }
  teamTenant(tid: string): boolean {
    return this.teams?.has(tid) ?? false;
  }
  firmRoot(tid: string): string | null {
    return this.roots.get(tid) ?? null;
  }
  feedDevice(tid: string, deviceId: string): FeedDevice | null {
    return this.devs.get(`${tid}\u0000${deviceId}`) ?? null;
  }
  deviceListed(tid: string, deviceId: string, uid: string, signPub: string): boolean {
    return this.devKeys.has([tid, deviceId, uid, signPub.trim()].join("\u0000"));
  }
  keyRetiredAt(tid: string, deviceId: string, uid: string, signPub: string): string | null {
    return this.devKeys.get([tid, deviceId, uid, signPub.trim()].join("\u0000")) ?? null;
  }
  /** 放行类：订阅不新鲜即不给（控制面撤不回一张旧确认，也不能让断网的中继凭旧确认一直删）。 */
  deleteConfirmation(tid: string, matterId: string, now: number): ConfirmedMatterAction | null {
    if (!this.fresh()) return null;
    const c = this.confirmations.get(`${tid}\u0000${matterId}`);
    return c && Date.parse(c.expires_at) > now ? c : null;
  }
  aiBlockedMatter(tid: string, anon: string): boolean {
    return this.aiBlocked.has(`${tid}\u0000${anon}`);
  }
  isolatedMatter(tid: string, matterId: string): { allowed: ReadonlySet<string>; released_by: string | null } | null {
    return this.isolated.get(`${tid}\u0000${matterId}`) ?? null;
  }
  memberChainRequired(tid: string): boolean {
    return this.chainRequired.has(tid);
  }

  matter(tid: string, anon: string): AnonMatterSummary | null {
    return this.matters.get(`${tid}\u0000${anon}`) ?? null;
  }

  /** 只有新鲜的律所策略可以放开敏感资料经标准模型端点处理。 */
  l3aStandardAllowed(tid: string): boolean {
    return this.fresh() && this.policies.get(tid) === "allow";
  }

  /**
   * 放宽类判定要求订阅新鲜（复核 S9B-07）：最近一次成功取得订阅超过 maxStaleMs（缺省 10 分钟）即按不允许——
   * 律所关闭开关后，支持服务与控制面之间网络中断也不会无限期按旧订阅放行。
   */
  supportUploadAllowed(tid: string): boolean {
    return this.fresh() && this.supportUpload.has(tid);
  }

  /** 律所是否允许经共享中继同步（第 11 批 S11）：与诊断包上传同一新鲜度要求（放宽类判定，订阅过旧即按不允许）。 */
  shareRelayAllowed(tid: string): boolean {
    return this.fresh() && this.shareRelay.has(tid);
  }

  /** 最近一次成功取得并接受订阅的时刻（毫秒；0 = 从未）。 */
  get lastOk(): number {
    return this.lastOkAt;
  }

  refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (Date.now() - this.lastFetch < (this.o.minRefreshMs ?? 1000)) return Promise.resolve();
    this.inflight = this.fetchOnce().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async fetchOnce(): Promise<void> {
    this.lastFetch = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), this.o.timeoutMs ?? 10_000);
    try {
      const r = await (this.o.fetchImpl ?? globalThis.fetch)(this.o.url, { headers: { authorization: `Bearer ${this.o.serviceSecret}` }, signal: ac.signal, redirect: "error" });
      if (!r.ok) {
        this.stats.failed += 1;
        return;
      }
      const env = (await r.json()) as unknown;
      const opened = openEnvelope<GatewayFeedBody>(env, "kwl-gateway-feed", this.o.keys);
      const b = opened.ok ? opened.body : null;
      if (!b || !Number.isSafeInteger(b.version) || b.version < this.version || !Array.isArray(b.revoked_devices) || !Array.isArray(b.revoked_seats) || !Array.isArray(b.matters) || !Array.isArray(b.policies)) {
        this.stats.rejected += 1;
        return;
      }
      // 吊销只增不减（与客户端同一粘滞语义；按租户区分——复核 S6-A08）；摘要与策略按最新一份替换
      for (const d of b.revoked_devices) if (d && typeof d.tid === "string" && typeof d.device_id === "string") this.revDevices.add(`${d.tid}\u0000${d.device_id}`);
      for (const s of b.revoked_seats) this.revSeats.add(String(s));
      for (const d of Array.isArray(b.device_credential_cutoffs) ? b.device_credential_cutoffs : []) {
        if (!d || typeof d.tid !== "string" || typeof d.device_id !== "string" || !Number.isSafeInteger(d.min_iat) || d.min_iat < 1) continue;
        const key = `${d.tid}\u0000${d.device_id}`;
        this.credentialCutoffs.set(key, Math.max(this.credentialCutoffs.get(key) ?? 0, d.min_iat));
      }
      const matters = new Map<string, AnonMatterSummary>();
      // 摘要逐条按格式校验（复核 S6-B19）：不合法的丢弃（网关对未知事项按请求头检查，不会因此放宽）
      for (const m of b.matters) {
        const tid = (m as { tid?: unknown } | null)?.tid;
        const { tid: _t, ...rest } = (m ?? {}) as unknown as Record<string, unknown>;
        void _t;
        const v = validateSummary(rest);
        if (typeof tid !== "string" || !v.ok) {
          this.stats.droppedSummaries += 1;
          continue;
        }
        matters.set(`${tid}\u0000${v.value.anon}`, v.value);
      }
      this.matters = matters;
      const policies = new Map<string, "deny" | "allow">();
      const supportUpload = new Set<string>();
      const shareRelay = new Set<string>();
      for (const p of b.policies) {
        if (!p || typeof p.tid !== "string") continue;
        policies.set(p.tid, p.l3a_standard_model === "allow" ? "allow" : "deny");
        if (p.support_upload === "allow") supportUpload.add(p.tid);
        if (p.share_relay === "allow") shareRelay.add(p.tid);
      }
      this.policies = policies;
      const suspended = new Set<string>();
      for (const d of Array.isArray(b.suspended_devices) ? b.suspended_devices : []) if (d && typeof d.tid === "string" && typeof d.device_id === "string") suspended.add(`${d.tid}\u0000${d.device_id}`);
      this.suspended = suspended;
      const departed = new Set<string>();
      for (const d of Array.isArray(b.departed_members) ? b.departed_members : []) if (d && typeof d.tid === "string" && typeof d.uid === "string") departed.add(`${d.tid}\u0000${d.uid}`);
      this.departed = departed;
      this.teams = Array.isArray(b.team_tenants) ? new Set(b.team_tenants.filter((x) => typeof x === "string")) : null;
      this.roots = new Map((Array.isArray(b.firm_roots) ? b.firm_roots : []).filter((x) => x && typeof x.tid === "string" && typeof x.pem === "string").map((x) => [x.tid, x.pem]));
      const devs = new Map<string, FeedDevice>();
      const devKeys = new Map<string, string | null>();
      for (const d of Array.isArray(b.devices) ? b.devices : []) {
        if (!d || typeof d.tid !== "string" || typeof d.device_id !== "string" || typeof d.uid !== "string" || typeof d.sign_pub !== "string") continue;
        const key = [d.tid, d.device_id, d.uid, d.sign_pub.trim()].join("\u0000");
        // 换下来又换回去的钥：有一条是现行的就算现行
        if (!d.old || devKeys.get(key) !== null || !devKeys.has(key)) devKeys.set(key, d.old && typeof d.old_at === "string" ? d.old_at : null);
        if (!d.old) devs.set(`${d.tid}\u0000${d.device_id}`, d);
      }
      this.devs = devs;
      this.devKeys = devKeys;
      const confirmations = new Map<string, ConfirmedMatterAction>();
      for (const c of Array.isArray(b.matter_confirmations) ? b.matter_confirmations : []) if (c && typeof c.tid === "string" && isConfirmedMatterAction(c) && c.action === "delete") confirmations.set(`${c.tid}\u0000${c.matter_id}`, c);
      this.confirmations = confirmations;
      this.aiBlocked = new Set((Array.isArray(b.ai_blocked_matters) ? b.ai_blocked_matters : []).filter((x) => x && typeof x.tid === "string" && typeof x.anon === "string").map((x) => `${x.tid}\u0000${x.anon}`));
      this.isolated = new Map((Array.isArray(b.isolated_matters) ? b.isolated_matters : []).filter((x) => x && typeof x.tid === "string" && typeof x.matter_id === "string" && Array.isArray(x.allowed)).map((x) => [`${x.tid}\u0000${x.matter_id}`, { allowed: new Set(x.allowed), released_by: typeof x.released_by === "string" ? x.released_by : null }]));
      this.chainRequired = new Set((Array.isArray(b.member_chain_required) ? b.member_chain_required : []).filter((x) => typeof x === "string"));
      this.supportUpload = supportUpload;
      this.shareRelay = shareRelay;
      this.lastOkAt = Date.now();
      this.version = b.version;
      this.stats.ok += 1;
    } catch {
      this.stats.failed += 1;
    } finally {
      clearTimeout(timer);
    }
  }

  start(intervalMs = 30_000): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => {
      this.lastFetch = 0;
      void this.refresh();
    }, Math.max(1000, intervalMs));
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
