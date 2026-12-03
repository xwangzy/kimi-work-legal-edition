/**
 * 第 75 批（V49，复评 #17）：模型目录“尚未与云端核对”。
 *
 * 有云端来源（已登录、已激活）却从没取到过本所的目录、也没有缓存时，内核手里只有内置的 K3 / K2.6——那只是占位，不是本所套餐里真能用的模型。
 * 原来这时 check() 照样放行、缺省落到 legal/k3：界面看起来能选能发，实际是“未经验证的默认模型回退”。现在：
 * - 列表照列内置两项，但一律不可用，原因 unverified、说明“尚未与云端核对……取到之前不能发送”；models.list 带 problem 与 unverified；
 * - 发起任务、问答发送前先向云端取一次（与进行中的那次合并）；仍取不到如实拒绝，说明为什么（连不上 / 要重新验证这台电脑 / 登录失效）；
 * - 一旦取到（或读回验签通过的缓存）立即恢复；没有云端来源（开发形态、试用版）不受影响。
 * 真实控制面 + 真实内核，控制面不可达用 setControlPlaneAvailable 模拟（断开连接，不是假答复）。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b75-catalog-unverified-secret-0123456789";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";
import { BUILTIN_CATALOG, catalogProblemText, ModelCatalogService } from "../src/services/model-catalog.ts";

const PW = "Lawyer2026secure";
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});

async function boot(dir: string): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off", ZR_BACKUP_TIMER: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv });
  open.push(k);
  return k;
}
async function close(k: Kernel): Promise<void> {
  await k.close();
  open.splice(open.indexOf(k), 1);
}
const nextBroadcast = (k: Kernel, type: string) => new Promise<Record<string, unknown>>((resolve) => k.onBroadcast((m) => m.type === type && resolve(m)));
/** 找出这台电脑的目录缓存（model-catalog.json，在工作空间目录里）。 */
function catalogCaches(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 6) return;
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (n === "model-catalog.json") out.push(p);
      else if (statSync(p).isDirectory()) walk(p, depth + 1);
    }
  };
  walk(dir, 0);
  return out;
}

test("目录服务：有云端来源却从没取到 = 尚未核对：内置两项照列但一律不可用（unverified），取到即恢复；没有云端来源不受影响", async () => {
  let fail: unknown = Object.assign(new Error("x"), { code: "cp_unreachable" });
  const svc = new ModelCatalogService({ pull: async () => { if (fail) throw fail; return { ok: 1 }; }, open: () => null, tenantId: "ten_x", cacheFile: null });
  assert.equal(svc.unverified(), true);
  assert.equal(svc.state().unverified, true);
  assert.deepEqual(svc.models(), BUILTIN_CATALOG, "列出的仍是内置两项（不写死别的、不藏）");
  const c = svc.check("legal/k3", "task");
  assert.equal(c.ok, false);
  assert.equal(!c.ok && c.reason, "unverified");
  assert.match(!c.ok ? c.message : "", /尚未与云端核对.*取到之前不能发送/);
  const list = svc.list("task");
  assert.deepEqual(list.map((m) => [m.id, m.available, m.reason]), [["legal/k3", false, "unverified"], ["legal/k2.6", false, "unverified"]]);
  assert.ok(list.every((m) => /尚未与云端核对/.test(String(m.reason_text))));
  // 发送前取一次：仍取不到 → false，原因记下
  assert.equal(await svc.ensureVerified("test"), false);
  assert.equal(svc.problem()?.code, "cp_unreachable");
  assert.match(catalogProblemText("cp_unreachable", null, { unverified: true }), /暂时连不上云端，还没取到本所的模型目录，取到之前不能发送/);
  assert.match(catalogProblemText("device_reverify_required", null, { unverified: true }), /验证已失效，还没取到本所的模型目录.*重新验证这台电脑/);
  assert.match(catalogProblemText("session_expired", null, { unverified: true }), /登录状态失效，还没取到.*请重新登录/);
  assert.match(catalogProblemText("catalog_unverified", null), /^尚未与云端核对/);
  // 已取到过的旧说明不变（显示的是哪天的版本）
  assert.match(catalogProblemText("cp_unreachable", "2026-11-26T07:06:18.000Z"), /11月26日取到的版本/);
  // 答复验签不过：仍是“没取到”
  fail = null;
  assert.equal(await svc.ensureVerified("test2"), false, "3 秒节流内不再取：仍未核对");

  // 没有云端来源（开发形态、试用版、待激活）：内置两项就是全部，照常可用
  const dev = new ModelCatalogService({ pull: null, open: () => null, tenantId: "ten_x", cacheFile: null });
  assert.equal(dev.unverified(), false);
  assert.equal(dev.check("legal/k3", "task").ok, true);
  assert.equal(await dev.ensureVerified("test"), true);
});

