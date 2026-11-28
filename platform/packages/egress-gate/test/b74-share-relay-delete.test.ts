/**
 * 第 74 批（D-320；D-330 第 2 条）：共享中继通道第八种请求——负责人删除事项时删掉中软上的副本 `DELETE /v1/relay/matters/<事项>`。
 * 形状只有凭据、随机事项编号与删除声明（多一个字段、坏编号、声明形状不对一律不发）；固定路径、请求体只有按固定字段重拼的 `{statement}`、不跟随跳转；
 * 新路径已登记（egress-paths.json，门禁见 egress-paths.test.ts）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { deleteStatementShape, relayShare, shareRelayAllowed } from "../src/index.ts";

const credential = `zst1.${Buffer.from(JSON.stringify({ tid: "t", uid: "u", sid: "s", dev: "d", kid: "k", iat: 1, exp: 2, aud: ["relay"] })).toString("base64url")}.${"s".repeat(86)}`;
const MID = `mat_${randomUUID()}`;
const pem = () => generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
const cert = { certId: "crt_0123456789abcdef", memberId: "usr_firm_alice", deviceId: "dev_alice_1", role: "lawyer", signPublicKeyPem: pem(), encPublicKeyPem: pem(), issuedAt: "2026-11-01T00:00:00.000Z", expiresAt: "2027-11-01T00:00:00.000Z", signature: "A".repeat(86) };
const p = { v: "kwl-member-event/1", tenant: "ten_firm", matter_id: MID, kind: "deleted", prev: ["a".repeat(64)], lamport: 7, author_device: "dev_alice_1", at: "2026-11-28T02:00:00.000Z", body: {} };
const STATEMENT = JSON.stringify({ p, sig: "B".repeat(86), cert });

test("删除声明的形状：只收一条 deleted 事件 + 作者证书 + 签名，逐字段核对；多一个字段、事件体不空、编号对不上、超过 4 KiB 一律不发", () => {
  assert.deepEqual(JSON.parse(deleteStatementShape(STATEMENT, MID)!), JSON.parse(STATEMENT), "合格的按固定字段重拼，内容不变");
  const bad: [string, unknown][] = [
    ["事项编号对不上", { p: { ...p, matter_id: `mat_${randomUUID()}` }, sig: "B".repeat(86), cert }],
    ["事件体不空（夹带标题）", { p: { ...p, body: { title: "某某案" } }, sig: "B".repeat(86), cert }],
    ["载荷多一个字段", { p: { ...p, note: "x" }, sig: "B".repeat(86), cert }],
    ["外层多一个字段", { p, sig: "B".repeat(86), cert, title: "某某案" }],
    ["不是删除事件", { p: { ...p, kind: "member" }, sig: "B".repeat(86), cert }],
    ["证书多一个字段", { p, sig: "B".repeat(86), cert: { ...cert, name: "张律师" } }],
    ["证书设备与作者不符", { p, sig: "B".repeat(86), cert: { ...cert, deviceId: "dev_other" } }],
    ["链头不是摘要", { p: { ...p, prev: ["某某案"] }, sig: "B".repeat(86), cert }],
    ["公钥不是 PEM", { p, sig: "B".repeat(86), cert: { ...cert, signPublicKeyPem: "某某案" } }],
  ];
  for (const [why, x] of bad) assert.equal(deleteStatementShape(JSON.stringify(x), MID), null, why);
  assert.equal(deleteStatementShape("x".repeat(4097), MID), null);
  assert.equal(deleteStatementShape("{", MID), null);
  assert.equal(deleteStatementShape(undefined, MID), null);
});

test("删除副本：形状只有凭据、事项编号与删除声明；DELETE 固定路径、请求体只有重拼的 {statement}、不跟随跳转；登记表已收这条路径", async () => {
  const del = { step: "delete", credential, matter_id: MID, statement: STATEMENT };
  assert.equal(shareRelayAllowed(del), null);
  assert.equal(shareRelayAllowed({ ...del, title: "某某案" }), "relay_request_invalid", "明文字段不收");
  assert.equal(shareRelayAllowed({ step: "delete", credential, matter_id: MID }), "relay_request_invalid", "没有删除声明不发");
  assert.equal(shareRelayAllowed({ ...del, statement: JSON.stringify({ p: { ...p, body: { title: "某某案" } }, sig: "B".repeat(86), cert }) }), "relay_statement_invalid");
  assert.equal(shareRelayAllowed({ ...del, matter_id: "mat_x" }), "relay_matter_invalid");
  assert.equal(shareRelayAllowed({ ...del, credential: "zst1.x.y" }), "relay_credential_invalid");
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response('{"ok":true,"deleted":true,"existed":false}', { status: 200 });
  }) as unknown as typeof fetch;
  const sneaky = Object.assign(Object.create({ note: "x" }), del);
  const r = await relayShare(sneaky, { baseUrl: "https://relay.example-zr.cn/api/", fetchImpl });
  assert.deepEqual(r, { ok: true, status: 200, body: '{"ok":true,"deleted":true,"existed":false}' });
  assert.equal(seen[0]!.url, `https://relay.example-zr.cn/api/v1/relay/matters/${MID}`);
  assert.equal(seen[0]!.init.method, "DELETE");
  const sent = JSON.parse(String(seen[0]!.init.body));
  assert.deepEqual(Object.keys(sent), ["statement"], "请求体只有删除声明");
  assert.deepEqual(JSON.parse(sent.statement), JSON.parse(STATEMENT));
  assert.equal(seen[0]!.init.redirect, "error");
  assert.deepEqual(await relayShare({ step: "delete", credential, matter_id: "mat_bad", statement: STATEMENT } as never, { baseUrl: "https://relay.example-zr.cn", fetchImpl }), { ok: false, reason: "relay_matter_invalid" });
  assert.equal(seen.length, 1, "不合格的不发");
  const reg = JSON.parse(readFileSync(fileURLToPath(new URL("../../../docs/privacy/egress-paths.json", import.meta.url)), "utf8"));
  assert.ok(reg.channels["packages/egress-gate/src/share-relay.ts"].paths.includes("/v1/relay/matters/{}"));
  assert.match(reg.channels["packages/egress-gate/src/share-relay.ts"].what, /删除声明/);
});
