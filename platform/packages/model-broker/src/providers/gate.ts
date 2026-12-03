/**
 * 闸门 provider（v9 第 04 篇 §1.2 第 3 条“出站闸门是唯一出口”、§5.1 `/v1` 行）：内核的确定性工作流与本机模型代理不再直连任何上游，
 * 一律经出站闸门进程的本机套接字（`/m/<事项>/v1/chat/completions`，带本任务的闸门令牌）；闸门按事项端点转发到法律模型网关、
 * 律所自带密钥端点或私有端点，令牌化、图像载荷与去向记录都在闸门完成。
 *
 * - 请求体的 `model` 是路由别名（网关/闸门映射到上游模型 ID）；温度、推理档位、`max_completion_tokens` 由本侧按路由设置；
 * - 结束原因缺失时如实为 null（复审 N-07）；中止信号贯通到闸门请求与流（复审 N-01）；
 * - 闸门拒绝（`kwl_gate_denied`）按“出站被拦截”报告；闸门或上游不可达 / 429 / 5xx 交编排层有界退避，不切换端点；
 * - 请求 ID 取闸门的 `x-kwl-gate-request-id`：计量账本与闸门回送的用量按同一请求 ID 去重。
 */
import { Agent, fetch as undiciFetch, type Response as UResponse } from "undici";
import { DomainError } from "@zr-legal/domain";
import type { ChatRequest, ProviderResult, ProviderStream, UpstreamMeta, UsageBuckets } from "./types.ts";
import { emptyUsage } from "./types.ts";
import type { RouteDef } from "../config.ts";

/** 闸门传输：套接字（确保闸门进程在运行）与本任务的闸门令牌。 */
export interface GateTransport {
  /** 闸门套接字/命名管道；闸门不可用即抛错（唯一出口不可用：模型步骤排队，不改为直连）。 */
  socket(): Promise<string>;
  /** 本任务的闸门令牌（绑定尝试与纪元；scope model:chat）。 */
  token(task: GateTask): string;
  /**
   * 模型网关拒绝了这次请求（非 2xx，且不是本机闸门自己的拦截）时回调状态码与网关错误代码（第 47 批：内核据此在账号停用、
   * 登录失效这类确定的身份拒绝上立即切到“要重新登录”，不等下一次控制面同步）。只读通知：回调抛错不影响原错误的抛出。
   */
  onRejection?(r: { status: number; code: string | null }): void;
}

export interface GateTask {
  tid: string;
  uid: string;
  mid: string;
  rid?: string | undefined;
  aid?: string | undefined;
  /** 内核自己发起的独立复核：签发的令牌另带 model:known_only，闸门整段只替换已知名单（V16 第 41 批）。 */
  knownOnly?: boolean | undefined;
}

export interface GateMeta extends UpstreamMeta {
  task: GateTask;
  /** 调用方已持有的任务令牌（本机端点转发 Agent 宿主的请求时，原样交给闸门再验）。 */
  bearer?: string | undefined;
  /** 闸门路由前缀（缺省 /m/<事项>；无事项问答为 /q/<会话>）。 */
  routePrefix?: string | undefined;
}

export interface GateProvider {
  name: string;
  chat(route: RouteDef, req: ChatRequest, meta: GateMeta): Promise<ProviderResult>;
  chatStream(route: RouteDef, req: ChatRequest, meta: GateMeta): Promise<ProviderStream>;
}

/** 路由的思考控制方式（老配置没写时按 supportsEffort 推断）。 */
export function thinkingControlOf(route: RouteDef): "effort" | "toggle" | "none" {
  return route.thinkingControl ?? (route.supportsEffort ? "effort" : "none");
}

/**
 * 问答“深度思考”开关 → 上游参数（第 49 批，按 Kimi 官方《模型参数参考》与真实请求核对）：
 * - K3 系列（effort）：始终思考，不支持 thinking；深度 = reasoning_effort "max"，快速 = "low"（仍会简短思考，界面如实显示“思考中”）；
 * - K2.6（toggle）：深度 = thinking { type: "enabled" }，快速 = { type: "disabled" }（不思考直接答）；
 * - 不可控的模型：不发任何思考参数（开关对它不起作用，界面据 QaModelChoice.thinking 不显示开关）。
 * 温度一律不发（各模型固定值，传错即报错）。
 */