test("真实控制面 + 内核：从没取到目录时任务与问答都不发送、如实说原因；控制面恢复后取到目录即可发送", { timeout: 300_000 }, async () => {
  cloud = await startCloudCp({ tenant: "b75unv", accountCa: true });
  const dir = mkdtempSync(join(tmpdir(), "kwl-b75-unv-"));
  let k = await boot(dir);
  const ra = nextBroadcast(k, "kernel.restart_for_identity");
  await k.invoke("account.register", { email: "unv-b75@example.cn", password: PW, name: "甲律师" });
  await ra;
  await close(k);
  k = await boot(dir);
  assert.equal(((await k.invoke("control_plane.sync")) as any).report.steps.seat, "accepted");
  const okList = (await k.invoke("models.list", { scope: "task", refresh: true })) as any;
  assert.equal(okList.source, "cloud", JSON.stringify({ s: okList.source, p: okList.problem, u: okList.unverified, v: okList.version }));
  assert.equal(okList.unverified, false);
  assert.equal(okList.problem, undefined);
  await close(k);

  // 这台电脑没有目录缓存（新装、缓存被清），控制面此刻不可达
  const caches = catalogCaches(dir);
  assert.ok(caches.length >= 1, "取到过目录就有缓存");
  for (const f of caches) rmSync(f);
  cloud.setControlPlaneAvailable(false);
  k = await boot(dir);
  const list = (await k.invoke("models.list", { scope: "task" })) as any;
  assert.equal(list.source, "builtin");
  assert.equal(list.unverified, true);
  assert.ok(list.models.length >= 1 && list.models.every((m: any) => m.available === false && m.reason === "unverified"), JSON.stringify(list.models));
  assert.ok(list.problem, "要如实给出");
  assert.match(list.problem.text, /取到之前不能发送/);

  // 发起任务：如实拒绝，不拿内置的 K3 顶上
  const { matter } = (await k.invoke("matters.create", { title: "未核对目录", stance: "原告", consent_status: "not_required" })) as any;
  const est = (await k.invoke("runs.estimate", { matter_id: matter.matter_id, scenario: "a1.agent_task", document_version_ids: [] })) as any;
  await assert.rejects(
    k.invoke("runs.start", { matter_id: matter.matter_id, estimate_id: est.estimate_id, idempotency_key: `b75-unv-${Date.now()}`, goal: "请简要回答", plan_first: false, mode: "default" }),
    (e: any) => {
      assert.match(String(e?.message), /还没取到本所的模型目录，取到之前不能发送/);
      assert.equal(e?.detail?.reason, "unverified");
      return true;
    },
  );
  // 问答：同样不发送
  await assert.rejects(k.invoke("chat.send", { text: "合同解除的通知期限一般怎么算？" }), /还没取到本所的模型目录，取到之前不能发送/);
  // 也不能记住一个没核对过的模型
  await assert.rejects(k.invoke("models.select", { scope: "task", id: "legal/k3" }), /尚未与云端核对/);

  // 控制面恢复：取到目录即恢复（界面“重试” = refresh:true）
  cloud.setControlPlaneAvailable(true);
  // “重试”按 5 秒节流（刚才发送前那次取不到也算一次）：过了节流再点
  await new Promise((r) => setTimeout(r, 5_200));
  const back = (await k.invoke("models.list", { scope: "task", refresh: true })) as any;
  assert.equal(back.source, "cloud");
  assert.equal(back.unverified, false);
  assert.equal(back.problem, undefined, JSON.stringify(back.problem));
  assert.ok(back.models.some((m: any) => m.id === "legal/k3" && m.available === true));
  assert.ok(existsSync(catalogCaches(dir)[0] ?? ""), "重新取到后又有缓存");
  assert.deepEqual(await k.invoke("models.select", { scope: "task", id: "legal/k3" }), { ok: true, scope: "task", selected: "legal/k3", label: back.models.find((m: any) => m.id === "legal/k3").label });
  await close(k);
});
