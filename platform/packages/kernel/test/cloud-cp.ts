/**
 * 测试用“云端（含控制面）”（v9 阶段 6）：控制面 v0、订阅控制面的法律模型网关 v0 与检索服务 v0，都在测试进程内的回环端口上运行。
 * 内核按控制面形态配置：控制面地址与控制面公钥（产品随客户端构建固定）、网关与检索服务地址；席位令牌由控制面签发、内核续期。
 * 生产形态里三者在中软云端；这里只是部署形态的本机模拟，不是旁路。
 */
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { issueSeatToken } from "@zr-legal/seat-token";
import { publicKeyMap, signDeviceRequest } from "@zr-legal/firm-trust";
import { createControlPlane, devControlPlaneKeys, GatewayFeedSubscriber, type ControlPlane, type ControlPlaneOptions } from "@zr-legal/control-plane";
import { createLegalGateway, DEFAULT_ROUTES, httpLedger, LeaseQuota, memoryMeter, MockProvider, type MeterRecord } from "@zr-legal/legal-gateway";
import { createSearchService, MockSearchProvider, type SearchMeterRecord } from "@zr-legal/search-service";
import { createSupportApi, type SupportAccessRecord } from "@zr-legal/support-api";
import { createNotifyApi } from "@zr-legal/notify-api";
import { createRelayApi, relayControl, type RelayControl } from "@zr-legal/relay-api";
import type { OpsGuard, OpsRequestHeaders } from "@zr-legal/ops-auth";
import { devOpsRoster, fileOpsGuard } from "@zr-legal/ops-auth/testing";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeviceCertificate } from "@zr-legal/keys";

export interface CloudCp {
  /** 传给 makeKernel 的环境变量（控制面形态；不含席位令牌——由控制面签发）。 */
  env: Record<string, string>;
  cp: ControlPlane;
  base: string;
  model: MockProvider;
  search: MockSearchProvider;
  gatewayMeter: MeterRecord[];
  searchMeter: SearchMeterRecord[];
  feed: GatewayFeedSubscriber;
  /** 支持服务（第 9 批 S13；诊断包上传）：存储目录、访问审计与按人运营签名（v9.3 A-10，运营编号 op_9001）。 */
  support: { dir: string; base: string; access: SupportAccessRecord[]; opsHeaders(method: string, path: string): OpsRequestHeaders };
  /** 通知服务（第 10 批 S9；期限提醒）：存储目录与服务（用例可看云端保存了什么）。 */
  notify: { dir: string; base: string; server: ReturnType<typeof createNotifyApi>; setSkew(ms: number): void };
  /** 共享中继（第 11 批 S11；团队事项密文同步）：存储目录与服务（用例可看中继上保存了什么）。 */
  relay: { dir: string; base: string; server: ReturnType<typeof createRelayApi>; opsGuard: OpsGuard; opsHeaders(method: string, path: string): OpsRequestHeaders };
  /** 网关的额度租约（用例可 flush 后核对控制面账本）。 */
  quota: LeaseQuota;
  gatewayUrl: string;
  /** 直接向网关发请求用（模拟误配置或旧客户端）：用控制面的席位密钥签一枚席位令牌。 */
  seatFor(c: { tid: string; uid: string; sid: string; dev: string; aud?: string[] }): string;
  /** 以某台设备的身份向控制面发设备签名请求（模拟同事的客户端登记）。 */
  deviceCall(tid: string, device: { cert: DeviceCertificate; signPrivateKeyPem: string }, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }>;
  /**
   * 模拟控制面不可达（复核 S6-B32）：不可达期间直接断开连接；端口始终由控制面占着（不关闭再重新监听，避免被同时运行的其他测试占用）。
   */
  setControlPlaneAvailable(on: boolean): void;
  /**
   * 第 62 批：模拟旧云端（升级包还没部署、新客户端先发出去）——/v1/meta 只回第 61 批及以前的三个字段，/v1/auth/sms/send 为 404。
   */
  setLegacyCloud(on: boolean): void;
  close(): Promise<void>;
}

