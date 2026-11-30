/**
 * 第 74 批（V48）修复 FX7 · QB-5（P1，10-真实端到端验收-B.md 缺陷表、B5-①、B8）：控制台给成员分配席位后，成员最长约 1 小时用不了 AI。
 *
 * 根因（内核这一半）：没有席位的电脑每次同步（定时 10 分钟一次，打开团队页时每 60 秒一次，账号操作后还有）都去取席位令牌、每次都被拒；
 * 控制面把这些拒绝也算进“每台电脑每整点小时 12 次”的签发限额（控制面那一半见 services/control-plane/test/b74-seat-wait-founder.test.ts），
 * 等席位的电脑很快被限流，分到席位后要等到下一个整点；期间问答写“登录已失效……请重新登录”，与事实不符。
 *
 *  W1 登记答复说这名成员没有席位 → 同步不再去取席位令牌（一次都不请求），seat 一步记 no_seat，并按退避排下一次只取席位的重试。
 *  W2 签发被限流（429 + retry_after_s）→ 到控制面给的时刻之前不再请求；到时刻后再取即签出。
 *  W3 名单显示“有名额”、问答时本机没有席位令牌 → seatHint 立即只取一次席位（节流 10 秒），等它取完再发问答。
 *  W4 定时同步开着时，没有名额按退避自动再看（用例把间隔调到几十毫秒）：名额分到后不用任何操作即取得席位令牌，onSynced 回调照常。
 *  W5 文案：没有名额写“还没有分到名额：请团队管理员在 设置 → 团队 里分配”、被限流写“请求太频繁，稍后自动重试”，都不再写“登录已失效”；
 *     网关答会话失效（seat_session_inactive）仍是登录的事。
 *  W6 真实控制面 + 内核：没有名额时问答如实说明、不发出请求；释放别人的名额后再问一次，问答前即取到席位令牌、答出。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-seat-wait-secret-0123456789abcdef";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { SoftwareSigner } from "@zr-legal/keys";
import { ControlPlaneClient, SEAT_WAIT_RETRY_MS, type SyncReport } from "../src/control-plane/client.ts";
import { SEAT_NONE_REASON, SEAT_RATE_LIMITED_REASON, seatBlockReason, seatQaReason } from "../src/account-session.ts";
import { qaFailureText } from "../src/services/qa-chat.ts";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";

/** 只实现同步用到的那几项的治理替身：席位令牌存在内存里。 */
function fakeGov() {
  let token: string | null = null;
  const ok = () => ({ accepted: true, changed: false });
  return {
    get token() {
      return token;
    },
    exitMode: () => null,
    seatInfo: () => ({ sid: token ? "seat_1" : null, expires_at: null, renew_due: !token }),
    seatToken: () => token,
    applyLicense: ok,
    applySalt: ok,
    applyDirectory: ok,
    applyPolicy: ok,
    applyConnectors: ok,
    applySeatToken: (t: string) => {
      token = t;
      return { accepted: true, changed: true };
    },
    seatRevokedByControlPlane: () => {
      token = null;
    },
    pendingActions: () => [],
    pendingSeatReleases: () => [],
    markActionResult: () => undefined,
    markSeatRelease: () => undefined,
    pendingSummaries: () => [],
    markSummaryPushed: () => undefined,
    alert: () => undefined,
    applyRevocationNotice: ok,
  };
}

/** 替身控制面：按路径答复，记下每个请求的路径。 */
function fakeCloud() {
  const st = { seat: null as string | null, rateLimitedFor: 0, paths: [] as string[] };
  const relay = async (req: { method: string; path: string }) => {
    st.paths.push(req.path);
    const json = (status: number, body: unknown) => ({ ok: true as const, status, body: JSON.stringify(body) });
    if (req.path === "/v1/devices/register") return json(200, { ok: true, directory_version: 1, seat: st.seat });
    if (req.path === "/v1/seat-token") {
      if (st.rateLimitedFor > 0) return json(429, { error: { code: "rate_limited", message: "签发过于频繁，请稍后再试", retry_after_s: st.rateLimitedFor }, retry_after_s: st.rateLimitedFor });
      if (!st.seat) return json(402, { error: { code: "no_seat", message: "该成员没有席位" } });
      return json(200, { token: `tok_${st.paths.length}` });
    }
    return json(200, {});
  };
  return { st, relay, seatCalls: () => st.paths.filter((p) => p === "/v1/seat-token").length };
}

