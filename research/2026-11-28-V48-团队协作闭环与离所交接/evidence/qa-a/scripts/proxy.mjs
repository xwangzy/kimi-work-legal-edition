// 出站记录代理：node proxy.mjs <监听端口> <目标端口> <日志文件>；原样转发到网关并逐条记下请求体（流式应答直通）
import http from "node:http";
import { appendFileSync } from "node:fs";
const [, , lp, tp, log] = process.argv;
http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const up = http.request({ host: "127.0.0.1", port: Number(tp), path: req.url, method: req.method, headers: req.headers }, (ur) => {
      appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), method: req.method, path: req.url, status: ur.statusCode, req_bytes: body.length, body: body.toString("utf8") }) + "\n");
      res.writeHead(ur.statusCode, ur.headers); ur.pipe(res);
    });
    up.on("error", (e) => { appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), path: req.url, error: String(e) }) + "\n"); res.writeHead(502); res.end(); });
    up.end(body);
  });
}).listen(Number(lp), "127.0.0.1", () => console.log("proxy", lp, "→", tp));
