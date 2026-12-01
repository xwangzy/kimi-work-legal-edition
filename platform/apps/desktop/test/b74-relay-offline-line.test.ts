/**
 * 第 74 批（V48）线上两机实测（12-01）：线上中继端口被拦，Mac 上中继从没连通、21 段积压没发出，
 * 团队页“团队共享”一行却只写“同事之间同步：已开通”。改为与事项成员页同一说法，如实说连不上；
 * 判定与内核 syncStateOf 的 unreachable 一致（失败晚于上次成功；tls_ / credential_ 各有说法，不算在内）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { relayOffline, teamShareLine } from "../src/lib/relay-text.ts";

const OFFLINE = "同事之间同步：已开通 · 暂时连不上 Kimi Work，改动先留在这台电脑上，连上后自动同步";

test("线上实测形态：收取从没成功、发出失败晚于空转成功 → 如实说连不上", () => {
  const st = {
    blocked: null,
    push_last_ok_at: "2026-12-01T02:32:36.646Z",
    push_last_error: "relay_unreachable",
    push_last_error_at: "2026-12-01T03:46:57.621Z",
    pull_last_ok_at: null,
    pull_last_error: "relay_unreachable",
    pull_last_error_at: "2026-12-01T03:46:42.008Z",
  };
  assert.equal(relayOffline(st), true);
  assert.equal(teamShareLine(st), OFFLINE);
  assert.match(teamShareLine(st), /^同事之间同步：(已开通|未开通|已暂停|用不了)( · |$)/, "仍是同一套状态词");
});

test("发出全在退避、空转成功晚于失败时，只要收取仍失败就算连不上", () => {
  assert.equal(relayOffline({ push_last_ok_at: "2026-12-01T04:00:00Z", push_last_error: "relay_unreachable", push_last_error_at: "2026-12-01T03:59:00Z", pull_last_error: "connect_timeout", pull_last_error_at: "2026-12-01T04:00:01Z", pull_last_ok_at: "2026-12-01T02:00:00Z" }), true);
});

test("恢复后（成功晚于失败）、证书核对失败、名额与版本问题不说“连不上”", () => {
  const recovered = { blocked: null, push_last_error: "relay_unreachable", push_last_error_at: "2026-12-01T03:00:00Z", push_last_ok_at: "2026-12-01T03:10:00Z", pull_last_error: "relay_unreachable", pull_last_error_at: "2026-12-01T03:00:00Z", pull_last_ok_at: "2026-12-01T03:10:00Z" };
  assert.equal(relayOffline(recovered), false);
  assert.equal(teamShareLine(recovered), "同事之间同步：已开通");
  assert.equal(relayOffline({ pull_last_error: "tls_pin_mismatch", pull_last_error_at: "2026-12-01T03:00:00Z", pull_last_ok_at: null }), false);
  assert.equal(teamShareLine({ blocked: null, credential_error: "credential_no_seat", pull_last_error: "relay_unreachable", pull_last_error_at: "2026-12-01T03:00:00Z" }), "同事之间同步：用不了 · 你还没有分配到 AI 使用名额，请找管理员在“设置 → 团队”里分配", "没有名额优先");
  assert.match(teamShareLine({ blocked: "not_allowed", policy_fallback: true, policy_fallback_reason: "expired", pull_last_error: "relay_unreachable", pull_last_error_at: "2026-12-01T03:00:00Z" }), /已暂停 · 本所规则已过期/, "规则过期优先");
  assert.equal(teamShareLine({ blocked: null }), "同事之间同步：已开通");
});
