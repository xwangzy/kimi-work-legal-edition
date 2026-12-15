/**
 * 恢复份额工具（scripts/escrow-tool.mjs）连本机内核的通道（V55 G0⑤）。
 *
 * 平时不开；律师在这台电脑上打开一次，得到 12 位一次性连接码：30 分钟内、一个连接，错三次即关，做完即关。
 * 只开放 escrow.* 几个方法；连接码由内核随机生成，通道地址由它派生（工具只要输入连接码），不出现在命令行参数与日志里。
 * 通道是本机套接字（POSIX：临时目录下 0700 的私有目录）或命名管道，不监听网络端口。
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DomainError } from "@zr-legal/domain";

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const TTL_MS = 30 * 60_000;
const MAX_WRONG = 3;

/** 由连接码派生通道地址（工具端同一算法）。 */
export function toolAddress(code: string): { dir: string | null; path: string } {
  const id = createHash("sha256").update(`kwl-escrow-tool:${code}`).digest("hex").slice(0, 20);
  if (process.platform === "win32") return { dir: null, path: `\\\\.\\pipe\\kwl-escrow-${id}` };
  const dir = join(tmpdir(), `kwl-escrow-${id}`);
  return { dir, path: join(dir, "s") };
}

export class EscrowToolHost {
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private dir: string | null = null;
  private readonly invoke: (method: string, params: unknown) => Promise<unknown>;
  private readonly methods: ReadonlySet<string>;
  private readonly onClosed: () => void;
  constructor(invoke: (method: string, params: unknown) => Promise<unknown>, methods: readonly string[], onClosed: () => void) {
    this.invoke = invoke;
    this.methods = new Set(methods);
    this.onClosed = onClosed;
  }
  get active(): boolean {
    return !!this.server;
  }
  async open(): Promise<{ code: string; expires_at: string }> {
    this.close();
    const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(32)]!).join("");
    const a = toolAddress(code);
    if (a.dir) mkdirSync(a.dir, { mode: 0o700 });
    this.dir = a.dir;
    let wrong = 0;
    let taken = false;
    const server = createServer((s) => {
      this.sockets.add(s);
      s.on("error", () => undefined);
      s.on("close", () => {
        this.sockets.delete(s);
        // 只关自己那次打开的通道：上一个工具断开得晚，不能把新打开的一起关掉
        if (mine && this.server === server) this.close();
      });
      let mine = false;
      const say = (x: unknown) => void (s.writable && s.write(`${JSON.stringify(x)}\n`));
      const rl = createInterface({ input: s, crlfDelay: Infinity });
      rl.on("error", () => undefined);
      let chain: Promise<void> = Promise.resolve();
      rl.on("line", (line) => {
        chain = chain.then(async () => {
          let m: { id?: unknown; code?: unknown; method?: unknown; params?: unknown };
          try {
            m = JSON.parse(line) as typeof m;
          } catch {
            return void s.destroy();
          }
          if (!mine) {
            const given = Buffer.from(String(m.code ?? ""), "utf8");
            const want = Buffer.from(code, "utf8");
            if (taken || given.length !== want.length || !timingSafeEqual(given, want)) {
              say({ id: m.id, error: { message: "连接码不对，或已经有一个工具连着" } });
              s.end();
              if (!taken && ++wrong >= MAX_WRONG && this.server === server) this.close();
              return;
            }
            mine = taken = true;
            return say({ id: m.id, result: { ok: true } });
          }
          const method = String(m.method ?? "");
          if (!this.methods.has(method)) return say({ id: m.id, error: { message: "这个工具不能做这件事" } });
          try {
            say({ id: m.id, result: await this.invoke(method, m.params ?? {}) });
          } catch (e) {
            const err = e as DomainError;
            say({ id: m.id, error: e instanceof DomainError ? { code: err.code, message: err.message, detail: err.detail ?? null } : { message: "这一步没有做成，请重试；本机的份额没有动" } });
          }
        });
      });
    });
    try {
      await new Promise<void>((ok, no) => {
        server.once("error", no);
        server.listen(a.path, ok);
      });
    } catch {
      this.close();
      throw new DomainError("provider_unavailable", "打不开本机的工具通道，请重启应用后再试", 503);
    }
    this.server = server;
    this.timer = setTimeout(() => this.close(), TTL_MS);
    this.timer.unref();
    return { code: code.match(/.{4}/g)!.join("-"), expires_at: new Date(Date.now() + TTL_MS).toISOString() };
  }
  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const s = this.server;
    this.server = null;
    s?.close();
    for (const k of this.sockets) k.destroy();
    this.sockets.clear();
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
    if (s) this.onClosed();
  }
}
