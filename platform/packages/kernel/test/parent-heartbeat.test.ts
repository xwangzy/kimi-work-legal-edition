/**
 * 父进程心跳看门狗（第 4 批复核 B4-A13；第 79 批 D-399 改）：
 * - Windows 上父进程退出后子进程的 ppid 不变、PID 复用很快，kill(pid,0) 判不了存活：子进程改看父进程心跳，收不到心跳到限期即退出；
 * - 其他平台只看 ppid：父进程还在，心跳迟到只说明父进程主线程忙，子进程不退出（D-399：内核忙约 40 秒时闸门与 Agent 宿主按心跳退出，进行中的任务随之失败）。
 * 用出站闸门进程验证（另两处子进程——Agent 宿主与 W 监督进程——是同一段实现）。限期用 KWL_PARENT_HEARTBEAT_LIMIT_MS 缩短到 6 秒（产品默认 120 秒）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PARENT_HEARTBEAT_MS, parentHeartbeatEnv, startParentHeartbeat } from "../src/executor/child-env.ts";

const GATE = fileURLToPath(new URL("../../egress-gate/src/main.ts", import.meta.url));

test("父进程心跳：Windows 上收不到心跳的子进程到限期退出；其他平台父进程还在即不退出；按时收到心跳的子进程继续运行", { timeout: 60_000 }, async () => {
  const env = { PATH: process.env.PATH ?? "", ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ...parentHeartbeatEnv(), KWL_PARENT_HEARTBEAT_LIMIT_MS: "6000" };
  const starved = fork(GATE, [], { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], env });
  const fed = fork(GATE, [], { execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"], env });
  startParentHeartbeat(fed);
  const exited = new Promise<number>((resolve) => starved.once("exit", () => resolve(Date.now())));
  const t0 = Date.now();
  try {
    const at = await Promise.race([exited, new Promise<number>((r) => setTimeout(() => r(-1), 20_000))]);
    if (process.platform === "win32") {
      assert.ok(at > 0, "Windows：收不到心跳的子进程应在 20 秒内退出");
      assert.ok(at - t0 >= 5_000, `不应过早退出（${at - t0} ms；限期 6 秒）`);
    } else {
      assert.equal(at, -1, "非 Windows：父进程还在时，收不到心跳的子进程不应退出");
      assert.equal(starved.exitCode, null);
    }
    assert.equal(fed.exitCode, null, "按时收到心跳的子进程应继续运行");
    assert.equal(fed.connected, true);
    assert.equal(PARENT_HEARTBEAT_MS, 2_000);
  } finally {
    starved.kill();
    fed.kill();
  }
});