export function thinkingParams(route: RouteDef, deep: boolean): Pick<ChatRequest, "reasoning_effort"> & { thinking?: { type: "enabled" | "disabled" } } {
  const c = thinkingControlOf(route);
  if (c === "effort") return { reasoning_effort: deep ? "max" : "low" };
  if (c === "toggle") return { thinking: { type: deep ? "enabled" : "disabled" } };
  return {};
}

/**
 * 发给闸门的请求体（导出供用例核对：哪些参数会随请求发出）。
 * 只发模型支持的思考参数（第 49 批）：effort 路由丢弃 thinking、toggle 路由丢弃 reasoning_effort——调用方传错也不会把不支持的参数发到上游。
 */
export function gateBody(route: RouteDef, req: ChatRequest, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: route.alias,
    messages: req.messages,
    stream,
  };
  // 温度：Kimi 各模型为固定值、传错即报错，路由配置为 null 时不发（第 49 批）
  if (typeof route.temperature === "number") body.temperature = route.temperature;
  const control = thinkingControlOf(route);
  if (control === "effort" && route.supportsEffort && req.reasoning_effort) body.reasoning_effort = req.reasoning_effort;
  if (control === "toggle") {
    const t = req.thinking as { type?: unknown } | undefined;
    if (t && typeof t === "object" && (t.type === "enabled" || t.type === "disabled")) body.thinking = { type: t.type };
  }
  if (req.response_format) body.response_format = req.response_format;
  if (req.max_tokens) body.max_completion_tokens = req.max_tokens;
  if (req.tools) body.tools = req.tools;
  if (req.tool_choice !== undefined) body.tool_choice = req.tool_choice;
  if (stream) body.stream_options = { include_usage: true };
  return body;
}

export function mapUsage(u: any): UsageBuckets {
  const out = emptyUsage();
  if (!u) return out;
  out.cached_input = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? u.cached_tokens ?? 0;
  out.uncached_input = u.prompt_cache_miss_tokens ?? Math.max(0, (u.prompt_tokens ?? 0) - out.cached_input);
  out.cache_write = u.prompt_cache_write_tokens ?? 0;
  out.reasoning = u.completion_tokens_details?.reasoning_tokens ?? 0;
  out.output = u.completion_tokens ?? 0;
  return out;
}

