/**
 * 出站面总表的门禁（V55 §4.6、S1）：下面五类逐项都要映射到 docs/privacy/egress-surfaces.json 的某一行，缺一个就失败——
 * ①用途清单的每个取值；②egress-paths.json 的每个通道；③去向类型的每个取值（取自最新一次建表的约束）；④闸门每条路由；⑤联网代码的每个位置与更新器。
 * 操作系统层面的出口（听写、错误报告）扫不到，发版前由内核负责人对照签字。云端第二跳由网关与检索服务启动时对表（firm-trust purposes.ts）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EGRESS_PURPOSES, SECOND_HOP_HOSTS } from "@zr-legal/firm-trust/purposes";
import { ROUTE_USES, useAllowed } from "../src/server.ts";
// @ts-expect-error 脚本没有类型声明
import { renderSurfaces } from "../../../scripts/gen-egress-surfaces.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const read = (p: string): string => readFileSync(join(root, p), "utf8");
interface Row { id: string; name: string; what: string; path: string; recognition: string; needs_basis: string; uses: string[]; records: string; default: string; cost: string; receivers: string[]; personal_info: string; classes: number[]; channels: string[]; destinations: string[]; sources: string[]; gate_routes: string[]; status: string }
const doc = JSON.parse(read("docs/privacy/egress-surfaces.json")) as { rows: Row[]; receivers: { id: string; name: string; gets: string; place: string; retention: string }[] };
const missing = (want: readonly string[], pick: (r: Row) => readonly string[]): string[] => {
  const got = new Set(doc.rows.flatMap((r) => [...pick(r)]));
  return want.filter((x) => !got.has(x));
};
const extra = (want: readonly string[], pick: (r: Row) => readonly string[]): string[] => [...new Set(doc.rows.flatMap((r) => [...pick(r)]))].filter((x) => !want.includes(x));
const both = (what: string, want: readonly string[], pick: (r: Row) => readonly string[]): void => {
  assert.deepEqual(missing(want, pick), [], `${what}：总表里没有登记`);
  assert.deepEqual(extra(want, pick), [], `${what}：总表里多出来的`);
};

/** 去向类型：按迁移顺序取最后一次建 egress_records 表时的约束。 */
function destinationKinds(): string[] {
  const dir = "packages/kernel/src/migrations";
  let list: string[] = [];
  for (const f of readdirSync(join(root, dir)).filter((x) => x.endsWith(".sql")).sort()) {
    const m = [...read(`${dir}/${f}`).matchAll(/CREATE TABLE egress_records\w*\s*\([\s\S]*?destination_kind text NOT NULL CHECK \(destination_kind IN \(([\s\S]*?)\)\)/g)].at(-1);
    if (m) list = [...m[1]!.matchAll(/'([a-z_]+)'/g)].map((x) => x[1]!);
  }
  return list;
}
function networkSources(): string[] {
  const src = read("packages/egress-gate/test/outbound-surface.test.ts");
  const block = /const ALLOWED[^{]*\{([\s\S]*?)\n\}\);/.exec(src)![1]!;
  return [...[...block.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]!), "apps/desktop/electron/updater.cjs"];
}

test("五类逐项登记：用途、通道、去向类型、路由、联网代码位置", () => {
  both("用途", Object.keys(EGRESS_PURPOSES), (r) => r.uses);
  both("外发通道", Object.keys(JSON.parse(read("docs/privacy/egress-paths.json")).channels), (r) => r.channels);
  const kinds = destinationKinds();
  assert.ok(kinds.length >= 10, String(kinds));
  both("去向类型", kinds, (r) => r.destinations);
  both("闸门路由", Object.keys(ROUTE_USES), (r) => r.gate_routes);
  const sources = networkSources();
  assert.ok(sources.length >= 20);
  both("联网代码位置", sources, (r) => r.sources);
});

test("路由许可的用途与总表逐条一致：哪条路由放行哪个用途，表里必须有一行这么写", () => {
  for (const [route, uses] of Object.entries(ROUTE_USES)) {
    const listed = new Set(doc.rows.filter((r) => r.gate_routes.includes(route)).flatMap((r) => r.uses));
    assert.deepEqual(uses.filter((u) => u !== "batch" && !listed.has(u)), [], `${route}：放行了总表没写的用途`);
    assert.deepEqual([...listed].filter((u) => !(uses as readonly string[]).includes(u)), [], `${route}：总表写了路由不放行的用途`);
  }
  assert.equal(useAllowed("model", "qa"), false, "问答不能走事项路由");
  assert.equal(useAllowed("qa", "task"), false);
  for (const x of [undefined, null, "", "任务", "constructor", "toString"]) assert.equal(useAllowed("model", x), false);
});

test("每行字段齐全；类编号在驻留面清单里；接收方登记了处理地点与留存；第二跳主机的用途都有出处", () => {
  const ids = new Set((JSON.parse(read("docs/privacy/residency.json")) as { rows: { id: number }[] }).rows.map((r) => r.id));
  const recv = new Set(doc.receivers.map((r) => r.id));
  for (const r of doc.rows) {
    for (const k of ["id", "name", "what", "path", "recognition", "needs_basis", "records", "default", "cost", "personal_info"] as const) assert.ok(typeof r[k] === "string" && r[k], `${r.id}.${k}`);
    assert.ok(["live", "planned", "retired", "local"].includes(r.status) && ["matter", "personal", "separate", "none"].includes(r.records), r.id);
    for (const c of r.classes) assert.ok(ids.has(c), `${r.id}：数据类 ${c} 不在驻留面清单`);
    for (const x of r.receivers) assert.ok(recv.has(x), `${r.id}：接收方 ${x} 没有登记`);
    if (r.status === "live") assert.ok(r.receivers.length > 0, `${r.id}：在用的出站没写谁收到`);
  }
  for (const r of doc.receivers) assert.ok(r.name && r.gets && r.place && r.retention, r.id);
  assert.deepEqual([...recv].filter((x) => !doc.rows.some((r) => r.receivers.includes(x))), [], "没有一行用到的接收方");
  const uses = new Set(doc.rows.flatMap((r) => r.uses));
  for (const h of SECOND_HOP_HOSTS) for (const u of h.purposes) assert.ok(uses.has(u), `${h.host} ${u}`);
});

test("给人看的说明是从总表生成的最新一份", () => {
  assert.equal(read("docs/privacy/egress-surfaces.md"), renderSurfaces(doc, EGRESS_PURPOSES));
});
