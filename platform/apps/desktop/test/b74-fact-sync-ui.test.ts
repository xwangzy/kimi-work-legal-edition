/**
 * 第 74 批（V48）D9 界面一侧：D6 本机对跑发现的 3 个问题——
 * ① 签发人电脑预览与作者电脑一致的“未确认”事实角标（事实随同步过来，内核用例 b74-fact-sync 验同步）；同事确认的写“某某确认”；
 * ② 同事电脑上客户授权的记录人显示姓名（内核按同事名单取，界面照写）；
 * ③ 确认成员电脑后的结果句与同页“已开通”一致：电脑待确认按确认那一刻的同事之间同步状态写，并跟着团队策略一行的开通 / 续期重读。
 * 纯函数 + 接线（源码断言）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { factConfirmNote, factMarksSummary, previewFactMarks, type FactMarkView } from "../src/lib/citation-review.ts";
import { authorizationRecordLine } from "../src/lib/authorization.ts";
import { relayAfterConfirm, relayReady } from "../src/lib/team-matters.ts";
import { shareReadyText } from "../src/lib/workspace.ts";

const code = (rel: string) => readFileSync(fileURLToPath(new URL(`../src/${rel}`, import.meta.url)), "utf8");

const MARKS: FactMarkView[] = [
  { raw: "2026 年 3 月 1 日", nth: 1, status: "confirmed", facts: [{ fact_id: "f1", statement: "买方签收全部货物", status: "confirmed", filename: "对账确认书.txt", quote: "买方于 2026 年 3 月 1 日签收全部货物。", decided_by_name: "周时雨", decided_by_me: false }] },
  { raw: "2026年4月2日", nth: 1, status: "proposed", facts: [{ fact_id: "f2", statement: "卖方发出催款函", status: "proposed", filename: null, quote: null, decided_by_name: null, decided_by_me: false }] },
  { raw: "2026-05-10", nth: 1, status: "confirmed", facts: [{ fact_id: "f3", statement: "双方对账确认欠款", status: "confirmed", filename: null, quote: null, decided_by_name: "陈予安", decided_by_me: true }] },
];

test("事实角标：同事确认的写“某某确认”，本人确认的与旧内核（没有确认人）不另写；未确认照旧", () => {
  assert.equal(factConfirmNote({ status: "proposed" }), "（未确认）");
  assert.equal(factConfirmNote({ status: "confirmed", decided_by_name: "周时雨", decided_by_me: false }), "（周时雨确认）");
  assert.equal(factConfirmNote({ status: "confirmed", decided_by_name: "陈予安", decided_by_me: true }), "", "本人确认的不写名字");
  assert.equal(factConfirmNote({ status: "confirmed" }), "", "旧内核没有确认人");
  assert.equal(factConfirmNote({ status: "confirmed", decided_by_name: null, decided_by_me: false }), "", "不知道是谁不替他编名字");
  const p = previewFactMarks(MARKS);
  assert.deepEqual(p.map((m) => [m.mark, m.tone]), [["已确认事实", "confirmed"], ["未确认事实", "orange"], ["已确认事实", "confirmed"]]);
  assert.match(p[0]!.title, /买方签收全部货物（周时雨确认）\n  出处《对账确认书\.txt》/);
  assert.match(p[1]!.title, /卖方发出催款函（未确认）/);
  assert.doesNotMatch(p[2]!.title, /确认）/, "本人确认的不另写");
  assert.equal(factMarksSummary(MARKS), "文中 3 处写到事项事实：已确认 2 · 未确认 1");
});

test("复核页的事实角标与汇总都来自内核 artifacts.citations（同事电脑上同一份成果、同一套事实）", () => {
  const review = code("pages/Review.tsx");
  assert.match(review, /factMarksSummary\(facts\)/);
  assert.match(review, /previewFactMarks/);
});

test("客户授权的记录人：内核给姓名时写“某某记录”（同事电脑不再是编号片段）", () => {
  const line = authorizationRecordLine({ consent_status: "recorded", basis_complete: true, basis_state: "valid", basis_ref: "委托代理合同 第 9 条", basis_recorded_at: "2026-11-28T03:04:05.000Z", basis_recorded_by: "许清和", data_level: "L2" });
  assert.match(line, /许清和记录/);
  assert.doesNotMatch(line, /u00d9f7/);
  // 早期“不需要单独授权”的事项：没有出处也没有记录人时写状态，不留一个空的“客户授权：”
  assert.equal(authorizationRecordLine({ consent_status: "not_required", basis_complete: true, basis_state: "valid", basis_ref: null, basis_recorded_at: null, basis_recorded_by: null, data_level: "L2" }), "客户授权：有效");
  // 同事记录的授权：事项行在这台电脑上还没有出处（负责人那一版），出处取最近一次授权记录（与日期、记录人同一条）
  assert.equal(
    authorizationRecordLine({ consent_status: "not_required", basis_complete: true, basis_state: "valid", basis_ref: null, basis_recorded_at: "2026-11-28T15:40:00.000Z", basis_recorded_by: "陈予安", data_level: "L2", authorization_history: [{ basis_ref: "委托代理合同（验收用虚构案例）第 9 条" }] }),
    "客户授权：委托代理合同（验收用虚构案例）第 9 条 · 11 月 28 日 陈予安记录",
  );
});

test("确认成员电脑后的结果句：按确认那一刻重读的状态写；读不到才用页面上的那份", () => {
  // D6：开通约 4.5 分钟后确认，页面挂载时读的是开通前的“没开通”
  assert.equal(relayAfterConfirm({ blocked: null, policy_fallback: false }, false), true, "此刻已开通 → 已开通");
  assert.equal(relayAfterConfirm({ blocked: "not_allowed", policy_fallback: false }, true), false, "此刻已关闭 → 没开通");
  assert.equal(relayAfterConfirm(undefined, false), false, "读失败 → 用页面上那份");
  assert.equal(relayAfterConfirm(undefined, null), null);
  assert.equal(relayAfterConfirm(null, true), relayReady(null), "内核没回状态 → 不知道（不替它承诺）");
  const ok = shareReadyText({ kind: "result", confirmed: true, relay: relayAfterConfirm({ blocked: null, policy_fallback: false }, false), subject: "Windows验收律师的 Mac 电脑 · 第 1 台" });
  assert.match(ok, /它现在可接收团队共享事项$/);
  assert.doesNotMatch(ok, /所内开通同事之间同步后/);
});

test("接线：电脑待确认跟着团队策略一行的开通 / 续期重读，确认之后再读一次再写结果句", () => {
  const src = code("components/MembersAdmin.tsx");
  const pending = src.slice(src.indexOf("export function PendingDevices"));
  assert.match(src, /import \{ SHARE_RELAY_CHANGED, SHARE_RELAY_RELOAD \} from "\.\/ShareRelayRow\.tsx"/);
  assert.match(pending, /addEventListener\(SHARE_RELAY_CHANGED, read\)/);
  assert.match(pending, /addEventListener\(SHARE_RELAY_RELOAD, read\)/);
  assert.match(pending, /removeEventListener\(SHARE_RELAY_CHANGED, read\)/);
  assert.match(pending, /relayAfterConfirm\(await api\.relayStatus\(\)\.catch\(\(\) => undefined\), relay\)/);
  assert.match(pending, /<JoinRequestTable requests=\{requests\} act=\{act\} relay=\{relayNow\} \/>/);
  // 结果句在确认成功之后才算（不是点按钮前按挂载时的状态拼好）
  assert.match(src, /members\.approve\(r\.id, typedDigits\), async \(\) => confirmedText\(r, typeof relay === "function" \? await relay\(\) : relay\)/);
  assert.match(src, /setDone\(\{ tone: text\.startsWith\("已拒绝"\)/);
  // 团队策略那一行开通 / 续期后确实发出这个事件
  assert.match(code("components/ShareRelayRow.tsx"), /dispatchEvent\(new Event\(SHARE_RELAY_CHANGED\)\)/);
});
