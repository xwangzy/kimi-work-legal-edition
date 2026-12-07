-- 0097_b77_research_jobs.sql — 第 77 批（D-374～D-376）：专业数据库检索任务（天眼查、华宇元典等，经云端检索代理与托管 Agent）。
--   一行一个检索任务：律师在确认卡上确认 research.start 之后由内核建立；内核后台按任务编号经出站闸门轮询云端，结束即取回结果、
--   让云端删除暂存（ack），结果只存在本机（本表与成果文件）。
--   request    结构化请求（JSON，真名形态：查询主体是律师确认过的企业或机构名称；只在本机）
--   summary    给律师看的请求摘要（确认卡、去向记录、成果说明同一份）
--   status     queued（待发出）/ running（云端执行中）/ done / failed / cancelled
--   result     kwl.research.v1 结果（JSON；校验后的记录、未查到、错误）
--   files      原始数据文件清单（JSON：[{name, sha256, size, blob}]；文件本体在本机加密存储）
--   usage      托管会话的真实用量与插件调用次数（JSON；计费以云端用量账本为准）
--   artifact_id 取回后生成的“外部数据库检索记录”表格成果（同一任务只生成一次）
--   事项删除时随行删除（services/matter-lifecycle.ts）。
CREATE TABLE research_jobs (
  job_id text PRIMARY KEY,
  remote_job_id text UNIQUE,
  tenant_id text NOT NULL,
  matter_id text NOT NULL,
  run_id text,
  user_id text NOT NULL,
  request text NOT NULL,
  summary text NOT NULL,
  status text NOT NULL,
  sources text,
  error_code text,
  error_message text,
  result text,
  files text,
  problems text,
  usage text,
  artifact_id text,
  created_at text NOT NULL,
  started_at text,
  finished_at text,
  acked_at text
);
CREATE INDEX research_jobs_matter ON research_jobs (matter_id, created_at);
CREATE INDEX research_jobs_status ON research_jobs (status);
