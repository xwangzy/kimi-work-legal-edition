-- 0096_v50_revise_applied.sql — 第 76 批 L-1（V50）：修订稿只在最新一版上改、同一条款不反复出版本。
--   QB-3（第 74 批真实端到端验收 B4）：审合同 + 修订稿一单 docx_revise 47 次，修订稿、清洁稿、对外版、修改对照表各重出到第 14 版，
--   出修订稿那一段超过 25 分钟时限，任务以“部分完成”收尾。
--   revise_submissions 新增三列（与原有两列一样只在本任务内用、令牌形态、不含真名；事项删除时随行删除，见 services/matter-lifecycle.ts）：
--     applied_patches   本任务最近一次写成修订稿的完整清单（JSON，与 patches 同一结构）；NULL = 本任务对这份原件还没写成过
--     applied_versions  本任务对这份原件写成了几版修订稿
--     rewrites          同一处修改在同一段（主任务 / 出修订稿那一段 / 独立复核后的修改轮）里写入后又被改写的次数：
--                       JSON {"stage": 段标记, "counts": {定位键: 次数}}；换段即重新计数
--   编号说明：0095 已被同批另一工作分支（material_removals_pending）占用，这里用 0096，迁移按文件名登记，不要求连号。
ALTER TABLE revise_submissions ADD COLUMN applied_patches text;
ALTER TABLE revise_submissions ADD COLUMN applied_versions integer NOT NULL DEFAULT 0;
ALTER TABLE revise_submissions ADD COLUMN rewrites text;
