/**
 * 第 76 批第三轮律师端评分（报告 24）的 P3：
 * - 2-5 头像菜单：取消退出确认后焦点回“退出登录”菜单项；Esc 关菜单时回头像按钮。
 * - 2-4′ 账号面板未登录说明与 loginRequiredText 同一口径（事项、文件和成果都保留在本机）。
 * - 9-5 D-351“别人的申请待批准”：说明不按错误呈现；“把那个申请留给他本人，用这个账号继续”是主按钮并取得焦点，原“登录”收起。
 * - 9-6 / 9-7 等批准页：“现在查一下”取得焦点；结果行预留位置，按钮不下移。
 * - N1-1～N1-5 电脑待确认：确认框里显示 12 位核对码；处理成功即移除该行；角色不一致用提醒色；处理后焦点到结果句。
 *   N1-4 申请人的邮箱与成员表同一口径打码（云端列出申请时打码，见 kernel b44-account 用例）。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const code = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("2-5：取消退出确认 → 焦点回“退出登录”；Esc 关菜单 → 焦点回头像按钮", () => {
  const src = code("components/Sidebar.tsx");
  assert.match(src, /<button ref=\{logoutRowRef\} className="menu-row" role="menuitem" onClick=\{\(\) => setConfirmLogout\(true\)\}>/);
  assert.match(src, /backToLogoutRow\.current = true;\s*setConfirmLogout\(false\);/);
  assert.match(src, /if \(!confirmLogout && backToLogoutRow\.current\) \{\s*backToLogoutRow\.current = false;\s*logoutRowRef\.current\?\.focus\(\);/);
  assert.match(src, /setOpen\(false\);\s*if \(wasInside\) triggerRef\.current\?\.focus\(\);/);
  assert.match(src, /<button\s+ref=\{triggerRef\}\s+className=\{`sidebar-foot/);
});

test("2-4′：账号面板未登录说明不再写“照常可用”", () => {
  const src = code("components/AccountPanel.tsx");
  assert.doesNotMatch(src, /本机的事项和文件照常可用/);
  assert.match(src, /登录后才能使用 AI；事项、文件和成果都保留在本机。/);
});

test("9-5：“别人的申请待批准”时说明用提醒样式、继续按钮为主按钮并取得焦点，“登录”收起；改输入即回到普通登录", () => {
  const src = code("pages/Activate.tsx");
  assert.match(src, /<button type="button" className="btn-primary activate-submit" autoFocus disabled=\{busy\} onClick=\{\(\) => void abandon\(\)\}>\s*\{busy \? "正在继续…" : "把那个申请留给他本人，用这个账号继续"\}/);
  assert.match(src, /\{!pendingOther && \(/, "有待处理的别人申请时不再显示“登录”主按钮");
  assert.match(src, /pendingOther \? \(\s*<p className="activate-notice" role="status">/, "说明不按错误（role=alert）呈现");
  assert.ok((src.match(/leaveOtherAsk\(\)/g) ?? []).length >= 3, "改邮箱 / 密码 / 手机号即回到普通登录（第五轮 9-13 起经 leaveOtherAsk，一并清掉说明）");
});

test("9-6 / 9-7：等批准页“现在查一下”取得焦点；结果行始终占位", () => {
  const src = code("pages/Activate.tsx");
  const wait = src.slice(src.indexOf("function WaitApproval("));
  assert.match(wait, /<p className=\{`activate-note-slot \$\{rejected \? "activate-error" : "muted"\}`\} role="status">\s*\{note\}\s*<\/p>/);
  assert.match(wait, /<button className="btn-primary" autoFocus aria-busy=\{busy\} onClick=\{\(\) => void check\(true\)\}>\s*\{busy \? "正在查询…" : "现在查一下"\}/);
  assert.match(code("styles-auth.css"), /\.activate-note-slot \{ min-height: 1\.6em; margin: 0; \}/);
});

test("N1-1～N1-5：批准一律由人输入核对码（不显示本机算出的那串）；处理成功即移除该行；角色不一致用提醒色；结果句取得焦点", () => {
  const cb = code("components/ConfirmButton.tsx");
  assert.match(cb, /detail\?: ReactNode;/);
  assert.match(cb, /<p className="confirm-dialog-q">\{p\.question\}<\/p>\s*\{p\.detail\}/);
  const src = code("components/MembersAdmin.tsx");
  const table = src.slice(src.indexOf("export function JoinRequestTable("), src.indexOf("function deviceWord("));
  // N1-1（V55 G0⑧ 改口径）：原来确认框里显示本机算出的核对码，照抄就能过；现在三种批准（普通、角色不一致、接收共享）都要输入对方屏幕上的数字
  assert.equal((table.match(/<CodeCheck r=\{r\}/g) ?? []).length, 3);
  assert.doesNotMatch(src, /r\.check_code|codeBox|confirm-dialog-code/, "界面任何一处都不显示本机算出的核对码");
  // N1-2：所有批准 / 拒绝都经 settle（成功后加入 gone、过滤掉该行），升级确认也一样
  assert.match(table, /const rows = requests\.filter\(\(r\) => !gone\.has\(r\.id\)\);/);
  assert.match(table, /\{rows\.map\(\(r\) => \(/);
  assert.doesNotMatch(table, /act\(\(\) => members\.(approve|reject)\(/, "不再有绕过 settle 的批准 / 拒绝");
  assert.equal((table.match(/<CodeCheck r=\{r\}[^\n]* act=\{\(fn, ok, onErr\) => act\(settle\(r\.id, fn\), ok, onErr\)\}/g) ?? []).length, 3, "三种批准都经 settle");
  // N1-3：角色不一致是提醒色，真篡改仍是红色
  assert.match(table, /<span className="join-warn">\{t\.line\}<\/span>/);
  assert.match(table, /<span className="activate-error">这份申请在传送中被改动过/);
  assert.match(code("styles-team.css"), /\.join-warn \{ color: var\(--status-warning-text\);/);
  // N1-5：结果句可取得焦点，出现即聚焦
  assert.match(src, /<p ref=\{doneRef\} tabIndex=\{-1\} className=\{`join-done is-\$\{done\.tone\}`\} role="status">/);
  assert.match(src, /if \(done\) doneRef\.current\?\.focus\(\);/);
});

test("第四轮 9-10：团队识别码核对页由 App 按 join_confirm 统一显示（等批准、登录取回、交接取回三条路）；等批准页不再自带；结果句不写“开通”", () => {
  const app = code("App.tsx");
  assert.match(app, /joinConfirm: st\?\.join_confirm && typeof st\.join_confirm\.firm_check_code === "string"/);
  assert.match(app, /if \(boot\.joinConfirm\)\s*return <JoinFirmCheck code=\{boot\.joinConfirm\.firm_check_code\}/);
  assert.ok(app.indexOf("<ReloginPage") < app.indexOf("<JoinFirmCheck") && app.indexOf("<JoinFirmCheck") < app.indexOf('<div className="shell">'), "先重新登录、再核对、再工作区");
  const act = code("pages/Activate.tsx");
  const gate = act.slice(act.indexOf("export function JoinFirmCheck("), act.indexOf("function WaitApproval("));
  assert.match(gate, /已批准，请再核对一次/);
  assert.match(gate, /onboarding\s*\.confirmJoin\(\)/, "点“一致，打开”清掉内核标记");
  assert.match(gate, /对不上：请不要在这台电脑上继续使用/);
  const wait = act.slice(act.indexOf("function WaitApproval("));
  assert.doesNotMatch(wait, /已批准，请再核对一次|setFirmCode/, "等批准页不再自带核对页（只留一处）");
  assert.match(act, /r\.via_account \? "管理员已批准，正在打开…"/);
  assert.match(code("api.ts"), /confirmJoin: \(\) => invoke<\{ ok: true; cleared: boolean \}>\("onboarding\.confirm_join"\)/);
});

test("第四轮 9-9 / 9-11 / N1-6：查询中不禁用“现在查一下”；登录页不承诺“会先问你”；最后一行处理完不留空表头", () => {
  const act = code("pages/Activate.tsx");
  assert.match(act, /autoFocus aria-busy=\{busy\} onClick=\{\(\) => void check\(true\)\}/);
  assert.doesNotMatch(act, /会先问你是否把申请留给他本人/);
  const table = code("components/MembersAdmin.tsx");
  assert.match(table, /if \(rows\.length === 0\) return <p className="muted team-empty">没有待确认的电脑。<\/p>;/);
});

test("第五轮 9-12～9-15：提问出现时上方同义说明收起；改输入一并清掉说明；核对页写明团队与账号、对不上可先退出登录；“还在等批准”带时刻", () => {
  const act = code("pages/Activate.tsx");
  // 9-12
  assert.match(act, /\{view === "login" && waiting && !otherAsk && \(\s*<p className="activate-notice" role="status">\s*\{waitingSwitchNote\(waiting\.name\)\}/);
  assert.match(act, /\{view === "login" && waiting && otherAsk && \(\s*<p className="activate-back">/);
  assert.match(act, /onOtherAsk=\{setOtherAsk\}/);
  assert.match(act, /useEffect\(\(\) => onOtherAsk\?\.\(pendingOther\), \[pendingOther\]\);/);
  // 9-13：三处输入都经 leaveOtherAsk（清掉说明），不再只收起按钮
  assert.equal((act.match(/leaveOtherAsk\(\)/g) ?? []).length, 3);
  assert.match(act, /const leaveOtherAsk = \(\) => \{\s*if \(!pendingOther\) return;\s*setPendingOther\(false\);\s*p\.setErr\(""\);/);
  assert.doesNotMatch(act, /lm\.lock\(\), setPendingOther\(false\)/);
  // 9-14
  const gate = act.slice(act.indexOf("export function JoinFirmCheck("), act.indexOf("function WaitApproval("));
  assert.match(gate, /\{who && <p className="activate-who">\{who\}<\/p>\}/);
  assert.match(gate, /加入的确实是\{firmName \? `「\$\{firmName\}」` : "这个团队"\}/);
  assert.match(gate, /void account\s*\.logout\(\)\s*\.then\(\(\) => notifyAccountChanged\(\)\)/);
  assert.match(gate, /对不上，先退出登录/);
  const app = code("App.tsx");
  assert.match(app, /firmName=\{boot\.joinConfirm\.firm_name\} memberName=\{boot\.joinConfirm\.member_name\} memberRole=\{boot\.joinConfirm\.member_role\}/);
  // 9-15
  assert.match(act, /setNote\(`还在等批准（\$\{new Date\(\)\.toTimeString\(\)\.slice\(0, 5\)\} 查过）`\)/);
});
