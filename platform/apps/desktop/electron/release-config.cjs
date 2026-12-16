/**
 * 安装包内置的上游地址与公钥钉住集（审计 S5；第 04 篇 §5.1“网关、检索与控制面的目的地随客户端构建固定”）。
 *
 * - 文件 `electron/release.json` 打进 asar，安装包形态下**只认它**：内核环境按白名单构造（复核 B3-A02）——进程环境里只保留
 *   操作系统必需的变量，任何 ZR_* 配置项、NODE_OPTIONS 等运行时注入变量都不进入内核（本机其他程序或用户环境不能把推理流量改投他处，
 *   也不能替换入口脚本或数据目录）；
 * - asar 完整性：熔断 EnableEmbeddedAsarIntegrityValidation、OnlyLoadAppFromAsar、RunAsNode 关闭已在 electron-builder.yml 配置（第 4 批），
 *   release.json 随 asar 受其保护；按用户安装时安装目录对本人可写，同一 Windows 账户下的恶意程序不在防护范围内（要防这一层选按机器安装）；
 * - 地址必须 https；钉住集为 `sha256/<base64>`，至少两把（当前 + 备份），否则该上游不配置（闸门侧按 requirePins 拒绝发出）；
 * - 安装包形态模型提供方固定为真实上游（经出站闸门），不会以离线模拟运行；
 * - 同时下发 ZR_UPSTREAM_TLS=strict：回环 http 也不允许、中软上游缺钉住即拒绝（packages/egress-gate/src/tls-check.ts）。
 * 本模块无 Electron 依赖，可单测。
 */
const fs = require("node:fs");
const { createPublicKey, verify: edVerify, X509Certificate } = require("node:crypto");

const PIN_RE = /^sha256\/[A-Za-z0-9+/]{43}=$/;

/** 安装包形态从进程环境中剔除的配置项（上游、钉住、传输策略与开发形态的令牌/密钥）。白名单之外本就不传，此表留作说明与单测。 */
const ROUTING_ENV = /^ZR_(?:GATEWAY_|SEARCH_|CONTROL_PLANE_|DIST_|SUPPORT_|NOTIFY_|RELAY_|CLOUD_CA|CONTENT_KEYS|UPSTREAM_TLS|SEAT_TOKEN|BYOK_|MOONSHOT_|PRIVATE_|MODEL_PROVIDER|GATE_FETCH|FETCH_ALLOWLIST|FIRM_L3A|FIRM_SUPPORT_|FIRM_SHARE_RELAY)/;

/**
 * 安装包形态内核环境的白名单（复核 B3-A02）：只保留操作系统与运行时正常工作所需的变量（大小写不敏感，Windows 环境变量名不区分大小写）。
 * 不含 NODE_OPTIONS、NODE_PATH、ELECTRON_*、任何 ZR_* / KWL_*、代理与 CA 变量（出站一律经闸门，闸门按随包钉住集核对证书）。
 */
const OS_ENV_ALLOW = new Set(
  [
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "OS", "TEMP", "TMP", "TMPDIR", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "PUBLIC", "ALLUSERSPROFILE",
    "COMPUTERNAME", "USERNAME", "USERDOMAIN", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER",
    "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "TZ", "XDG_RUNTIME_DIR",
  ].map((k) => k.toUpperCase()),
);

