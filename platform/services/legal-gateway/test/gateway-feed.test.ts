/**
 * 网关按控制面订阅做二次检查（v9 阶段 6；第 04 篇 §5.2“事项匿名摘要用于二次检查（L3b 拒绝、端点许可、密级）”；收敛偏离 D-20）：
 * - 已知事项：自报级别低于摘要即拒绝；L3b/L4、非标准端点、依据未齐备、律所未放开的 L3a 一律拒绝；自报级别更严时按更严的判；
 * - 摘要尚未到达的事项：按请求头自报检查（控制面不可达时推理照常，第 02 篇 §10），计量记“缺摘要”供事后异常检测；
 * - 订阅的吊销集：设备、席位在线即拒绝；无事项问答路由不受摘要影响。
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import type { AnonMatterSummary, GatewayFeedView } from "@zr-legal/firm-trust";
import { createLegalGateway, DEFAULT_ROUTES, memoryMeter, MockProvider, type MeterRecord } from "../src/index.ts";

describe("网关二次检查（控制面订阅）", () => {
  const { privateKey, publicKey } = devSeatKeyPair();
  const keys = new Map([["k1", publicKey]]);
  const seat = (dev = "d1", sid = "s1") => issueSeatToken({ tid: "t1", uid: "u1", sid, dev, kid: "k1" }, privateKey);
  const matters = new Map<string, AnonMatterSummary>();
  let l3a = false;
  let refreshes = 0;
  /** 刷新时要应用的新摘要（模拟控制面已收到客户端推送、本地订阅还没到下一轮） */
  let onRefresh: (() => void) | null = null;
  const feed: GatewayFeedView = {
    ready: () => true,
    revokedDevice: (tid, d) => tid === "t1" && d === "lost-laptop",
    revokedSeat: (s) => s === "s-gone",
    matter: (tid, anon) => (tid === "t1" ? (matters.get(anon) ?? null) : null),
    l3aStandardAllowed: () => l3a,
    refresh: async () => {
      refreshes += 1;
      onRefresh?.();
      onRefresh = null;
    },
  };
  const sum = (anon: string, o: Partial<AnonMatterSummary> = {}): AnonMatterSummary => ({ anon, level: "L2", endpoint: "standard", basis_complete: true, version: 1, updated_at: new Date().toISOString(), ...o });
  const provider = new MockProvider();
  const meter = memoryMeter();
  const records = (meter as unknown as { records: MeterRecord[] }).records;
  let server: Server;
  let base = "";
  before(async () => {
    server = createLegalGateway({ keys, provider, routes: DEFAULT_ROUTES, meter, budgets: new Map([["t1", 1_000_000]]), feed });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.close();
  });
  const chat = async (anon: string, level: string, token = seat(), path = "/v1/chat/completions") => {
    const r = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-kwl-anon-matter": anon, "x-kwl-data-level": level },
      body: JSON.stringify({ model: "legal/k3", messages: [{ role: "user", content: "测试" }] }),
    });
    const body = (await r.json()) as { error?: { code: string } };
    return { status: r.status, code: body.error?.code ?? null };
  };

  test("已知事项：按摘要判定——L3b、非标准端点、依据未齐备、律所未放开的 L3a 拒绝；自报级别低于摘要拒绝", async () => {
    matters.set("m-l3b", sum("m-l3b", { level: "L3b", endpoint: "private" }));
    matters.set("m-priv", sum("m-priv", { endpoint: "private" }));
    matters.set("m-basis", sum("m-basis", { basis_complete: false }));
    matters.set("m-l3a", sum("m-l3a", { level: "L3a" }));
    matters.set("m-ok", sum("m-ok"));
    const n = provider.seen.length;
    assert.deepEqual(await chat("m-l3b", "L2"), { status: 403, code: "data_level_mismatch" });
    assert.deepEqual(await chat("m-priv", "L2"), { status: 403, code: "endpoint_not_permitted" });
    assert.deepEqual(await chat("m-basis", "L2"), { status: 403, code: "basis_incomplete" });
    assert.deepEqual(await chat("m-l3a", "L3a"), { status: 403, code: "l3a_not_permitted" });
    assert.deepEqual(await chat("m-l3a", "L2"), { status: 403, code: "data_level_mismatch" });
    assert.equal(provider.seen.length, n, "被拒绝的请求不到达上游");
    l3a = true;
    assert.equal((await chat("m-l3a", "L3a")).status, 200, "律所放开后 L3a 经标准端点可用");
    l3a = false;
    assert.equal((await chat("m-ok", "L2")).status, 200);
    assert.equal(records.filter((r) => r.kind === "reserve").at(-1)?.reason, null);
    // 自报更严（摘要尚未更新到新的更严级别）：按更严的判
    assert.deepEqual(await chat("m-ok", "L3a"), { status: 403, code: "l3a_not_permitted" });
  });

  test("第 46 批：本地摘要是旧的（律师刚确认四项依据就发起）——拒绝前即时刷新一次订阅，拿到新摘要即放行；刷新后仍未齐备才拒绝", async () => {
    matters.set("m-fresh", sum("m-fresh", { basis_complete: false }));
    onRefresh = () => matters.set("m-fresh", sum("m-fresh", { basis_complete: true, version: 2 }));
    const before = refreshes;
    assert.equal((await chat("m-fresh", "L2")).status, 200, "刷新拿到新摘要后放行");
    assert.equal(refreshes, before + 1);
    // 端点刚改回标准端点：同样即时刷新
    matters.set("m-ep", sum("m-ep", { endpoint: "private" }));
    onRefresh = () => matters.set("m-ep", sum("m-ep", { version: 2 }));
    assert.equal((await chat("m-ep", "L2")).status, 200);
    // 刷新后仍未齐备：照常拒绝
    matters.set("m-still", sum("m-still", { basis_complete: false }));
    assert.deepEqual(await chat("m-still", "L2"), { status: 403, code: "basis_incomplete" });
    // 摘要齐备的正常请求不触发刷新
    const n = refreshes;
    assert.equal((await chat("m-ok", "L2")).status, 200);
    assert.equal(refreshes, n);
  });

  test("摘要尚未到达：按请求头自报检查并记“缺摘要”；未知事项先按需刷新一次；律所未放开时自报 L3a 照常拒绝（复核 S6-A07）", async () => {
    const r0 = refreshes;
    assert.equal((await chat("m-unknown", "L2")).status, 200);
    assert.ok(refreshes > r0, "未知事项先刷新订阅");
    assert.equal(records.filter((r) => r.kind === "reserve").at(-1)?.reason, "summary_missing_header_checked");
    assert.deepEqual(await chat("m-unknown", "L3b"), { status: 403, code: "data_level_not_allowed" });
    l3a = false;
    assert.deepEqual(await chat("m-unknown", "L3a"), { status: 403, code: "l3a_not_permitted" });
  });

  test("摘要的级别不认识即拒绝（纵深防御，复核 S6-B19）", async () => {
    matters.set("m-bad", { ...sum("m-bad"), level: "L9" as never });
    assert.deepEqual(await chat("m-bad", "L2"), { status: 403, code: "summary_invalid" });
  });

  test("订阅的吊销集按租户区分：设备、席位在线即拒绝；无事项问答路由不看事项摘要", async () => {
    assert.deepEqual(await chat("m-ok", "L2", seat("lost-laptop")), { status: 401, code: "seat_device_revoked" });
    const other = issueSeatToken({ tid: "t2", uid: "u2", sid: "s-t2", dev: "lost-laptop", kid: "k1" }, privateKey);
    assert.notEqual((await chat("m-ok", "L2", other)).code, "seat_device_revoked", "他所同编号设备不受本所吊销影响（复核 S6-A08）");
    assert.deepEqual(await chat("m-ok", "L2", seat("d1", "s-gone")), { status: 401, code: "seat_seat_revoked" });
    assert.equal((await chat("qa", "L1", seat(), "/v1/qa/chat/completions")).status, 200);
  });
});