function client(o: { now?: () => number; onSynced?: (r: SyncReport) => void; seatWaitRetryMs?: number[] } = {}) {
  const gov = fakeGov();
  const cloud = fakeCloud();
  const cp = new ControlPlaneClient({
    gov: gov as never,
    relay: cloud.relay as never,
    tenantId: "ten_fx7k",
    device: { deviceId: "dev_fx7k_a", cert: {} as never, signer: new SoftwareSigner(generateKeyPairSync("ed25519").privateKey) as never },
    firstSyncRetryMs: [],
    ...(o.now ? { now: o.now } : {}),
    ...(o.onSynced ? { onSynced: o.onSynced } : {}),
    ...(o.seatWaitRetryMs ? { seatWaitRetryMs: o.seatWaitRetryMs } : {}),
  });
  return { cp, gov, cloud };
}

test("W1：登记答复说没有席位 → 同步一次都不去取席位令牌，seat 记 no_seat；退避逐级拉长、至多约 4 分钟", async () => {
  let t = 1_000_000;
  const { cp, cloud } = client({ now: () => t });
  for (let i = 0; i < 15; i++) {
    const r = await cp.sync();
    assert.equal(r.steps.register, "ok");
    assert.equal(r.steps.seat, "no_seat");
    t += 60_000;
  }
  assert.equal(cloud.seatCalls(), 0, "没有席位：不再每次同步都去取席位令牌（原来 15 次同步 = 15 次被拒，第 13 次起 429）");
  assert.equal(cp.seatWaitState()?.code, "no_seat");
  assert.equal(cp.seatWaitState()?.attempts, 15);
  assert.deepEqual(SEAT_WAIT_RETRY_MS, [15_000, 30_000, 60_000, 120_000, 240_000]);
  assert.ok(Math.max(...SEAT_WAIT_RETRY_MS) <= 5 * 60_000, "分到席位后 ≤ 5 分钟内取到");
  // 名额分到：下一次同步即取到（登记答复带上了席位编号）
  cloud.st.seat = "seat_ten_fx7k_1";
  const r = await cp.sync();
  assert.equal(r.steps.seat, "accepted");
  assert.equal(r.ok, true);
  assert.equal(cloud.seatCalls(), 1);
  assert.equal(cp.seatWaitState(), null, "取到即不再等");
});

test("W2：签发被限流 → 到控制面给的时刻之前不再请求；到时刻后再取即签出", async () => {
  let t = 5_000_000;
  const { cp, cloud } = client({ now: () => t });
  cloud.st.seat = "seat_ten_fx7k_1";
  cloud.st.rateLimitedFor = 1_200;
  assert.equal((await cp.sync()).steps.seat, "rate_limited");
  assert.equal(cloud.seatCalls(), 1);
  assert.equal(cp.seatWaitState()?.code, "rate_limited");
  assert.equal(Date.parse(cp.seatWaitState()!.next_at), t + 1_200_000, "按控制面给的秒数等");
  cloud.st.rateLimitedFor = 0;
  for (let i = 0; i < 5; i++) {
    t += 60_000;
    assert.equal((await cp.sync()).steps.seat, "rate_limited", "限流期间沿用上次的答复");
    assert.equal(await cp.seatHint({ wait: true }), false, "限流期间“有名额”的提示也不去取");
  }
  assert.equal(cloud.seatCalls(), 1, "限流期间一次都不请求（不再越问越久）");
  t += 15 * 60_000;
  assert.equal((await cp.sync()).steps.seat, "accepted");
  assert.equal(cloud.seatCalls(), 2);
});

