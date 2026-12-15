/**
 * 第 74 批 FX10（V48 产品评分 M5 云端部分；D-322）：线上已持久化的套餐目录不随代码缺省变化——1.9.0 启动迁移把**仍逐字等于旧版代码缺省原文**的说明换成新口径。
 * - 判定（billing.ts planNoteUpdates）：说明逐字等于这一档历来某版代码缺省原文（含第 62 批迁移生成的“原每席位 … token，按 4.2 元/百万 token 折算”），
 *   且额度单位、每席位额度仍是现行缺省——两条都满足才换；运营改过一个字的、额度改过的、自建的、内置的一律不动；
 * - 审计：每换一档先记平台访问审计“已请求”、写盘后记 ok（operator system、action billing.plan_note_migrate、目标 = 套餐代码）；原文留在 GET /v1/ops/billing/migrations；
 * - 只做一次：之后运营再改（哪怕改回旧原文）不再动；
 * - 可回滚：只回滚代码到 1.8.0（e885a24f 原样控制面代码）读回新说明不报错、能照常改套餐，再升级回 1.9.0 不重做。
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createControlPlane, devControlPlaneKeys, type CpOpsAccessRecord, type StateStore } from "../src/index.ts";
import { CNY_CATALOG, DEFAULT_CATALOG, LEGACY_PLAN_NOTES, planNoteUpdates, validatePlan, type Catalog, type PlanSpec } from "../src/billing.ts";
import { UsageBook } from "../src/usage-ledger.ts";
import { devStaffOf, staffClient } from "./staff-fixture.ts";

const SECRET = "b74-m5-plan-notes-secret-00000000";
const here = dirname(fileURLToPath(import.meta.url));
const cleanup: (() => Promise<void> | void)[] = [];
after(async () => {
  for (const c of cleanup.reverse()) await c();
});
const memStore = (): StateStore & { data: string | null } =>
  ({
    data: null as string | null,
    load() {
      return this.data;
    },
    save(json: string) {
      this.data = json;
    },
  }) as StateStore & { data: string | null };

type CpMod = { createControlPlane: typeof createControlPlane; devControlPlaneKeys: typeof devControlPlaneKeys };
async function boot(o: { store: StateStore; usageDir: string; log?: CpOpsAccessRecord[]; mod?: CpMod }) {
  const m = o.mod ?? { createControlPlane, devControlPlaneKeys };
  const cp = m.createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: m.devControlPlaneKeys(),
    serviceSecret: SECRET,
    stateStore: o.store,
    usageBook: new UsageBook({ dir: o.usageDir }),
    devStaff: devStaffOf({ sys_1: ["sysadmin", "operator"], fin_1: ["finance"] }),
    routing: { bootstrap: { provider: { id: "csi-maas", base_url: "https://maas.jointpilot.com/v1" }, models: { "legal/k3": "kimi-k3.1-pro", "legal/k2.6": "kimi-k2.6" } }, key_id: "0123456789abcdef" },
    // 生产入口一律给 billing 段（缺省 {}）：金额目录
    billing: {},
    ...(o.log ? { opsAccessLog: (r: CpOpsAccessRecord) => void o.log!.push(r) } : {}),
  });
  await new Promise<void>((r) => cp.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(cp.server.address() as AddressInfo).port}`;
  const close = async () => {
    cp.server.closeAllConnections();
    await new Promise<void>((r) => cp.server.close(() => r()));
  };
  return { cp, ops: staffClient(() => base), close };
}
const notesOf = (plans: { id: string; note: string | null }[]) => Object.fromEntries(plans.map((p) => [p.id, p.note]));
const cny = (id: string) => CNY_CATALOG.plans.find((p) => p.id === id)!;
const old = (unit: "cny" | "tokens", id: string, i: number) => LEGACY_PLAN_NOTES[unit][id]![i]!;

test("判定口径（纯函数）：只换逐字等于旧版缺省原文、且额度仍是缺省的档；改过一个字、额度改过、自建、内置、空说明都不动", () => {
  // 第 62 批迁移生成的说明与 server.ts runB62Migration 同一写法（逐字）
  assert.deepEqual(["standard", "pro", "max", "trial"].map((id) => old("cny", id, 2)), ["原每席位 5000 万 token，按 4.2 元/百万 token 折算", "原每席位 12500 万 token，按 4.2 元/百万 token 折算", "原每席位 30000 万 token，按 4.2 元/百万 token 折算", "原每席位 2000 万 token，按 4.2 元/百万 token 折算"]);
  const p = (id: string, note: string | null, seat_quota: number, unit: "cny" | "tokens" = "cny"): PlanSpec => ({ ...(unit === "cny" ? CNY_CATALOG : DEFAULT_CATALOG).plans.find((x) => x.id === id) ?? cny("standard"), id, note, seat_quota, quota_unit: unit, origin: "ops" });
  const c: Catalog = {
    plans: [
      p("standard", old("cny", "standard", 0), 210), // 1.1.0～1.8.0 缺省原文 → 换
      p("pro", `${old("cny", "pro", 0)}。`, 525), // 运营改过一个字 → 不动
      p("max", old("cny", "max", 0), 1500), // 额度改过 → 不动（说明里写着额度数）
      p("trial", old("cny", "trial", 2), 84), // 第 62 批迁移生成的 → 换
      p("firm-x", old("cny", "standard", 0), 210), // 自建档，说明照抄缺省 → 不动
      p("no-ai", "离开团队后开的个人工作室：可登录、看本机内容；要用 AI 请购买套餐", 0),
    ],
    default_plan: "standard",
    settings: CNY_CATALOG.settings,
  };
  assert.deepEqual(planNoteUpdates(c), [
    { id: "standard", from: old("cny", "standard", 0), to: cny("standard").note },
    { id: "trial", from: old("cny", "trial", 2), to: cny("trial").note },
  ]);
  assert.equal(c.plans[0]!.note, old("cny", "standard", 0), "纯函数：不改目录");
  assert.deepEqual(planNoteUpdates({ ...c, plans: [p("standard", null, 210), p("pro", cny("pro").note, 525), p("max", old("cny", "max", 1), 1260)] }).map((u) => u.id), ["max"], "空说明不动；已是新口径不动；D-322 中间稿照换");
  // tokens 目录（开发、测试与显式配置 tokens 的部署）：第 40 批样例原文、第 44 批缺省原文同样认
  const tk = planNoteUpdates({ ...c, plans: [p("standard", old("tokens", "standard", 0), 50_000_000, "tokens"), p("pro", old("tokens", "pro", 1), 125_000_000, "tokens"), p("max", old("cny", "max", 0), 300_000_000, "tokens")] });
  assert.deepEqual(tk.map((u) => [u.id, u.to]), [["standard", DEFAULT_CATALOG.plans[0]!.note], ["pro", DEFAULT_CATALOG.plans[1]!.note]], "额度单位对不上的原文不认");
  // 新说明 ≤ 60 字、过得了套餐校验（1.8.0 同一条规则）——回滚后运营照常能改
  for (const x of [...CNY_CATALOG.plans, ...DEFAULT_CATALOG.plans]) assert.doesNotThrow(() => validatePlan(x.id, x, "ops"));
});

test("1.8.0 状态升级到 1.9.0：仍是旧原文的档换成新口径、运营改过的不动；平台访问审计“已请求 / ok”；原文进迁移记录；只做一次", async () => {
  const store = memStore();
  const usageDir = join(mkdtempSync(join(tmpdir(), "kwl-b74m5-")), "usage");
  // 先起一次得到一份状态，再把目录改成 1.8.0 线上会有的样子（1.8.0 的缺省原文 + 运营改过的档 + 额度改过的档 + 自建档），去掉迁移记录
  const e0 = await boot({ store, usageDir });
  await e0.close();
  const st = JSON.parse(store.data!);
  const set = (id: string, f: Partial<PlanSpec>) => Object.assign(st.catalog.plans.find((x: PlanSpec) => x.id === id), f);
  set("standard", { note: old("cny", "standard", 0) });
  set("pro", { note: "每席位每月 525 元额度，含专属客服（运营改过）", origin: "ops" });
  set("max", { note: old("cny", "max", 0), seat_quota: 1500, origin: "ops" });
  set("trial", { note: old("cny", "trial", 0) });
  st.catalog.plans.push({ ...cny("standard"), id: "firm-x", label: "律所定制", note: old("cny", "standard", 0), origin: "ops" });
  delete st.catalog.migrations.b74_plan_notes;
  store.data = JSON.stringify(st);

  const log: CpOpsAccessRecord[] = [];
  const e1 = await boot({ store, usageDir, log });
  const plans = (await e1.ops("sys_1", "GET", "/v1/ops/plans")).json.plans;
  assert.deepEqual(notesOf(plans), { standard: cny("standard").note, pro: "每席位每月 525 元额度，含专属客服（运营改过）", max: old("cny", "max", 0), trial: cny("trial").note, "firm-x": old("cny", "standard", 0) });
  const mig = (await e1.ops("fin_1", "GET", "/v1/ops/billing/migrations")).json;
  assert.equal(mig.b74_plan_notes.status, "applied");
  assert.deepEqual(mig.b74_plan_notes.plans, [
    { id: "standard", from: old("cny", "standard", 0), to: cny("standard").note },
    { id: "trial", from: old("cny", "trial", 0), to: cny("trial").note },
  ], "原文留在迁移记录里");
  assert.equal(mig.b62_billing.status, "native", "第 62 批记录不受影响");
  const startup = log.filter((r) => r.action === "billing.plan_note_migrate");
  assert.deepEqual(startup.map((r) => [r.operator, r.op_key, r.tid, r.target, r.result]), [["system", "startup", null, "standard", "requested"], ["system", "startup", null, "trial", "requested"], ["system", "startup", null, "standard", "ok"], ["system", "startup", null, "trial", "ok"]], "每换一档：先记已请求、写盘后记 ok");
  assert.ok(store.data!.includes(cny("trial").note!), "迁完即写盘");
  // 之后运营改说明（哪怕改回旧原文）：只做一次，再启动不动
  const put = await e1.ops("sys_1", "PUT", "/v1/ops/plans/trial", { note: old("cny", "trial", 0) });
  assert.equal(put.status, 200, put.text);
  await e1.close();
  const log2: CpOpsAccessRecord[] = [];
  const e2 = await boot({ store, usageDir, log: log2 });
  assert.equal(notesOf((await e2.ops("sys_1", "GET", "/v1/ops/plans")).json.plans).trial, old("cny", "trial", 0), "运营之后写的说明不被覆盖");
  assert.equal(log2.filter((r) => r.action === "billing.plan_note_migrate").length, 0);
  await e2.close();
});

test("审计写不进去：这次不迁、不写迁移记录（下次启动再试）", async () => {
  const store = memStore();
  const usageDir = join(mkdtempSync(join(tmpdir(), "kwl-b74m5-")), "usage");
  const e0 = await boot({ store, usageDir });
  await e0.close();
  const st = JSON.parse(store.data!);
  st.catalog.plans.find((x: PlanSpec) => x.id === "standard").note = old("cny", "standard", 0);
  delete st.catalog.migrations.b74_plan_notes;
  store.data = JSON.stringify(st);
  const cp = createControlPlane({ consoleMfa: "off", upstreamReview: "off",
    keys: devControlPlaneKeys(),
    serviceSecret: SECRET,
    stateStore: store,
    usageBook: new UsageBook({ dir: usageDir }),
    billing: {},
    opsAccessLog: () => {
      throw new Error("磁盘满");
    },
  });
  cp.server.close();
  const after1 = JSON.parse(store.data!).catalog;
  assert.equal(after1.plans.find((x: PlanSpec) => x.id === "standard").note, old("cny", "standard", 0));
  assert.equal(after1.migrations.b74_plan_notes, undefined);
  const e1 = await boot({ store, usageDir, log: [] });
  assert.equal(notesOf((await e1.ops("sys_1", "GET", "/v1/ops/plans")).json.plans).standard, cny("standard").note, "下次启动审计可写即迁");
  await e1.close();
});

/** 1.8.0（e885a24f）原样的控制面代码：仓库里没有这一提交（浅克隆）时跳过。放在包目录里（不在 src / test 下，类型检查与用例收集都不碰），裸包名照常从上层 node_modules 解析 */
function controlPlane180(): string | null {
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: here, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const tar = execFileSync("git", ["archive", "e885a24f", "platform/services/control-plane/src"], { cwd: top, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    const dir = join(here, "..", `.cp180-${randomBytes(4).toString("hex")}`);
    mkdirSync(dir, { recursive: true });
    execFileSync("tar", ["-x", "-C", dir, "--strip-components=3"], { input: tar });
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, "src", "index.ts");
  } catch {
    return null;
  }
}

