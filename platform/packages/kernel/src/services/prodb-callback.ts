/**
 * 专业数据库授权回调（第 78 批，D-378）：OAuth 2.1 本机应用的回环重定向（RFC 8252 §7.3）。
 * 只监听 127.0.0.1 随机端口、只认 /oauth/callback/<数据源> 一条路径、只收一次（state 不符、出错或超时即关）；不发起任何外连。
 * 回调页只显示一句提示，不带脚本、不回显参数；第 78 批真实联调：等换令牌有了结果再回页面（原先先说“已授权”、客户端却没连上）。
 */
import { createServer, type Server } from "node:http";
import type { ProdbSource } from "@zr-legal/research-contract/prodb";

export interface OAuthCallbackHandle {
  redirectUri: string;
  /** 等授权码并交给 exchange 换令牌，页面按换令牌的结果回话：state 不符 / 授权被拒 / 超时 → 拒绝（错误带 code）。 */
  wait(state: string, timeoutMs: number, exchange: (code: string) => Promise<boolean>): Promise<void>;
  close(): void;
}

const PAGE = (ok: boolean, text: string) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Kimi Work Legal</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"></head>` +
  `<body style="font:16px -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;display:flex;align-items:center;justify-content:center;height:90vh;color:#1f2329">` +
  `<div style="text-align:center"><div style="font-size:40px;margin-bottom:12px">${ok ? "✓" : "!"}</div><div>${text}</div></div></body></html>`;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

export async function startOAuthCallback(source: ProdbSource): Promise<OAuthCallbackHandle> {
  const server: Server = createServer();
  await new Promise<void>((ok, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", () => ok());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const path = `/oauth/callback/${source}`;
  const redirectUri = `http://127.0.0.1:${port}${path}`;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    server.closeAllConnections?.();
  };
  return {
    redirectUri,
    close,
    wait(state, timeoutMs, exchange) {
      let got = false;
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          close();
          reject(fail("prodb_connect_timeout", "等待授权超时"));
        }, timeoutMs);
        timer.unref();
        server.on("close", () => {
          clearTimeout(timer);
          if (!got) reject(fail("prodb_connect_cancelled", "连接已取消"));
        });
        server.on("request", (req, res) => {
          const u = new URL(req.url ?? "/", "http://127.0.0.1");
          if (req.method !== "GET" || u.pathname !== path) {
            res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("not found");
            return;
          }
          const send = (ok: boolean, text: string) => res.writeHead(ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" }).end(PAGE(ok, text));
          // state 不符：可能是别的页面伪造的回调——不结束这次连接（律师的真实回调还会来），只拒绝这一条
          if (u.searchParams.get("state") !== state) {
            send(false, "这个授权回调与本次连接不符，已忽略。");
            return;
          }
          if (got) {
            send(false, "这次授权已经在处理，可以关闭此页。");
            return;
          }
          clearTimeout(timer);
          const err = u.searchParams.get("error");
          const code = u.searchParams.get("code");
          if (err || !code) {
            send(false, "授权没有完成，可以关闭此页，回到 Kimi Work Legal 重试。");
            setImmediate(close);
            reject(fail(err === "access_denied" ? "prodb_access_denied" : "prodb_callback_error", "授权没有完成"));
            return;
          }
          got = true;
          exchange(code)
            .catch(() => false)
            .then((ok) => {
              send(ok, ok ? "已授权，可以关闭此页，回到 Kimi Work Legal。" : "数据库一侧已同意授权，但 Kimi Work Legal 没能完成连接：请回到客户端查看原因后重试。");
              setImmediate(close);
              resolve();
            });
        });
      });
    },
  };
}
