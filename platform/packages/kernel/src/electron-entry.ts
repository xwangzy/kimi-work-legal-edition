/**
 * 内核进程入口（方案 v5.0 第 4 篇 §3：内核以 Electron utilityProcess 运行，共用 Electron
 * 内置 Node，不另外分发运行时；所内节点用同版本独立 Node 运行同一份制品）。
 *
 * 传输：Electron utilityProcess 的 process.parentPort（MessagePort）；普通 Node 子进程
 * （开发/节点形态）退化为 process.send/on('message')。协议：{id, method, params} →
 * {id, ok, result|error:{code,message,httpStatus}}；广播 {type:"kernel.event", ...}。
 *
 * 打包：esbuild 产出单文件 CJS（目标 Node 24）；better-sqlite3-multiple-ciphers
 * 为 N-API 原生模块，保持 external 随包附带。
 */
import { createKernel } from "./index.ts";
import { defaultDataDir } from "./config.ts";
import { runDepartedCheck } from "./services/departed-check.ts";
import { markRuntimeVerified } from "./executor/child-env.ts";
import { slog } from "@zr-legal/safe-log";

interface RpcRequest {
  id: number;
  method: string;
  params?: unknown;
}

interface PortLike {
  postMessage(msg: unknown): void;
  on(event: "message", cb: (data: unknown) => void): void;
}

function resolvePort(): PortLike {
  const p = process as any;
  if (p.parentPort) {
    // Electron utilityProcess：事件为 { data }
    return {
      postMessage: (msg) => p.parentPort.postMessage(msg),
      on: (_event, cb) => p.parentPort.on("message", (e: { data: unknown }) => cb(e.data)),
    };
  }
  if (typeof p.send === "function") {
    return {
      postMessage: (msg) => p.send(msg),
      on: (_event, cb) => p.on("message", cb),
    };
  }
  throw new Error("kernel entry 需要作为子进程运行（utilityProcess 或 child_process.fork）");
}

const port = resolvePort();

interface InitMessage {
  type: "kernel.init";
  dbKey?: unknown;
  /** 第 68 批（D-294）：这把密钥属于哪一格（legacy / pending / profile）。 */
  keySlot?: unknown;
  /** 第 68 批：切换账号的一次性交接（只经内存；内核按 profiles.ts validHandoff 核对后采用）。 */
  handoff?: unknown;
  /**
   * 第 74 批（D-325）：这次不起内核，只为一个已锁定的团队档案核对签名的离开信号（满 30 天且签名确认才清除，services/departed-check.ts）。
   * 只认主进程的这条消息；不带时钟（产品入口不能注入时钟）。
   */
  departedCheck?: unknown;
}
type InitData = { dbKey: string | undefined; keySlot: "legacy" | "pending" | "profile"; handoff: unknown; departedCheck: { workspace: string; allowCurrent: boolean } | null };

/**
 * 统一的消息处理（复核 B13-K01）：一启动就挂上，内核就绪之前到达的调用排队（至多 200 条），就绪后依次处理——
 * 首次启动要做全部迁移、生成密钥、拉起闸门，以前这段时间里到达的调用被 init 监听忽略、永远不回，界面停在空白。
 */
let kernelRef: Awaited<ReturnType<typeof createKernel>> | null = null;
const queued: RpcRequest[] = [];
let closing = false;
let initResolve: ((v: InitData) => void) | null = null;

async function handleRpc(req: RpcRequest): Promise<void> {
  try {
    const result = await kernelRef!.invoke(req.method, req.params ?? {});
    port.postMessage({ id: req.id, ok: true, result });
  } catch (e) {
    const err = e as any;
    port.postMessage({
      id: req.id,
      ok: false,
      error: { code: err?.code ?? "internal", message: err?.message ?? String(e), httpStatus: err?.httpStatus ?? 500, detail: err?.detail },
    });
  }
}

port.on("message", async (raw) => {
  const type = (raw as { type?: unknown } | null)?.type;
  // 数据库主密钥由主进程经 safeStorage 解封后一次性交付（§5.1），只认第一条
  if (type === "kernel.init") {
    const msg = raw as InitMessage;
    const r = initResolve;
    initResolve = null;
    const dc = msg.departedCheck as { workspace?: unknown; allow_current?: unknown } | undefined;
    const departedCheck = dc && typeof dc === "object" && typeof dc.workspace === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/.test(dc.workspace) ? { workspace: dc.workspace, allowCurrent: dc.allow_current === true } : null;
    r?.({ dbKey: typeof msg.dbKey === "string" && msg.dbKey.length > 0 ? msg.dbKey : undefined, keySlot: msg.keySlot === "pending" || msg.keySlot === "profile" ? msg.keySlot : "legacy", handoff: msg.handoff ?? null, departedCheck });
    return;
  }
  // 主进程交来的日志事件（v9.2 §3.6）：按登记表重新核验，进程名由这里标注
  if (type === "log.event") {
    const m = raw as { code?: unknown; fields?: unknown };
    slog.ingest("main", m.code, m.fields);
    return;
  }
  // 随包运行时全量摘要核验通过（复核 B4-R15）：放行随包子进程的拉起
  if (type === "kernel.runtime_verified") {
    // 第 64 批：scope = "gate" 只放行出站闸门（它自己的 Node 与入口已核对）；不带 scope = 全部
    markRuntimeVerified((raw as { scope?: unknown }).scope === "gate" ? "gate" : "all");
    return;
  }
  // 安装冒烟（第 52 批）：随包子进程逐个真拉起。只认主进程的专用消息（渲染进程的调用一律经主进程拼成 {id, method}，带不出 type），
  // 不进内核方法表；回复沿用 {id, ok, result} 形态
  if (type === "kernel.child_selftest") {
    const id = (raw as { id?: unknown }).id;
    if (typeof id !== "number") return;
    if (!kernelRef) {
      port.postMessage({ id, ok: false, error: { code: "kernel_starting", message: "后台服务正在启动，请稍候", httpStatus: 503 } });
      return;
    }
    try {
      port.postMessage({ id, ok: true, result: await kernelRef.childSelftest() });
    } catch (e) {
      port.postMessage({ id, ok: false, error: { code: "internal", message: "子进程自检出错", httpStatus: 500, detail: { err_name: (e as Error)?.name ?? "Error" } } });
    }
    return;
  }
  // 主进程退出或安装更新前要求有序关闭（复核 B4-A13）：先关闭闸门、Agent 宿主等子进程与账本，再退出
  if (type === "kernel.shutdown") {
    if (closing) return;
    closing = true;
    if (kernelRef) await kernelRef.close().catch(() => {});
    process.exit(0);
  }
  const req = raw as RpcRequest;
  if (!req || typeof req.id !== "number" || typeof req.method !== "string") return;
  if (!kernelRef) {
    if (queued.length < 200) queued.push(req);
    else port.postMessage({ id: req.id, ok: false, error: { code: "kernel_starting", message: "后台服务正在启动，请稍候", httpStatus: 503 } });
    return;
  }
  await handleRpc(req);
});

