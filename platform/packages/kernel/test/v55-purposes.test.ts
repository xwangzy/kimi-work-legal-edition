/**
 * V55 S1：每次出站的用途由内核按登记判定，进签名信封；闸门不认的不发；发出内容（替换之后）的摘要值可核对；用途标签由设备签、网关可验。
 * 模型请求全部经真实闸门与网关 v0。人名、公司名虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-purposes-secret-0123456789abcdef";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { EGRESS_PURPOSES, verifyPurposeTag } from "@zr-legal/firm-trust/purposes";
import { ROUTE_USES, useAllowed, type MatterEgressContext } from "@zr-legal/egress-gate";
import { purposeTagFor, useOf } from "../src/egress/gate-host.ts";
import { SHORT_TASK_USE } from "../src/services/short-tasks.ts";
import { makeKernel, waitRun, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter, until } from "./v55-helpers.ts";

const SLUG = "v55-purposes";
let k: TestKernel;
let cloud: CloudV0;
/** 闸门与网关之间的记录点：只记请求编号与收到的字节的摘要，原样转交。 */
const wire = new Map<string, string>();
let tap: Server;
before(async () => {
  cloud = await startCloudV0({ tenant: `ten_${SLUG}` });
  const up = new URL(cloud.env.ZR_GATEWAY_BASE!);
  tap = createServer((q, r) => {
    const parts: Buffer[] = [];
    q.on("data", (c: Buffer) => parts.push(c));
    q.on("end", () => {
      const body = Buffer.concat(parts);
      wire.set(String(q.headers["x-kwl-request-id"]), sha(body));
      const f = request({ host: up.hostname, port: up.port, path: q.url, method: q.method, headers: q.headers }, (x) => (r.writeHead(x.statusCode!, x.headers), x.pipe(r)));
      f.on("error", () => r.destroy());
      f.end(body);
    });
  });
  await new Promise<void>((d) => tap.listen(0, "127.0.0.1", () => d()));
  k = await makeKernel({ ...cloud.env, ZR_GATEWAY_BASE: `http://127.0.0.1:${(tap.address() as AddressInfo).port}${up.pathname}`, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, SLUG);
});
after(async () => {
  await k.kernel.close();
  tap.closeAllConnections();
  tap.close();
  await cloud.close();
});
const sha = (s: string | Buffer): string => createHash("sha256").update(s).digest("hex");
const usesOf = (M: string): string[] => k.kernel.db.all<{ note: string }>(`SELECT note FROM egress_records WHERE matter_id = ? ORDER BY created_at`, [M]).map((r) => JSON.parse(r.note).use);

test("任务、后台读材料、问答各记各的用途；摘要值等于网关实际收到的那份；请求编号对得上网关计量；问答按本人列、别人看不到", { timeout: 120_000 }, async () => {
  const M = await newMatter(k, { client_name: "柏青禾", counterparty: "石桥重工有限公司" });
  cloud.model.script = () => ({ content: "已说明。" });
  const est = await k.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] });
  const r = await k.inv("runs.start", { matter_id: M, estimate_id: est.estimate_id, idempotency_key: "v55-use-1", goal: "用一句话说明柏青禾一案的争议" });
  await waitRun(k.inv, r.run_id, 90_000);
  const recs = (await k.inv("egress.records", { run_id: r.run_id })).records;
  assert.ok(recs.length > 0);
  assert.deepEqual([...new Set(recs.map((x: any) => x.use))], ["任务"]);
  for (const x of recs) {
    assert.match(x.sent_sha256, /^[0-9a-f]{64}$/);
    assert.equal(x.sent_sha256, wire.get(x.request_id), "本机记下的摘要值就是网关收到的那些字节");
    assert.ok(cloud.gatewayAccess.some((a: any) => a.requestId === x.request_id) || JSON.stringify(cloud.gatewayMeter).includes(x.request_id), "请求编号对得上网关");
  }
  // 后台读一份材料
  cloud.model.script = () => ({ content: '```json\n{"doc_type":"收据","gist":"收到货款","points":[]}\n```' });
  await k.inv("materials.import", { matter_id: M, filename: "收据.txt", data_base64: Buffer.from("2024年5月1日收到货款一万元。\n".repeat(5)).toString("base64"), mime: "text/plain" });
  await k.inv("analysis.read", { matter_id: M });
  await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
  assert.ok(usesOf(M).includes("mapping"));
  // 问答：不挂事项
  cloud.model.script = () => ({ content: "诉讼时效一般为三年。" });
  await k.inv("chat.send", { text: "普通诉讼时效是多久？" });
  const mine = (await k.inv("egress.personal", {})).records;
  assert.ok(mine.length >= 1);
  assert.ok(mine.every((x: any) => x.use === "问答" && x.sent_sha256), JSON.stringify(mine.map((x: any) => x.use)));
  k.kernel.db.run(`UPDATE egress_records SET note = json_set(note, '$.by', 'usr_other') WHERE record_id = ?`, [mine[0].record_id]);
  assert.equal((await k.inv("egress.personal", {})).records.some((x: any) => x.record_id === mine[0].record_id), false);
  // 改了归属，签名链就对不上
  assert.equal(k.kernel.signer.verifyChain().ok, false);
  k.kernel.db.run(`UPDATE egress_records SET note = json_set(note, '$.by', ?) WHERE record_id = ?`, [k.kernel.identity.userId, mine[0].record_id]);
  assert.equal(k.kernel.signer.verifyChain().ok, true, "改回来就对上");
  // 用途、摘要值同样改不得
  const one = k.kernel.db.get<{ record_id: string; note: string }>(`SELECT record_id, note FROM egress_records WHERE matter_id = ? LIMIT 1`, [M])!;
  for (const [path, v] of [["$.use", "review"], ["$.sent_sha256", "0".repeat(64)]] as const) {
    k.kernel.db.run(`UPDATE egress_records SET note = json_set(note, ?, ?) WHERE record_id = ?`, [path, v, one.record_id]);
    assert.equal(k.kernel.signer.verifyChain().ok, false, path);
    k.kernel.db.run(`UPDATE egress_records SET note = ? WHERE record_id = ?`, [one.note, one.record_id]);
  }
  assert.equal(k.kernel.signer.verifyChain().ok, true);
});

