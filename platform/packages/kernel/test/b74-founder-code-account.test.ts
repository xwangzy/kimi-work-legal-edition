/**
 * 第 74 批（V48）修复 FX7 · QB-7（P1，10-真实端到端验收-B.md 缺陷表、B5-③）：律所版“使用开通码”成为创始人走不通，且把律所卡死。
 *
 * 根因：开通页“使用开通码”走 /v1/activation/redeem——不看律所是否要求账号登录就认领创始码，内核随即生成律所根、登记根并消耗码；
 * 要求账号登录的律所（运营开通的律所版缺省如此）这台电脑上没有账号，落到“你已退出登录”且没有注册入口；之后同码、新码都被“根已登记即拒创始码”挡住。
 *
 *  K1 要求账号登录的律所：onboarding.redeem 答 409、detail.reason = account_required、next = register（开通页据此带着码转到注册页）；
 *     这台电脑仍是“未激活”（没写激活记录、没有认领凭据、不重启），控制面上的码没有认领、律所根没有登记。
 *  K2 带着同一个码注册（account.register code）→ 创始管理员：重启后按律所身份运行，律所根登记、码用掉，席位令牌签出。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-founder-code-secret-0123456789ab";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatActivationCode } from "@zr-legal/firm-trust";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import type { Kernel } from "../src/index.ts";

const FIRM = "fx7-founder";
const TID = `ten_${FIRM}`;
let cloud: CloudCp | null = null;
const open: Kernel[] = [];
after(async () => {
  for (const k of open) await k.close().catch(() => {});
  await cloud?.close();
});

async function boot(dir: string): Promise<Kernel> {
  const { createKernel } = await import("../src/index.ts");
  const env: Record<string, string | undefined> = { ...process.env, ...cloud!.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off", ZR_ONBOARDING: "1", ZR_CONTROL_PLANE_SYNC_MS: "off" };
  delete env.ZR_FIRM_SLUG;
  delete env.ZR_USER_SLUG;
  delete env.ZR_SEAT_TOKEN;
  const k = await createKernel({ dataDir: dir, env: env as NodeJS.ProcessEnv });
  open.push(k);
  return k;
}

test("K1～K2：要求账号登录的律所，“使用开通码”不在本机开通、转注册页；带着同一个码注册即成为创始管理员", { timeout: 240_000 }, async () => {
  cloud = await startCloudCp({ tenant: "ten_fx7-unused" });
  cloud.cp.ops.createTenant({ tid: TID, edition: "firm", seats: 4, name: "清越律师事务所（FX7）", activationRequired: true, accountsRequired: true });
  const issued = cloud.cp.ops.issueActivationCode(TID, { member: { slug: "admin" } });
  const dir = mkdtempSync(join(tmpdir(), "kwl-fx7-founder-"));
  let a = await boot(dir);
  let restarts = 0;
  a.onBroadcast((m) => {
    if (m.type === "kernel.restart_for_identity") restarts += 1;
  });
  await assert.rejects(a.invoke("onboarding.redeem", { code: formatActivationCode(issued.code) }), (e: any) => {
    assert.equal(e.code, "conflict");
    assert.equal(e.httpStatus, 409);
    assert.deepEqual([e.detail?.reason, e.detail?.next], ["account_required", "register"]);
    assert.match(e.message, /注册账号时一起填写/);
    assert.match(e.message, /码没有用掉/);
    return true;
  });
  const st = (await a.invoke("kernel.status")) as any;
  assert.equal(st.onboarding.mode, "unactivated", "这台电脑仍未激活");
  assert.equal(restarts, 0, "不重启、不按律所身份运行");
  const t = cloud.cp.ops.tenant(TID)!;
  assert.equal(t.root_public_key_pem, null, "律所根没有登记");
  assert.equal(t.activations.get(issued.activation_id)!.status, "open", "码没有认领、没有用掉");
  const stray = readdirSync(dir, { recursive: true }).map(String).filter((f) => /activation-claim\.json$/.test(f));
  assert.deepEqual(stray, [], "本机没有留下认领凭据");

  // K2：注册页带上同一个码
  const restarted = new Promise<void>((resolve) => a.onBroadcast((m) => m.type === "kernel.restart_for_identity" && resolve()));
  const r = (await a.invoke("account.register", { email: "xu.qingyue@fx7.example.cn", password: "Lawyer2026secure", name: "许清越", code: formatActivationCode(issued.code) })) as any;
  assert.equal(r.kind, "founder", JSON.stringify(r));
  await restarted;
  await a.close();
  open.splice(open.indexOf(a), 1);
  a = await boot(dir);
  const sync = (await a.invoke("control_plane.sync")) as any;
  assert.equal(sync.report.steps.register, "ok", JSON.stringify(sync.report.steps));
  assert.equal(sync.report.steps.seat, "accepted", JSON.stringify(sync.report.steps));
  assert.ok(t.root_public_key_pem, "律所根已登记");
  assert.equal(t.activations.get(issued.activation_id)!.status, "consumed");
  const me = (await a.invoke("kernel.status")) as any;
  assert.equal(me.account.logged_in, true);
  assert.equal(existsSync(dir), true);
});
