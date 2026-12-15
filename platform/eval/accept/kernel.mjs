// 验收跑分共用：起一套真实内核（测试夹具同一套），按事项拿助手的工具通道。
import { liveTaskIdentity, makeKernel } from "../../packages/kernel/test/helpers.ts";
import { newMatter } from "../../packages/kernel/test/v55-helpers.ts";
import { mintTaskToken } from "../../packages/kernel/src/identity.ts";
export async function startKernel(name, opts = {}) {
  const k = await makeKernel(opts, name);
  return { k, newMatter: (extra) => newMatter(k, extra), close: () => k.kernel.close() };
}
/** 助手一侧：任务令牌加本机工具管道，和真实任务走同一条路。raw 返回原始结果，call 出错就抛。 */
export async function agentTools(K, matterId, label, scope = {}) {
  const { createRequire } = await import("node:module");
  const { Agent, fetch } = createRequire(new URL("../../packages/kernel/package.json", import.meta.url))("undici");
  const live = liveTaskIdentity(K.k, matterId, label);
  const token = mintTaskToken({ tid: live.tid, uid: live.uid, mid: live.mid, rid: live.rid, aid: live.aid, fen: live.fence, fx: scope.fx ?? ["read", "write_draft"], scope: scope.scope ?? ["tool:legal"] }, 600);
  const dispatcher = new Agent({ connect: { socketPath: K.k.kernel.pipePath } });
  let seq = 0;
  const raw = async (name, args) => (await fetch("http://tools.kwl/mcp", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method: "tools/call", params: { name, arguments: args } }), dispatcher })).json();
  const call = async (name, args) => {
    const r = await raw(name, args);
    if (r.result?.isError !== false) throw new Error(`${name}: ${JSON.stringify(r).slice(0, 400)}`);
    return r.result.structuredContent;
  };
  call.raw = raw;
  call.live = live;
  return call;
}
