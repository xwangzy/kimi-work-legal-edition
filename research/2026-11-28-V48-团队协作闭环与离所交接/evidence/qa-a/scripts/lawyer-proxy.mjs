// 同 tools/lawyer.mjs，只把 ZR_GATEWAY_BASE 指向本机出站记录代理（GW_PROXY 端口）
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
const T = "/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/tools";
const [wt, ws, web, bridge, gwp] = process.argv.slice(2);
const env = { ...process.env };
for (const l of readFileSync(T + "/stack/client.env", "utf8").split("\n")) { const m = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(l); if (m) env[m[1]] = m[2]; }
Object.assign(env, { ZR_KERNEL_DATA_DIR: T + "/" + ws, ZR_MODEL_PROVIDER: "upstream", ZR_INTERNAL_SECRET: randomBytes(24).toString("base64url"), ZR_BACKUP_TIMER: "off", ZR_DEMO_SAMPLES: "0", KWL_DEV_WEB_PORT: web, ZR_DEV_BRIDGE_PORT: bridge, ZR_GATEWAY_BASE: `http://127.0.0.1:${gwp}/v1` });
delete env.KWL_MOONSHOT_API_KEY; delete env.ZR_FIRM_SLUG; delete env.ZR_USER_SLUG;
const D = `/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/${wt}/platform/apps/desktop`;
const kids = [spawn("npx", ["vite", "--port", web, "--strictPort", "--host", "127.0.0.1"], { cwd: D, env, stdio: "inherit" }), spawn(process.execPath, ["dev/bridge.ts"], { cwd: D, env, stdio: "inherit" })];
const stop = () => { for (const k of kids) try { k.kill("SIGTERM"); } catch {} process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
for (const k of kids) k.on("exit", (c) => { console.log("[lawyer] child exit", c); stop(); });