export async function startCloudCp(o: { tenant: string; edition?: "team" | "firm"; seats?: number; cp?: Partial<ControlPlaneOptions>; accountCa?: boolean; /** V55：false = 中继不按成员链核对（旧中继）——用例要验内核自己不信同事发来的内容时用；中继那一道有它自己的用例。 */ relayChain?: boolean }): Promise<CloudCp> {
  // 第 66 批（V40，D-292）：accountCa = 签名者带账号设备签发钥（个人账号新电脑直接登录）
  const keys = devControlPlaneKeys({ accountCa: o.accountCa === true });
  const serviceSecret = `svc-${Math.random().toString(36).slice(2)}`;
  const cp = createControlPlane({ ...(o.cp ?? {}), keys, serviceSecret });
  let available = true;
  let legacy = false;
  const handlers = cp.server.listeners("request") as ((req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void)[];
  cp.server.removeAllListeners("request");
  cp.server.on("request", (req, res) => {
    if (!available) {
      req.socket.destroy();
      return;
    }
    if (legacy && req.method === "GET" && req.url === "/v1/meta") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ api: "kwl-cp/2", min_client_version: null, registration: "open" }));
      return;
    }
    if (legacy && req.url === "/v1/auth/sms/send") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { code: "not_found", message: "没有这条路由" } }));
      return;
    }
    for (const h of handlers) h(req, res);
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  cp.ops.createTenant({ activationRequired: false, tid: o.tenant, edition: o.edition ?? "team", seats: o.seats ?? 10, allowanceUnits: 50_000_000 });

  const cpKeys = publicKeyMap(cp.publicKeys.envelope);
  const seatKeys = publicKeyMap(cp.publicKeys.seat);
  const feed = new GatewayFeedSubscriber({ url: `${base}/v1/feed/gateway`, serviceSecret, keys: cpKeys, minRefreshMs: 0 });
  const model = new MockProvider();
  const meter = memoryMeter();
  // 额度走控制面额度账本的租约（第 9 批 S3），与生产形态一致
  const quota = new LeaseQuota({ ledger: httpLedger({ baseUrl: base, serviceSecret }), holder: "gw-test", flushMs: 1_000 });
  const gateway: Server = createLegalGateway({ keys: seatKeys, provider: model, routes: DEFAULT_ROUTES, meter, quota, tenantConcurrency: 4, feed });
  const search = new MockSearchProvider();
  const searchMeter: SearchMeterRecord[] = [];
  const searchSvc: Server = createSearchService({ keys: seatKeys, provider: search, meter: { append: (r) => void searchMeter.push(r) }, feed });
  const supportDir = mkdtempSync(join(tmpdir(), "kwl-support-"));
  const supportAccess: SupportAccessRecord[] = [];
  // 运营按人鉴权（v9.3 A-10）：一位测试运营，签名各自绑定支持与中继
  const OPS = devOpsRoster([{ id: "op_9001", perms: ["support.read", "support.delete", "relay.reset", "tenant.purge"] }]);
  const opsGuardFor = (audience: "support" | "relay") => fileOpsGuard({ dir: mkdtempSync(join(tmpdir(), `kwl-${audience}-ops-`)), audience, roster: OPS.roster, rosterKeys: OPS.rosterKeys });
  const supportSvc = createSupportApi({ dir: supportDir, keys: seatKeys, feed, opsGuard: opsGuardFor("support"), accessLog: (r) => void supportAccess.push(r) });
  await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => searchSvc.listen(0, "127.0.0.1", () => r()));
  await new Promise<void>((r) => supportSvc.listen(0, "127.0.0.1", () => r()));
  // 通知服务（第 10 批 S9）
  const notifyDir = mkdtempSync(join(tmpdir(), "kwl-notify-"));
  // 通知服务的时钟可前拨（用例让提醒“到时”而不必等待）
  let notifySkew = 0;
  const notifySvc = createNotifyApi({ dir: notifyDir, keys: seatKeys, feed, now: () => Date.now() + notifySkew });
  await new Promise<void>((r) => notifySvc.listen(0, "127.0.0.1", () => r()));
  const notifyBase = `http://127.0.0.1:${(notifySvc.address() as AddressInfo).port}`;
  // 共享中继（第 11 批 S11）：按订阅核对律所策略（share_relay）
  const relayDir = mkdtempSync(join(tmpdir(), "kwl-relay-"));
  const relayOps = opsGuardFor("relay");
  if (o.relayChain === false) (feed as unknown as { teamTenant: () => boolean }).teamTenant = () => false;
  // 中继调控制面：删除执行后的报告走真的接口；“运营动手前先问”在这里一律放行——这些用例验的是律所电脑在重置、撤销之后怎么恢复，律所审批本身由控制面与中继的用例覆盖
  const control: RelayControl = { report: relayControl({ baseUrl: base, serviceSecret }).report, authorize: async () => ({ ok: true, confirmation_id: null }) };
  const relaySvc = createRelayApi({ dir: relayDir, keys: seatKeys, feed, opsGuard: relayOps, accessLog: () => {}, control, reportEveryMs: 200 });
  await new Promise<void>((r) => relaySvc.listen(0, "127.0.0.1", () => r()));
  const relayBase = `http://127.0.0.1:${(relaySvc.address() as AddressInfo).port}`;
  const supportBase = `http://127.0.0.1:${(supportSvc.address() as AddressInfo).port}`;
  const gatewayUrl = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
  return {
    env: {
      ZR_CONTROL_PLANE_BASE: base,
      ZR_CONTROL_PLANE_KEYS: JSON.stringify(cp.publicKeys.envelope),
      ZR_SEAT_KEYS: JSON.stringify(cp.publicKeys.seat),
      ZR_CONTROL_PLANE_SYNC_MS: "off",
      // 第 74 批（SR3-P1-1）：团队工作空间按设备登记上报的客户端版本签发凭据（缺省要求 0.13.0）；桌面端总会带 ZR_APP_VERSION，用例同样带上
      ZR_APP_VERSION: "0.13.0",
      ZR_GATEWAY_BASE: gatewayUrl,
      ZR_SEARCH_BASE: `http://127.0.0.1:${(searchSvc.address() as AddressInfo).port}/search`,
      ZR_SUPPORT_BASE: supportBase,
      ZR_NOTIFY_BASE: notifyBase,
      ZR_NOTIFY_POLL_MS: "off",
      ZR_RELAY_BASE: relayBase,
      ZR_RELAY_SYNC_MS: "off",
    },
    cp,
    base,
    model,
    search,
    gatewayMeter: (meter as unknown as { records: MeterRecord[] }).records,
    searchMeter,
    feed,
    quota,
    support: { dir: supportDir, base: supportBase, access: supportAccess, opsHeaders: (method, path) => OPS.sign("op_9001", "support", { method, path }) },
    notify: {
      dir: notifyDir,
      base: notifyBase,
      server: notifySvc,
      setSkew(ms) {
        notifySkew = ms;
      },
    },
    relay: { dir: relayDir, base: relayBase, server: relaySvc, opsGuard: relayOps, opsHeaders: (method, path) => OPS.sign("op_9001", "relay", { method, path }) },
    gatewayUrl,
    seatFor: (c) => issueSeatToken({ ...c, kid: keys.seat.kid }, keys.seat.privateKey),
    setControlPlaneAvailable(on) {
      available = on;
      if (!on) cp.server.closeAllConnections();
    },
    setLegacyCloud(on) {
      legacy = on;
    },
    async deviceCall(tid, device, method, path, body) {
      const raw = body === undefined ? "" : JSON.stringify(body);
      const h = signDeviceRequest({ method, path, body: raw, tid, deviceId: device.cert.deviceId, signPrivateKeyPem: device.signPrivateKeyPem });
      const r = await fetch(`${base}${path}`, { method, headers: { ...h, ...(raw ? { "content-type": "application/json" } : {}) }, ...(raw ? { body: raw } : {}) });
      return { status: r.status, json: await r.json() };
    },
    async close() {
      feed.stop();
      await quota.close().catch(() => {});
      for (const s of [cp.server, gateway, searchSvc, supportSvc, notifySvc, relaySvc]) {
        s.closeAllConnections();
        await new Promise<void>((r) => s.close(() => r()));
      }
    },
  };
}