/**
 * 第 76 批（身份认证接手）：
 * - 网关没有控制面订阅时，不能确认律所当前放开了 L3a，自报 L3a 一律拒绝（失败即关闭）；L2 照常；
 * - 设备凭据经短信恢复轮换后，签发早于轮换下限的旧席位令牌在线即拒绝（seat_credential_rotated）；
 * - 律所刚放开 L3a、本地订阅还没到下一轮：先即时刷新一次再判，不误拒。
 */
describe("网关：L3a 失败即关闭与设备凭据轮换（第 76 批）", () => {
  const { privateKey, publicKey } = devSeatKeyPair();
  const keys = new Map([["k1", publicKey]]);
  const start = async (feed?: GatewayFeedView) => {
    const server = createLegalGateway({ keys, provider: new MockProvider(), routes: DEFAULT_ROUTES, meter: memoryMeter(), budgets: new Map([["t1", 1_000_000]]), ...(feed ? { feed } : {}) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  const chat = async (base: string, level: string, token: string) => {
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-kwl-anon-matter": "m-1", "x-kwl-data-level": level },
      body: JSON.stringify({ model: "legal/k3", messages: [{ role: "user", content: "测试" }] }),
    });
    const body = (await r.json()) as { error?: { code: string } };
    return { status: r.status, code: body.error?.code ?? null };
  };

  test("没有订阅：自报 L3a 拒绝，L2 照常", async () => {
    const { server, base } = await start();
    try {
      const token = issueSeatToken({ tid: "t1", uid: "u1", sid: "s1", dev: "d1", kid: "k1" }, privateKey);
      assert.deepEqual(await chat(base, "L3a", token), { status: 403, code: "l3a_not_permitted" });
      assert.equal((await chat(base, "L2", token)).status, 200);
    } finally {
      server.close();
    }
  });

  test("凭据轮换后旧席位令牌拒绝，新令牌放行；律所刚放开 L3a 时先刷新再判", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    let allowed = false;
    let refreshes = 0;
    const feed: GatewayFeedView = {
      ready: () => true,
      revokedDevice: () => false,
      revokedSeat: () => false,
      staleDeviceCredential: (tid, dev, iat) => tid === "t1" && dev === "d1" && iat < nowSec,
      matter: (tid, anon) => (tid === "t1" ? { anon, level: "L3a", endpoint: "standard", basis_complete: true, version: 1, updated_at: new Date().toISOString() } : null),
      l3aStandardAllowed: () => allowed,
      refresh: async () => {
        refreshes += 1;
        allowed = true;
      },
    };
    const { server, base } = await start(feed);
    try {
      const old = issueSeatToken({ tid: "t1", uid: "u1", sid: "s1", dev: "d1", kid: "k1" }, privateKey, undefined, (nowSec - 120) * 1000);
      assert.deepEqual(await chat(base, "L2", old), { status: 401, code: "seat_credential_rotated" });
      const fresh = issueSeatToken({ tid: "t1", uid: "u1", sid: "s2", dev: "d1", kid: "k1" }, privateKey, undefined, nowSec * 1000);
      assert.equal((await chat(base, "L3a", fresh)).status, 200, "刷新后律所已放开，不误拒");
      assert.equal(refreshes, 1);
    } finally {
      server.close();
    }
  });
});
