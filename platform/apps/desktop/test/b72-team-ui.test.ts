/**
 * 第 72 批客户端（impl-U2：个人 / 团队工作空间界面；D-304、D-305，契约 02 §7，A3 D1～D4）：纯函数 + 渲染判定 + 关键接线。
 * 端到端（真实控制面 + 两个数据根）见 packages/kernel/test/b72-workspaces.test.ts；界面走查截图见研究目录 evidence/after-team/。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  dueLabel,
  formatInviteCode,
  leftNoticeText,
  parseLeftNotice,
  inviteCodeComplete,
  leaveLines,
  resolveKind,
  roleOfMember,
  shareConfirmLine,
  shareIssuerNote,
  shareNoteVisible,
  shareReadyText,
  teamPrivacyLine,
  teamErrorText,
  teamNameOk,
  templatesLabel,
  upgradeLines,
  workspaceFeatures,
  workspaceLabel,
  workspaceMenuMeta,
  workspaceRoleTag,
} from "../src/lib/workspace.ts";
import { dayTime } from "../src/lib/labels.ts";
import { auditResultShort, auditRunText, auditSentence, mergeAuditRuns } from "../src/lib/firm-usage.ts";
import { adminErrorText, devicesCell, joinFoot, MEMBER_DEVICE_POLICY, upgradeErrorText, twelveDigits, memberActions, memberMenu, memberStatus, removeDetails, removeLines, sameCheckCode, seatSummary, splitInvites, upgradeTitle, type TeamMemberRow } from "../src/lib/team-admin.ts";
import { deviceLimitOf, switchOutcome, waitForProfileSwitch } from "../src/lib/account-switch.ts";

const src = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("类型判定（A3 D1）：内核状态 workspace_kind 优先，其次列表当前一项；证书角色只作角色的兜底", () => {
  assert.equal(resolveKind("personal", { kind: "team" }), "personal");
  assert.equal(resolveKind(null, { kind: "team" }), "team");
  assert.equal(resolveKind(undefined, null), null);
  assert.equal(resolveKind("bogus", { kind: "x" }), null);
  assert.equal(roleOfMember("firm_admin"), "admin");
  assert.equal(roleOfMember("partner"), "partner");
  assert.equal(roleOfMember("member"), null);
});

test("显示哪些功能（渲染判定）：个人空间没有“团队”“管理”、有升级与技术支持折叠；团队按角色分；取不到类型时不出团队功能", () => {
  // 个人账号在内核里证书角色是管理员——按旧推断会出“管理”“团队与离所”（A3 2.5）；现在不会
  const personal = workspaceFeatures("personal", "admin");
  assert.deepEqual([personal.teamTab, personal.teamAdmin, personal.teamRead, personal.adminTab, personal.upgrade, personal.supportInBackup], [false, false, false, false, true, true]);
  const admin = workspaceFeatures("team", "admin");
  assert.deepEqual([admin.teamTab, admin.teamAdmin, admin.teamRead, admin.adminTab, admin.upgrade], [true, true, true, true, false]);
  const partner = workspaceFeatures("team", "partner");
  assert.deepEqual([partner.teamTab, partner.teamAdmin, partner.teamRead, partner.adminTab], [true, false, true, true], "合伙人只读成员");
  const lawyer = workspaceFeatures("team", "lawyer");
  assert.deepEqual([lawyer.teamTab, lawyer.teamAdmin, lawyer.teamRead, lawyer.adminTab], [true, false, false, false]);
  const unknown = workspaceFeatures(null, "admin");
  assert.deepEqual([unknown.teamTab, unknown.upgrade, unknown.adminTab], [false, false, true], "开发形态 / 试用版：没有团队页签与升级，管理员仍有技术支持等");
});

test("名称与标签：侧栏一行“名称 · 个人 / 团队”，团队带角色；个人空间“我的范本”", () => {
  assert.equal(workspaceLabel({ kind: "personal", name: "王律师的工作室" }), "王律师的工作室 · 个人");
  assert.equal(workspaceLabel({ kind: "team", name: "某某律师事务所" }), "某某律师事务所 · 团队");
  assert.equal(workspaceLabel({ kind: "personal", name: " " }), "个人工作室 · 个人", "没有名称时写类型");
  assert.equal(workspaceRoleTag({ kind: "team", role: "admin" }), "管理员");
  assert.equal(workspaceRoleTag({ kind: "personal", role: "admin" }), null, "个人空间不写角色");
  assert.equal(templatesLabel("personal").short, "我的范本");
  assert.equal(templatesLabel("personal").library, "我的范本库");
  assert.equal(templatesLabel("team").short, "本所范本");
  assert.equal(templatesLabel(null).short, "本所范本");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "team", name: "x", role: "lawyer", current: false, local_profile: false, status: "active" }), "首次在这台电脑打开");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "team", name: "x", role: "lawyer", current: false, local_profile: true, status: "disabled" }), "已停用或已移出");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "personal", name: "x", role: null, current: true, local_profile: true, status: "active" }), null);
});

test("邀请码输入：去空白、转大写、4 位一组加横线、16 位封顶；完整才可提交；团队名 2～40 字", () => {
  assert.equal(formatInviteCode("abcd efgh-ijkl mnop"), "ABCD-EFGH-IJKL-MNOP");
  assert.equal(formatInviteCode("abcdefghijklmnopqrst"), "ABCD-EFGH-IJKL-MNOP");
  assert.equal(formatInviteCode("ab"), "AB");
  assert.equal(formatInviteCode("abcd"), "ABCD", "满一组不先加横线");
  assert.equal(formatInviteCode("abcde"), "ABCD-E");
  assert.ok(inviteCodeComplete("ABCD-EFGH-IJKL-MNOP"));
  assert.ok(!inviteCodeComplete("ABCD-EFGH-IJKL-MNO"));
  assert.ok(teamNameOk("某所"));
  assert.ok(!teamNameOk("某"));
  assert.ok(!teamNameOk("某".repeat(41)));
});

test("危险操作的后果写清（D-305）：升级四件事（不可撤回在最后）、退出团队、移出成员；四个动作不混用", () => {
  const up = upgradeLines("某某律师事务所");
  assert.equal(up.length, 4);
  assert.match(up[0]!, /同一个工作空间.*「某某律师事务所」.*原地不动/);
  assert.match(up[1]!, /仍只属于你/);
  // 第 73 批（D-307）：事项里有了“和同事一起办”的入口——第 2 条改说怎么做（原“不承诺入口 / 需要所内先配置共享通道”的前提已不成立）
  assert.equal(up[1], "你原有的事项仍只属于你，同事看不到；要和同事共享，在那件事项里点“⋯ → 改为团队共享…”。");
  assert.doesNotMatch(up.join(""), /配置共享通道/);
  assert.match(up[2]!, /邀请同事/);
  assert.match(up[3]!, /不能撤回/);
  const lv = leaveLines("某某所", "王律师的工作室");
  assert.match(lv.join(""), /先交接给同事/);
  assert.match(lv.join(""), /重新启用，或重新邀请/, "C12：与列表里的“重新启用”同一口径");
  assert.match(lv.join(""), /切到「王律师的工作室」/);
  assert.match(lv.join(""), /不能自己撤回/);
  // 第 74 批 FX9（P6）：三条短句 + 折叠的细节（removeDetails）
  const rm = [...removeLines("张律师"), ...removeDetails()];
  assert.match(rm.join(""), /2 分钟内退出这个团队/);
  assert.match(rm.join(""), /管理员也看不到/);
  assert.match(rm.join(""), /离所交接/);
  assert.match(rm.join(""), /可在成员列表里重新启用，或重新邀请/);
  // 律师层不说“席位”，说“AI 使用名额”
  assert.doesNotMatch([...up, ...lv].join(""), /席位/);
  for (const l of [...up, ...lv, ...rm]) assert.doesNotMatch(l, /律所根|签发钥|租户|证书/);
});

test("团队共享提示（D-304）：只在团队空间、账号直接登记的电脑上出现；管理员与成员说法不同；个人空间不出现", () => {
  // 第 72 批（U-2b）：已有事后确认——申请一次、管理员确认一次即可接收
  assert.equal(shareIssuerNote("account_ca", "team", false), "这台电脑还不能接收团队共享事项，其它功能不受影响。申请并经管理员确认后可接收团队共享事项。");
  assert.match(shareIssuerNote("account_ca", "team", true)!, /团队开通时用的那台电脑上“设置 → 团队 → 电脑待确认”里确认后，可接收团队共享事项/);
  for (const admin of [false, true]) assert.doesNotMatch(shareIssuerNote("account_ca", "team", admin)!, /律所根|签发钥|证书|暂不能|直接登录/);
  assert.equal(shareIssuerNote("firm_root", "team", false), null);
  assert.equal(shareIssuerNote("account_ca", "personal", false), null);
  assert.equal(shareIssuerNote(null, "team", false), null);
});

test("成员行（管理员）：状态、电脑数、可用操作——不能停用 / 移出自己；被中软停用的不能启用；席位摘要", () => {
  const m = (o: Partial<TeamMemberRow>): TeamMemberRow => ({ aid: "acc_a", name: "张律师", role: "lawyer", status: "active", ...o });
  assert.deepEqual(memberStatus(m({})), { text: "正常", tone: "ok" });
  assert.deepEqual(memberStatus(m({ status: "disabled", disabled_by: "team" })), { text: "已停用或移出", tone: "off" });
  assert.deepEqual(memberStatus(m({ status: "disabled", disabled_by: "platform" })), { text: "被中软停用", tone: "bad" });
  assert.equal(devicesCell({ signed_in: 1, limit: 3 }), "1 / 3 台");
  assert.equal(devicesCell(null), "—");
  assert.deepEqual(memberActions(m({ seat: { sid: "s", assigned_at: "t" } }), "acc_me"), { role: true, seat: "release", disable: true, enable: false, remove: true });
  assert.deepEqual(memberActions(m({ seat: null, seat_used: false }), "acc_me"), { role: true, seat: "assign", disable: true, enable: false, remove: true });
  assert.deepEqual(memberActions(m({ aid: "acc_me" }), "acc_me"), { role: true, seat: "assign", disable: false, enable: false, remove: false }, "自己");
  assert.deepEqual(memberActions(m({ status: "disabled", disabled_by: "platform" }), "acc_me"), { role: false, seat: null, disable: false, enable: false, remove: false });
  assert.equal(memberActions(m({ status: "disabled", disabled_by: "team" }), "acc_me").enable, true);
  // 第 74 批 FX3：本人退出的不能“重新启用”（云端 409 left_requires_invite，要回来请重新邀请）；被移出、停用的照旧可启用
  assert.equal(memberActions(m({ status: "disabled", disabled_by: "team", disabled_kind: "left" }), "acc_me").enable, false);
  assert.equal(memberActions(m({ status: "disabled", disabled_by: "team", disabled_kind: "removed" }), "acc_me").enable, true);
  assert.equal(memberActions(m({ status: "disabled", disabled_by: "team", disabled_kind: "disabled" }), "acc_me").enable, true);
  assert.deepEqual(memberMenu(memberActions(m({ status: "disabled", disabled_by: "team", disabled_kind: "left" }), "acc_me")).map((x) => x.key), [], "退出的成员行没有“重新启用”");
  assert.equal(seatSummary({ total: 5, used: 3 }), "席位（AI 使用名额）3 / 5 已分配，空 2 个", "管理员层说“席位”，首次出现括注");
  assert.equal(seatSummary({ total: 3, used: 3 }), "席位（AI 使用名额）3 / 3 已分配，已满");
  // C12：停用 / 移出 / 退出分开（云端 disabled_kind）；旧云端没有字段时如实合写
  assert.equal(memberStatus(m({ status: "disabled", disabled_by: "team", disabled_kind: "disabled" })).text, "已停用");
  assert.equal(memberStatus(m({ status: "disabled", disabled_by: "team", disabled_kind: "removed" })).text, "已移出");
  assert.equal(memberStatus(m({ status: "disabled", disabled_by: "team", disabled_kind: "left" })).text, "已退出");
  // C10：行尾菜单每项一句后果，危险项（移出）置底
  const menu = memberMenu(memberActions(m({ seat: { sid: "s", assigned_at: "t" } }), "acc_me"));
  assert.deepEqual(menu.map((x) => x.key), ["release", "disable", "remove"]);
  assert.ok(menu.every((x) => x.hint.length > 0));
  assert.equal(menu.at(-1)!.danger, true);
  assert.deepEqual(memberMenu(memberActions(m({ status: "disabled", disabled_by: "team" }), "acc_me")).map((x) => x.key), ["enable"]);
  assert.equal(seatSummary(null), null);
  const inv = splitInvites([
    { id: "1", name: "a", role: "lawyer", status: "open", created_at: "", expires_at: "" },
    { id: "2", name: "b", role: "lawyer", status: "accepted", created_at: "", expires_at: "" },
  ]);
  assert.deepEqual([inv.open.map((x) => x.id), inv.done.map((x) => x.id)], [["1"], ["2"]]);
});

test("错误人话：内核已映射的原样用；内核没映射的原因码补上（退出无处可去、席位满、不能移出自己）", () => {
  const e = (reason: string, message = "中软服务暂时不可用，请稍后重试") => Object.assign(new Error(message), { detail: { reason } });
  assert.match(teamErrorText(e("no_other_workspace")), /唯一的工作空间/);
  assert.equal(teamErrorText(e("invite_invalid", "邀请码不正确、已过期或已被使用：请向团队管理员重新获取")), "邀请码不正确、已过期或已被使用：请向团队管理员重新获取");
  assert.match(adminErrorText(e("seats_full")), /席位已用满/);
  assert.equal(adminErrorText(e("left_requires_invite")), "他是自己退出的：请重新邀请他加入");
  assert.match(adminErrorText(e("cannot_remove_self")), /退出团队/);
  assert.match(adminErrorText(e("no_other_workspace")), /唯一的工作空间/, "管理员层也认律师层的补充");
  assert.equal(teamErrorText({}), "没有完成，请稍后重试");
});

test("切换流程复用第 68 批（D-305 第 4 条）：结果归类、满额选择卡数据、两分钟没换过来先重拉一次内核", async () => {
  assert.equal(switchOutcome({ ok: true, switched: true }), "switched");
  assert.equal(switchOutcome({ ok: true, switched: false, same: true }), "same");
  assert.equal(switchOutcome({ supported: false }), "unsupported");
  assert.equal(switchOutcome({ ok: true, switched: false, left: true }), "none");
  const lim = deviceLimitOf({ detail: { reason: "device_limit", devices: [{ device_id: "d1" }], can_signout: true, device_limit: 2, limit_kind: "signed_in", this_device: "d0" } }, "某所");
  assert.deepEqual(lim && [lim.canSignout, lim.canUnbind, lim.limit, lim.limitKind, lim.thisDevice, lim.who, lim.devices.length], [true, false, 2, "signed_in", "d0", "某所", 1]);
  assert.equal(deviceLimitOf({ detail: { reason: "invite_invalid" } }), null);
  assert.equal(deviceLimitOf({ detail: { reason: "device_limit", devices: [] } }), null);
  // 两分钟没换过来：先重拉一次内核（restartKernel），成功后再等两分钟；仍不行才给出说明（时钟用假的 sleep 推进）
  const realNow = Date.now;
  let t = 1_000_000;
  Date.now = () => t;
  const g = globalThis as unknown as { window?: unknown };
  const hadWindow = "window" in g;
  g.window = { zrKernel: { invoke: async () => ({ profile: { id: "p" } }) } };
  try {
    let restarts = 0;
    let stuck = "";
    await waitForProfileSwitch(
      "p|active",
      (s) => (stuck = s),
      async (ms) => void (t += ms * 50),
      async () => (restarts++, { ok: true }),
    );
    assert.equal(restarts, 1, "只自动重拉一次");
    assert.match(stuck, /已自动重新打开一次仍未完成/);
  } finally {
    Date.now = realNow;
    if (!hadWindow) delete g.window;
  }
});

test("接线：设置按工作空间显示（不再有 inFirm / ADMIN_ROLES 推断）；团队页签与“管理”分工；个人空间技术支持收进备份页", () => {
  const c = code("pages/Connections.tsx");
  assert.doesNotMatch(c, /ADMIN_ROLES|const inFirm/);
  assert.match(c, /const ws = useWorkspace\(\);\s*const f = ws\.features;\s*const isAdmin = f\.adminTab;/);
  assert.match(c, /t\[0\] === "account" && f\.teamTab \? \[t, \["team", "团队"\]/, "团队页签紧跟“账号”");
  // 评分 C10 第 3 条：团队空间里叫“审计与支持”（团队策略并进“团队”）；开发形态仍叫“管理”
  assert.match(c, /if \(isAdmin\) tabs\.push\(\["admin", f\.teamTab \? "审计与支持" : "管理"\]\);/);
  assert.match(c, /withPolicy=\{!f\.teamTab\}/);
  const team = c.slice(c.indexOf("function TeamTab("), c.indexOf("function BackupTab("));
  assert.match(team, /<MemberDevicePolicy \/>/);
  // 第 73 批：开通 / 续期同事之间同步后重读（key 变化即重挂）；团队策略首行是“同事之间同步”
  assert.match(team, /<PolicyTab key=\{policyKey\} relayRowAbove \/>/);
  assert.match(team, /<ShareRelayRow \/>\s*\{f\.teamAdmin && \(\s*<SettingRow label="成员新电脑">/);
  assert.match(c, /support=\{f\.supportInBackup \? <DiagnosticsTab /);
  assert.match(c, /<WorkspaceSection ws=\{ws\} \/>/);
  assert.match(c, /\{f\.teamRead && <TeamAdmin canEdit=\{f\.teamAdmin\} myAid=\{ws\.list\?\.current\?\.aid \?\? null\} \/>\}/);
  assert.match(c, /<LeaveTeam ws=\{ws\} \/>/);
  const admin = c.slice(c.indexOf("function AdminTab("), c.indexOf("function DiagnosticsTab("));
  assert.match(admin, /withPolicy \? \(\[\["policy", "团队策略"\]\] as const\) : \[\]/);
  assert.match(admin, /legacyMembers \? \(\[\["members", "成员"\]\] as const\) : \[\]/, "成员只在取不到工作空间类型时留在“管理”");
  assert.match(src("App.tsx"), /a === "team"/);
});

test("接线：侧栏工作空间菜单走同一条切换流程；旧云端只有原有内容；个人空间不问入组申请", () => {
  const s = code("components/Sidebar.tsx");
  assert.match(s, /const wsList = props\.ws\.list\?\.supported \? props\.ws\.list : null;/);
  assert.match(s, /flow\.run\(\(\) => workspaces\.switch\(w\.aid\), w\.name\)/);
  assert.match(s, /openJoinTeam\(\);/);
  assert.match(s, /role="menuitemradio"/);
  assert.match(s, /<small className="user-ws">\{workspaceLabel\(wsCur\)\}<\/small>/);
  assert.match(s, /s\.member_role === "firm_admin" && s\.workspace_kind !== "personal"/);
  const w = code("components/WorkspaceSwitch.tsx");
  assert.match(w, /waitForProfileSwitch\(before,/);
  assert.match(w, /<DeviceLimitList/);
  assert.match(w, /account\.signoutForLogin\(id\)/);
  assert.match(w, /account\.unbindForLogin\(id\)/);
  // 加入团队、退出团队都走同一个流程
  const t = code("components/TeamSpace.tsx");
  assert.match(t, /flow\.run\(\(\) => workspaces\.join\(code\), "团队空间"\)/);
  assert.match(t, /flow\.run\(async \(\) => \{\s*const result = await workspaces\.leave\(\)/);
  assert.match(t, /rememberLeftNotice\(result\.profile_id, cur\.name, "left"\)/);
  assert.match(t, /window\.dispatchEvent\(new Event\(OPEN_OFFBOARDING\)\)/, "退出前引导到离所交接");
  assert.match(src("components/Offboarding.tsx"), /addEventListener\("kwl:open-offboarding"/);
});

test("接线：团队共享提示、范本库名称、团队管理的危险操作都有确认；邀请码只显示一次", () => {
  assert.match(code("components/TeamShare.tsx"), /note = null, canEnable = false, relayRowAbove = false \}: \{ admin\?: boolean; note\?: string \| null; canEnable\?: boolean; relayRowAbove\?: boolean \}/);
  assert.match(code("components/FirmTemplates.tsx"), /templatesLabel\(ws\.kind\)/);
  assert.match(code("pages/Methods.tsx"), /\{tplLabel\.short\}/);
  const a = code("components/TeamAdmin.tsx");
  // 评分 C10：停用 / 释放 / 移出收进行尾菜单，各有确认框（释放可逆，用中性按钮；停用、移出红色）
  assert.match(a, /<RowMenu/);
  assert.match(a, /ask\?\.kind === "release"[\s\S]{0,600}className="btn-primary btn-sm"/);
  // 第二轮评分：停用可逆，不用危险红；危险红只给移出
  assert.match(a, /ask\?\.kind === "disable"[\s\S]{0,900}className="btn-primary btn-sm"/);
  assert.match(a, /ask\?\.kind === "remove"[\s\S]{0,2600}className="btn-danger-solid btn-sm"/);
  assert.match(a, /\{dueLabel\(x\.expires_at\)\} 前有效/, "C10 第 4 条：日期通用写法");
  assert.match(a, /<ConfirmButton label="撤回"/);
  assert.match(a, /disabled=\{\(needAck && !ask\.ack\) \|\| busy !== null\} onClick=\{\(\) => void run\(`rm-/, "移出要勾选“已交接完”");
  assert.match(a, /事项内容只在成员自己的电脑上，这里只管谁能用、能用几台。/, "C10 第 5 条：一行");
  assert.match(a, /if \(data && data\.supported === false\) return canEdit \? <MembersAdmin \/> : null;/, "旧云端退回原成员页");
  assert.match(a, /只显示这一次/);
  const ts = code("components/TeamSpace.tsx");
  assert.match(ts, /我知道升级后不能撤回/);
  assert.match(ts, /disabled=\{!ok \|\| !ack \|\| busy\}/);
});

test("文案：设置与侧栏的新界面不出现内部术语；四个动作的按钮名各不相同", () => {
  for (const f of ["components/TeamSpace.tsx", "components/TeamAdmin.tsx", "components/WorkspaceSwitch.tsx", "lib/workspace.ts", "lib/team-admin.ts"]) {
    const visible = [...code(f).matchAll(/"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>([^<>{}]*[一-鿿][^<>{}]*)</g)].map((m) => m[0]).filter((t) => /[一-鿿]/.test(t)).join("\n");
    assert.doesNotMatch(visible, /律所根|签发钥|租户|证书|account_ca|firm_root/, f);
  }
  const all = ["components/TeamSpace.tsx", "components/TeamAdmin.tsx", "components/Sidebar.tsx", "components/AccountPanel.tsx"].map(code).join("\n");
  for (const label of ["退出登录", "移除", "移出团队", "退出团队"]) assert.ok(all.includes(label), label);
  // 不再说“新电脑登录要管理员批准”（D-304）
  assert.doesNotMatch(code("components/AccountPanel.tsx"), /新电脑登录需律所管理员批准|需重新登录并由管理员批准/);
});

test("评分第一轮：日期通用写法、被移出后的一次性提示、重新登录页按真实原因", async () => {
  const now = Date.parse("2026-11-27T04:00:00Z");
  assert.equal(dueLabel("2026-12-04T04:49:00Z", now), "12 月 4 日 12:49", "北京时间，同年不写年");
  assert.equal(dueLabel("2027-01-02T00:00:00Z", now), "2027 年 1 月 2 日 08:00");
  assert.equal(dueLabel(null, now), "—");
  assert.equal(leftNoticeText({ team: "陈氏律师事务所", how: "removed" }, "李律师的工作室"), "你已不在「陈氏律师事务所」，已切到「李律师的工作室」。团队空间的资料已锁定；30 天内团队重新启用你可恢复，到期后这台电脑联网时自动清除。");
  assert.match(leftNoticeText({ team: "某所", how: "left" }, null), /^你已退出「某所」。/);
  assert.equal(parseLeftNotice(JSON.stringify({ team: "某所", how: "removed", at: Date.now() }))?.team, "某所");
  assert.equal(parseLeftNotice(JSON.stringify({ team: "某所", how: "removed", at: Date.now() - 2 * 86_400_000 })), null, "过时不提");
  assert.equal(parseLeftNotice("{bad"), null);
  const { reloginView } = await import("../src/lib/account.ts");
  assert.equal(reloginView("session_team_removed", "陈氏律师事务所").title, "你已不在「陈氏律师事务所」");
  assert.match(reloginView("session_team_removed").lead, /团队管理员把你移出了这个团队/);
  assert.match(reloginView("session_team_left", "某所").lead, /你已退出这个团队/);
  assert.equal(reloginView(null).title, "需要重新登录", "取不到原因时不说过期、不说安全");
  assert.doesNotMatch(reloginView(null).lead + reloginView("x").lead, /过期|安全/);
  const r = code("pages/Relogin.tsx");
  // 第 74 批（D-317，U-5）：第三个参数是去处的上下文（有没有别的工作空间、云端会不会开个人工作室）
  assert.match(r, /reloginView\(p\.reason, teamGone \? p\.firm : null(?:, leave)?\)/);
  assert.match(r, /\[teamGone \? "" : p\.firm \? p\.firm : ""/, "账号卡不把刚离开的团队当身份");
  const sb = code("components/Sidebar.tsx");
  assert.match(sb, /leftNoticeText\(leftNote!, wsCur!\.name\)/);
  // 第 76 批：按档案分键，调用处须是 scopedKey(登记的字面量)（隐私驻留用例的要求）
  assert.match(sb, /localStorage\.removeItem\(scopedKey\(LEFT_NOTICE_KEY\)\)/, "显示一次即清");
  const { LEFT_NOTICE_KEY, leftNoticeKey } = await import("../src/lib/workspace.ts");
  assert.equal(leftNoticeKey("a".repeat(16)), `${LEFT_NOTICE_KEY}@${"a".repeat(16)}`);
  assert.notEqual(leftNoticeKey("a".repeat(16)), leftNoticeKey("b".repeat(16)));
  assert.equal(leftNoticeKey(null), null);
  // 第 76 批：侧栏读的键（本文件字面量 + 档案分键）与切换时写的键（leftNoticeKey）是同一个
  assert.equal(/const LEFT_NOTICE_KEY = "([^"]+)";/.exec(sb)?.[1], LEFT_NOTICE_KEY);
  const { setProfileScope, scopedKey } = await import("../src/lib/profile-scope.ts");
  setProfileScope("c".repeat(16));
  assert.equal(scopedKey(LEFT_NOTICE_KEY), leftNoticeKey("c".repeat(16)));
  setProfileScope(null);
});

test("第二轮评分 C10 / C16：设置页签不折行；操作记录写清动作与人；工作空间菜单按 disabled_kind 写状态；化名效果检测", async () => {
  const css = readFileSync(fileURLToPath(new URL("../src/styles-team.css", import.meta.url)), "utf8");
  assert.match(css, /\.set-page\.set-page > \.tabs-line \{ flex-wrap: nowrap; overflow-x: auto;/);
  assert.match(css, /\.set-page > \.tabs-line > \.tab\.tab \{ flex: none; white-space: nowrap; \}/);
  assert.match(css, /@media \(max-width: 1200px\) \{ \.set-page > \.tabs-line > \.tab\.tab \{ padding-left: var\(--sp-2\)/, "960 宽下九个页签一行放得下");
  const { auditSentence, auditWho } = await import("../src/lib/firm-usage.ts");
  const row = (action: string, o: Record<string, unknown> = {}) => ({ actor: { kind: "account", id: "acc_ab12" }, actor_name: "陈律师", action, target: "acc_x", target_name: "李律师", result: "ok", detail: undefined, ...o }) as never;
  assert.equal(auditSentence(row("team.member_remove")).what, "把李律师移出了团队");
  assert.equal(auditSentence(row("account.role", { detail: { admin: 1 } })).what, "把李律师设为管理员");
  assert.equal(auditSentence(row("team.member_device_policy", { detail: { approve: 1 } })).what, "把成员新电脑改为须管理员确认");
  assert.equal(auditSentence(row("seat.revoke")).what, "释放了李律师的席位");
  for (const a of ["team.invite_create", "team.invite_revoke", "team.invite_accept", "team.leave", "workspace.upgrade_team", "account.device_signout", "device.auto_enroll", "account.reset_sms", "account.workspace_switch"]) assert.equal(auditSentence(row(a)).known, true, a);
  assert.doesNotMatch(auditSentence(row("x.new_thing")).what, /做了一项操作/);
  assert.equal(auditWho({ actor: { kind: "account", id: "acc_9z8y7x" }, actor_name: null }), "成员（编号 8y7x）");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "team", name: "x", role: "lawyer", current: false, status: "disabled", disabled_kind: "removed" }), "已移出");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "team", name: "x", role: "lawyer", current: false, status: "disabled", disabled_kind: "left" }), "已退出");
  assert.equal(workspaceMenuMeta({ aid: "a", kind: "team", name: "x", role: "lawyer", current: false, status: "disabled", disabled_kind: "disabled" }), "已停用");
  const c = code("pages/Connections.tsx");
  assert.match(c, /\["recall", "化名效果检测"\]/);
  assert.doesNotMatch(c, /代号准确度"\]/);
  const policy = c.slice(c.indexOf("function PolicyTab("));
  assert.match(policy, /<dl className="policy-rules">/, "生效策略逐条分行");
  assert.doesNotMatch(policy.slice(0, 6000), /有效至 \$\{fmtTime/, "日期用通用写法");
});

test("申请接收团队共享事项（U-2b）：各状态一句话；不支持时不出现；电脑待确认的标题与核对码逐位比对；成员新电脑策略不再说“暂不能”", () => {
  assert.equal(shareConfirmLine(null), null);
  assert.equal(shareConfirmLine({ supported: false }), null);
  assert.equal(shareConfirmLine({ supported: true, state: "none" }), null, "还没申请：只有按钮");
  assert.match(shareConfirmLine({ supported: true, state: "pending" })!, /管理员会在“设置 → 团队 → 电脑待确认”里确认，确认时请把下面的号码读给他/);
  assert.match(shareConfirmLine({ supported: true, state: "pending", problem: "cert_invalid" })!, /核对不通过，没有采用/);
  assert.equal(shareConfirmLine({ supported: true, state: "confirmed", relay: true }), "这台电脑已可接收团队共享事项");
  assert.equal(shareConfirmLine({ supported: true, state: "confirmed", restart: true, relay: true }), "这台电脑已可接收团队共享事项");
  assert.match(shareConfirmLine({ supported: true, state: "rejected" })!, /可以重新申请/);
  // 补测 D5：被拒写明时刻（北京时间）
  assert.equal(shareConfirmLine({ supported: true, state: "rejected", decided_at: "2026-11-27T06:20:00.000Z" }, Date.parse("2026-11-27T08:00:00.000Z")), "管理员拒绝了这次申请（今天 14:20），可以重新申请");
  // 补测 D2 / D9：橙色“还不能接收”只在还没申请、已撤回、不支持时出现；已申请、被拒、已可接收时只留状态那一块
  for (const st of ["none", "withdrawn"]) assert.equal(shareNoteVisible({ supported: true, state: st }), true, st);
  for (const st of ["pending", "rejected", "expired", "confirmed"]) assert.equal(shareNoteVisible({ supported: true, state: st }), false, st);
  assert.equal(shareNoteVisible(null), true);
  assert.equal(shareNoteVisible({ supported: false }), true);
  assert.match(shareConfirmLine({ supported: true, state: "expired" })!, /7 天没有处理/);
  assert.match(shareConfirmLine({ supported: true, state: "withdrawn", offline: true })!, /7 天后自动过期/);
  for (const st of ["pending", "confirmed", "rejected", "expired", "withdrawn"]) assert.doesNotMatch(shareConfirmLine({ supported: true, state: st })!, /律所根|签发钥|证书|租户/);
  assert.equal(upgradeTitle({ name: "张律师", device_name: "办公室 iMac" }), "张律师 的 办公室 iMac 申请接收团队共享事项");
  assert.equal(upgradeTitle({ name: "张律师", device_name: null }), "张律师 的电脑申请接收团队共享事项");
  assert.equal(sameCheckCode("014926557893", "014 926 557 893"), true);
  assert.equal(sameCheckCode("014-926-557-893", "014 926 557 893"), true);
  assert.equal(sameCheckCode("014926557894", "014 926 557 893"), false);
  assert.equal(sameCheckCode("01492655789", "014 926 557 893"), false, "不满 12 位不算");
  assert.equal(sameCheckCode("", ""), false);
  // 补测 D4：界面拿不到本机算出的核对码——填满 12 位才可点“确认”，逐位比对在内核
  assert.equal(twelveDigits("014 926 557 893"), true);
  assert.equal(twelveDigits("01492655789"), false);
  assert.equal(twelveDigits("01492655789a"), false);
  assert.doesNotMatch(MEMBER_DEVICE_POLICY.auto.hint, /暂不能/);
  assert.match(MEMBER_DEVICE_POLICY.auto.hint, /申请一次、你在“设置 → 团队 → 电脑待确认”里核对确认一次即可/);
  assert.equal(adminErrorText({ detail: { reason: "check_code_mismatch" } }).startsWith("入组核对码不一致"), true);
});

test("补测 D2 / D4 / D9 / D6：团队共享处两条提示不同时出现、换证后重取工作空间状态；待确认的升级行不显示核对码；角色列不折行；不承诺事项里的共享入口", () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
  const ts = read("../src/components/TeamShare.tsx");
  assert.match(ts, /shareNoteVisible\(share\.s\)/);
  assert.match(ts, /notifyWorkspaceChanged\(\)/, "已可接收后让工作空间状态重取（不再停在“正在重新载入…”）");
  assert.match(ts, /team\.deviceShare\.dismiss\(\)/, "被拒后可点“知道了”");
  const ma = read("../src/components/MembersAdmin.tsx");
  assert.match(ma, /r\.kind === "upgrade" \? \(\s*r\.verified === false/, "升级行：输入框与按钮在核对码这一格，不显示号码");
  assert.doesNotMatch(ma, /members-code-label|填在这里/, "设计评分第三轮 C19：行内不再重复核对说明");
  assert.doesNotMatch(ma, /r\.check_code/, "任何一行都不拿本机核对码比、也不显示它（V55 G0⑧）");
  assert.match(ma, /<td className="members-nowrap">\{ROLE_LABEL\[r\.role\] \?\? r\.role\}<\/td>\s*<td className="members-nowrap">\{dayTime\(r\.requested_at\)\}<\/td>/);
  assert.match(read("../src/styles-team.css"), /\.members-table \.members-nowrap \{ white-space: nowrap; \}/);
  // 第 73 批（D-307）：入口已在事项里（“⋯ → 和同事一起办…”、新建事项“谁能看到”）——不再断言“不承诺入口”，改断言入口在
  const mt = read("../src/pages/Matter.tsx");
  assert.match(mt, /\{offerShare && \(\s*<button role="menuitem" className="menu-item" onClick=\{\(\) => \{ setSharing\(true\); setMoreOpen\(false\); \}\}>\s*<span className="menu-label">改为团队共享…<\/span>/);
  assert.match(read("../src/components/NewMatter.tsx"), /<ScopeField variant="modal"/);
});

test("复测 N1～N7：侧栏计数即时与周期重取；横幅按共享通道真实状态；核对码输入框留足宽度；表头与说明两种行都成立；错误写在出错那一行；本机识别码改名", () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
  // N1：确认 / 拒绝成功后通知侧栏；侧栏对管理员另按 60 秒周期重取
  const ma = read("../src/components/MembersAdmin.tsx");
  assert.equal((ma.match(/notifyDataChanged\(\);/g) ?? []).length, 2, "成员页与电脑待确认两处 act 都通知");
  const sb = read("../src/components/Sidebar.tsx");
  assert.match(sb, /if \(!isAdmin\) return;\s*const t = setInterval\(\(\) => setTick\(\(x\) => x \+ 1\), 60_000\);/);
  // N2：没配通道照旧；配了通道不再说“需要配置”，也不承诺事项里的入口；不知道时只写前半句
  // 设计评分第三轮 C15：页顶只留一句；共享前提归到“团队共享”行
  assert.equal(teamPrivacyLine(), "事项内容只在成员自己的电脑上，管理员看不到。");
  assert.match(read("../src/components/TeamSpace.tsx"), /<span>\{teamPrivacyLine\(\)\}<\/span>/);
  // N4：等宽、按 15 个字符留宽，占位写号码的样子
  const css = read("../src/styles-team.css");
  assert.match(css, /\.members-code-input \{ font-family: var\(--font-mono\);[^}]*width: calc\(15\.5ch \+ 20px\);[^}]*max-width: 100%/);
  assert.match(ma, /placeholder="000 000 000 000"/);
  // N5：表头与说明对两种行都成立
  assert.match(ma, /<th>怎么核对的、对方屏幕上的入组核对码<\/th>/);
  assert.doesNotMatch(ma, /一致再批准）<\/th>|批准前，请先电话或当面联系对方，请他读出自己屏幕上的入组核对码，与这里逐位对照/);
  // N6：升级行的错误写在本行、role=alert
  const uc = ma.slice(ma.indexOf("function CodeCheck("), ma.indexOf("function confirmedText("));
  // 第 74 批（D9）：结果句在确认成功之后按那一刻的同事之间同步状态写（电脑待确认传入重读函数）
  assert.match(ma, /okText=\{async \(\) => confirmedText\(r, typeof relay === "function" \? await relay\(\) : relay\)\}/);
  assert.match(uc, /act\(\(\) => members\.approve\(r\.id, typedDigits, how!, acceptRole\), async \(\) => okText\(\), onErr\)/);
  // V55 G0⑧：十二位都输了、也选了怎么核对的，才能批准
  assert.match(uc, /const ready = twelveDigits\(typed\) && how !== null;/);
  assert.match(uc, /className="activate-error members-row-error" role="alert"/);
  // N7：页底那串改名“本机识别码”，并写明不是入组核对码
  const c = read("../src/pages/Connections.tsx").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(c, /本机核对码/);
  assert.match(c, /<summary>更多：本机识别码（管理员来电核对这台电脑时用）<\/summary>/);
  assert.match(c, /要读的是上面的 12 位入组核对码，不是这一串/);
});

test("设计评分第三轮 C10 / C15 / C18 / C19 / C8：审计与待确认同一日期写法、固定列宽、核对说明一处、处理结果在前、拒绝与撤回不用红色、页顶一句、确认后正向状态、个人空间不写角色", () => {
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
  // 公共日期写法：跨年才写年份
  assert.equal(dayTime("2026-11-27T07:26:00.000Z", Date.parse("2026-11-27T09:00:00.000Z")), "11 月 27 日 15:26");
  assert.equal(dayTime("2025-06-01T02:05:00.000Z", Date.parse("2026-11-27T09:00:00.000Z")), "2025 年 6 月 1 日 10:05", "跨年才写年份");
  const ma = read("../src/components/MembersAdmin.tsx");
  // C19：固定列宽、申请人两行、列头一处、表下一句、输错一句、两按钮不分家、处理结果在列表与空态之前、拒绝不用红色
  assert.match(ma, /<table className="members-table join-table">\s*<colgroup>/);
  assert.match(read("../src/styles-team.css"), /\.join-table \{ table-layout: fixed; \}/);
  assert.match(ma, /<th>申请人<\/th>/);
  assert.match(ma, /<div className="join-name">[\s\S]{0,200}<div className="muted join-sub">\{r\.device_name \?\? "电脑"\}<\/div>/);
  assert.doesNotMatch(ma, /upgradeTitle\(|申请接收团队共享事项<\/|请对方读出他屏幕上的号码）/);
  // V55 G0⑧（06 §11）：固定说明写清楚用哪条路核对；不一致用内核的原话
  assert.equal(joinFoot(["王律师"]), "请当面看那台电脑的屏幕，或回拨王律师在所内登记的电话听他念。不要用对方打来的电话核对，也不要用他发来的截图。");
  assert.match(joinFoot(["王律师", "李律师"]), /回拨对方在所内登记的电话/);
  assert.equal(upgradeErrorText({ message: "内核原话", detail: { reason: "check_code_mismatch", left: 2 } }), "内核原话");
  assert.equal(upgradeErrorText({ message: "x", detail: { reason: "upgrade_stale" } }), adminErrorText({ detail: { reason: "upgrade_stale" } }));
  assert.match(ma, /<span className="join-actions">\s*<button type="button" className="btn-primary btn-sm"/);
  assert.match(read("../src/styles-team.css"), /\.join-actions \{ display: inline-flex; flex-wrap: nowrap;/);
  const pd = ma.slice(ma.indexOf("export function PendingDevices("));
  assert.ok(pd.indexOf("join-done") < pd.indexOf("没有待确认的电脑"), "处理结果在空态句之前");
  assert.match(ma, /shareReadyText\(\{ kind: "result", confirmed: true, relay, subject: `\$\{r\.name \?\? "这位成员"\}的\$\{deviceWord\(r\)\}` \}\)/);
  assert.match(ma, /return \/\^\[A-Za-z0-9\]\/\.test\(dev\) \? ` \$\{dev\}` : dev;/, "“的 Mac 电脑”中西文之间一个空格，名字两侧不留空格");
  for (const m of ma.matchAll(/<ConfirmButton label="拒绝"[^>]*>/g)) assert.match(m[0], /danger=\{false\} className="btn-ghost btn-sm"/, "拒绝可逆，不用红色");
  // C18：撤回不用红色；确认后正向状态（带时刻与确认人）；已申请号码单独一行
  const ts = read("../src/components/TeamShare.tsx");
  assert.match(ts, /<ConfirmButton label="撤回申请" danger=\{false\} className="btn-ghost btn-sm"/);
  assert.equal(shareConfirmLine({ supported: true, state: "confirmed", decided_at: "2026-11-27T07:31:00.000Z", decided_by_name: "林一舟", relay: true }, Date.parse("2026-11-27T09:00:00.000Z")), "这台电脑已可接收团队共享事项（11 月 27 日 15:31 由林一舟确认）");
  assert.equal(shareConfirmLine({ supported: true, state: "confirmed", decided_at: "2026-11-27T07:31:00.000Z", relay: true }, Date.parse("2026-11-27T09:00:00.000Z")), "这台电脑已可接收团队共享事项（11 月 27 日 15:31 确认）");
  assert.match(ts, /confirmedHere \? \(\s*<ShareConfirmBox share=\{share\} relay=\{relay\} noSeat=\{noSeat\} \/>/, "确认后不无声消失");
  assert.match(ts, /所内还没有开通同事之间同步，开通后才能收到团队共享事项。/);
  assert.match(ts, /<span className="share-code mono">\{s\.check_code\}<\/span>/);
  // C15：成员页与管理员页同一组卡，名字“席位”
  assert.match(read("../src/components/TeamSpace.tsx"), /k: "席位（AI 使用名额）"/);
  // C10：审计表定宽 + “谁”悬停全文 + 合并连续同类记录 + 凭据签发写人话
  assert.match(read("../src/styles-settings.css"), /\.audit-row \{ display: grid; grid-template-columns: 116px minmax\(56px, 120px\) minmax\(12em, 1fr\) 96px 36px;/);
  const fu = read("../src/pages/FirmUsage.tsx");
  assert.match(fu, /className="audit-who" role="cell" title=\{s\.who\}/);
  assert.match(fu, /mergeAuditRuns\(view\.rows\)/);
  // C8：个人空间不写角色标签
  assert.match(read("../src/components/AccountPanel.tsx"), /\(ws\.kind === "team" \|\| \(ws\.kind === null && me\?\.personal === false\)\) && <span className="pill pill-gray">/);
});

test("设计评分第三轮 C10：操作记录——确认 / 拒绝接收共享写成人话；凭据签发写“某某的电脑 | 尝试使用 AI | 被拒绝：账号已停用”；连续同类合并为一行写次数与时段", () => {
  const base = { actor: { kind: "device", id: "dev_x" }, actor_name: "赵律师", target: "dev_y", target_name: "李律师", target_kind: "device", result: "ok", detail: null } as any;
  assert.equal(auditSentence({ ...base, action: "device.upgrade_approve" }).what, "确认李律师的电脑可接收团队共享事项");
  assert.equal(auditSentence({ ...base, action: "device.upgrade_reject" }).what, "拒绝了李律师的电脑接收团队共享事项的申请");
  const denied = auditSentence({ ...base, action: "seat_token.issue", target: "seat_1", target_kind: "seat", result: "denied:account_disabled" });
  assert.deepEqual([denied.who, denied.what], ["赵律师的电脑", "尝试使用 AI"]);
  assert.equal(auditResultShort("denied:account_disabled").why, "账号已停用");
  assert.equal(auditSentence({ ...base, action: "seat_token.issue", actor_name: null }).who, "一台本所电脑");
  const at = (m: number) => new Date(Date.parse("2026-11-27T05:33:00.000Z") - m * 60_000).toISOString();
  const row = (seq: number, m: number, extra: Record<string, unknown> = {}) => ({ ...base, seq, at: at(m), action: "seat_token.issue", target: "seat_1", result: "denied:account_disabled", ...extra });
  const merged = mergeAuditRuns([row(9, 0), row(8, 0.3), row(7, 1), row(6, 1), row(5, 1), row(4, 1), row(3, 2, { result: "ok" }), row(2, 50)]);
  assert.deepEqual(merged.map((r: any) => r.count), [6, 1, 1], "6 条连续的被拒合并；结果不同、相隔太久的不并");
  assert.equal(auditRunText(merged[0]!, Date.parse("2026-11-27T09:00:00.000Z")), "6 次（13:32～13:33）");
  assert.equal(auditRunText(merged[1]!), "");
});

test("设计评分第四轮：两个条件（管理员已确认 / 所内已开通同步）同一套句子——成员页与管理员确认结果共用 shareReadyText；拒绝行同款；核对码说明不变；审计根那条人话；团队识别码；C8 不写“登录中”", () => {
  const now = Date.parse("2026-11-27T09:00:00.000Z");
  const at = "2026-11-27T08:12:00.000Z";
  // 未申请：不再写“确认一次即可接收”；没开通同步同句补前提
  assert.equal(shareReadyText({ kind: "member", confirmed: false, relay: true }), "这台电脑还不能接收团队共享事项，其它功能不受影响。申请并经管理员确认后可接收团队共享事项。");
  assert.equal(shareReadyText({ kind: "member", confirmed: false, relay: false }), "这台电脑还不能接收团队共享事项，其它功能不受影响。申请并经管理员确认后可接收团队共享事项；所内还需开通同事之间同步。");
  assert.equal(shareIssuerNote("account_ca", "team", false, false), shareReadyText({ kind: "member", confirmed: false, relay: false }));
  for (const r of [true, false, null]) assert.doesNotMatch(shareReadyText({ kind: "member", confirmed: false, relay: r }), /确认一次即可接收/);
  // 已确认：两者都满足才写“已可接收”；同步没开通写“管理员已确认……；开通同步后即可收到”；不知道就不承诺
  assert.equal(shareReadyText({ kind: "member", confirmed: true, relay: true, at, by: "顾一然" }, now), "这台电脑已可接收团队共享事项（11 月 27 日 16:12 由顾一然确认）");
  assert.equal(shareReadyText({ kind: "member", confirmed: true, relay: false, at, by: "顾一然" }, now), "管理员已确认这台电脑（11 月 27 日 16:12 由顾一然确认）；所内开通同事之间同步后即可收到团队共享事项");
  assert.equal(shareReadyText({ kind: "member", confirmed: true, relay: null, at }, now), "管理员已确认这台电脑（11 月 27 日 16:12 确认）");
  assert.equal(shareConfirmLine({ supported: true, state: "confirmed", decided_at: at, decided_by_name: "顾一然", relay: false }, now), shareReadyText({ kind: "member", confirmed: true, relay: false, at, by: "顾一然" }, now));
  // 管理员确认结果同口径，不写含糊的“同步后即可接收”
  assert.equal(shareReadyText({ kind: "result", confirmed: true, relay: true, at, subject: "陆二平的 Mac 电脑 · 第 1 台" }, now), "已确认陆二平的 Mac 电脑 · 第 1 台（16:12），它现在可接收团队共享事项");
  assert.equal(shareReadyText({ kind: "result", confirmed: true, relay: false, at, subject: "陆二平的 Mac 电脑 · 第 1 台" }, now), "已确认陆二平的 Mac 电脑 · 第 1 台（16:12）；所内开通同事之间同步后，它即可收到团队共享事项");
  const read = (f: string) => readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
  const ma = read("../src/components/MembersAdmin.tsx");
  assert.doesNotMatch(ma, /同步后即可接收团队共享事项/);
  // 拒绝结果行：带时刻、带图标，与确认行同款
  assert.match(ma, /`已拒绝\$\{r\.name \?\? "这位成员"\}的\$\{deviceWord\(r\)\}的申请（\$\{dayTime\(new Date\(\)\.toISOString\(\)\)\.slice\(-5\)\}），对方可以重新申请`/);
  assert.match(ma, /done\.tone === "rejected" \? <span className="join-done-icon is-rejected">\{Icon\.x\(\)\}<\/span>/);
  // 输入框里的数字与占位、成员侧号码同一款等宽字体
  assert.match(read("../src/styles-team.css"), /\.join-table input\.members-code-input, \.join-table input\.members-code-input::placeholder \{ font-family: var\(--font-mono\);/);
  // 深色禁用主按钮：几乎不填底、细描边、低对比字
  assert.match(read("../../../packages/design-tokens/src/tokens.css"), /--btn-primary-disabled-border: color-mix\(in srgb, var\(--btn-primary\) 18%, var\(--bg-surface\)\);/);
  assert.match(read("../src/styles.css"), /\.btn-primary:disabled \{[^}]*box-shadow: inset 0 0 0 1px var\(--btn-primary-disabled-border\);/);
  // 已申请态说明号码不变；已确认 / 未申请时不再另起一行前提
  const ts = read("../src/components/TeamShare.tsx");
  assert.match(ts, /号码由这台电脑本身决定，重新申请也不变。/);
  assert.match(ts, /relay === false && waiting && <p className="muted share-prereq">/);
  // 审计：根那一条人话
  assert.equal(auditSentence({ actor: { kind: "root", id: "ten_x" }, actor_name: null, action: "tenant.enroll_root", target: null, target_name: null, result: "ok", detail: null } as any).what, "登记了这台管理员电脑");
  // 团队识别码
  assert.match(read("../src/pages/Connections.tsx"), /<summary>团队识别码（入组时核对团队用）<\/summary>/);
  // C8：账号行不写“登录中”
  assert.doesNotMatch(read("../src/components/AccountPanel.tsx"), /pill-green">登录中/);
});
