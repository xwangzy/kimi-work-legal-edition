-- 0111_v55_short_tasks.sql — V55：不经引擎的短任务（按意见修改、整理成方法、改写要点、一句话认方法、分析台）。
-- 出站闸门凭 task_id 核对：登记过、还在做、本人本所本事项——与任务同一套事项授权、数据级别与代号替换；做完或停止后同一令牌立即失效。
CREATE TABLE short_tasks (
  task_id     text PRIMARY KEY,
  tenant_id   text NOT NULL,
  user_id     text NOT NULL,
  matter_id   text NOT NULL,
  kind        text NOT NULL,
  subject_id  text,
  status      text NOT NULL CHECK (status IN ('running','done','failed','stopped')),
  created_at  text NOT NULL,
  finished_at text
);
CREATE INDEX short_tasks_matter_idx ON short_tasks (matter_id, created_at);
