/**
 * 第 79 批 D-407：上游卡住但仍发心跳（SSE 注释行、空 delta）时块间隔超时从不触发，一次请求可挂 7～18 分钟。
 * 网关另设“没有实际输出”的上限：到时中止上游、断开流，计量原因 upstream_stall_timeout，不扣律师额度；推理文字一直在出的不受影响。
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { createLegalGateway, DEFAULT_ROUTES, fileMeter } from "../src/index.ts";
import type { ChatProvider } from "../src/providers.ts";
import { STREAM_PROGRESS } from "../src/gateway.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = (s: string) => new TextEncoder().encode(s);

class HeartbeatProvider implements ChatProvider {
  readonly name = "heartbeat";
  mode: "heartbeat_only" | "reasoning" = "heartbeat_only";
  async chat(_body: Record<string, unknown>, o: { requestId: string; signal: AbortSignal }) {
    const mode = this.mode;
    return {
      status: 200,
      headers: { "content-type": "text/event-stream" },
      body: (async function* () {
        yield enc('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n');
        for (let n = 1; n <= (mode === "heartbeat_only" ? 200 : 15); n++) {
          await sleep(40);
          if (o.signal.aborted) throw new DOMException("aborted", "AbortError");
          yield enc(mode === "heartbeat_only" ? (n % 2 ? ": keep-alive\n\n" : 'data: {"choices":[{"delta":{}}]}\n\n') : `data: {"choices":[{"delta":{"reasoning_content":"想${n}"}}]}\n\n`);
        }
        yield enc('data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\ndata: [DONE]\n\n');
      })(),
    };
  }
}

test("有进展的判定：非空正文、推理、工具参数、结束原因、usage、[DONE] 算；心跳与空 delta 不算", () => {
  for (const s of ['"content":"甲"', '"reasoning_content":"想"', '"arguments":"{\\"a"', '"finish_reason":"stop"', '"usage":{"x":1}', "data: [DONE]"]) assert.ok(STREAM_PROGRESS.test(s), s);
  for (const s of [": keep-alive\n\n", 'data: {"choices":[{"delta":{}}]}', '"content":""', '"finish_reason":null']) assert.ok(!STREAM_PROGRESS.test(s), s);
});

describe("网关：流式没有实际输出的上限", () => {
  const { privateKey, publicKey } = devSeatKeyPair();
  const keys = new Map([["k1", publicKey]]);
  const token = issueSeatToken({ tid: "t1", uid: "u1", sid: "s-t1", dev: "d1", kid: "k1" }, privateKey);
  const provider = new HeartbeatProvider();
  const budgets = new Map<string, number>([["t1", 1_000_000]]);
  let server: ReturnType<typeof createLegalGateway>;
  let base: string;
  let meterPath: string;
  before(async () => {
    meterPath = join(realpathSync(mkdtempSync(join(tmpdir(), "kwl-gw-stall-"))), "meter.jsonl");
    server = createLegalGateway({ keys, revokedDevices: new Set(), provider, routes: DEFAULT_ROUTES, meter: fileMeter(meterPath), budgets, tenantConcurrency: 2, queueTimeoutMs: 400, upstreamHeaderTimeoutMs: 300, upstreamIdleTimeoutMs: 300, upstreamContentIdleTimeoutMs: 400 });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.close();
  });
  const chat = () =>
    fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-kwl-anon-matter": "anon-1", "x-kwl-data-level": "L2" },
      body: JSON.stringify({ model: "legal/k3", stream: true, messages: [{ role: "user", content: "测试" }] }),
    });
  const lastSettle = () => readFileSync(meterPath, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.kind === "settle").at(-1);

  test("只有心跳：到上限断开，计量原因 upstream_stall_timeout，不扣律师额度", async () => {
    provider.mode = "heartbeat_only";
    const before = budgets.get("t1");
    const t0 = Date.now();
    const r = await chat();
    assert.equal(r.status, 200);
    await assert.rejects(r.text(), "流被断开");
    assert.ok(Date.now() - t0 < 4_000, "不等 8 秒心跳发完");
    await sleep(50);
    assert.equal(lastSettle().reason, "upstream_stall_timeout");
    assert.equal(lastSettle().record.charge_units, 0);
    assert.equal(budgets.get("t1"), before);
  });

  test("推理文字一直在出：总时长超过上限仍正常结束", async () => {
    provider.mode = "reasoning";
    const r = await chat();
    const text = await r.text();
    assert.ok(text.includes("想15") && text.includes("[DONE]"));
    assert.equal(lastSettle().reason, null);
  });
});