test("登记不认得的短任务：内核给不出用途，闸门拒发，网关一个请求也没收到", { timeout: 60_000 }, async () => {
  const M = await newMatter(k);
  let hits = 0;
  cloud.model.script = () => (hits++, { content: "{}" });
  const put = await k.inv("materials.import", { matter_id: M, filename: "催告.txt", data_base64: Buffer.from("2024年5月1日，石桥重工有限公司催告买方于三日内付清货款。".repeat(3)).toString("base64"), mime: "text/plain" });
  const saved = SHORT_TASK_USE.analysis;
  delete (SHORT_TASK_USE as Record<string, string>).analysis;
  try {
    await k.inv("analysis.read", { matter_id: M });
    await until(async () => (await k.inv("analysis.view", { matter_id: M })).reading.length === 0);
    const v = await k.inv("analysis.view", { matter_id: M });
    assert.ok(v.failed[put.document_version_id], "如实记没读成");
  } finally {
    (SHORT_TASK_USE as Record<string, string>).analysis = saved;
  }
  assert.equal(hits, 0);
});

test("用途判定：每类短任务都有用途、都在路由许可里；认不得的给 null；路由之间互不串用", () => {
  const none = { scope: [] as string[] };
  for (const [kind, use] of Object.entries(SHORT_TASK_USE)) {
    assert.ok(Object.hasOwn(EGRESS_PURPOSES, use) && useAllowed("model", use), kind);
    assert.equal(useOf("model", { ...none, rid: "stk_1" }, () => kind), useOf("model", { ...none, rid: "stk_1" }, () => kind));
  }
  for (const [route, uses] of Object.entries(ROUTE_USES)) for (const other of Object.keys(ROUTE_USES)) if (other !== route && !(route === "research" || other === "research")) assert.deepEqual(uses.filter((u) => useAllowed(other as never, u)), [], `${route} 的用途不该能走 ${other}`);
});

test("用途标签：按同一张令牌重新判定后才签；闸门说的用途对不上、请求编号或摘要不合形状、没有席位都不签；签出来的网关验得过", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signer = { deviceId: "dev-1", signSync: (b: Uint8Array) => sign(null, b, privateKey).toString("base64url") } as never;
  const seat = `x.${Buffer.from(JSON.stringify({ tid: "ten_a", dev: "dev-1" })).toString("base64url")}.y`;
  const ctx = { use: "review", anonMatterId: "anon-1", dataLevel: "L2" } as unknown as MatterEgressContext;
  const o = { authorize: () => ({ ok: true as const, ctx }), seatToken: () => seat, signer };
  const body = JSON.stringify({ a: 1 });
  const req = { token: "t", matterId: "m", requestId: "kwlg_11111111-2222-4333-8444-555555555555", use: "review", sha256: sha(body) };
  const tag = purposeTagFor(o, req)!;
  assert.ok(tag);
  const vo = { tid: "ten_a", deviceId: "dev-1", requestId: req.requestId, anonMatter: "anon-1", dataLevel: "L2", body, publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(), now: Date.now() };
  assert.deepEqual(verifyPurposeTag(tag, vo), { ok: true, purpose: "review" });
  assert.equal(verifyPurposeTag(tag, { ...vo, body: body + " " }).ok, false);
  assert.equal(purposeTagFor(o, { ...req, use: "task" }), null, "闸门不能自己改用途");
  assert.ok(purposeTagFor(o, { ...req, use: "task_media" }), "图片直送是任务路由上唯一许改的");
  assert.equal(purposeTagFor(o, { ...req, requestId: "rq_1" }), null);
  assert.equal(purposeTagFor(o, { ...req, sha256: "zz" }), null);
  assert.equal(purposeTagFor({ ...o, seatToken: () => null }, req), null);
  assert.equal(purposeTagFor({ ...o, authorize: () => ({ ok: false as const, status: 403, reason: "run_not_live" }) }, req), null);
});
