/**
 * 第 74 批 FX9（产品评分第一轮 M2、M3、M5、M6、M7 客户端部分；客户端设计评分第一轮 P3、P6、P7、P8、P11、P13、P14、P18）。
 * 纯函数 + 关键接线（源码断言）+ 文案门禁。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { FIRM_ROOT_LEAD, firmRootOf, firmRootPromptDue, firmRootRelevant, firmRootStatusLine, secondAdminHint } from "../src/lib/firm-root.ts";
import { renewPromptDue, renewPromptLines, renewPromptOf, shareRelayRenewLines, transferCancelResult, transferPendingLine, memberRoleText } from "../src/lib/team-matters.ts";
import { TRIAL_CAPACITY_DEFAULT, trialCapacityText } from "../src/lib/personal-usage.ts";
import { inboxGroups } from "../src/lib/home-inbox.ts";
import { checkItemText, returnedNoticeText, returnedToOther, reviewFlowNote, signedBlockersText, submitLabel } from "../src/lib/review-flow.ts";
import { sidebarFoot } from "../src/lib/user-card.ts";
import { derivedTodoText } from "../src/lib/todos.ts";
import { receiptPlain, receiptRestoreText, receiptWhere } from "../src/lib/deletion-receipt.ts";
import { handoverLines, removeLines } from "../src/lib/team-admin.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const electron = (p: string) => readFileSync(fileURLToPath(new URL(`../electron/${p}`, import.meta.url)), "utf8");
const require = createRequire(import.meta.url);
const { reviewNoticeOf } = require("../electron/review-notify.cjs") as { reviewNoticeOf: (m: unknown) => { body: string; kind: string; count: number; from_name: string | null; artifact_version_id: string | null } | null };
/** 律师层不讲这些词。 */
const JARGON = /中继|控制成员|纪元|包裹|证书|密钥|链头|序号|签名|G1|F9|Agent|令牌/;

test("M2：律所根——只在团队 / 律所空间、持有律所根的电脑上提示；没备份时强提示卡，设置 → 团队常显“未备份 / 已于 x 备份”", () => {
  assert.equal(firmRootOf(null), null);
  assert.equal(firmRootOf({}), null, "旧内核没有这一项：不提示");
  const none = firmRootOf({ firm_root: { held: true, packaged_at: null } })!;
  const done = firmRootOf({ firm_root: { held: true, packaged_at: "2026-12-01T02:20:00Z" } })!;
  const notHeld = firmRootOf({ firm_root: { held: false, packaged_at: null } })!;
  assert.equal(firmRootPromptDue("team", none), true);
  assert.equal(firmRootPromptDue(null, none), true, "旧律所体系（没有 workspace_kind）照样提示");
  assert.equal(firmRootPromptDue("personal", none), false, "个人工作室的根只关系到自己：不提示");
  assert.equal(firmRootPromptDue("team", done), false, "导出过就不再弹");
  assert.equal(firmRootPromptDue("team", notHeld), false, "成员电脑没有律所根");
  assert.equal(firmRootRelevant("team", done), true, "设置 → 团队那一行导出后仍显示（已于 x 备份）");
  assert.deepEqual(firmRootStatusLine(none), { text: "律所根未备份", tone: "warn" });
  const ok = firmRootStatusLine(done);
  assert.equal(ok.tone, "ok");
  assert.match(ok.text, /^律所根已于 .+ 备份$/);
  assert.equal(FIRM_ROOT_LEAD, "律所根只在这台电脑上；这台电脑丢失或损坏，全所将无法续期规则、无法确认新电脑。");
  assert.equal(secondAdminHint(0), null);
  // 0.13.1（13b 问题 2）：不再笼统说“他的电脑还能续期”；各种情况见 b74-0131 用例
  assert.match(secondAdminHint(1)!, /^请其他管理员也在自己的电脑上完成确认/);
  assert.doesNotMatch(secondAdminHint(1)!, /他的电脑还能续期/);
  // 接线：App 外壳挂一次；“稍后”只关这次启动；导出复用设置 → 备份与安全的恢复包导出；导出后重读
  const app = src("App.tsx");
  // 第二轮（设计评分）：不再弹窗——首页顶部提示胶囊（首次进入首页时一次）、团队页置顶条、侧栏底部提醒
  assert.match(app, /<FirmRootHomeNotice onHome=\{route\.page === "home"\} \/>/);
  assert.doesNotMatch(src("components/FirmRootBackup.tsx"), /<Modal\b/, "不弹窗、不挡操作");
  assert.match(src("pages/Connections.tsx"), /<FirmRootBanner \/>/);
  assert.match(src("components/Sidebar.tsx"), /firmRootUnbacked,/);
  assert.deepEqual(sidebarFoot({ gate: true, unresolved: 0, execOk: true, pendingJoins: 0, firmRootUnbacked: true }), { title: "律所根未备份", note: "到“设置 → 团队”导出恢复包", tone: "dot-warn", href: "/connections/team" });
  assert.equal(sidebarFoot({ gate: true, unresolved: 0, execOk: true, pendingJoins: 1, firmRootUnbacked: true }).title, "有 1 台电脑等你确认", "入组申请仍排在前面");
  const fr = src("components/FirmRootBackup.tsx");
  assert.match(fr, /稍后/);
  assert.match(fr, /homeNoticeDone = true/);
  assert.match(fr, /window\.location\.hash = "#\/connections\/backup"/);
  assert.match(fr, /window\.dispatchEvent\(new Event\(RECOVERY_CREATE\)\)/);
  const rb = src("components/RecoveryBackup.tsx");
  assert.match(rb, /window\.addEventListener\(RECOVERY_CREATE, on\)/);
  assert.match(rb, /doActionRef\.current\("create"\)/, "同一条导出流程（保存位置、恢复码只显示一次）");
  assert.match(rb, /window\.dispatchEvent\(new Event\(RECOVERY_CHANGED\)\)/);
  assert.match(src("pages/Connections.tsx"), /<FirmRootRow \/>/);
  for (const t of [FIRM_ROOT_LEAD, secondAdminHint(1)!, firmRootStatusLine(none).text]) assert.doesNotMatch(t, /密钥|证书|私钥/, t);
});

