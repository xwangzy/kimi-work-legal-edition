/**
 * 第 74 批（V48）安全审查第三轮 SR3-P1-1 的客户端一侧：云端对团队工作空间里低于 clients.team_min_version（缺省 0.13.0）的电脑不签发席位令牌与中继凭据，
 * 答 426 client_outdated（+min_version，scope = "team"；用旧客户端认识的代码，0.12.0 据此提示“客户端版本过旧，请升级到 0.13.0 或以上”）。
 * 新客户端的说法要如实：“团队共享需要 x.y.z 或更新的客户端：请升级”，不说成“登录已失效”“等名额”。
 *
 *   U1 纯函数：发起任务的检查、席位阻断原因、问答失败、账号与控制面错误、同步一行状态。
 *   U2 控制面客户端：426 client_outdated + scope team 记下最低版本（team = true）；没有 scope 的（全局最低版本）不带 team；兼容 client_upgrade_required。
 *   U3 真实控制面 + 内核：团队工作空间里上报 0.12.0 的电脑同步时“取席位令牌”一步为 client_outdated，发起任务被挡住，原因说“团队共享需要 0.13.0 或更新的客户端：请升级”。
 *   律师端同步一行的说法见 apps/desktop/test/b74-sr3-relay-text.test.ts。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b74-sr3-team-upgrade-secret-0123456789ab";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { SoftwareSigner } from "@zr-legal/keys";
import { accountFailure, controlPlaneErrorText, seatBlockReason, seatQaReason, teamUpgradeText } from "../src/account-session.ts";
import { launchCheck } from "../src/services/launch-check.ts";
import { qaFailureText } from "../src/services/qa-chat.ts";
import { ControlPlaneClient } from "../src/control-plane/client.ts";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";

test("U1：说法如实——团队共享需要更新的客户端：请升级（不说登录失效、不说等名额）", () => {
  const base = { viaGateway: true, accountProblem: null, quota: null, now: Date.now() };
  const h = launchCheck({ ...base, clientOutdated: { min_version: "0.13.0", team: true } });
  assert.deepEqual([h?.kind, h?.code], ["outdated", "client_upgrade_required"]);
  assert.equal(h?.message, "团队共享需要 0.13.0 或更新的客户端，AI 任务与同事之间同步暂时不能用：请升级（本机的事项和文件照常可用）");
  assert.equal(launchCheck({ ...base, clientOutdated: { min_version: null, team: true } })?.message.startsWith("团队共享需要更新版本的客户端"), true, "没给版本号不编造");
  assert.match(String(launchCheck({ ...base, clientOutdated: { min_version: "1.4.0" } })?.message), /^客户端版本过旧/, "全局最低版本照旧");
  assert.equal(teamUpgradeText("0.13.0"), "团队共享需要 0.13.0 或更新的客户端：请升级");
  assert.equal(teamUpgradeText("x; drop"), "团队共享需要更新版本的客户端：请升级");
  assert.equal(controlPlaneErrorText("client_upgrade_required", { min_version: "0.13.0" }), "团队共享需要 0.13.0 或更新的客户端：请升级");
  const af = accountFailure("client_upgrade_required", null, { min_version: "0.13.0" });
  assert.deepEqual([af.status, af.text], [426, "团队共享需要 0.13.0 或更新的客户端：请升级"]);
  const team = { min_version: "0.13.0", team: true };
  assert.equal(seatBlockReason("client_outdated", team), "团队共享需要 0.13.0 或更新的客户端：请升级（云端不再签发 AI 使用授权，重新登录不能解决；经标准端点的推理与联网检索暂不可用）");
  assert.match(seatBlockReason("client_outdated", { min_version: "1.4.0" }), /^客户端版本过旧，请升级到 1\.4\.0 或以上（/, "全局最低版本");
  assert.match(seatBlockReason("client_upgrade_required"), /^团队共享需要更新版本的客户端：请升级（/);
  assert.equal(seatQaReason("client_outdated", team), "团队共享需要 0.13.0 或更新的客户端，这次没有取得回答：请升级（重新登录不能解决）");
  assert.match(String(seatQaReason("client_outdated", null)), /^客户端版本过旧，请升级到最新版本/);
  // 问答经闸门被拒（本机没有席位令牌）时按“取席位令牌”一步的结果说
  assert.match(qaFailureText("503 这台电脑暂时没有取得 AI 使用授权 [kwl:seat_unavailable]", null, { seatReason: seatQaReason("client_outdated", team) }), /^团队共享需要 0\.13\.0 或更新的客户端/);
  assert.match(qaFailureText("426 x [kwl:client_upgrade_required]"), /^团队共享需要更新版本的客户端/);
});

test("U2：控制面客户端——426 client_outdated + scope team 记下最低版本（team）；全局最低版本不带 team；兼容 client_upgrade_required", async () => {
  const signer = new SoftwareSigner(generateKeyPairSync("ed25519").privateKey);
  let reply: { status: number; body: unknown } = { status: 426, body: { error: { code: "client_outdated", message: "团队共享需要 0.13.0 或更新的客户端：请升级", min_version: "0.13.0", scope: "team" } } };
  const cp = new ControlPlaneClient({
    gov: { openSigned: (j: unknown) => j } as never,
    relay: async () => ({ ok: true, status: reply.status, body: JSON.stringify(reply.body) }) as never,
    tenantId: "ten_demo",
    device: { deviceId: "dev_demo_a_1", cert: {} as never, signer: signer as never },
    now: () => 1_000_000,
  });
  await assert.rejects(cp.relayToken(), /client_outdated/);
  assert.deepEqual(cp.clientOutdated(), { min_version: "0.13.0", at: 1_000_000, team: true });
  reply = { status: 426, body: { error: { code: "client_outdated", message: "客户端版本过旧", min_version: "1.4.0" } } };
  await assert.rejects(cp.relayToken(), /client_outdated/);
  assert.equal(cp.clientOutdated()?.team, undefined, "全局最低版本不带 team");
  reply = { status: 426, body: { error: { code: "client_upgrade_required", min_version: "0.13.0" } } };
  await assert.rejects(cp.relayToken(), /client_upgrade_required/);
  assert.equal(cp.clientOutdated()?.team, true);
});

let cloud: CloudCp | undefined;
let oldK: TestKernel | undefined;
after(async () => {
  await oldK?.kernel.close().catch(() => {});
  await cloud?.close();
});

test("U3：真实控制面 + 内核——团队里上报 0.12.0 的电脑取席位令牌一步为 client_outdated，发起任务被挡住、说“团队共享需要 0.13.0……请升级”（0.13.0 照常签出见其余 b74 用例）", { timeout: 180_000 }, async () => {
  cloud = await startCloudCp({ tenant: "ten_b74sr3up" });
  oldK = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_APP_VERSION: "0.12.0" }, "b74sr3up");
  const r = (await oldK.inv("control_plane.sync")) as { report: { steps: Record<string, string> } };
  assert.equal(r.report.steps.seat, "client_outdated", JSON.stringify(r.report.steps));
  assert.equal(r.report.steps.register, "ok", "登记照常");
  const FULL = { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" };
  const M = (await oldK.inv("matters.create", { title: "版本门的买卖合同纠纷", stance: "原告", basis: FULL, basis_source: "engagement_terms", basis_ref: "委托代理合同（虚构）第 9 条" })).matter.matter_id;
  // 本机没有席位令牌：发起被挡住，原因按“取席位令牌”一步与记下的团队最低版本说（不说登录失效、不说等名额）
  const est = (await oldK.inv("runs.estimate", { matter_id: M, scenario: "a1.agent_task", document_version_ids: [] })) as { data_where?: { start_blocked?: boolean; warning?: string | null } };
  assert.equal(est.data_where?.start_blocked, true);
  assert.match(String(est.data_where?.warning), /^团队共享需要 0\.13\.0 或更新的客户端：请升级（云端不再签发 AI 使用授权，重新登录不能解决/, JSON.stringify(est.data_where?.warning));
  const devs = [...cloud.cp.ops.tenant("ten_b74sr3up")!.devices.values()];
  assert.deepEqual(devs.map((d) => d.client_version), ["0.12.0"]);
});