function httpsUrl(v) {
  if (typeof v !== "string" || v.length > 300) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return v.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function pinList(v) {
  if (!Array.isArray(v)) return null;
  const out = [...new Set(v.map((x) => String(x).trim()).filter(Boolean))];
  if (out.length < 2 || out.length > 8 || !out.every((p) => PIN_RE.test(p))) return null;
  return out;
}

/**
 * 中软云端私有 CA（偏离 D-212）：1～4 张 PEM 证书，每张都必须是 CA 证书（basicConstraints CA:TRUE）、不得夹带私钥、总长 ≤ 32 KB。
 * 只用于演示/测试部署（没有域名、拿不到公共 CA 证书时）；闸门对中软上游只认这把 CA（替换公共根），钉住集照常必须命中。不合格返回 null。
 */
function caBundle(v) {
  if (typeof v !== "string" || v.length > 32 * 1024 || /PRIVATE KEY/.test(v)) return null;
  const blocks = v.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (blocks.length < 1 || blocks.length > 4) return null;
  for (const b of blocks) {
    try {
      if (new X509Certificate(b).ca !== true) return null;
    } catch {
      return null;
    }
  }
  return `${blocks.join("\n")}\n`;
}

/** 中软上游：地址 + 钉住集成对出现（签名的云端地址配置按这张表改写）。 */
const UPSTREAM_PAIRS = [
  ["gateway_base", "gateway_pins", "ZR_GATEWAY_BASE", "ZR_GATEWAY_PINS"],
  ["search_base", "search_pins", "ZR_SEARCH_BASE", "ZR_SEARCH_PINS"],
  ["control_plane_base", "control_plane_pins", "ZR_CONTROL_PLANE_BASE", "ZR_CONTROL_PLANE_PINS"],
  ["dist_base", "dist_pins", "ZR_DIST_BASE", "ZR_DIST_PINS"],
  ["support_base", "support_pins", "ZR_SUPPORT_BASE", "ZR_SUPPORT_PINS"],
  ["notify_base", "notify_pins", "ZR_NOTIFY_BASE", "ZR_NOTIFY_PINS"],
  ["relay_base", "relay_pins", "ZR_RELAY_BASE", "ZR_RELAY_PINS"],
];

/**
 * 读取 release.json → { env, problems }。缺文件不是错误（安装包未配置云端：只有本机能力，控制面缺失即退出模式）；
 * 每一项不合法都单独列出问题且不进入环境（失败关闭）。
 */
/** { kid: PEM } 公钥表：kid 只许 [A-Za-z0-9_.-]{1,64}、每把必须是 Ed25519 公钥；不合格返回 null。 */
function keyTable(v, min = 1) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = {};
  for (const [kid, pem] of Object.entries(v)) {
    if (!/^[A-Za-z0-9_.-]{1,64}$/.test(kid) || typeof pem !== "string") return null;
    // 只收公钥（复核 S6A-10：createPublicKey 也接受私钥 PEM 并导出公钥——误填私钥会随安装包分发）
    if (!/^\s*-----BEGIN PUBLIC KEY-----/.test(pem) || /PRIVATE KEY/.test(pem)) return null;
    try {
      if (createPublicKey(pem).asymmetricKeyType !== "ed25519") return null;
    } catch {
      return null;
    }
    out[kid] = pem;
  }
  const n = Object.keys(out).length;
  return n >= min && n <= 8 ? out : null;
}

