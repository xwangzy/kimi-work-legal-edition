/**
 * V55 G0⑧：把事项密钥包给谁，只有一个出口（src/key-wrap.ts）。这里扫源码：
 * - 除 key-wrap.ts 外，产品代码里出现底层的 wrapMatterKey 即失败（含改名引入、经命名空间取用）；
 * - “包给本机”“包给恢复托管”的调用文件逐个登记，新增一处须先改这张清单。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../../../", import.meta.url)));

function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (["node_modules", "dist", "test", "tests", ".build", "release", "out"].includes(f)) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|mts|cts|js|mjs|cjs)$/.test(f) && !f.endsWith(".d.ts") && !f.includes(".bundle.")) out.push(p);
  }
  return out;
}
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const files = [...sources(join(ROOT, "packages")), ...sources(join(ROOT, "apps/desktop")).filter((p) => !p.includes("/renderer/dist/")), ...sources(join(ROOT, "scripts"))].map((p) => ({ rel: relative(ROOT, p).split("\\").join("/"), code: strip(readFileSync(p, "utf8")) }));

test("静态检查：除 key-wrap.ts 外没有别处直接调用底层包裹函数", () => {
  assert.ok(files.length > 150, `扫到的源文件太少：${files.length}`);
  const hits = files.filter((f) => /(?<!un)(?<!\w)wrapMatterKey\b/.test(f.code)).map((f) => f.rel);
  assert.deepEqual(hits.filter((f) => !f.startsWith("packages/keys/src/")).sort(), ["packages/kernel/src/key-wrap.ts"]);
  // 反向对照：扫描规则认得出一处直接调用，也不把解包函数当成包裹
  assert.match(strip("const w = wrapMatterKey(k, pub); // x"), /(?<!un)(?<!\w)wrapMatterKey\b/);
  assert.doesNotMatch(strip("// wrapMatterKey\nunwrapMatterKey(w, k)"), /(?<!un)(?<!\w)wrapMatterKey\b/);
});

test("静态检查：包给本机、包给恢复托管的调用文件逐个登记", () => {
  const use = (fn: string) => files.filter((f) => f.rel !== "packages/kernel/src/key-wrap.ts" && new RegExp(`(?<!\\w)${fn}\\(`).test(f.code)).map((f) => f.rel).sort();
  assert.deepEqual(use("wrapForSelf"), ["packages/kernel/src/api/handlers/account.ts", "packages/kernel/src/api/handlers/matters.ts", "packages/kernel/src/devices.ts", "packages/kernel/src/ws-keys.ts"]);
  assert.deepEqual(use("wrapForEscrow"), ["packages/kernel/src/api/handlers/account.ts", "packages/kernel/src/api/handlers/matters.ts", "packages/kernel/src/member-log.ts", "packages/kernel/src/services/escrow-api.ts"]);
  assert.deepEqual(use("wrapForMembers"), ["packages/kernel/src/api/handlers/account.ts", "packages/kernel/src/api/handlers/matters.ts", "packages/kernel/src/api/index.ts", "packages/kernel/src/member-log.ts"]);
});

test("静态检查：设备目录表只由目录摄取、公钥变更确认与本机自己那一行写", () => {
  const use = files.filter((f) => f.rel !== "packages/kernel/src/device-directory.ts" && /(INSERT[^`]*INTO|UPDATE|DELETE FROM) device_directory\b/.test(f.code)).map((f) => f.rel);
  assert.deepEqual(use, []);
  assert.deepEqual(files.filter((f) => f.rel !== "packages/kernel/src/device-directory.ts" && /upsertDirectoryDevice\(/.test(f.code)).map((f) => f.rel), ["packages/kernel/src/control-plane/governance.ts"]);
  assert.deepEqual(files.filter((f) => f.rel !== "packages/kernel/src/device-directory.ts" && /recordOwnDevice\(/.test(f.code)).map((f) => f.rel), ["packages/kernel/src/index.ts"]);
});
