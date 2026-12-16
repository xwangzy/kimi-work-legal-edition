/** V55 恢复第 8 项：云端没有接口、断网、应答不对时怎么说；新电脑二次确认在云端报出能力之前一律没有这项。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSupportPackagesApi } from "../src/services/support-packages.ts";
import { createNewDeviceConfirmApi } from "../src/services/new-device-confirm.ts";

const id = { tenantId: "ten_a", userId: "usr_a", deviceId: "dev_a" } as any;

test("诊断包清单：没接通、旧服务回“没有这项”；断网、令牌取不到、应答读不懂各有说法；清单里混进的怪行丢掉", async () => {
  const mk = (send: any, token = async () => "c") => createSupportPackagesApi({ support: () => (send ? { token, send } : null), audit: () => assert.fail("只看不该记审计") });
  assert.deepEqual(await mk(null)["diagnostics.packages"]!({}, id), { supported: false, reason: "not_configured", packages: [] });
  assert.equal((await mk(async () => ({ ok: true, status: 404, body: "{}" }))["diagnostics.packages"]!({}, id)).reason, "old_service");
  await assert.rejects(() => mk(async () => ({ ok: false, reason: "support_connect_failed" }))["diagnostics.packages"]!({}, id), (e: any) => e.code === "provider_unavailable" && /没连上客服/.test(e.message));
  await assert.rejects(() => mk(async () => assert.fail("没有凭据不该发"), async () => Promise.reject(new Error("offline")))["diagnostics.packages"]!({}, id), /连不上云端/);
  await assert.rejects(() => mk(async () => ({ ok: true, status: 200, body: "<html>" }))["diagnostics.packages"]!({}, id), /读不懂/);
  const ok = await mk(async () => ({ ok: true, status: 200, body: JSON.stringify({ packages: [{ ticket: "SUP-AB12-CD34", uploaded_at: "2026-12-10T01:00:00Z", bytes: 10, expires_at: "2026-12-17T01:00:00Z" }, { ticket: "<script>", uploaded_at: "x" }] }) }))["diagnostics.packages"]!({}, id);
  assert.deepEqual(ok.packages.map((p: any) => p.ticket), ["SUP-AB12-CD34"]);
});

test("删诊断包：没删成不说删了，也不记审计；送出后断了说不确定", async () => {
  const log: string[] = [];
  const mk = (r: any) => createSupportPackagesApi({ support: () => ({ token: async () => "c", send: async () => r }), audit: (_i, a) => void log.push(a) })["diagnostics.package_delete"]!;
  const p = { ticket: "SUP-AB12-CD34" };
  await assert.rejects(() => mk({ ok: true, status: 500, body: "{}" })(p, id), /没有删掉/);
  await assert.rejects(() => mk({ ok: true, status: 404, body: '{"error":"not_found"}' })(p, id), /没有删掉/, "旧服务没有删除接口的 404 不能当成删了");
  await assert.rejects(() => mk({ ok: false, reason: "support_timeout" })(p, id), /不确定删掉没有/);
  assert.deepEqual(log, []);
  assert.deepEqual(await mk({ ok: true, status: 200, body: '{"ok":true}' })(p, id), { deleted: true, already_gone: false });
  assert.deepEqual(log, ["diagnostics.package_deleted"]);
});

test("新电脑二次确认：云端没报出能力、团队账号、断网都回没有这项，且不发请求；有能力时按约定读写并记审计", async () => {
  const calls: unknown[] = [];
  const log: string[] = [];
  const mk = (o: { features?: () => Promise<readonly string[] | null>; personal?: boolean }) =>
    createNewDeviceConfirmApi({
      features: o.features ?? (async () => ["new_device_confirm"]),
      personal: () => o.personal ?? true,
      account: async (m, p, b) => {
        calls.push([m, p, b]);
        return m === "GET" ? { on: false, pending: [{ device_id: "dev_new", name: " 家里的电脑 ", platform: "win32", code: "042137", requested_at: "2026-12-16T01:00:00Z" }, { device_id: "../x", requested_at: "1" }] } : { on: b?.on === true, ok: true };
      },
      audit: (_i, a, o2) => void log.push(`${a}:${o2}`),
    });
  for (const o of [{ features: async () => [] }, { features: async () => null }, { features: async () => Promise.reject(new Error("offline")) }, { personal: false }]) {
    const a = mk(o);
    assert.deepEqual(await a["account.new_device_confirm"]!({}, id), { supported: false });
    await assert.rejects(() => a["account.set_new_device_confirm"]!({ on: true }, id), /还没有开通/);
  }
  assert.deepEqual(calls, []);
  const a = mk({});
  assert.deepEqual(await a["account.new_device_confirm"]!({}, id), { supported: true, on: false, pending: [{ device_id: "dev_new", name: "家里的电脑", platform: "win32", code: "042137", requested_at: "2026-12-16T01:00:00Z" }] });
  assert.deepEqual(await a["account.set_new_device_confirm"]!({ on: true }, id), { on: true });
  await a["account.decide_new_device"]!({ device_id: "dev_new", allow: false }, id);
  await assert.rejects(() => a["account.decide_new_device"]!({ device_id: "../x", allow: true }, id), (e: any) => e.code === "validation");
  await assert.rejects(() => a["account.set_new_device_confirm"]!({ on: "yes" }, id), (e: any) => e.code === "validation");
  assert.deepEqual(calls.slice(1), [["PUT", "/v1/auth/new-device-confirm", { on: true }], ["POST", "/v1/auth/new-device-confirm/dev_new", { allow: false }]]);
  assert.deepEqual(log, ["account.new_device_confirm_on:usr_a", "account.new_device_denied:dev_new"]);
});
