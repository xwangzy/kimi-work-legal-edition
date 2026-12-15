import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
// @ts-expect-error 脚本是 .mjs，没有类型声明
import { engineLock, SUITES } from "../../../scripts/engine-regression.mjs";

// @ts-expect-error 同上
import { audit, OUT, render } from "../../../scripts/gen-skills-license-audit.mjs";

const ROOT = new URL("../../../", import.meta.url);
const files = (Object.values(SUITES) as { files: string[] }[]).flatMap((s) => s.files);

test("引擎升级回归：登记的文件都在、不重复，锁定的版本读得出来", () => {
  for (const f of files) assert.ok(existsSync(new URL(f, ROOT)), f);
  assert.equal(new Set(files).size, files.length);
  assert.match(engineLock()?.version ?? "", /^\d+\.\d+\.\d+$/);
});

test("宿主的用例文件都登记在引擎升级回归里：新加一个没登记就在这里红", () => {
  const dir = "packages/kap-host/test/";
  const all = readdirSync(new URL(dir, ROOT)).filter((f) => f.endsWith(".test.ts")).map((f) => dir + f);
  assert.deepEqual(all.filter((f) => !files.includes(f)), []);
  assert.match(readFileSync(new URL("package.json", ROOT), "utf8"), /engine-regression\.mjs/);
});

test("方法来源与许可审计是从当前方法包生成的最新一份；改编的都有许可全文", () => {
  assert.equal(readFileSync(OUT, "utf8"), render());
  const rows = audit() as { id: string; origin: string; license: string; ext: string[] }[];
  for (const r of rows) assert.equal(r.origin === "adapted", r.ext.length > 0, r.id);
  assert.ok(existsSync(new URL("content/skills/THIRD_PARTY_LICENSES/legal-agent-skills-LICENSE", ROOT)));
});
