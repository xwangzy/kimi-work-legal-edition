/**
 * 用例专用（第 74 批 FX10，M8）：在独立的子进程里起真实的中继服务——与生产入口 cloud-serve.mjs 同一个 createRelayApi 构造、真实 HTTP 监听、
 * 真实数据目录、缺省的访问审计（数据目录下 access.jsonl，与生产相同：cloud-serve 不传 accessLog）、定时清扫；只多两个构造参数：
 * now（注入的时钟，父进程经 IPC 拨）与 sweepIntervalMs（清扫间隔，用例里调短）。生产入口不用这个文件，relay.json 也没有这两项。
 *
 * 启动参数：process.argv[2] = JSON {dir, pub（seat 公钥 PEM）, base（时钟起点毫秒）, offset, sweepMs, allowed（允许同步的租户）}。
 * IPC：父进程发 {k:"clock", offset} 拨钟、{k:"metrics"} 取指标；子进程回 {k:"ready", port}、{k:"clock"}、{k:"metrics", metrics}。
 */
import { createPublicKey } from "node:crypto";
import type { AddressInfo } from "node:net";
import { createRelayApi } from "../../src/index.ts";

const cfg = JSON.parse(process.argv[2] ?? "{}") as { dir: string; pub: string; base: number; offset: number; sweepMs: number; allowed: string[] };
let offset = cfg.offset;
const allowed = new Set(cfg.allowed);
const relay = createRelayApi({
  dir: cfg.dir,
  keys: new Map([["k1", createPublicKey(cfg.pub)]]),
  feed: { revokedDevice: () => false, revokedSeat: () => false, shareRelayAllowed: (t: string) => allowed.has(t) },
  now: () => cfg.base + offset,
  waitMs: 300,
  sweepIntervalMs: cfg.sweepMs,
});
const reply = (m: unknown) => process.send?.(m);
relay.listen(0, "127.0.0.1", () => reply({ k: "ready", port: (relay.address() as AddressInfo).port }));
process.on("message", (m: { k?: string; offset?: number }) => {
  if (m.k === "clock" && typeof m.offset === "number") {
    offset = m.offset;
    reply({ k: "clock", offset });
  } else if (m.k === "metrics") reply({ k: "metrics", metrics: relay.metrics() });
});
// 父进程断开（用例结束或被杀）即退出，不留孤儿进程
process.on("disconnect", () => process.exit(0));
