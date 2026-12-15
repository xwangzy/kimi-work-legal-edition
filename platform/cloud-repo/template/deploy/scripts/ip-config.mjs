#!/usr/bin/env node
/**
 * 纯公网 IP 部署：把与地址有关的配置项填进 /etc/kwl/*.json 与控制台 config.json（install.sh --public-ip 调用；可重复执行）。
 *
 *   node deploy/scripts/ip-config.mjs --app /opt/kwl/app --etc /etc/kwl --public-ip <IPv4> \
 *        [--admin-email <邮箱> --admin-name <姓名>] [--no-connect-address] [--console-dir /var/www/kwl-console]
 *
 * 改的只有这些（其余项保留现值；文件不在时从 deploy/config/*.example.json 起）：
 * - control-plane.json：console.origins 换成 https://<IP>（去掉样例域名，保留别的来源）；console.bootstrap_admin（给了才改）；
 *   删掉已废弃的 ops.allow_cidrs（运维网段）与 console.staff_mfa（两步验证）——D-218 取消了这两项，老部署换 IP / 升级时顺手清掉
 * - gateway.json、search.json、relay.json（第 73 批 v1.8.0：共享中继是第五个标准服务）：control_plane.url = https://<IP>:<控制面端口>；
 *   control_plane.connect_address = "127.0.0.1"（单机时连回环、证书仍按公网 IP 核对，避开云主机连不回自己公网 IP 的问题；多机部署加 --no-connect-address）。
 *   relay.json 不在时从样例新建：与控制面同一张证书（/etc/kwl/tls/cp.crt）、端口 8446；中继受众席位公钥与启动见 relay-setup.sh
 * - 控制台 config.json：control_plane_base（文件不在时按样例新建）；已打包的 index.html 页内 CSP 的 connect-src 同步换成新控制面来源
 * 以后换成域名：把这几项改成域名地址、换证书即可，不用改代码（部署手册 4.6）。
 * 签名服务配置不涉及地址，按部署手册第 6 节另做。
 */
import { chownSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const one = (n) => {
  const i = args.indexOf(`--${n}`);
  return i < 0 ? null : (args[i + 1] ?? "");
};
const die = (m) => {
  console.error(`[ip-config] ${m}`);
  process.exit(2);
};
const app = one("app") ?? "/opt/kwl/app";
const etc = one("etc") ?? "/etc/kwl";
const ip = one("public-ip");
const consoleDir = one("console-dir");
if (!ip || !isIPv4(ip)) die("--public-ip 须为 IPv4 地址（如 203.0.113.10）");
// D-218：取消 IP 白名单准入（运维网段）——老命令里的 --ops-cidr 不报错，提示已忽略
if (args.includes("--ops-cidr")) console.log("[ip-config] 提示：--ops-cidr 已废弃、已忽略（D-218：控制台与平台运营不再按来源 IP 准入，靠 TLS + 账号密码 + 角色权限 + 登录限流与锁定）");

const load = (role) => {
  const f = join(etc, `${role}.json`);
  const src = existsSync(f) ? f : join(app, "deploy/config", `${role}.example.json`);
  try {
    return { file: f, cfg: JSON.parse(readFileSync(src, "utf8")), fresh: src !== f };
  } catch {
    die(`${src} 读不出或不是 JSON`);
  }
};
const save = (file, cfg, mode = 0o640) => {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cfg, null, 2)}\n`, { mode });
  // 沿用原文件的属主与属组（root:kwl）：写临时文件再改名会变成 root:root，服务用户 kwl 读不到配置、服务起不来——
  // 首次安装时 install.sh 之后统一改属组所以没暴露，单独重跑本脚本换 IP 时会把服务弄停（第 50 批虚机换 IP 演练发现）
  if (existsSync(file)) {
    const st = statSync(file);
    chownSync(tmp, st.uid, st.gid);
  }
  renameSync(tmp, file);
};

// 控制面
const cp = load("control-plane");
const cpPort = Number(cp.cfg.listen?.port ?? 8443);
const cpUrl = `https://${ip}${cpPort === 443 ? "" : `:${cpPort}`}`;
const consoleOrigin = `https://${ip}`; // 浏览器来源不带 :443
cp.cfg.console ??= {};
const keep = (cp.cfg.console.origins ?? []).filter((o) => typeof o === "string" && !o.includes("kwl.example.com") && !/^https:\/\/\d{1,3}(\.\d{1,3}){3}$/.test(o));
cp.cfg.console.origins = [consoleOrigin, ...keep];
// D-218 废弃项：运维网段与旧的 console.staff_mfa（V55 的两步验证用新配置项 console.mfa，缺省必须；生产入口见到只提示“已忽略”；这里从配置里删掉，免得误以为还在生效）
const dropped = [];
if (cp.cfg.ops && typeof cp.cfg.ops === "object" && "allow_cidrs" in cp.cfg.ops) {
  delete cp.cfg.ops.allow_cidrs;
  dropped.push("ops.allow_cidrs");
  if (Object.keys(cp.cfg.ops).length === 0) delete cp.cfg.ops;
}
if ("staff_mfa" in cp.cfg.console) {
  delete cp.cfg.console.staff_mfa;
  dropped.push("console.staff_mfa");
}
const adminEmail = one("admin-email");
if (adminEmail) cp.cfg.console.bootstrap_admin = { email: adminEmail, name: one("admin-name") ?? cp.cfg.console.bootstrap_admin?.name ?? "系统管理员" };
save(cp.file, cp.cfg);
console.log(`[ip-config] ${cp.file}：console.origins=${JSON.stringify(cp.cfg.console.origins)}${cp.fresh ? "（从样例新建：其余必改项见部署手册第 6 节）" : ""}`);
if (dropped.length) console.log(`[ip-config] ${cp.file}：删掉已废弃的 ${dropped.join("、")}（D-218：控制台与平台运营不再按来源 IP 准入；两步验证自 V55 起由 console.mfa 控制，缺省必须，不用配置）`);

