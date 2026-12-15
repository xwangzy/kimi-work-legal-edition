import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJsonlTail } from "@zr-legal/ops-auth";
import { createAuditLog, createControlPlane, devControlPlaneKeys, type CpOpsAccessRecord } from "../src/index.ts";
import { devStaffOf, staffClient, staffEmail } from "./staff-fixture.ts";

/**
 * 第 75 批（控制台第二轮评审 P1-A）：系统页“平台访问记录”恒空——控制台读 GET /v1/ops/system 的 access_log，接口从没返回（第 46 批遗留）。
 * 现在：访问审计写进文件后在内存留最近 500 条，启动时从文件末尾补上重启前的；接口只列结果（成功 / 被拒），最近的在前，不带来源地址。
 */
test("系统页平台访问记录：被拒的请求（带律所编号）看得到、重启前的记录接得上、不列“已请求”、不带来源地址", async () => {
  const written: CpOpsAccessRecord[] = [];
  const before: CpOpsAccessRecord = { at: "2026-12-01T01:00:00.000Z", action: "tenant.read", operator: "stf_old", op_key: "session", roster_version: 0, tid: "ten_before", target: null, result: "ok", via: "session", email: "old@csi.example.cn" };
  const requested: CpOpsAccessRecord = { ...before, at: "2026-12-01T00:59:59.000Z", result: "requested" };
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys({ accountCa: true }),
    auditLog: createAuditLog(),
    serviceSecret: "probe-secret-0123456789abcdef0123456",
    devStaff: devStaffOf({ op_admin: ["sysadmin"], op_view: ["viewer"] }),
    opsAccessLog: (r) => void written.push(r),
    opsAccessTail: (n) => [requested, before].slice(-n),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  try {
    const ops = staffClient(() => base);
    // 只读员做写操作：权限不够被拒，记录带路径里的律所编号
    const denied = await ops("op_view", "PUT", "/v1/ops/tenants/ten_probe/internal", { internal: true });
    assert.equal(denied.status, 403);
    const sys = await ops("op_admin", "GET", "/v1/ops/system");
    assert.equal(sys.status, 200);
    const log = sys.json.access_log as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(log) && log.length > 0, "接口要返回 access_log");
    // 被拒那条：人员、动作、律所、结果都在
    const rej = log.find((x) => x.result === "rejected:perm_denied" && x.email === staffEmail("op_view"));
    assert.ok(rej, JSON.stringify(log.slice(0, 5)));
    assert.equal(rej!.tid, "ten_probe");
    // 重启前的记录接得上（来自文件末尾），在最后（最近的在前）
    assert.deepEqual(log.at(-1), { at: before.at, action: before.action, operator: before.operator, email: before.email, tid: "ten_before", target: null, result: "ok" });
    // 不列“已请求”；不带来源地址等多余字段
    assert.ok(log.every((x) => x.result !== "requested"));
    assert.ok(log.every((x) => !("source" in x) && !("session" in x) && !("op_key" in x)));
    // 最近的在前
    const times = log.map((x) => Date.parse(String(x.at)));
    assert.deepEqual([...times].sort((a, b) => b - a), times);
    // 文件（这里是数组）照写，含“已请求”——内存只是它的尾巴
    assert.ok(written.some((r) => r.result === "requested"));
  } finally {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  }
});

test("访问审计写不进去时不进内存：接口不会显示文件里没有的记录", async () => {
  let fail = false;
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys({ accountCa: true }),
    auditLog: createAuditLog(),
    serviceSecret: "probe-secret-0123456789abcdef0123456",
    devStaff: devStaffOf({ op_admin: ["sysadmin"] }),
    opsAccessLog: () => {
      if (fail) throw new Error("disk full");
    },
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  try {
    const ops = staffClient(() => base);
    await ops("op_admin", "GET", "/v1/ops/system");
    fail = true;
    const r = await ops("op_admin", "GET", "/v1/ops/tenants");
    assert.equal(r.status, 503); // 先记“已请求”记不进去即不执行
    fail = false;
    const sys = await ops("op_admin", "GET", "/v1/ops/system");
    const log = sys.json.access_log as Array<{ at: string; action: string }>;
    assert.ok(log.some((x) => x.action === "system.read"));
    assert.deepEqual(log.filter((x) => x.action === "tenant.list"), [], "写不进文件的那次请求不该出现在接口里");
  } finally {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  }
});

