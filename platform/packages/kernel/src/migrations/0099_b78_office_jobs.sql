-- 0099_b78_office_jobs.sql — 第 78 批（D-379）：通用办公任务（PPT、文档、表格、深度研究、设计）。
--   不挂事项：律师在“通用办公”页写要求、可附本机文件（逐个在本机抽取文字核对当事人与个人标识，确认后才发出），
--   经出站闸门 /o/<任务>/office 交云端办公代理（月之暗面托管智能体 kwl-office）。多轮修改在同一托管会话里继续。
--   office_jobs   一行一个任务：status queued（待发出）/ running（这一轮在做）/ ready（这一轮做好，可继续修改）/ failed / closed（云端会话已删除）
--   office_turns  一行一轮：律师的要求原文（只在本机）、附件清单（名称、大小、摘要；文件本体不留副本）、托管智能体的回复、
--                 产出文件清单（JSON：[{path, kind, size, sha256}]）
--   office_files  产出文件本体（主交付物与预览图）：存在账本里（SQLCipher，按账号档案各一把密钥）。不挂事项就没有事项密钥，
--                 不进块存储（块存储无事项归属时是明文例外），删除任务即删行
--   remote_job_id 云端办公任务编号；去向记录（egress_records）的 matter_id、run_id 为本机任务编号。
CREATE TABLE office_jobs (
  job_id text PRIMARY KEY,
  remote_job_id text UNIQUE,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  mode text NOT NULL,
  title text NOT NULL,
  status text NOT NULL,
  turn integer NOT NULL DEFAULT 0,
  error_code text,
  error_message text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  closed_at text
);
CREATE INDEX office_jobs_user ON office_jobs (tenant_id, user_id, updated_at);
CREATE INDEX office_jobs_status ON office_jobs (status);

CREATE TABLE office_turns (
  job_id text NOT NULL,
  turn integer NOT NULL,
  prompt text NOT NULL,
  attachments text NOT NULL DEFAULT '[]',
  status text NOT NULL,
  reply text,
  problems text,
  usage text,
  files text,
  error_code text,
  error_message text,
  created_at text NOT NULL,
  finished_at text,
  acked_at text,
  PRIMARY KEY (job_id, turn)
);

CREATE TABLE office_files (
  job_id text NOT NULL,
  turn integer NOT NULL,
  path text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('main','preview')),
  size integer NOT NULL,
  sha256 text NOT NULL,
  bytes blob NOT NULL,
  PRIMARY KEY (job_id, turn, path)
);