function loadReleaseConfig(file) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return { env: {}, problems: e && e.code === "ENOENT" ? [] : ["release.json 无法解析"], update: null };
  }
  const env = {};
  const problems = [];
  // 正式发布（放了 release.json 且未标 test_build；与打包门禁同一判据）：内核在安装包形态拒载开发内容签名公钥（复核 A-14 余项）
  if (raw.test_build !== true) env.ZR_RELEASE_BUILD = "1";
  // 主对话前缀缓存时长：缺省 1 小时；上游对 1 小时档的写入单价更高，运营要控成本时写 "5m"
  if (raw.model_cache_ttl === "5m") env.ZR_MODEL_CACHE_TTL = "5m";
  else if (raw.model_cache_ttl !== undefined && raw.model_cache_ttl !== "1h") problems.push("model_cache_ttl 只能是 1h 或 5m");
  const pair = (baseKey, pinsKey, envBase, envPins) => {
    if (raw[baseKey] === undefined) return;
    const base = httpsUrl(raw[baseKey]);
    const pins = pinList(raw[pinsKey]);
    if (!base) problems.push(`${baseKey} 必须是 https 地址`);
    else if (!pins) problems.push(`${pinsKey} 须为至少两把 sha256/<base64> 钉住值（当前 + 备份）`);
    else {
      env[envBase] = base;
      env[envPins] = pins.join(",");
    }
  };
  pair("gateway_base", "gateway_pins", "ZR_GATEWAY_BASE", "ZR_GATEWAY_PINS");
  pair("search_base", "search_pins", "ZR_SEARCH_BASE", "ZR_SEARCH_PINS");
  pair("control_plane_base", "control_plane_pins", "ZR_CONTROL_PLANE_BASE", "ZR_CONTROL_PLANE_PINS");
  // 控制面签名公钥表与席位令牌公钥表（云端持久化与 KMS 设计 v1 §4：安装包曾只带地址与钉住，内核公钥表为空 → 一切控制面文档按未知密钥拒收）。
  // 形如 { "<kid>": "<Ed25519 公钥 SPKI PEM>" }；配置了控制面就必须两表都有、每把都能解析为 Ed25519 公钥，否则整组控制面配置不生效并报告。
  if (env.ZR_CONTROL_PLANE_BASE) {
    // 控制面签名公钥至少两把（当前 + 预置的下一把，轮换不必改格式；云端持久化与 KMS 设计 v1 §4.7），至多 8 把
    const cp = keyTable(raw.control_plane_keys, 2);
    const seat = keyTable(raw.seat_keys);
    if (!cp || !seat) {
      problems.push("control_plane_keys 须为 2–8 把、seat_keys 须为 1–8 把 { kid: Ed25519 公钥 PEM }（只收公钥）");
      delete env.ZR_CONTROL_PLANE_BASE;
      delete env.ZR_CONTROL_PLANE_PINS;
    } else {
      env.ZR_CONTROL_PLANE_KEYS = JSON.stringify(cp);
      env.ZR_SEAT_KEYS = JSON.stringify(seat);
    }
  }
  // 内容分发（第 8 批 S6/S7）：法规库与方法模板的在线更新地址（钉住集同其他中软上游）、通道与内容签名公钥。
  // content_keys 只用于轮换后的新内容签名公钥（随包公钥始终可信）；每把须为 Ed25519 公钥，1–8 把；缺省不检查在线更新
  pair("dist_base", "dist_pins", "ZR_DIST_BASE", "ZR_DIST_PINS");
  if (env.ZR_DIST_BASE) {
    if (raw.dist_channel !== undefined && raw.dist_channel !== "stable" && raw.dist_channel !== "beta") problems.push("dist_channel 只能是 stable 或 beta");
    else if (raw.dist_channel === "beta") env.ZR_DIST_CHANNEL = "beta";
    if (raw.content_keys !== undefined) {
      const ok = Array.isArray(raw.content_keys) && raw.content_keys.length >= 1 && raw.content_keys.length <= 8 && keyTable(Object.fromEntries(raw.content_keys.map((k, i) => [`k${i}`, k])));
      if (!ok) problems.push("content_keys 须为 1–8 把 Ed25519 公钥 PEM（只收公钥）");
      else env.ZR_CONTENT_KEYS = JSON.stringify(raw.content_keys);
    }
    // 停用的内容签名公钥指纹（复核 S8A-18：随包公钥“始终可信”，旧钥泄露后须能停用）
    if (raw.content_keys_revoked !== undefined) {
      const ok = Array.isArray(raw.content_keys_revoked) && raw.content_keys_revoked.length <= 16 && raw.content_keys_revoked.every((k) => typeof k === "string" && /^[A-Za-z0-9_-]{16}$/.test(k));
      if (!ok) problems.push("content_keys_revoked 须为至多 16 个公钥指纹（16 位）");
      else env.ZR_CONTENT_KEYS_REVOKED = JSON.stringify(raw.content_keys_revoked);
    }
  }
  // 支持服务（第 9 批 S13）：律师确认上传的脱敏诊断包；缺省不配置 = 只能导出文件
  pair("support_base", "support_pins", "ZR_SUPPORT_BASE", "ZR_SUPPORT_PINS");
  // 通知服务（第 10 批 S9）：期限提醒的登记与到时取回；缺省不配置 = 提醒只在本机响（电脑关机时不提醒）
  pair("notify_base", "notify_pins", "ZR_NOTIFY_BASE", "ZR_NOTIFY_PINS");
  // 共享中继（第 11 批 S11）：团队事项的密文同步；缺省不配置 = 团队事项只能经律所共享文件夹同步。律所是否使用另由律所策略决定
  pair("relay_base", "relay_pins", "ZR_RELAY_BASE", "ZR_RELAY_PINS");
  // 中软云端私有 CA（偏离 D-212）：只许测试/演示构建（test_build: true）带；正式发布用公共 CA 证书（含 Let's Encrypt 的 IP 地址证书）
  if (raw.cloud_ca_pem !== undefined) {
    const ca = caBundle(raw.cloud_ca_pem);
    if (raw.test_build !== true) problems.push("cloud_ca_pem 只用于演示/测试构建（test_build: true）；正式发布请用公共 CA 签发的证书");
    else if (!ca) problems.push("cloud_ca_pem 须为 1～4 张 CA 证书 PEM（basicConstraints CA:TRUE，不含私钥）");
    else env.ZR_CLOUD_CA_PEM = ca;
  }
  // 自动更新（W7）：更新源地址、钉住集与发布签名公钥只认这里（主进程使用，不进内核环境）；三项缺一即不检查更新
  let update = null;
  if (raw.update_base !== undefined) {
    const base = httpsUrl(raw.update_base);
    const pins = pinList(raw.update_pins);
    const keys = Array.isArray(raw.update_keys) ? raw.update_keys.map(String).filter((k) => /^[A-Za-z0-9+/]{40,120}={0,2}$/.test(k)) : [];
    if (!base) problems.push("update_base 必须是 https 地址");
    else if (!pins) problems.push("update_pins 须为至少两把 sha256/<base64> 钉住值（当前 + 备份）");
    else if (keys.length === 0 || keys.length !== raw.update_keys.length) problems.push("update_keys 须为 Ed25519 公钥（SPKI DER base64）列表");
    else {
      // 可选：Authenticode 发布者（代码签名证书主体 CN，正式证书到位后填写）——更新安装前另行核对
      const publishers = Array.isArray(raw.update_publishers) ? raw.update_publishers.map(String).filter((x) => x.length > 0 && x.length <= 200) : [];
      update = { base, pins, keys, publishers, channel: raw.update_channel === "beta" ? "beta" : "latest" };
    }
  }
  // 签名的云端地址配置（偏离 D-213）：release.json 带了验签公钥才启用；地址迁移（IP → 域名、换证书钉住）不必重装客户端
  let endpointProfile = null;
  if (raw.endpoint_profile !== undefined) {
    const ep = raw.endpoint_profile;
    const keys = ep && typeof ep === "object" ? keyTable(ep.keys, 1) : null;
    const dep = ep && typeof ep.deployment === "string" && /^[a-z0-9][a-z0-9-]{0,47}$/.test(ep.deployment) ? ep.deployment : null;
    if (!keys || !dep) problems.push("endpoint_profile 须为 { deployment: 小写标识, keys: { kid: Ed25519 公钥 PEM } }（1–8 把，只收公钥）");
    else endpointProfile = { keys, deployment: dep, testBuild: raw.test_build === true };
  }
  // testBuild：内部测试/演示包（第 54 批：主进程据此决定是否开放 KWL_DIAG_KERNEL_LOG 取证通道；正式包恒为 false）
  return { env, problems, update, endpointProfile, testBuild: raw.test_build === true };
}