test("readJsonlTail：只读末尾、跳过读不出的行、文件不存在返回空、截断处的半行不当成记录", () => {
  const dir = mkdtempSync(join(tmpdir(), "kwl-tail-"));
  try {
    const f = join(dir, "access.jsonl");
    assert.deepEqual(readJsonlTail(f, 5), []);
    writeFileSync(f, "");
    for (let i = 0; i < 10; i++) appendFileSync(f, `${JSON.stringify({ i, pad: "x".repeat(40) })}\n`);
    appendFileSync(f, "{not json\n");
    assert.deepEqual(readJsonlTail<{ i: number }>(f, 3).map((x) => x.i), [8, 9]);
    assert.deepEqual(readJsonlTail<{ i: number }>(f, 4).map((x) => x.i), [7, 8, 9]);
    // 只读最后 120 字节：开头被截断的半行丢掉
    const tail = readJsonlTail<{ i: number }>(f, 100, 120);
    assert.ok(tail.length >= 1 && tail.length <= 3, JSON.stringify(tail));
    assert.equal(tail.at(-1)!.i, 9);
    assert.ok(tail.every((x) => typeof x.i === "number"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("控制台第三轮 P1-A′ / P2-A：常规读取刷屏挤不掉被拒与改动（含重启前的）；只读员拿不到访问记录", async () => {
  // 文件末尾：一条很早的被拒、之后 3,000 条常规读取（远超常规那份的 500 条）
  const oldRejected: CpOpsAccessRecord = { at: "2026-12-01T00:00:00.000Z", action: "quota.boost", operator: "stf_old", op_key: "session", roster_version: 0, tid: "ten_old", target: null, result: "rejected:perm_denied", via: "session", email: "old@csi.example.cn", write: true };
  const reads: CpOpsAccessRecord[] = Array.from({ length: 3000 }, (_, i) => ({ at: new Date(Date.parse("2026-12-01T01:00:00.000Z") + i * 1000).toISOString(), action: "tenant.list", operator: "stf_old", op_key: "session", roster_version: 0, tid: null, target: null, result: "ok", via: "session", email: "old@csi.example.cn" }));
  let asked = 0;
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys({ accountCa: true }),
    auditLog: createAuditLog(),
    serviceSecret: "probe-secret-0123456789abcdef0123456",
    devStaff: devStaffOf({ op_admin: ["sysadmin"], op_view: ["viewer"] }),
    opsAccessLog: () => {},
    opsAccessTail: (n) => ((asked = n), [oldRejected, ...reads].slice(-n)),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  try {
    assert.ok(asked >= 5000, "启动时从文件末尾多读一些（不只 500 行）");
    const ops = staffClient(() => base);
    const denied = await ops("op_view", "PUT", "/v1/ops/tenants/ten_probe/internal", { internal: true });
    assert.equal(denied.status, 403);
    // 再刷 300 次常规读取（每次“已请求”+“成功”两条，共 600 条，把常规那份整个换掉）
    for (let i = 0; i < 300; i++) await ops("op_admin", "GET", "/v1/ops/tenants");
    const sys = await ops("op_admin", "GET", "/v1/ops/system");
    const log = sys.json.access_log as Array<Record<string, unknown>>;
    assert.ok(log.some((x) => x.result === "rejected:perm_denied" && x.tid === "ten_probe" && x.write === true), "本次启动后的被拒还在");
    assert.ok(log.some((x) => x.tid === "ten_old" && x.result === "rejected:perm_denied"), "重启前的被拒还在");
    assert.deepEqual(sys.json.access_log_keep, { routine: 500, notable: 1000 });
    assert.ok(log.length <= 1500);
    const times = log.map((x) => Date.parse(String(x.at)));
    assert.deepEqual([...times].sort((a, b) => b - a), times, "最近的在前");
    assert.equal(new Set(log).size, log.length);
    assert.ok(log.filter((x) => x.action === "tenant.list").every((x) => !("write" in x)), "读取不标改动");
    // 只读员：有 system.read 但没有 staff.manage——系统页其余照常，访问记录为 null 并写明要哪项权限
    const v = await ops("op_view", "GET", "/v1/ops/system");
    assert.equal(v.status, 200);
    assert.equal(v.json.access_log, null);
    assert.equal(v.json.access_log_need, "staff.manage");
    assert.ok(!("access_log_keep" in v.json));
    assert.ok(v.json.staff && v.json.server_version !== undefined);
  } finally {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  }
});
