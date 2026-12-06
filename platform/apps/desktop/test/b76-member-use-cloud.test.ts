/**
 * 第 76 批 N-U11 的跨两端核对：团队成员表用的 in_use_30d / last_used_on，云端 /v1/firm/members 确实给出（只读核对控制面源码）。
 * 从 b76-lawyer-polish 拆出：按路径读控制面源码，控制面不在独立桌面仓库，这一条只在 monorepo 跑（desktop-repo/manifest.json monorepo_only_explicit）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("N-U11 跨两端：云端成员列表给出 in_use_30d 与 last_used_on", () => {
  const cp = readFileSync(fileURLToPath(new URL("../../../services/control-plane/src/server.ts", import.meta.url)), "utf8");
  assert.match(cp, /return \{ in_use_30d: daysIn\(days, T - 29, T\) > 0, last_used_on: last === null \? null : dayStr\(last\) \};/);
  assert.match(cp, /\.\.\.firmMemberUse\(x\),/);
});