test("W3：seatHint（名单显示有名额 / 问答前）立即只取一次席位，节流 10 秒；结果写回同步报告并回调 onSynced", async () => {
  let t = 9_000_000;
  const reports: SyncReport[] = [];
  const { cp, cloud, gov } = client({ now: () => t, onSynced: (r) => reports.push(r) });
  assert.equal((await cp.sync()).steps.seat, "no_seat");
  cloud.st.seat = "seat_ten_fx7k_2";
  const before = cloud.st.paths.length;
  assert.equal(await cp.seatHint({ wait: true }), true, "立即取到");
  assert.deepEqual(cloud.st.paths.slice(before), ["/v1/devices/register", "/v1/seat-token"], "只取席位：登记（看有没有席位）+ 取席位令牌，不做整轮同步");
  assert.ok(gov.token);
  assert.equal(cp.lastSync?.steps.seat, "accepted");
  assert.equal(cp.lastSync?.ok, true);
  assert.equal(reports.at(-1)?.steps.seat, "accepted", "onSynced 照常回调（界面据此恢复）");
  // 已有令牌：不再请求
  assert.equal(await cp.seatHint({ wait: true }), true);
  assert.equal(cloud.st.paths.length, before + 2);
  // 节流：10 秒内的第二次提示不请求
  const { cp: cp2, cloud: cloud2 } = client({ now: () => t });
  await cp2.sync();
  await cp2.seatHint({ wait: true });
  const n = cloud2.st.paths.length;
  await cp2.seatHint({ wait: true });
  assert.equal(cloud2.st.paths.length, n, "10 秒内不重复取");
  t += 10_001;
  await cp2.seatHint({ wait: true });
  assert.equal(cloud2.st.paths.length, n + 1, "过了 10 秒再取（这次还是没有席位：只登记一次，不取席位令牌）");
  assert.equal(cloud2.seatCalls(), 0);
});

test("W4：定时同步开着时，没有名额按退避自动再看——名额分到后不用任何操作即取得席位令牌", { timeout: 30_000 }, async () => {
  const reports: SyncReport[] = [];
  const { cp, cloud, gov } = client({ onSynced: (r) => reports.push(r), seatWaitRetryMs: [40, 40, 40] });
  cp.start(3600_000);
  try {
    for (let i = 0; i < 100 && !cp.seatWaitState(); i++) await sleep(10);
    assert.equal(cp.lastSync?.steps.seat, "no_seat");
    await sleep(150);
    assert.ok((cp.seatWaitState()?.attempts ?? 0) >= 2, "按退避又看了几次");
    assert.equal(cloud.seatCalls(), 0);
    cloud.st.seat = "seat_ten_fx7k_3";
    for (let i = 0; i < 100 && !gov.token; i++) await sleep(10);
    assert.ok(gov.token, "名额分到后自动取得席位令牌");
    assert.equal(cp.lastSync?.steps.seat, "accepted");
    assert.equal(reports.at(-1)?.ok, true);
    assert.equal(cp.seatWaitState(), null);
  } finally {
    cp.stop();
  }
});

test("W5：文案——没有名额、被限流照实说，不再写“登录已失效”；会话失效仍是登录的事", () => {
  assert.match(seatBlockReason("no_seat"), /^还没有分到名额：请团队管理员在 设置 → 团队 里分配/);
  assert.equal(seatBlockReason("no_seat"), SEAT_NONE_REASON);
  assert.match(seatBlockReason("rate_limited"), /^请求太频繁，稍后自动重试/);
  assert.equal(seatBlockReason("rate_limited"), SEAT_RATE_LIMITED_REASON);
  for (const r of [SEAT_NONE_REASON, SEAT_RATE_LIMITED_REASON]) {
    assert.doesNotMatch(r, /登录已失效|重新登录后/);
    assert.ok(!r.startsWith("四项依据"));
  }
  const gate = "503 这台电脑暂时没有取得 AI 使用授权（还没登录，或联网续期还没完成）：AI 请求没有发出 [kwl:seat_unavailable]";
  const none = qaFailureText(gate, null, { seatReason: seatQaReason("no_seat") });
  assert.match(none, /^还没有分到名额：请团队管理员在 设置 → 团队 里分配/);
  assert.doesNotMatch(none, /登录已失效|请重新登录/);
  const limited = qaFailureText(gate, null, { seatReason: seatQaReason("rate_limited") });
  assert.match(limited, /^请求太频繁，稍后自动重试/);
  assert.doesNotMatch(limited, /登录已失效/);
  assert.match(qaFailureText(gate, null, { seatReason: seatQaReason("seat_revoked") }), /名额已被收回/);
  // 原因不明（还没同步、连不上）与网关答会话失效：照旧
  assert.equal(seatQaReason("cp_unreachable"), null);
  assert.match(qaFailureText(gate, null, { seatReason: null }), /^登录已失效或这台电脑暂时没有取得 AI 使用授权/);
  assert.match(qaFailureText("401 登录已失效，请重新登录 [kwl:seat_session_inactive]", null, { seatReason: seatQaReason("no_seat") }), /^登录已失效/);
});

