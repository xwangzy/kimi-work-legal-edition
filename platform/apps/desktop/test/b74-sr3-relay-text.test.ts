/**
 * 第 74 批（V48）安全审查第三轮 SR3-P1-1：团队工作空间里客户端版本低于要求时，云端不签发中继凭据（426 client_upgrade_required），
 * 内核记 credential_client_upgrade_required。律师端如实说“版本低于本团队要求，请升级”，不说成“本所账号或许可暂时不可用”。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { relayErrorText, teamShareLine } from "../src/lib/relay-text.ts";

test("同事之间同步：客户端版本低于本团队要求时如实说要升级；没有名额、许可问题照旧", () => {
  assert.equal(teamShareLine({ blocked: null, credential_error: "credential_client_upgrade_required" }), "同事之间同步：用不了 · 这台电脑的客户端版本低于本团队要求，请升级到最新版本");
  assert.equal(teamShareLine({ blocked: null, credential_error: "credential_client_outdated" }), "同事之间同步：用不了 · 这台电脑的客户端版本低于本团队要求，请升级到最新版本");
  assert.equal(relayErrorText("credential_client_upgrade_required"), "这台电脑的客户端版本低于本团队要求，同事之间同步用不了：请升级到最新版本");
  assert.equal(relayErrorText("credential_no_seat"), "你还没有分配到 AI 使用名额，同事之间同步用不了：请找管理员在“设置 → 团队”里分配");
  assert.equal(relayErrorText("credential_license_expired"), "本所账号或许可暂时不可用，同事之间同步已暂停");
  assert.equal(teamShareLine({ blocked: null, credential_error: null }), "同事之间同步：已开通");
});