/**
 * 签名的云端地址配置（偏离 D-213）：本机数据目录下的 cloud-endpoints.json，由发布方用离线 Ed25519 私钥签名（scripts/endpoint-profile.mjs）。
 * 形如 { "v": 1, "kid": "<kid>", "payload": "<base64 的 JSON>", "sig": "<base64 签名>" }；payload 为
 * { "kind": "kwl-endpoints", "deployment": "<与 release.json 一致>", "seq": 正整数, "issued_at": ISO 时间,
 *   "<上游>_base"/"<上游>_pins"...（控制面、网关、检索三项必须齐全）, 可选 "cloud_ca_pem"（字符串或 null；null 表示只认公共根） }。
 *
 * 规则（失败关闭：任何一项不合格整份不生效，并列出问题）：
 * - 只在安装包形态、release.json 带 endpoint_profile 时读取；签名必须由其中一把公钥验过，deployment 必须一致；
 * - 只能改地址、钉住集与私有 CA；控制面签名公钥表、席位公钥表、更新源与内容公钥**不可改**（信任锚只随安装包）；
 * - 私有 CA 同 release.json：只许测试/演示构建；
 * - 防回滚（第 52 批，偏离 D-217）：生效过的配置原样存一份（appliedFile，缺省不存）。之后放进来的配置 seq **小于**已生效的、
 *   或 seq 相同而内容不同、或验不过签名，都不生效，继续用已生效的那份（重新验签后）——把一份更早的合法配置拷回来不能把客户端带回旧地址；
 *   要回到旧地址，签一份 seq 更大的新配置。cloud-endpoints.json 被删掉时回到随包地址（换新安装包、地址也随包变了时就是这么用的），
 *   已生效记录保留，之后再放进更早的配置照样拒绝。同一账户下能改数据目录的恶意程序不在防护范围内（它也能删掉记录）。
 * 返回 { release（合并后的副本）, applied: { seq, deployment, source: "file" | "applied" } | null, problems, persist（要存为已生效记录的原文，或 null） }。
 */
function readEndpointDoc(file) {
  try {
    const text = fs.readFileSync(file, "utf8");
    if (text.length > 96 * 1024) return { missing: false, doc: null, text: null };
    return { missing: false, doc: JSON.parse(text), text };
  } catch (e) {
    return { missing: Boolean(e && e.code === "ENOENT"), doc: null, text: null };
  }
}