test("M3：到期续期卡每天最多自动弹一次（按本机日期）；卡里不重复“暂停同步”那一句；侧栏一行", () => {
  assert.equal(renewPromptDue(null, "2026-12-01"), true);
  assert.equal(renewPromptDue("2026-12-01", "2026-12-01"), false);
  assert.equal(renewPromptDue("2026-11-30", "2026-12-01"), true);
  const s = { relay_configured: true, state: "allowed", expires_at: null, days_left: 1, can_manage: true, threshold: 1, signatures: 1, pending: null } as any;
  const p = renewPromptOf(s)!;
  const lines = renewPromptLines(p.lead, shareRelayRenewLines(1));
  assert.equal(lines.filter((l) => /暂停同步/.test(l)).length, 0, "卡头已写，列表不再重复");
  assert.equal(renewPromptLines("本所规则要 2 位管理员分别确认", shareRelayRenewLines(1)).filter((l) => /暂停同步/.test(l)).length, 1, "卡头没写时照列");
  const row = src("components/ShareRelayRow.tsx");
  assert.match(row, /if \(!renewPromptDue\(readPromptDay\(\), localDay\(\)\)\) return;/);
  assert.match(row, /writePromptDay\(localDay\(\)\);/);
  assert.match(row, /localStorage\.getItem\(scopedKey\(RENEW_PROMPT_DAY_KEY\)\)/, "按账号档案分键");
  const residency = JSON.parse(readFileSync(fileURLToPath(new URL("../../../docs/privacy/residency.json", import.meta.url)), "utf8"));
  assert.ok("kwl.relay.renew-prompted" in residency.renderer_storage.keys);
});