export function createGateProvider(t: GateTransport): GateProvider {
  const agents = new Map<string, Agent>();
  const agentFor = (socket: string): Agent => {
    let a = agents.get(socket);
    if (!a) {
      a = new Agent({ connect: { socketPath: socket }, keepAliveTimeout: 10_000, keepAliveMaxTimeout: 60_000 });
      agents.set(socket, a);
    }
    return a;
  };

  async function gateFetch(body: Record<string, unknown>, meta: GateMeta): Promise<UResponse> {
    if (meta.signal?.aborted) throw new DomainError("cancelled", "任务令牌已失效：在途模型请求已中止", 401);
    let socket: string;
    try {
      socket = await t.socket();
    } catch (e) {
      throw new DomainError("provider_unavailable", `出站闸门不可用（模型步骤已排队，不会改为直连）：${(e as Error).message}`, 503);
    }
    const token = meta.bearer ?? t.token(meta.task);
    let res: UResponse;
    try {
      res = await undiciFetch(`http://gate.kwl${meta.routePrefix ?? `/m/${encodeURIComponent(meta.task.mid)}`}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: body.stream === true ? "text/event-stream" : "application/json",
          authorization: `Bearer ${token}`,
          "x-kwl-client-idempotency": meta.clientIdempotencyId,
        },
        body: JSON.stringify(body),
        dispatcher: agentFor(socket),
        ...(meta.signal ? { signal: meta.signal } : {}),
      });
    } catch (e) {
      if (meta.signal?.aborted) throw new DomainError("cancelled", "任务令牌已失效：在途模型请求已中止", 401);
      throw new DomainError("provider_unavailable", `出站闸门连接失败：${(e as Error).message}`, 503);
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => "");
    let err: { type?: string; code?: string; message?: string } = {};
    try {
      err = (JSON.parse(text) as { error?: typeof err }).error ?? {};
    } catch {
      // 上游非 JSON 错误体
    }
    if (err.type === "kwl_gate_denied" && (res.status === 401 || res.status === 403)) {
      throw new DomainError("egress_blocked", `出站闸门拦截：${err.message ?? err.code ?? res.status}`, 422, { code: err.code ?? null });
    }
    const code = typeof err.code === "string" && /^[a-z0-9_]{1,60}$/.test(err.code) ? err.code : null;
    try {
      t.onRejection?.({ status: res.status, code });
    } catch {
      // 只读通知：不改变下面抛出的错误
    }
    if (res.status === 429 || res.status >= 500) {
      throw new DomainError("provider_unavailable", `模型通道 ${res.status}（${err.message ?? "限流/故障"}；交编排层有界退避，不切换端点）`, 503, {
        status: res.status,
        retry_after: res.headers.get("retry-after"),
        code: err.code ?? null,
      });
    }
    // 第 47 批：4xx 也带上网关错误代码（与 429/5xx 同一字段），问答据此说清原因（说明里没有“[kwl:代码]”时也认得出）
    throw new DomainError("internal", `模型通道错误 ${res.status}：${(err.message ?? text).slice(0, 300)}`, 502, { status: res.status, code });
  }

  return {
    name: "gate",
    async chat(route, req, meta) {
      const res = await gateFetch(gateBody(route, req, false), meta);
      const data = (await res.json()) as any;
      const choice = data.choices?.[0];
      return {
        requestId: res.headers.get("x-kwl-gate-request-id") ?? data.id ?? `gate_${Date.now()}`,
        content: choice?.message?.content ?? null,
        toolCalls: choice?.message?.tool_calls,
        finishReason: typeof choice?.finish_reason === "string" ? choice.finish_reason : null,
        usage: mapUsage(data.usage),
        raw: { id: data.id, model: data.model },
      };
    },
    async chatStream(route, req, meta) {
      const res = await gateFetch(gateBody(route, req, true), meta);
      if (!res.body) throw new DomainError("provider_unavailable", "模型通道流响应无 body", 503);
      const requestId = res.headers.get("x-kwl-gate-request-id") ?? `gate_${Date.now()}`;
      let usageResolve!: (u: UsageBuckets) => void;
      const finalUsage = new Promise<UsageBuckets>((resolve) => (usageResolve = resolve));
      const captured = emptyUsage();
      async function* chunks(): AsyncIterable<string> {
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let ended = false;
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              ended = true;
              break;
            }
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() ?? "";
            for (const line of lines) {
              const tline = line.trim();
              if (!tline.startsWith("data:")) continue;
              const payload = tline.slice(5).trim();
              if (payload !== "[DONE]") {
                try {
                  const j = JSON.parse(payload);
                  if (j.usage) Object.assign(captured, mapUsage(j.usage));
                } catch {
                  // 忽略非 JSON 行
                }
              }
              yield payload;
            }
          }
        } finally {
          // 第 75 批（A3 真实栈发现）：下游提前结束（律师点“停止”、abortableChunks 调用 return()）时关闭闸门连接。
          // 原先只交出用量、不取消读取，连接一直开着：闸门与网关看不到断开，上游把整段回答生成完，网关按完整作答（outcome ok）结算。
          // 取消后闸门中止上游请求，网关按“客户端断开”（client_gone）结算：读上游至多 drainMs 取真实用量，不算有效使用。
          if (!ended) void reader.cancel().catch(() => {});
          usageResolve(captured);
        }
      }
      return { requestId, chunks: chunks(), finalUsage };
    },
  };
}
