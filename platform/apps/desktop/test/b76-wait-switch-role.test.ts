/**
 * 第 76 批第二轮评分环境准备时发现的两处律师端问题：
 * - D-351 补：等批准页“改用别的账号”原来直接撤回申请（onboarding.reset），激活页“别人的申请待批准”单窗口永远走不到——
 *   共用电脑上下一个人点它就替申请人撤了申请。现在只打开登录页、不撤回；申请人要撤回另有“撤回这个申请”。
 * - D-366：成员被改成更高的角色后，已经确认过的电脑仍按原来的角色工作（证书角色只在确认电脑时签定）——改角色确认框如实写明。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { roleChangeLine } from "../src/lib/team-admin.ts";

const code = (p: string) => readFileSync(fileURLToPath(new URL(`../src/${p}`, import.meta.url)), "utf8");

test("D-366：往高改角色时写明已确认过的电脑仍按原角色工作；往低改、同级不写", () => {
  const up = roleChangeLine("庚测试律师", "admin", "lawyer");
  assert.match(up, /^把庚测试律师改为管理员？/);
  assert.match(up, /庚测试律师已经确认过的电脑仍按原来的角色工作，新角色在之后新确认的电脑上生效。$/);
  assert.match(roleChangeLine("甲", "partner", "assistant"), /仍按原来的角色工作/);
  assert.doesNotMatch(roleChangeLine("甲", "lawyer", "admin"), /仍按原来的角色/, "往低改即时生效（云端取低者），不写");
  assert.doesNotMatch(roleChangeLine("甲", "assistant", "lawyer"), /仍按原来的角色/);
  assert.doesNotMatch(roleChangeLine("甲", "admin"), /仍按原来的角色/, "不知道原角色时不猜");
  const tsx = code("components/TeamAdmin.tsx");
  assert.match(tsx, /roleChangeLine\(nameOf\(ask\.m\), ask\.role, ask\.m\.role\)/, "确认框传入成员现在的角色");
});

test("D-351 补：等批准页“改用别的账号”只打开登录页、不撤回申请；“撤回这个申请”单列；登录页说明申请不会被撤回并可返回", () => {
  const src = code("pages/Activate.tsx");
  const wait = src.slice(src.indexOf("function WaitApproval("));
  // “改用别的账号”调用 onSwitch，不再调用 onReset
  assert.match(wait, /<button className="btn-ghost" onClick=\{onSwitch\}>\s*改用别的账号\s*<\/button>/);
  assert.doesNotMatch(wait.slice(0, wait.indexOf("改用别的账号") + 10), /onReset\(\);\s*onRefresh\(\);\s*\}\}\s*>\s*\{viaAccount \? "改用别的账号"/, "原来的写法（按钮直接撤回）不再出现");
  assert.match(wait, /撤回这个申请/);
  // 顶层：等批准时可切到登录页；Entry 带 waiting（名字 + 返回）
  assert.match(src, /status\.mode === "member_pending" && !switching/);
  assert.match(src, /waiting=\{status\.mode === "member_pending" \? \{ name: status\.member\?\.name \?\? null, onBack: \(\) => setSwitching\(false\) \} : null\}/);
  assert.match(src, /用别的账号登录不会撤回这个申请：申请留给他本人，他再登录这台电脑时接着用。/, "第四轮 9-11：不承诺“会先问你”（本机已有档案的账号登录时不提问）");
  assert.match(src, /返回等待页/);
  // 邀请码申请照旧：重新输入邀请码 = 撤回
  assert.match(wait, /onReset\(\);\s*onRefresh\(\);\s*\}\}\s*>\s*重新输入邀请码/);
});

test("N1：申请里的角色与本机记录不一致——如实写两边各是什么、不说“被改动过”；按申请的角色批准要明确确认并带 accept_role", async () => {
  const { roleMismatchText } = await import("../src/lib/team-admin.ts");
  const t = roleMismatchText("admin", "lawyer");
  assert.match(t.line, /^申请里的角色是管理员，这台电脑记录的是律师。/);
  assert.match(t.line, /不是申请被改动/);
  assert.doesNotMatch(t.line, /传送中被改动/);
  assert.equal(t.button, "按管理员批准");
  assert.match(t.line, /批准后这台新电脑按管理员工作，这里的记录也改为管理员。$/);
  const tsx = code("components/MembersAdmin.tsx");
  assert.match(tsx, /: r\.role_mismatch \? \(/, "角色不一致先于“被改动过”判断");
  assert.ok(tsx.indexOf("r.role_mismatch ?") < tsx.indexOf("这份申请在传送中被改动过"));
  // V55 G0⑧：角色不一致也要输核对码、写明怎么核对的；按申请的角色批准时带上它
  assert.match(tsx, /<CodeCheck r=\{r\} button=\{t\.button\} acceptRole=\{r\.role_mismatch\.requested\}/);
  assert.match(tsx, /members\.approve\(r\.id, typedDigits, how!, acceptRole\)/);
  assert.match(code("api.ts"), /\.\.\.\(acceptRole \? \{ accept_role: acceptRole \} : \{\}\)/);
});

test("9-1/9-2：等批准页写明在为谁等批准；批准入口写“设置 → 团队 → 电脑待确认”", () => {
  const src = code("pages/Activate.tsx");
  assert.match(src, /waitApprovalLead\(\{ firm: status\.firm\?\.name \?\? "律所", who, viaAccount, admin: status\.member\?\.role === "admin", name: status\.member\?\.name \?\? null \}\)/);
  assert.match(code("lib/account.ts"), /设置 → 团队 → 电脑待确认/);
  assert.doesNotMatch(code("lib/account.ts").replace(/\/\/.*$/gm, ""), /设置 → 管理 → 成员/);
});

test("第三轮评分环境准备发现：账号申请已失效（被拒、过期、身份或角色有变化）——主按钮“重新登录”（清掉本机这份失效申请再登录），不再叫人点“改用别的账号”，也不再显示“撤回这个申请”", () => {
  const src = code("pages/Activate.tsx");
  const wait = src.slice(src.indexOf("function WaitApproval("));
  assert.match(wait, /\{viaAccount && rejected \? \(/);
  assert.match(wait, /onReset\(\);\s*onRefresh\(\);\s*\}\}\s*>\s*重新登录\s*<\/button>/);
  assert.match(wait, /\{viaAccount && !rejected && \(\s*<p className="muted activate-foot">/);
});
