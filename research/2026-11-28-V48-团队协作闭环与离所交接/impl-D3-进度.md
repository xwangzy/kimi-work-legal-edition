# 第 74 批工作线戊（控制台重构）实施进度（D3）

- 11-28 13:30 开工：读 V46 A3 题 3～4、12c、impl-W、D-305/D-306、A7 §4.1 与 C-6；读控制台 app.js / domain.js / ui.js / tenants.js / people.js / overview.js / devices.js 与控制面 /v1/ops/*。
- 造数（scratchpad/d3/seed.mjs，全走真实接口，本机栈 18751）：平台人员 陈运营（客户运营）/ 林开通（开通专员）/ 赵财务（财务）；明理律师事务所（律所版，专业 12 席，待开通，已发开通码）、正衡律师事务所（团队版，标准 5 席，待开通）；个人版 何文静、韩立诚、杜明（平台停用）、唐悦（加量 25%）、罗一舟；韩立诚运营代办升级“立诚律师团队”（标准 4 席），苏雅凭团队邀请码注册入队、何文静用会话加入（一人两空间）、邹凯待接受，三人分配席位。未动 d5a 的周明远 / 许清和。
- 改前截图 evidence/console/before/（ops-01～26、firm-01～05、me-01～13，另 2 张深色）；C-6 复现：ops-23，页面报 `ReferenceError: createTenant is not defined`。
- A9 审计与方案已写（§0～§7），先提交文档再动手。
- 控制面 `GET /v1/ops/customers`（只读聚合，ops-customers.ts 纯函数 + server.ts 一条路由）：版本、负责人、待批准电脑、未占席、锁定成员、可用开通码、要处理的事；权限 tenant.read，负责人按 account.read、金额按 billing.read 裁剪。用例 b74-console-customers 5/5（含控制台 needsFrom 与控制面 customerNeeds 逐条对照）。提交 05ae5831。
- 自查栈：本分支代码另起一套（scratchpad/d3stack，复制本机栈数据，端口 18780～18786，控制台 18783），不碰本机栈 18750～18756。副本上另造“席位不够”（立诚律师团队再进邹凯、冯清，4 席占满）与“锁定”（罗一舟连续输错密码）。
- 控制台（提交 fcfef362 起）：客户合一张表 + 版本 / 状态筛选 + 一排“要处理的事”；开通客户先选版本，团队版 / 律所版表单（修 C-6，真实栈走通：客户运营开通律所版 → 开通专员发码，flows/flow-c6-*）；客户详情页头主按钮随状态、概览“要处理的事”先行、用量与订阅账单分开、订阅页五段；用户详情“登录”关键数、诊断问题先行、工作空间进客户详情、最近登录；导航四组；“本所”→“团队”；邀请同名提示；交接列占位。
- 口径决定：团队版负责人还没在电脑上登录过算要处理（第 72 批实测：在这之前成员电脑登录不了）；个人版未激活只作提示。
- 交接状态 / 已离开（D-313、D-316）：别的开发人在控制面实现，字段名未定。控制台 `domain.js handoverOf / departedAt` 按 handover / handover_status（sole_lead_matters、control_matters、reported_at）与 departed_at / left_at 读，读不到不显示列；字段定了只改这两个函数。
- 未碰：团队成员移出（/v1/firm/members/<aid>/remove、运营代办移出、removeMember）、设备目录、中继。
- 用例：console-ui 16/16（新增 2）、console-render 4/4（新增 2：客户一张表、C-6 与详情版式）、b71-console-ia、ops-console、staff-console、b52-ip-config-console-csp、b74-console-customers 全过（合计 48/48）；`npx tsc -b tsconfig.check.json` 干净。
- 改后截图 evidence/console/after/{light-1440,dark-1440,light-1024}/（同名对应改前）与 flows/；A9 §6 能力清单逐项回填、§8 前后对照、§9 遗留。
- 提交：600157b0（A9 与改前截图）、05ae5831（控制面聚合接口）、fcfef362（控制台重构）、72f18bb2（自查修正与用例）、13c18bb7（A9 回填、改后截图）。未推送。
- 收尾：已停掉 D3 自己起的栈（18780～18786）；本机栈（18750～18756）未动，仍在跑。本机栈上留着本批造的数据（三位平台人员、明理 / 正衡两家待开通客户、何文静等五人与立诚律师团队），登录信息在 scratchpad/d3/creds.json（0600）。
- 11-28 晚 第一轮独立评审（12，29 单元 3 个未过）处置：先 `git merge --ff-only claude/kimi-legal-b74-team-handover`（c699230c），再改。提交 26149461：R1 开通状态一套词（团队 / 律所版“待开通”、个人版“未激活”）+ 要处理 = warn / danger 列表与详情同一判定；R2 试用与未定价分开（含团队账单）；R3 订阅与账单页签不再出页头写按钮、无权限标“只读”；R4 控制面终止订阅一并作废未用的创始开通码（用例 +1）；R5～R11 与大部分建议项，明细见 A9 §10。ops-customers.ts 本轮没动（FX2 在改）；server.ts 只改了 terminate 路由。
- 用例：控制面全量 287/287（含合并进来的别的工作线用例），console-ui 16、console-render 4 全过（两文件里改了几条期望：主状态只讲订阅阶段、个人版主按钮是加量、订阅页签不重复入口、只读）；tsc 干净。改后截图 evidence/console/after-r1/（自起栈 18780～18786，数据为本机栈副本）。
- 收尾：自起栈已停（18780～18786）；本机栈未动。