test("可回滚：只回滚代码到 1.8.0（e885a24f 原样控制面）读回新说明不报错、照常改套餐；再升级回 1.9.0 不重做、不覆盖回滚期间的改动", async (t) => {
  const entry = controlPlane180();
  if (!entry) return t.skip("仓库里没有 e885a24f（浅克隆）：跳过真实 1.8.0 回滚实测");
  const store = memStore();
  const usageDir = join(mkdtempSync(join(tmpdir(), "kwl-b74m5-")), "usage");
  const e0 = await boot({ store, usageDir });
  await e0.close();
  const st = JSON.parse(store.data!);
  st.catalog.plans.find((x: PlanSpec) => x.id === "standard").note = old("cny", "standard", 0);
  delete st.catalog.migrations.b74_plan_notes;
  store.data = JSON.stringify(st);
  const e1 = await boot({ store, usageDir, log: [] });
  assert.equal(notesOf((await e1.ops("sys_1", "GET", "/v1/ops/plans")).json.plans).standard, cny("standard").note);
  await e1.close();
  // 1.8.0：读回（带 b74_plan_notes 记录与新说明）不报错，套餐列表照常；改一档说明照常
  const m180 = (await import(pathToFileURL(entry).href)) as CpMod;
  const r = await boot({ store, usageDir, mod: m180 });
  const p180 = (await r.ops("sys_1", "GET", "/v1/ops/plans")).json.plans;
  assert.equal(notesOf(p180).standard, cny("standard").note, "1.8.0 读回新说明");
  assert.equal((await r.ops("sys_1", "PUT", "/v1/ops/plans/pro", { note: "回滚期间运营改的" })).status, 200);
  await r.close();
  assert.ok(JSON.parse(store.data!).catalog.migrations.b74_plan_notes, "1.8.0 原样保留它不认的迁移记录");
  // 再升级回 1.9.0：记录在，不重做；回滚期间的改动保留
  const log: CpOpsAccessRecord[] = [];
  const e2 = await boot({ store, usageDir, log });
  const p2 = notesOf((await e2.ops("sys_1", "GET", "/v1/ops/plans")).json.plans);
  assert.deepEqual([p2.standard, p2.pro], [cny("standard").note, "回滚期间运营改的"]);
  assert.equal(log.filter((x) => x.action === "billing.plan_note_migrate").length, 0);
  await e2.close();
});
