/**
 * 第 74 批（D-320）：共享中继通道第八种请求——负责人删除事项时删掉中软上的副本 `DELETE /v1/relay/matters/<事项>`。
 * 形状只有凭据与随机事项编号（多一个字段、坏编号一律不发）；固定路径、没有请求体、不跟随跳转；新路径已登记（egress-paths.json，门禁见 egress-paths.test.ts）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relayShare, shareRelayAllowed } from "../src/index.ts";

const credential = `zst1.${Buffer.from(JSON.stringify({ tid: "t", uid: "u", sid: "s", dev: "d", kid: "k", iat: 1, exp: 2, aud: ["relay"] })).toString("base64url")}.${"s".repeat(86)}`;
const MID = `mat_${randomUUID()}`;

test("删除副本：形状只有凭据与事项编号；DELETE 固定路径、无请求体、不跟随跳转；登记表已收这条路径", async () => {
  const del = { step: "delete", credential, matter_id: MID };
  assert.equal(shareRelayAllowed(del), null);
  assert.equal(shareRelayAllowed({ ...del, title: "某某案" }), "relay_request_invalid", "明文字段不收");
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
  assert.equal(seen[0]!.init.body, undefined, "没有请求体");
  assert.equal(seen[0]!.init.redirect, "error");
  assert.deepEqual(await relayShare({ step: "delete", credential, matter_id: "mat_bad" } as never, { baseUrl: "https://relay.example-zr.cn", fetchImpl }), { ok: false, reason: "relay_matter_invalid" });
  assert.equal(seen.length, 1, "不合格的不发");
  const reg = JSON.parse(readFileSync(fileURLToPath(new URL("../../../docs/privacy/egress-paths.json", import.meta.url)), "utf8"));
  assert.ok(reg.channels["packages/egress-gate/src/share-relay.ts"].paths.includes("/v1/relay/matters/{}"));
});
