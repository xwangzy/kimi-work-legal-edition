/**
 * 第 79 批 D-407：模型流只有心跳（SSE 注释行、空 delta）没有输出时，块间隔超时从不触发；另设“没有输出”的上限，到时断开（引擎按连接类错误重试）。
 */
import { useFor } from "./use-for.ts";
import type { GatePurpose } from "../src/index.ts";
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, realpathSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EgressGateServer } from "../src/server.ts";
import type { AuthorizeResult, GateAuthority, GateEgressRecord, MatterEgressContext } from "../src/types.ts";
import { ipcPath } from "./ipc-path.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const CTX: MatterEgressContext = {
  tenantId: "t1",
  matterId: "m1",
  runId: "r1",
  userId: "u1",
  use: "task", anonMatterId: "anon-7f3a",
  dataLevel: "L2",
  basisComplete: true,
  modelEndpoint: "standard",
  preauth: { searchGeneralized: false, images: false },
  l3aStandardAllowed: false,
  fetchAllowlist: [],
  policyVersion: 3,
  tokenizer: { keyB64: KEY, parties: [], table: [], fullPseudonym: false, tableVersion: 1 },
};

class Authority implements GateAuthority {
  readonly records: GateEgressRecord[] = [];
  async authorize(req: { purpose: GatePurpose }): Promise<AuthorizeResult> {
    return { ok: true, ctx: { ...CTX, use: useFor(req.purpose) } };
  }
  record(rec: GateEgressRecord): void {
    this.records.push(rec);
  }
  tokens(): void {}
}

type Mode = "heartbeat_only" | "slow_alive";

function call(socket: string): Promise<{ status: number; text: string; aborted: boolean }> {
  return new Promise((resolve) => {
    const data = JSON.stringify({ model: "legal/k3", stream: true, messages: [{ role: "user", content: "你好" }] });
    const req = request({ socketPath: socket, path: "/m/m1/v1/chat/completions", method: "POST", headers: { "content-type": "application/json", authorization: "Bearer task-token-ok", "content-length": Buffer.byteLength(data) } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8"), aborted: false }));
      res.on("aborted", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8"), aborted: true }));
      res.on("error", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8"), aborted: true }));
    });
    req.on("error", () => resolve({ status: 0, text: "", aborted: true }));
    req.end(data);
  });
}

describe("流式只有心跳没有输出（第 79 批 D-407）", () => {
  let dir: string;
  let socket: string;
  let gate: EgressGateServer;
  let authority: Authority;
  let up: Server;
  let mode: Mode = "heartbeat_only";
  const open = new Set<ServerResponse>();

  before(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "kwl-gate-stall-")));
    socket = ipcPath(dir, "gate.sock");
    authority = new Authority();
    up = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        open.add(res);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n');
        let n = 0;
        const t = setInterval(() => {
          n += 1;
          if (res.destroyed) return clearInterval(t);
          if (mode === "heartbeat_only") {
            // 每 40 毫秒一行心跳或空 delta：块间隔从不超时，但没有任何输出
            res.write(n % 2 ? ": keep-alive\n\n" : 'data: {"choices":[{"delta":{"content":""}}]}\n\n');
            if (n > 200) {
              clearInterval(t);
              res.end("data: [DONE]\n\n");
            }
          } else if (n <= 12) res.write(`data: {"choices":[{"delta":{"reasoning_content":"想${n}"}}]}\n\n`);
          else {
            clearInterval(t);
            res.end("data: [DONE]\n\n");
          }
        }, 40);
        res.on("close", () => {
          clearInterval(t);
          open.delete(res);
        });
      });
    });
    await new Promise<void>((r) => up.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(up.address() as AddressInfo).port}/v1`;
    gate = new EgressGateServer({ authority, upstreams: { model: { baseUrl: url, seatToken: "seat-xyz" }, search: null, fetch: "off" } as any, modelWatchdog: { firstByteMs: 150, idleMs: 120, stallMs: 300 } });
    await gate.listen(socket);
  });

  after(async () => {
    for (const r of open) r.destroy();
    await gate.close();
    up.close();
  });

  test("只有心跳与空 delta：到没有输出的上限即断开，去向记录写 stream_stall_timeout", async () => {
    mode = "heartbeat_only";
    const t0 = Date.now();
    const r = await call(socket);
    assert.equal(r.status, 200);
    assert.equal(r.aborted, true);
    assert.ok(!r.text.includes("[DONE]"));
    assert.ok(Date.now() - t0 < 3_000, "不等上游 8 秒心跳发完");
    assert.equal(authority.records.filter((x) => x.phase === "end").at(-1)!.reason, "stream_stall_timeout");
  });

  test("推理文字一直在出：总时长超过没有输出的上限仍完整返回", async () => {
    mode = "slow_alive";
    const r = await call(socket);
    assert.equal(r.aborted, false);
    assert.ok(r.text.includes("想12") && r.text.includes("[DONE]"));
    assert.equal(authority.records.filter((x) => x.phase === "end").at(-1)!.outcome, "sent");
  });
});