/** 验签并解析一份地址配置：成功返回 { p, payload }，否则 { problem }。 */
function verifyEndpointDoc(ep, doc) {
  if (!doc || doc.v !== 1 || typeof doc.payload !== "string" || typeof doc.sig !== "string" || typeof doc.kid !== "string" || doc.payload.length > 64 * 1024) {
    return { problem: "格式不对" };
  }
  const pem = Object.prototype.hasOwnProperty.call(ep.keys, doc.kid) ? ep.keys[doc.kid] : null;
  const body = Buffer.from(doc.payload, "base64");
  let ok = false;
  try {
    ok = !!pem && edVerify(null, body, createPublicKey(pem), Buffer.from(doc.sig, "base64"));
  } catch {
    ok = false;
  }
  if (!ok) return { problem: "签名无效（不是发布方签的，或已被改动）" };
  let p;
  try {
    p = JSON.parse(body.toString("utf8"));
  } catch {
    return { problem: "内容无法解析" };
  }
  if (!p || p.kind !== "kwl-endpoints" || p.deployment !== ep.deployment || !Number.isInteger(p.seq) || p.seq < 1) {
    return { problem: "不是本部署的地址配置（kind / deployment / seq 不符）" };
  }
  return { p, payload: doc.payload };
}

/** 把验过签的配置合并进随包环境：返回 { env, problems }。 */
function mergeEndpointPayload(release, p) {
  const ep = release.endpointProfile;
  const env = { ...release.env };
  const problems = [];
  for (const [baseKey, pinsKey, envBase, envPins] of UPSTREAM_PAIRS) {
    if (p[baseKey] === undefined) continue;
    const base = httpsUrl(p[baseKey]);
    const pins = pinList(p[pinsKey]);
    if (!base) problems.push(`${baseKey} 必须是 https 地址`);
    else if (!pins) problems.push(`${pinsKey} 须为至少两把 sha256/<base64> 钉住值`);
    else {
      env[envBase] = base;
      env[envPins] = pins.join(",");
    }
  }
  for (const k of ["control_plane_base", "gateway_base", "search_base"]) if (p[k] === undefined) problems.push(`缺少 ${k}（控制面、网关、检索三项须齐全）`);
  // 安装包没配控制面公钥表：不能经地址配置启用控制面（信任锚不随地址配置下发）
  if (env.ZR_CONTROL_PLANE_BASE && !env.ZR_CONTROL_PLANE_KEYS) problems.push("安装包没有控制面公钥表，不能经地址配置启用控制面");
  if (p.cloud_ca_pem !== undefined) {
    if (p.cloud_ca_pem === null) delete env.ZR_CLOUD_CA_PEM;
    else if (!ep.testBuild) problems.push("cloud_ca_pem 只用于演示/测试构建（test_build: true）");
    else {
      const ca = caBundle(p.cloud_ca_pem);
      if (!ca) problems.push("cloud_ca_pem 须为 1～4 张 CA 证书 PEM");
      else env.ZR_CLOUD_CA_PEM = ca;
    }
  }
  return { env, problems };
}

function applyEndpointProfile(release, file, appliedFile) {
  const out = { release, applied: null, problems: [], persist: null };
  if (!release || !release.endpointProfile) return out;
  const ep = release.endpointProfile;
  const cur = readEndpointDoc(file);
  // 没有地址配置文件：随包地址（已生效记录不动，之后再放进更早的配置照样拒绝）
  if (cur.missing) return out;
  // 已生效记录：验不过（换了安装包、部署标识变了、被改动）就当没有
  let prev = null;
  if (appliedFile) {
    const a = readEndpointDoc(appliedFile);
    if (!a.missing) {
      const v = a.doc ? verifyEndpointDoc(ep, a.doc) : { problem: "无法解析" };
      if (v.p) prev = { p: v.p, payload: v.payload };
      else out.problems.push(`已生效的地址配置记录${v.problem}，已忽略`);
    }
  }
  let pick = null;
  const vc = cur.doc ? verifyEndpointDoc(ep, cur.doc) : { problem: "无法解析" };
  if (!vc.p) {
    out.problems.push(`cloud-endpoints.json ${vc.problem}`);
    if (prev) pick = { ...prev, source: "applied" };
  } else if (prev && vc.p.seq < prev.p.seq) {
    out.problems.push(`cloud-endpoints.json 的 seq ${vc.p.seq} 小于已生效的 ${prev.p.seq}：拒绝回到更早的地址配置，继续用已生效的那份`);
    pick = { ...prev, source: "applied" };
  } else if (prev && vc.p.seq === prev.p.seq && vc.payload !== prev.payload) {
    out.problems.push(`cloud-endpoints.json 与已生效的配置 seq 相同（${vc.p.seq}）而内容不同：不生效，继续用已生效的那份（新配置须用更大的 seq 签发）`);
    pick = { ...prev, source: "applied" };
  } else {
    pick = { p: vc.p, payload: vc.payload, source: "file" };
  }
  if (!pick) return out;
  const merged = mergeEndpointPayload(release, pick.p);
  if (merged.problems.length) {
    out.problems.push(...merged.problems.map((m) => `${pick.source === "file" ? "cloud-endpoints.json" : "已生效的地址配置记录"}：${m}`));
    return out;
  }
  out.release = { ...release, env: merged.env };
  out.applied = { seq: pick.p.seq, deployment: pick.p.deployment, source: pick.source };
  if (pick.source === "file" && (!prev || pick.p.seq > prev.p.seq)) out.persist = cur.text;
  return out;
}