const FIRM = "fx7-seat";
const TID = `ten_${FIRM}`;
const ME = `usr_${FIRM}_test-lawyer`;
let cloud: CloudCp | null = null;
let tk: TestKernel | null = null;
after(async () => {
  await tk?.kernel.close().catch(() => undefined);
  await cloud?.close();
});

test("W6：真实控制面 + 内核——没有名额时问答如实说明、不发出请求；名额空出后再问，问答前即取到席位令牌并答出", { timeout: 120_000 }, async () => {
  cloud = await startCloudCp({ tenant: TID, seats: 1 });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream" }, FIRM);
  assert.equal((await tk.inv("control_plane.sync")).report.steps.seat, "accepted");
  // 名额给了同事：收回我的席位并移走记录，同事的电脑登记即占用唯一的名额
  const { generateDeviceKeys, issueDeviceCertificate } = await import("@zr-legal/keys");
  const { getFirmRootPrivateKey, keysDirOf } = await import("../src/index.ts");
  const root = getFirmRootPrivateKey(keysDirOf(tk.kernel.config.workspaceDir));
  const k = generateDeviceKeys();
  const colleague = `usr_${FIRM}_colleague`;
  const cert = issueDeviceCertificate(root.privateKeyPem, { certId: "cert_fx7_colleague", memberId: colleague, deviceId: "dev_fx7_colleague", role: "lawyer", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() });
  cloud.cp.ops.revokeSeat(TID, ME);
  await tk.inv("control_plane.sync");
  assert.equal((await tk.inv("control_plane.status")).seat.has_token, false);
  cloud.cp.ops.tenant(TID)!.seatsByUser.delete(ME);
  const reg = await cloud.deviceCall(TID, { cert, signPrivateKeyPem: k.signPrivateKeyPem }, "POST", "/v1/devices/register", { tid: TID, cert });
  assert.equal(typeof reg.json.seat, "string", "同事占了唯一的名额");
  let seatCalls = 0;
  cloud.cp.server.on("request", (req) => {
    if (req.url === "/v1/seat-token") seatCalls += 1;
  });
  for (let i = 0; i < 14; i++) assert.equal((await tk.inv("control_plane.sync")).report.steps.seat, "no_seat");
  assert.equal(seatCalls, 0, "等名额的电脑不再每次同步都去取席位令牌");
  const st = await tk.inv("control_plane.status");
  assert.equal(st.seat_wait?.code, "no_seat");
  // 问答：照实说还没有分到名额，不说“登录已失效”；没有请求发到网关
  const n0 = cloud.model.seen.length;
  const q = (await tk.inv("chat.send", { text: "诉讼时效中断的事由有哪些？" })) as any;
  const notice = q.messages.at(-1);
  assert.equal(notice.role, "notice");
  assert.match(notice.text, /^未能取得回答：还没有分到名额：请团队管理员在 设置 → 团队 里分配/);
  assert.doesNotMatch(notice.text, /登录已失效|请重新登录/);
  assert.equal(cloud.model.seen.length, n0);
  // 管理员释放同事的名额（我登记即分到）——下一次问答前即取到席位令牌，答出
  cloud.cp.ops.revokeSeat(TID, colleague);
  await sleep(10_100); // 越过 seatHint 的 10 秒节流（上一次问答已提示过一次）
  const q2 = (await tk.inv("chat.send", { conversation_id: q.conversation_id, text: "那么诉讼时效期间是多久？" })) as any;
  assert.equal(q2.messages.at(-1).role, "assistant", JSON.stringify(q2.messages.at(-1)));
  assert.equal((await tk.inv("control_plane.status")).seat.has_token, true);
  assert.equal(seatCalls, 1, "分到名额后只取了一次席位令牌");
  assert.equal((await tk.inv("control_plane.status")).seat_wait, null);
});
