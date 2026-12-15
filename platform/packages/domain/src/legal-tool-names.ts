/**
 * A1 法律 MCP 工具面（§4.2 工具层；探针 2）——kernel（local-server /mcp 白名单）与
 * kap-host（内存 mcp.json 与宿主策略）同源的单一出处，避免双份漂移。
 * 外发、签发、删除类动作根本不在注册表内（§6.2），此处仅为「允许暴露给 Agent」的子集。
 */
export const LEGAL_MCP_TOOLS = [
  "materials.read_excerpt",
  "law.get_version",
  "law.search",
  "citations.verify",
  "calc.interest",
  "redact.scan",
  // 2026-10-13 审计 D2：结构化产出与材料目录（Skills 依赖），文书与表格生成（写本事项草稿），整稿比对（只读）
  "materials.list",
  "riskcards.submit",
  "riskcards.list",
  "facts.submit",
  "facts.list",
  "xlsx.render_table",
  "docx.render_report",
  "docx.compare",
  // 2026-10-21 v9.4 评审 S1 §6.2 第 4、9 项：取条文原文（论证支持比对）、期间计算（届满日附过程）
  "law.get_article",
  "calc.deadline",
  // 2026-10-22 v9.4 第 19 批 C-04：起草前提交论点与依据、读取律师确认版
  "outline.submit",
  "outline.get",
  // 2026-10-22 v9.4 第 19 批 C-01：表格审阅（读表、逐格填值与引文；律师已核的格子不覆盖）
  "table.get",
  "table.fill",
  // 2026-10-22 v9.4 第 20 批：劳动经济补偿与违法解除赔偿金（确定性计算，附过程）
  "calc.labor",
  // 2026-10-22 v9.4 第 21 批：诉讼费用（受理费、执行与保全申请费、支付令；确定性计算，附过程）
  "calc.court_fee",
  // 2026-10-22 v9.4 第 22 批：从范本起草本事项的审查要点（只存草稿，律师审定启用后才用于审查）
  "rules.propose",
  // 2026-10-28 第 28 批：在律师上传的 Word 原件副本上写修订（修订稿 + 修改对照表，写本事项草稿；原件不变）
  "docx.revise",
  // 2026-12-04 第 76 批：补交修订（参数平铺的 amend 入口；压缩上下文后模型对 docx.revise 连发空 patches 的出路）
  "docx.amend_revision",
  // 2026-11-03 第 35 批：在本任务已生成的文书草稿上逐处修改（同名新版本；不再为改几处整份重出）
  "docx.edit_draft",
  // 2026-11-10 V16 第 41 批：在本任务已生成的表格上逐格修改（同名新版本；不再为改几处整份重出）
  "xlsx.edit_cells",
  // 2026-11-22 第 57 批（D-228）：债权台账——分段计息、还款抵充与汇总一次算完，可直接成表（模型不再心算抵充与合计）
  "calc.ledger",
  // 2026-11-24 第 61 批（D-264）：证据形式规则核对（按证据属性给民事证据规定的法定后果与条号；确定性，只读）
  "evidence.rules_check",
  // 2026-11-25 第 65 批（D-279）：诉讼成本与回收测算（情景并列、不给概率；确定性，可直接成表）
  "calc.litigation_budget",
  "viz.case_board",
  // 2026-12-07 第 77 批（D-374）：专业数据库检索（发起须律师逐次确认、取结果只读、检索记录成表）
  "research.start",
  "research.result",
  "research.record_table",
  // 2026-12-08 第 78 批（D-378）：律所自有订阅的专业数据库查询（北大法宝、威科先行官方 MCP；每次律师确认）
  "prodb.query",
  // 2026-12-15 V55 B2a：列出对方主张与程序性事项、读律师定下的回应方式（答辩类文书）
  "issues.submit",
  "issues.get",
  // 2026-12-16 V55 B2a 后半：任务结束写回本案指示、采用的依据、取舍理由与新事实（下一个任务只读得到事项记录）
  "record.write_back",
  // 2026-12-15 V55 A3：逐份材料要点（内核有界映射，代替引擎子任务）
  "materials.digest",
] as const;

export type LegalMcpToolName = (typeof LEGAL_MCP_TOOLS)[number];
