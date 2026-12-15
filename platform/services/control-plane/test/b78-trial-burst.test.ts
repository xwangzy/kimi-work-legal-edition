/**
 * 第 78 批：律师反馈“连做几份 PPT 就提示进入冷静期”——根因是试用套餐代码缺省的“5 小时频率窗口”（窗口 = 84 元 × 50%，PPT 一单预占约 15.8 元）。
 * 试用总额度本身就是上限，窗口只会在额度还剩一半时挡住律师。新目录不再带窗口；已存目录启动时去掉仍是缺省值（5 小时 / 50%）的，运营改过的不动；只做一次、记审计、原值留在迁移记录。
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
import { CNY_CATALOG, DEFAULT_CATALOG, trialBurstUpdates, type Catalog, type PlanSpec } from "../src/billing.ts";
import { UsageBook } from "../src/usage-ledger.ts";
import { devStaffOf, staffClient } from "./staff-fixture.ts";

const SECRET = "b78-trial-burst-secret-000000000";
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

test("判定（纯函数）：只去掉试用档上仍是代码缺省（5 小时 / 50%）的窗口；运营改过的窗口、非试用档不动；新目录不带窗口", () => {
  assert.equal(CNY_CATALOG.plans.find((p) => p.id === "trial")!.burst, null);
  assert.equal(DEFAULT_CATALOG.plans.find((p) => p.id === "trial")!.burst, null);
  const withBurst = (id: string, burst: PlanSpec["burst"]): PlanSpec => ({ ...CNY_CATALOG.plans.find((x) => x.id === id)!, burst });
  const c: Catalog = { plans: [withBurst("standard", { hours: 5, pct: 50 }), withBurst("trial", { hours: 5, pct: 50 })], default_plan: "standard", settings: CNY_CATALOG.settings };
  assert.deepEqual(trialBurstUpdates(c), [{ id: "trial", from: { hours: 5, pct: 50 } }], "只动试用档");
  c.plans[1]!.burst = { hours: 3, pct: 30 };
  assert.deepEqual(trialBurstUpdates(c), [], "运营改过的窗口不动");
});

test("已存目录升级：试用档的缺省窗口去掉、迁移记录留原值、平台访问审计“已请求 / ok”、只做一次；之后运营再设窗口照常生效", async () => {
  const store = memStore();
  const usageDir = join(mkdtempSync(join(tmpdir(), "kwl-b78burst-")), "usage");
  const e0 = await boot({ store, usageDir });
  await e0.close();
  const st = JSON.parse(store.data!);
  st.catalog.plans.find((x: PlanSpec) => x.id === "trial").burst = { hours: 5, pct: 50 };
  delete st.catalog.migrations.b78_trial_burst;
  store.data = JSON.stringify(st);

  const log: CpOpsAccessRecord[] = [];
  const e1 = await boot({ store, usageDir, log });
  const plans = (await e1.ops("sys_1", "GET", "/v1/ops/plans")).json.plans;
  assert.equal(plans.find((p: PlanSpec) => p.id === "trial").burst, null);
  const mig = (await e1.ops("fin_1", "GET", "/v1/ops/billing/migrations")).json;
  assert.equal(mig.b78_trial_burst?.status, "applied", JSON.stringify(mig));
  assert.deepEqual(mig.b78_trial_burst.plans, [{ id: "trial", from: { hours: 5, pct: 50 } }]);
  assert.deepEqual(log.filter((r) => r.action === "billing.trial_burst_migrate").map((r) => [r.target, r.result]), [["trial", "requested"], ["trial", "ok"]]);
  assert.equal(JSON.parse(store.data!).catalog.plans.find((x: PlanSpec) => x.id === "trial").burst, null, "迁完即写盘");
  // 运营之后自己设窗口：再启动不再动
  const put = await e1.ops("sys_1", "PUT", "/v1/ops/plans/trial", { burst: { hours: 5, pct: 50 } });
  assert.equal(put.status, 200, put.text);
  await e1.close();
  const e2 = await boot({ store, usageDir });
  const plans2 = (await e2.ops("sys_1", "GET", "/v1/ops/plans")).json.plans;
  assert.deepEqual(plans2.find((p: PlanSpec) => p.id === "trial").burst, { hours: 5, pct: 50 }, "只做一次");
  await e2.close();
});
