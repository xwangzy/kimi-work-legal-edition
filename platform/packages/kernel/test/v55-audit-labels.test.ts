import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { auditLabel, hasAuditLabel } from "../src/services/audit-labels.ts";

const SRC = fileURLToPath(new URL("../src", import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap((e) => (statSync(join(d, e)).isDirectory() ? walk(join(d, e)) : e.endsWith(".ts") ? [join(d, e)] : []));

test("内核写的每个审计动作都有中文说明：新加一个没登记就在这里红", () => {
  const codes = new Set<string>();
  for (const f of walk(SRC)) for (const line of readFileSync(f, "utf8").split("\n")) if (/[aA]udit\(/.test(line)) for (const m of line.matchAll(/"([a-z][a-z0-9_]*\.[a-z0-9_.]+)"/g)) codes.add(m[1]!);
  assert.ok(codes.size > 150, String(codes.size));
  assert.deepEqual([...codes].filter((c) => !hasAuditLabel(c)).sort(), []);
});

test("拼出来的动作按类兜底；认不出的照写代号", () => {
  assert.equal(auditLabel("artifact.approved"), "签发通过");
  assert.equal(auditLabel("matter.confirm_requested_delete"), "请风控确认");
  assert.equal(auditLabel("x.y"), "x.y");
});
