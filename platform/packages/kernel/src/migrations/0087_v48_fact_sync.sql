-- 第 74 批（V48，D9；A8 缺口矩阵 #11）：团队共享事项的事实行与事实确认随事项段同步（规则见 services/fact-sync.ts）。
--
--   fact_sync_state：每个事项、每种介质是否已经把本机已有的事实行补发过一次。升级前写下的事实行早于导出水位，
--     不补发就永远到不了同事电脑（D6 本机对跑：负责人电脑 6 处“未确认”事实角标，签发人电脑 0 处）。
--     只在本机、不同步；中继上的事项被重置（本机导出状态清空）时一并清空、重新补发；删除事项时清除。
CREATE TABLE fact_sync_state (
  matter_id     text NOT NULL,
  medium        text NOT NULL CHECK (medium IN ('folder', 'relay')),
  backfilled_at text NOT NULL,
  PRIMARY KEY (matter_id, medium)
);