// 网关、检索、共享中继
for (const role of ["gateway", "search", "relay"]) {
  const r = load(role);
  r.cfg.control_plane ??= { keys_file: "/etc/kwl/public/cp-public-keys.json" };
  r.cfg.control_plane.url = cpUrl;
  if (args.includes("--no-connect-address")) delete r.cfg.control_plane.connect_address;
  else r.cfg.control_plane.connect_address = "127.0.0.1";
  save(r.file, r.cfg);
  console.log(`[ip-config] ${r.file}：control_plane.url=${cpUrl}${r.cfg.control_plane.connect_address ? `，connect_address=${r.cfg.control_plane.connect_address}` : ""}${r.fresh ? "（从样例新建）" : ""}`);
}

// 控制台运行配置
if (consoleDir) {
  const f = join(consoleDir, "config.json");
  let c;
  try {
    c = JSON.parse(readFileSync(existsSync(f) ? f : join(app, "deploy/console/config.example.json"), "utf8"));
  } catch {
    die(`${f} 读不出或不是 JSON`);
  }
  c.control_plane_base = cpUrl;
  save(f, c, 0o644);
  console.log(`[ip-config] ${f}：control_plane_base=${cpUrl}`);
  // 页内 CSP（第 52 批）：控制台打包时把控制面来源写进 index.html 的 connect-src；只改 config.json 不改它，换 IP 后浏览器拦下全部接口请求、
  // 控制台登录不了（11-20 换 IP 演练漏掉，11-21 浏览器实测发现）。用打包脚本同一个函数改写，与重新打包结果一致
  const html = join(consoleDir, "index.html");
  if (existsSync(html)) {
    const { connectSrcFor, withConnectSrc, cspOf } = await import(pathToFileURL(join(app, "scripts/build-console.mjs")).href);
    const before = readFileSync(html, "utf8");
    const after = withConnectSrc(before, connectSrcFor(new URL(cpUrl).origin));
    if (after !== before) {
      const st = statSync(html);
      const tmp = `${html}.tmp-${process.pid}`;
      writeFileSync(tmp, after, { mode: 0o644 });
      try {
        chownSync(tmp, st.uid, st.gid);
      } catch {}
      renameSync(tmp, html);
    }
    console.log(`[ip-config] ${html}：页内 CSP ${/connect-src ([^;]*)/.exec(cspOf(after) ?? "")?.[0] ?? "?"}${after === before ? "（未变）" : ""}`);
  }
}