/** 安装包形态的内核环境：进程环境只取白名单里的系统变量，再叠加 release.json 与严格传输策略（其余由主进程逐项写定）。 */
function packagedKernelEnv(processEnv, release) {
  const base = {};
  for (const [k, v] of Object.entries(processEnv)) if (OS_ENV_ALLOW.has(k.toUpperCase()) && typeof v === "string") base[k] = v;
  return { ...base, ...release.env, ZR_UPSTREAM_TLS: "strict", ZR_MODEL_PROVIDER: "upstream" };
}

/**
 * 内核子进程的完整环境（复核 C-A15：从 main.cjs 抽出，可单测）。安装包形态：白名单系统变量 + release.json + 写定的数据目录与入口；
 * 开发形态：进程环境原样，数据目录与入口允许覆盖。随包运行时（runtimeEnv）最后叠加。
 */
function kernelChildEnv(o) {
  // 试用构建（trial-mode.cjs，偏离 D-160）：白名单系统变量 + 试用附加项（本机回环网关、固定试用身份）；不叠加 release.json、
  // 不下发严格传输策略、不要求控制面。只在安装包形态生效（开发形态本来就按进程环境）
  const trial = o.packaged && o.trialEnv ? o.trialEnv : null;
  const base = trial ? { ...packagedKernelEnv(o.processEnv, { env: {} }), ...trial } : o.packaged ? packagedKernelEnv(o.processEnv, o.release ?? { env: {} }) : o.processEnv;
  if (trial) delete base.ZR_UPSTREAM_TLS;
  const pick = (k, fallback) => (!o.packaged && o.processEnv[k]) || fallback;
  // 安装包形态：子进程入口只来自核验过的随包运行时（runtimeEnv），不下发指向 asar 内并不存在的文件的缺省入口；
  // 缺项即运行时损坏（复核 B4-A20）。v5 SDK 宿主已退役（K9-1），没有它的入口
  if (o.packaged) {
    for (const k of ["ZR_EGRESS_GATE_ENTRY", "ZR_KAP_HOST_ENTRY"]) if (!(o.runtimeEnv && o.runtimeEnv[k])) throw new Error(`随包运行时缺少 ${k}`);
  }
  return {
    ...base,
    ...(o.packaged ? { ...(trial ? {} : { ZR_REQUIRE_CONTROL_PLANE: "1" }), ZR_AT_REST: "required" } : {}),
    ...(o.isDev ? {} : { ZR_KERNEL_TCP: "off" }),
    ZR_KERNEL_DATA_DIR: pick("ZR_KERNEL_DATA_DIR", o.paths.dataDir),
    // 客户端版本（v9.3 P3 版本分布统计）：只认数字点分加短后缀
    ...(typeof o.appVersion === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9a-z.]{1,20})?$/.test(o.appVersion) ? { ZR_APP_VERSION: o.appVersion } : {}),
    ...(o.packaged
      ? {}
      : {
          ZR_EGRESS_GATE_ENTRY: pick("ZR_EGRESS_GATE_ENTRY", o.paths.gateEntry),
          ZR_KAP_HOST_ENTRY: pick("ZR_KAP_HOST_ENTRY", o.paths.kapEntry),
        }),
    ...(o.runtimeEnv ?? {}),
  };
}

module.exports = { loadReleaseConfig, applyEndpointProfile, packagedKernelEnv, kernelChildEnv, ROUTING_ENV, OS_ENV_ALLOW };
