/**
 * 第 76 批律师端遗留小修（R3 第三节第 7 项）：T-9 续期横幅、U-1 问答页、N-U11 团队成员表。
 * （N-U9 弹窗焦点见 b76-modal-focus；T-10 “同步管理”说法改在 b74-departed-ui 等原有用例里。）
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { ShareRelayStatus } from "../src/api.ts";
import { dayOnly, relayBannerOf } from "../src/lib/team-matters.ts";

const code = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("T-9：门限 2 的律所，过期后一位管理员发起续期、等另一位确认——横幅不再消失，说清“已发起续期，等另一位管理员确认；确认前同步仍暂停”", () => {
  const now = Date.parse("2026-12-03T08:00:00Z");
  const s = (o: Partial<ShareRelayStatus>): ShareRelayStatus => ({ relay_configured: true, state: "allowed", expires_at: null, days_left: null, can_manage: true, threshold: 2, signatures: 0, pending: null, ...o });
  const renew = (o: Partial<NonNullable<ShareRelayStatus["pending"]>> = {}) => ({ draft_id: "d1", kind: "renew" as const, digest: null, signatures: 1, signed_by_me: true, ...o });

  // 内核：过期后发起的续期 state = pending_second_signature（不是 expired），原来横幅整条不出
  const mine = relayBannerOf(s({ state: "pending_second_signature", signatures: 1, pending: renew() }), now)!;
  assert.equal(mine.text, "同事之间同步已过期：已发起续期，等另一位管理员确认；确认前同步仍暂停，各人电脑上的内容不受影响。");
  assert.equal(mine.action, "查看 →", "自己发起的：不再叫人“去续期”");
  // 另一位管理员发起、等我确认
  const theirs = relayBannerOf(s({ state: "pending_second_signature", signatures: 1, pending: renew({ signed_by_me: false }) }), now)!;
  assert.equal(theirs.text, "同事之间同步已过期：另一位管理员已发起续期，等你确认；确认前同步仍暂停，各人电脑上的内容不受影响。");
  assert.equal(theirs.action, "去确认 →");
  // 门限 3、我已确认：还差两位
  assert.match(relayBannerOf(s({ state: "pending_second_signature", threshold: 3, signatures: 1, pending: renew() }), now)!.text, /已发起续期，等另外 2 位管理员确认；确认前同步仍暂停/);
  // 等签名的是开通（不是续期）：不是到期提醒，横幅不出（状态行另说）
  assert.equal(relayBannerOf(s({ state: "pending_second_signature", signatures: 1, pending: renew({ kind: "enable" } as never) }), now), null);

  // 生效中、7 天内到期时发起的续期：state 仍 allowed，等签名在 pending 里
  const exp = "2026-12-06T00:00:00Z";
  const live = relayBannerOf(s({ state: "allowed", expires_at: exp, days_left: 3, signatures: 1, pending: renew() }), now)!;
  assert.equal(live.text, `同事之间同步 3 天后到期（${dayOnly(exp, now)}前有效）：已发起续期，等另一位管理员确认；到期前没确认，团队共享事项会暂停同步。`);

  // 原有两种说法不变
  assert.deepEqual(relayBannerOf(s({ state: "expired" }), now), { text: "同事之间同步已过期，已暂停：续期后恢复，各人电脑上的内容不受影响。", action: "去续期 →" });
  assert.deepEqual(relayBannerOf(s({ state: "allowed", expires_at: exp, days_left: 3 }), now), { text: `同事之间同步 3 天后到期（${dayOnly(exp, now)}前有效）：到期后，团队共享事项暂停同步，各人电脑上的内容不受影响。`, action: "去续期 →" });
  // 不提醒：8 天、不能管理、服务没开通
  assert.equal(relayBannerOf(s({ state: "allowed", expires_at: exp, days_left: 8 }), now), null);
  assert.equal(relayBannerOf(s({ state: "expired", can_manage: false }), now), null);
  assert.equal(relayBannerOf(s({ state: "expired", relay_configured: false }), now), null);
  assert.equal(relayBannerOf(null, now), null);

  const rr = code("components/ShareRelayRow.tsx");
  assert.match(rr, /const banner = relayBannerOf\(s\);\s*if \(!banner\) return null;/);
  assert.match(rr, /<span>\{banner\.text\}<\/span>/);
  assert.match(rr, /\{banner\.action\}/);
});

test("U-1：空白问答页标题、示例与输入框成组居中（不再示例居中、输入框钉底、中间约 300px 空白）；可用高度不够时并入 styles-density 两档收紧；删掉“没有停止回答”的过时注释", () => {
  const css = code("styles.css");
  assert.match(css, /\.chat-blank \.chat-main \{ justify-content: center; padding-bottom: 12vh; \}/);
  assert.match(css, /\.chat-blank \.chat-messages \{ flex: 0 1 auto; justify-content: center; padding-bottom: var\(--sp-6\); \}/);
  const density = code("styles-density.css");
  // 只有原来的两档，没开第三套
  assert.equal([...density.matchAll(/@media/g)].length, 2);
  const tier1 = density.slice(density.indexOf("@media (max-height: 819.98px)"), density.indexOf("@media (max-height: 739.98px)"));
  const tier2 = density.slice(density.indexOf("@media (max-height: 739.98px)"));
  assert.match(tier1, /\.chat-blank \.chat-main \{ padding-bottom: 6vh; \}\s*\.chat-blank \.chat-messages \{ padding-bottom: var\(--sp-4\); \}/);
  assert.match(tier2, /\.chat-blank \.chat-main \{ padding-bottom: 3vh; \}\s*\.chat-blank \.chat-messages \{ padding-top: var\(--sp-2\); padding-bottom: var\(--sp-3\); \}/);
  const chat = code("pages/Chat.tsx");
  assert.match(chat, /className=\{`chat\$\{messages\.length === 0 && !pending && !opening && loadErr === null \? " chat-blank" : ""\}`\}/, "发出第一问后不再是空白页：恢复记录在上、输入框在底");
  assert.doesNotMatch(chat, /没有“停止回答”/, "停止回答第 71 批已做，注释过时");
  assert.match(chat, /send=\{<SendButton busy=\{busy\} onStop=\{stop\}/);
});