test("M5：试用期“套餐与用量”写试用额度大约够做多少——云端说明有这一段以云端为准，缺省与控制面目录同一句", () => {
  assert.equal(TRIAL_CAPACITY_DEFAULT, "约 2～3 单审合同（含修订稿），问答可用数百次");
  assert.equal(trialCapacityText("自助注册试用 14 天，84 元额度（按价目计），审合同（含修订稿）约 2～3 单，问答可用数百次"), "审合同（含修订稿）约 2～3 单，问答可用数百次");
  assert.equal(trialCapacityText("自助注册试用 14 天，2,000 万 token，审合同（含修订稿）约 2～3 单，问答可用数百次"), "审合同（含修订稿）约 2～3 单，问答可用数百次");
  assert.equal(trialCapacityText("自助注册试用 14 天，2,000 万 token"), TRIAL_CAPACITY_DEFAULT, "线上旧说明没有这一段：用缺省");
  assert.equal(trialCapacityText(null), TRIAL_CAPACITY_DEFAULT);
  // 与控制面缺省目录一致
  const billing = readFileSync(fileURLToPath(new URL("../../../services/control-plane/src/billing.ts", import.meta.url)), "utf8");
  assert.match(billing, /审合同（含修订稿）约 2～3 单，问答可用数百次/);
  const pu = src("pages/PersonalUsage.tsx");
  assert.match(pu, /plan\?\.id === "trial" && !noAi && \(/);
  assert.match(pu, /trialCapacityText\(plan\.note\)/);
});

test("P18：没有 AI 额度的工作空间——不写“受律所共用额度限制”、重置、节奏、可用模型；0% 不用红色", () => {
  const pu = src("pages/PersonalUsage.tsx");
  assert.match(pu, /const noAi = q\.firm\?\.no_allowance === true;/);
  assert.match(pu, /const tone = noAi \? "ok" : usageTone\(v\);/, "0% 已用不是红色");
  assert.match(pu, /const note = q\.firm\?\.no_allowance === true \? null : limitedNote\(v\);/);
  assert.match(pu, /这个工作空间没有 AI 额度/);
  assert.match(pu, /要用 AI：请购买套餐，或联系中软开通/);
  assert.match(pu, /\{pace && !noAi && \(/);
  assert.match(pu, /burst && v\.solo && !noAi/);
  assert.match(pu, /plan\?\.models && plan\.models\.length > 0 && !noAi/);
  assert.match(pu, /\{series && !noAi && \(/, "每日用量（“每天用 x% 月底用完”）对没有额度的工作空间没有意义");
});

test("M6：复核小修——只看 / 不能签发的人不给勾选与“作为底稿继续修改”；交给谁复核在主按钮旁；清单不露内部路径；签发后改说“签发时已知悉”", () => {
  const rv = `${src("pages/Review.tsx")}\n${src("components/SignChecks.tsx")}`;
  assert.match(rv, /\{canSign && !returnedByMe && !onSignoffPage && \(\s*<label className="review-ack" id="review-sign">/);
  assert.match(rv, /\/\\\.docx\$\/i\.test\(data\.filename\) && canSubmit \? \[\{ key: "revise" as const, label: "作为底稿继续修改"/, "只看成员不给“作为底稿继续修改”");
  assert.match(rv, /placeholders\.total > 0 && canSign &&/);
  assert.match(rv, /className="rv-assignee"/);
  assert.match(rv, /\{checkItemText\(t\)\}/);
  assert.match(rv, /signedBlockersText\(data\.blockers,/);
  assert.equal(submitLabel({ candidates: [{ user_id: "u", name: "我", is_me: true, role: "owner" }] }, "u"), "自己复核签发");
  assert.equal(checkItemText("函件类型的必备要素（见 references/letter-types.md）齐全"), "函件类型的必备要素齐全");
  assert.equal(checkItemText("合同类型的必查点（见 contract-review/references/contract-types.md）逐条核过"), "合同类型的必查点逐条核过");
  assert.equal(checkItemText("引用的法条都已核对"), "引用的法条都已核对", "没有路径的不变");
  assert.equal(signedBlockersText(["文件里还有 8 处待补占位"], "方承泽"), "签发时已知悉：文件里还有 8 处待补占位（方承泽）");
  assert.equal(signedBlockersText(["文件里还有 10 处待补占位（【待填】等）：发出前须补齐，签发时勾选“已知悉”"], "方承泽"), "签发时已知悉：文件里还有 10 处待补占位（【待填】等）（方承泽）", "去掉签发前的操作说明");
  assert.equal(signedBlockersText([], "x"), null);
});

test("M6：被退回——首页“方承泽退回了 1 份 · 去看意见 →”、事项待办单列；首页“待你复核”写成可点的样子", () => {
  assert.equal(returnedNoticeText([]), null);
  assert.equal(returnedNoticeText([{ returned_by_name: "方承泽" }]), "方承泽退回了 1 份");
  assert.equal(returnedNoticeText([{ returned_by_name: "方承泽" }, { returned_by_name: "方承泽" }]), "方承泽退回了 2 份");
  assert.equal(returnedNoticeText([{ returned_by_name: "方承泽" }, { returned_by_name: "周时雨" }]), "2 份被退回");
  assert.equal(returnedNoticeText([{ returned_by_name: null }]), "1 份被退回");
  const t = derivedTodoText({ kind: "returned", goal: "审合同", scenario: null, filename: "修订稿.docx", artifact_kind: "revision_draft", done_by_ai: false, run_id: null, artifact_version_id: "av_1", count: 1, at: "2026-12-01T00:00:00Z", from_name: "方承泽", note: "补一条司法解释" }, () => "任务");
  assert.match(t.title, /^方承泽退回了 1 份：/);
  assert.equal(t.who, "去看意见");
  // V55 B2b：退回与待复核并进首页“等我处理的”，收到同事的复核记录后当场刷新
  const rows = inboxGroups({ today: "2026-12-15", drafts: [], decide: [{ kind: "returned", matter_id: "m1", matter_title: "甲", artifact_version_id: "av_1", filename: "修订稿.docx", from: "方承泽", due: null }], dates: [] });
  assert.equal(rows[0]!.rows[0]!.text, "修订稿被退回");
  assert.match(rows[0]!.rows[0]!.sub, /^方承泽退回 · 去看意见$/);
  assert.match(src("pages/Home.tsx"), /"review\.notice"/);
});

test("M6：“等你复核 / 被退回”系统通知——系统通知正文只用固定文字（复核 B4-B14：不带姓名、份数、事项），姓名与份数只在应用内显示；格式不对不发；设置里可关", () => {
  assert.deepEqual(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 1, from_name: "周时雨", artifact_version_id: "av_123456" }), { body: "周时雨请你复核 1 份成果", kind: "assigned", count: 1, from_name: "周时雨", artifact_version_id: "av_123456" });
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "returned", count: 2, from_name: "方承泽", artifact_version_id: null })!.body, "方承泽退回了 2 份成果");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 3, from_name: null })!.body, "有 3 份成果等你复核");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "returned", count: 1, from_name: "" })!.body, "有 1 份成果被退回");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 1, from_name: "周\n时雨\u0007" })!.body, "周时雨请你复核 1 份成果", "去掉控制字符");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 1, from_name: "很".repeat(40) })!.from_name!.length, 20, "人名至多 20 字");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 1, artifact_version_id: "../../etc" })!.artifact_version_id, null, "编号格式受限");
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "deleted", count: 1 }), null);
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 0 }), null);
  assert.equal(reviewNoticeOf({ type: "run.updated" }), null);
  assert.equal(reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 500 })!.count, 99);
  // 主进程：只转发核过格式的字段，经同一个 Notification 通道；点击打开那份成果
  const main = electron("main.cjs");
  assert.match(main, /const \{ reviewNoticeOf \} = require\("\.\/review-notify\.cjs"\);/);
  assert.match(main, /if \(msg && msg\.type === "review\.notice"\) \{\s*const rn = reviewNoticeOf\(msg\);/);
  assert.match(main, /\{ type: "review\.notice", kind: rn\.kind, count: rn\.count, from_name: rn\.from_name, artifact_version_id: rn\.artifact_version_id \}/);
  assert.match(main, /function notifyReview\(rn\) \{[\s\S]{0,900}body: "有成果等你复核"[\s\S]{0,200}body: "有成果被退回"/);
  assert.match(main, /\{ type: "focus\.review", artifact_version_id: rn\.artifact_version_id \}/);
  assert.match(src("App.tsx"), /if \(m\?\.type !== "focus\.review"\) return;/);
  // 开发桥同一形状（开发形态没有系统通知）
  assert.match(readFileSync(fileURLToPath(new URL("../dev/bridge.ts", import.meta.url)), "utf8"), /if \(m\.type === "review\.notice"\) \{\s*const rn = reviewNoticeOf\(m\);/);
  // 设置 → 通用 → 通知：开关
  const st = src("pages/Connections.tsx");
  assert.match(st, /<ReviewNoticeSwitch \/>/);
  assert.match(st, /role="switch" aria-checked=\{on\} aria-label="同事交给你复核、退回你提交的成果时通知我"/);
  assert.match(st, /api\.setNotifyPrefs\(\{ review: !on \}\)/);
});

test("M7 / P6：移出确认框——计数为 0 且 24 小时内上报的不要求勾选；不再重复“请先交接好”；工作室带不带试用按这个人写", () => {
  const now = Date.parse("2026-12-01T08:00:00Z");
  const fresh = handoverLines({ handover: { sole_owner_matters: 0, controller_matters: 0, reported_at: "2026-12-01T06:00:00Z" } }, "苏若溪", true, now);
  assert.equal(fresh.ack, "none");
  const lines = removeLines("苏若溪", true, { trial: true, handoverKnown: true });
  assert.equal(lines.length, 3);
  assert.doesNotMatch(lines.join(""), /请先请苏若溪/, "上报“没有要交接的”时不再写“请先交接好”");
  assert.match(lines[2]!, /带试用额度/);
  assert.match(src("lib/team-admin.ts"), /exit_studio_trial\?: boolean \| null;/);
  const ta = src("components/TeamAdmin.tsx");
  assert.match(ta, /\{needAck && \(\s*<label className="team-ack">/);
  assert.match(ta, /<summary>更多说明<\/summary>/);
});

test("P3：负责人交接——对方已离开团队时作废（撤销 / 改交给…）；平时也能撤销；交入方写“负责人 · 交接中”；进行中用信息色", () => {
  const gone = transferPendingLine({ name: "苏若溪", my_role_after: "editor", peer_synced: true, departed: true })!;
  assert.deepEqual(gone, { text: "苏若溪已离开团队，这次交接没有完成；你仍是负责人。", action: null, cancel: "撤销这次交接", retarget: true });
  const live = transferPendingLine({ name: "方承泽", my_role_after: "viewer", peer_synced: false })!;
  assert.deepEqual([live.action, live.cancel, live.retarget], ["继续交接", "撤销交接", false]);
  assert.equal(transferCancelResult({ name: "方承泽", departed: false, to_still_owner: true }), "已撤销这次交接：你仍是负责人。方承泽现在也是负责人，如不需要，可在他那一行改为“一起办”。");
  assert.match(transferCancelResult({ name: "苏若溪", departed: true, to_still_owner: true }), /已离开团队，可在他那一行“从事项移出…”/);
  assert.equal(transferCancelResult({ to_still_owner: false }), "已撤销这次交接：你仍是负责人。");
  assert.equal(memberRoleText({ user_id: "u_fang", matter_role: "owner" }, "u_fang"), "负责人 · 交接中");
  assert.equal(memberRoleText({ user_id: "u_me", matter_role: "owner" }, "u_fang"), "负责人");
  assert.equal(memberRoleText({ user_id: "u_su", matter_role: "owner", departed: true }, null), "负责人 · 已离开团队");
  assert.equal(memberRoleText({ user_id: "u_su", matter_role: "editor", departed: true }, null), "已离开团队");
  const tm = src("components/TeamMatter.tsx");
  assert.match(tm, /matterMembers\s*\.cancelTransfer\(matter\.matter_id\)/);
  assert.match(tm, /\{pending\.retarget && \(/);
  assert.match(tm, /onClick=\{\(\) => setTransferring\(true\)\}>\s*改交给…/);
  assert.match(tm, /\{pending\.action && \(/, "作废时不给“继续交接”");
  assert.match(tm, /className=\{`mm-notice mm-transfer/);
  assert.match(src("api.ts"), /cancelTransfer: \(matterId: string\) => invoke<.*>\("matters\.owner_transfer_cancel", \{ matter_id: matterId \}\)/);
});

test("P14：删除回执——“删除清单”换白话（不露 G1、F9、密钥包裹、令牌化、Agent）；“无法恢复”限定为这台电脑；“律所”写“本所”", () => {
  const raw = [
    "密钥包裹已删除（密码学擦除）；导入副本块、解析文本、令牌表、当事人词典、风险卡、事实行、成果正文、挂载路径与 Agent 会话及工作区已删除；审计与签名事件链保留元数据",
    "2 台成员设备持有本事项密钥：须经同步删除指令在其上线后执行（G1），在此之前那些设备上的副本仍可读",
    "不在本次删除范围：备份与快照里的块文件是密文，但旧的密钥包裹与解封所需材料可能一并留在快照中，同一 Windows 账户可以取回并解开（隐私安全增量评审 F9）——按律所备份保留期到期删除；恢复旧备份前须先核对本回执",
    "共有 3 次已发出的请求（令牌化后的内容）：不可撤回；上游留存以模型服务企业协议为准",
  ];
  for (const r of raw) assert.doesNotMatch(receiptPlain(r), /G1|F9|密钥包裹|令牌|Agent|同步段|律所/, receiptPlain(r));
  assert.match(receiptPlain(raw[0]!), /AI 助手的工作记录/);
  assert.equal(receiptRestoreText(false), "这台电脑上删除的内容无法恢复；其余副本按上表各自的时间删除。");
  assert.equal(receiptWhere("律所恢复托管"), "本所的恢复托管");
  assert.equal(receiptWhere("律所共享文件夹（同步段）"), "本所共享文件夹");
  assert.match(src("components/MatterLifecycle.tsx"), /<td className="muted">\{receiptPlain\(c\.note\)\}<\/td>/);
});

test("文案门禁：本批新句子不讲技术词", () => {
  const texts = [
    FIRM_ROOT_LEAD,
    secondAdminHint(1)!,
    transferPendingLine({ name: "苏若溪", my_role_after: "editor", peer_synced: true, departed: true })!.text,
    transferCancelResult({ name: "方承泽", to_still_owner: true }),
    trialCapacityText(null),
    ...removeLines("苏若溪", true, { trial: false, handoverKnown: true }),
    reviewNoticeOf({ type: "review.notice", kind: "assigned", count: 1, from_name: "周时雨" })!.body,
    returnedNoticeText([{ returned_by_name: "方承泽" }])!,
  ];
  for (const t of texts) assert.doesNotMatch(t, JARGON, t);
});

test("第二轮 P11：960 宽页头按钮不折行（次要动作收进“⋯”，“交给 / 主按钮”整组换行）；复核人退回后不再有“交给某某复核”；“撤回复核”只给提交人", () => {
  const rv = src("pages/Review.tsx");
  assert.match(rv, /<span className="rv-secondary">/);
  assert.match(rv, /<details className="rv-more">/);
  assert.match(rv, /<span className="rv-submit-group">/);
  const css = readFileSync(fileURLToPath(new URL("../src/styles-review.css", import.meta.url)), "utf8");
  assert.match(css, /\.rv-head-actions button, [^{]*\{ white-space: nowrap; flex: none; \}/);
  assert.match(css, /@media \(max-width: 1180px\) \{\s*\.rv-secondary \{ display: none; \}\s*\.rv-more \{ display: inline-flex; \}/);
  // 复核人退回之后：稿子回到提交人手里
  const P = (user_id: string, name: string, is_me = false) => ({ user_id, name, is_me });
  const base = { team: true as const, my_role: "issuer", can_sign: true, candidates: [], default_assignee: null, submitted_at: null, assignee: null, approved_by: null, approved_at: null, return_note: "第三条再补一条依据", returned_at: null, withdrawn_by: null, sent_by: null, sent_at: null, invalid: 0, pending: 0, can_reassign: false, can_withdraw: false };
  const asReviewer = { ...base, submitted_by: P("u_han", "韩启明"), returned_by: P("u_bing", "丙", true) };
  const asSubmitter = { ...base, submitted_by: P("u_han", "韩启明", true), returned_by: P("u_bing", "丙律师") };
  assert.equal(returnedToOther(asReviewer), true);
  assert.equal(returnedToOther(asSubmitter), false);
  assert.equal(reviewFlowNote("draft", asReviewer), "已退回给韩启明：第三条再补一条依据。等他改完再交回。");
  assert.equal(reviewFlowNote("draft", { ...asReviewer, return_note: "请核对后再提交。" }), "已退回给韩启明：请核对后再提交。等他改完再交回。", "意见自带句号时不叠两个");
  assert.match(reviewFlowNote("draft", asSubmitter)!, /^丙律师退回：第三条再补一条依据$/);
  assert.match(rv, /const returnedByMe = !!flow && draft && returnedToOther\(flow\);/);
  assert.match(rv, /const submitHere = canSubmit && !returnedByMe;/);
  assert.match(rv, /\{data && draft && latest && submitHere && flow && flow\.candidates\.length > 0 && \(/);
  assert.match(rv, /submitHere && \(\s*<button className="btn-primary" disabled=\{busy \|\| !latest/);
  assert.match(rv, /\{flow && pending && flow\.can_withdraw && flow\.submitted_by\?\.is_me && \(/, "撤回复核只给提交人");
});