/** 启动时先等 {type:'kernel.init', dbKey?}；超时无消息则不带 key 启动并广播提示（明文开发库形态）。 */
function waitForInit(timeoutMs: number): Promise<InitData | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (initResolve) {
        initResolve = null;
        resolve(null);
      }
    }, timeoutMs);
    initResolve = (v) => {
      clearTimeout(timer);
      resolve(v);
    };
  });
}

async function main(): Promise<void> {
  const init = await waitForInit(10_000);
  // 安装包形态（主进程固定 ZR_AT_REST=required，环境变量不可覆盖）收不到主密钥即拒绝启动，绝不以明文库启动
  // （第 62 批发布配置核对 §2：原先 10 秒等不到就以明文开发库启动，只适合开发形态）
  if (!init?.dbKey && process.env.ZR_AT_REST === "required") {
    port.postMessage({ type: "kernel.event", event: "kernel.db_key_missing", fatal: true, message: "未收到数据库主密钥：安装包形态不以明文库启动" });
    setTimeout(() => process.exit(78), 50);
    return;
  }
  if (!init?.dbKey) {
    port.postMessage({
      type: "kernel.event",
      event: "kernel.db_key_missing",
      message: "未收到数据库主密钥：以明文开发库启动（仅 G0 开发形态；生产由主进程 safeStorage 解封交付）",
    });
  }
  // 第 74 批（D-325）：只做一次签名核对（不起内核、不开本机端点），结果只回主进程，随即退出
  if (init?.departedCheck) {
    const result = await runDepartedCheck({ dataRoot: defaultDataDir(process.env), workspace: init.departedCheck.workspace, dbKey: init.dbKey, env: process.env, allowCurrent: init.departedCheck.allowCurrent }).catch(() => ({ outcome: "kept" as const, code: "error", workspace: init.departedCheck!.workspace }));
    slog.event("KERNEL_DEPARTED_CHECK", { outcome: result.outcome, code: /^[a-z][a-z0-9_.-]{0,47}$/.test(result.code) ? result.code : "other" });
    port.postMessage({ type: "kernel.departed_check", result });
    setTimeout(() => process.exit(0), 50);
    return;
  }
  let kernel;
  try {
    kernel = await createKernel({ ...(init?.dbKey ? { dbKey: init.dbKey } : {}), ...(init ? { keySlot: init.keySlot, handoff: init.handoff } : {}) });
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    if (/not a database|encrypted|cipher|file is not/i.test(msg)) {
      throw new Error(`无法用提供的密钥打开账本数据库：现有开发库可能为明文，或密钥不符。G0 开发库可删除重建（或取消 ZR_DB_KEY / 不交付 dbKey）。原始错误：${msg}`);
    }
    throw e;
  }

  // 采用主密钥的消息单独写出（复核 R2A-07）：不经通用信封，免得将来改信封写法时它以 kernel.event 身份进入转发界面的白名单
  // 第 68 批：切换账号档案的交接（含会话令牌）同样单独写出，只给主进程，绝不进入转发界面的通用信封
  kernel.onBroadcast((msg) =>
    port.postMessage(
      msg.type === "kernel.adopt_master_key"
        ? { type: "kernel.adopt_master_key", key: msg.key }
        : msg.type === "kernel.switch_profile"
          ? { type: "kernel.switch_profile", handoff: msg.handoff }
          : // 第 74 批（D-325）：离开团队的提示与“到期”只给主进程（不进转发界面的通用信封）
            msg.type === "kernel.departed_hint"
            ? { type: "kernel.departed_hint", tid: msg.tid, member_slug: msg.member_slug }
            : msg.type === "kernel.departed_due"
              ? { type: "kernel.departed_due" }
              : { type: "kernel.event", ...msg },
    ),
  );
  kernelRef = kernel;
  if (closing) {
    await kernel.close().catch(() => {});
    process.exit(0);
  }
  // 就绪前排队的调用依次处理
  for (const req of queued.splice(0)) await handleRpc(req);

  port.postMessage({ type: "kernel.ready", localPort: kernel.localPort, workspace: kernel.config.workspaceDir, onboarding: kernel.config.onboarding });

  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      void kernel.close().then(() => process.exit(0));
    });
  }
}

void main().catch((e) => {
  port.postMessage({ type: "kernel.fatal", message: (e as Error)?.message ?? String(e) });
  process.exit(1);
});
