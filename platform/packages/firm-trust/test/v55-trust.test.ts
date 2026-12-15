/** V55：用途清单与标签、第二跳主机表、审计链头、治理记录校验、成员移出判定——纯函数部分。名称均为虚构。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateDeviceKeys } from "@zr-legal/keys";
import * as ft from "../src/index.ts";

const K = generateDeviceKeys();
const f = { tid: "ten_a", deviceId: "dev_a", requestId: "rq_1", anonMatter: "an_1", dataLevel: "L2", body: "{\"a\":1}", now: 1_000_000_000_000 };
const v = (tag: string, o: object = {}) => ft.verifyPurposeTag(tag, { ...f, publicKeyPem: K.signPublicKeyPem, ...o });

test("用途清单是封闭的：许走网关的都在清单里；每个第二跳主机都写明服务、用途与说明，用途都在清单里、不重复登记", () => {
  for (const p of ft.GATEWAY_PURPOSES) assert.ok(ft.isEgressPurpose(p), p);
  for (const p of ["toString", "__proto__", "", null, 1]) assert.equal(ft.isEgressPurpose(p), false);
  const keys = ft.SECOND_HOP_HOSTS.map((r) => `${r.service} ${r.host}`);
  assert.equal(new Set(keys).size, keys.length);
  for (const r of ft.SECOND_HOP_HOSTS) assert.ok(r.purposes.length && r.purposes.every(ft.isEgressPurpose) && r.what && /^[a-z0-9.-]+$/.test(r.host), r.host);
  assert.equal(ft.secondHopRow("gateway", "API.moonshot.cn")?.host, "api.moonshot.cn");
  for (const [s, h] of [["gateway", "evil-moonshot.cn"], ["gateway", "api.moonshot.cn.evil.net"], ["search", "maas.jointpilot.com"], ["research", "moonshot.cn"]] as const) assert.equal(ft.secondHopRow(s, h), null, `${s} ${h}`);
});

test("用途标签：逐项绑定；设备公钥不知道时不算通过；字段多一个少一个都不收", () => {
  const tag = ft.signPurposeTag({ purpose: "task", ...f }, { signer: K.signPrivateKeyPem });
  assert.deepEqual(v(tag), { ok: true, purpose: "task" });
  for (const [o, why] of [[{ tid: "ten_b" }, "identity"], [{ deviceId: "dev_b" }, "identity"], [{ requestId: "rq_2" }, "request_id"], [{ anonMatter: "an_2" }, "context"], [{ dataLevel: "L1" }, "context"], [{ body: "{\"a\":2}" }, "body"], [{ now: f.now + ft.PURPOSE_TAG_MAX_SKEW_MS + 1 }, "stale"], [{ publicKeyPem: null }, "device_unknown"], [{ publicKeyPem: generateDeviceKeys().signPublicKeyPem }, "signature"]] as const) {
    const r = v(tag, o);
    assert.deepEqual([r.ok, r.ok ? "" : r.why], [false, why]);
  }
  const [a, b, c] = tag.split(".");
  const more = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(b!, "base64url").toString()), extra: "正文" })).toString("base64url");
  assert.equal((v(`${a}.${more}.${c}`) as { why: string }).why, "malformed");
});

test("成员移出：24 小时滑动窗口、按事件先后而不是数组先后；同一个人反复不算两人；只剩负责人也提醒", () => {
  const h = (n: number) => String(n).repeat(64).slice(0, 64);
  const ev = (n: number, removed: string, hours: number, remaining = 5) => ({ event_id: h(n), matter_id: "mat_x", removed, at: new Date(Date.UTC(2026, 11, 1) + hours * 3600_000).toISOString(), lamport: n, remaining });
  const alert = (evs: ReturnType<typeof ev>[], fresh = evs.map((e) => e.event_id)) => ft.removalAlert(evs, new Set(fresh));
  assert.equal(alert([ev(1, "usr_a", 0)]), null);
  assert.equal(alert([ev(1, "usr_a", 0), ev(2, "usr_a", 1)]), null, "同一个人");
  assert.equal(alert([ev(1, "usr_a", 0), ev(2, "usr_b", 25)]), null, "隔了一天以上");
  assert.deepEqual(alert([ev(2, "usr_b", 23), ev(1, "usr_a", 0)])?.members, ["usr_a", "usr_b"], "后到的先发生：按先后排");
  assert.deepEqual(alert([ev(1, "usr_a", 0, 1)])?.members, ["usr_a"]);
  assert.equal(alert([ev(1, "usr_a", 0), ev(2, "usr_b", 1), ev(3, "usr_c", 60)], [h(3)]), null, "旧事不反复提醒：窗口里没有新事件");
});

test("第二轮的格式校验：恢复份额使用只收编号不收内容；运营询问的事项编号按动作要或不要；已执行的确认过期后能列、不放行", () => {
  const mid = "mat_00000000-0000-4000-8000-000000000001";
  const use = { use_id: `esu_${"a".repeat(32)}`, matter_id: mid, at: "2026-12-15T00:00:00.000Z", shares: ["1", "5"], reason: "member_left" };
  assert.ok(ft.isEscrowUse(use));
  for (const bad of [{ ...use, shares: ["9999"] }, { ...use, shares: ["1", "1"] }, { ...use, title: "x" }, { ...use, at: "昨天" }, null]) assert.ok(!ft.isEscrowUse(bad), JSON.stringify(bad));
  const ask = { op: "matter_reset", op_id: "b".repeat(64), tid: "ten_1", matter_id: mid, operator: "op_0001", not_by: [] };
  assert.ok(ft.isRelayOpAsk(ask));
  assert.ok(ft.isRelayOpAsk({ ...ask, op: "tenant_purge", matter_id: null }));
  for (const bad of [{ ...ask, matter_id: null }, { ...ask, op: "tenant_purge" }, { ...ask, not_by: ["张三"] }, { ...ask, op_id: "b" }, { ...ask, op: "delete" }]) assert.ok(!ft.isRelayOpAsk(bad), JSON.stringify(bad));
  const c = { id: "mcf_0000000000000001", action: "delete" as const, matter_id: mid, requested_by: "usr_f_a", owners: ["usr_f_a"], confirmed_by: "usr_f_b", confirmed_at: "2026-12-01T00:00:00.000Z", expires_at: "2026-12-15T00:00:00.000Z", executed_at: "2026-12-02T00:00:00.000Z" };
  const body = { expires_at: "2027-01-01T00:00:00.000Z", confirmations: [c] } as unknown as ft.FirmGovernanceBody;
  assert.ok(ft.confirmationFor(body, { matterId: mid, action: "delete", now: Date.parse("2026-12-10T00:00:00Z") }));
  assert.equal(ft.confirmationFor(body, { matterId: mid, action: "delete", now: Date.parse("2026-12-20T00:00:00Z") }), null);
});
