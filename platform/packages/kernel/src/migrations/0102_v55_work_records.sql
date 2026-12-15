-- 0102_v55_work_records.sql — V55 阶段 1：意见、段落与主张的对应、争点、期限、待办、本案指示、签发确认等协作对象。
-- kwl:managed-transaction
--
-- 1) work_records：只追加、设备签名的事项记录。方案 §5.1、§7.1 列的几类对象（意见与意见状态事件、block_issue_refs、争点与决定、期限与第二人确认、
--    待办指派、本案指示、采用的依据、修改处置、签发人逐条确认、对外版导出）共用这一张：编号即载荷摘要，当前状态由记录折叠得出，
--    同步时“有则忽略”也不会丢状态。一套验签、资格与同步规则（services/work-records.ts），不为每类对象各写一套。偏离登记 D-410。
--    held = 1：只在本机（外部回稿里的批注，导入者确认前不发给同事）。
-- 2) 按对象名的视图：revision_requests / revision_request_events / block_issue_refs / issues / court_issues / deadline_records（供查询与核对，不可写）。
-- 3) doc_drafts：本机编辑会话的工作副本（加密 blob；保存、离开、空闲 10 分钟后合成一个版本）。不同步。
-- 4) doc_block_keys：段落投影的稳定键缓存，可由版本文件重建。不同步。
-- 5) section_views：本人在成果各节停留的累计时长（签发页“你还没打开过的节”；只在本机）。

CREATE TABLE work_records (
  record_id     text PRIMARY KEY,
  tenant_id     text NOT NULL,
  matter_id     text NOT NULL REFERENCES matters(matter_id),
  kind          text NOT NULL,
  subject_id    text NOT NULL,
  author_id     text NOT NULL,
  author_device text NOT NULL,
  seq           integer NOT NULL,
  at            text NOT NULL,
  payload       text NOT NULL,
  signature     text NOT NULL,
  author_cert   text NOT NULL,
  held          integer NOT NULL DEFAULT 0,
  created_at    text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX work_records_subject_idx ON work_records (matter_id, kind, subject_id, seq);
CREATE INDEX work_records_sync_idx ON work_records (matter_id, created_at);
CREATE TRIGGER work_records_immutable BEFORE UPDATE OF record_id, tenant_id, matter_id, kind, subject_id, author_id, author_device, seq, at, payload, signature, author_cert ON work_records
BEGIN SELECT RAISE(ABORT, 'work_records 只追加'); END;

CREATE VIEW revision_requests AS
  SELECT record_id, tenant_id, matter_id, subject_id AS request_id, author_id AS entered_by, at, held,
         json_extract(payload, '$.body.raised_by') AS raised_by, json_extract(payload, '$.body.source') AS source,
         json_extract(payload, '$.body.artifact_version_id') AS artifact_version_id, json_extract(payload, '$.body.text') AS text
    FROM work_records WHERE kind = 'request.add';
CREATE VIEW revision_request_events AS
  SELECT record_id, tenant_id, matter_id, subject_id AS request_id, author_id, at, seq,
         json_extract(payload, '$.body.status') AS status, json_extract(payload, '$.body.artifact_version_id') AS artifact_version_id
    FROM work_records WHERE kind = 'request.status';
CREATE VIEW block_issue_refs AS
  SELECT w.record_id, w.matter_id, w.subject_id AS artifact_version_id, json_extract(w.payload, '$.body.rule') AS rule_version, json_extract(r.value, '$.key') AS block_key,
         json_extract(r.value, '$.issues') AS issue_ids, json_extract(r.value, '$.source') AS source, w.author_id, w.at, w.seq
    FROM work_records w, json_each(w.payload, '$.body.refs') r WHERE w.kind = 'block_refs.set';
CREATE VIEW issues AS
  SELECT record_id, tenant_id, matter_id, subject_id AS issue_id, seq, author_id, at, json_extract(payload, '$.body.type') AS type, json_extract(payload, '$.body.text') AS text
    FROM work_records WHERE kind = 'issue.set' AND json_extract(payload, '$.body.type') <> 'court';
CREATE VIEW court_issues AS
  SELECT record_id, tenant_id, matter_id, subject_id AS issue_id, seq, author_id, at, json_extract(payload, '$.body.text') AS text
    FROM work_records WHERE kind = 'issue.set' AND json_extract(payload, '$.body.type') = 'court';
CREATE VIEW deadline_records AS
  SELECT record_id, tenant_id, matter_id, subject_id AS deadline_id, kind, seq, author_id, at, json_extract(payload, '$.body.name') AS name, json_extract(payload, '$.body.due') AS due
    FROM work_records WHERE kind IN ('deadline.set','deadline.check','deadline.close');

CREATE TABLE doc_drafts (
  base_version_id text NOT NULL,
  user_id         text NOT NULL,
  tenant_id       text NOT NULL,
  matter_id       text NOT NULL REFERENCES matters(matter_id),
  rev             integer NOT NULL DEFAULT 0,
  storage_uri     text NOT NULL,
  sha256          text NOT NULL,
  touched         text NOT NULL DEFAULT '{}',
  running         text,
  opened_at       text NOT NULL,
  updated_at      text NOT NULL,
  PRIMARY KEY (base_version_id, user_id)
);
CREATE INDEX doc_drafts_matter_idx ON doc_drafts (matter_id);

CREATE TABLE doc_block_keys (
  artifact_version_id text PRIMARY KEY,
  matter_id           text NOT NULL,
  rule_version        integer NOT NULL,
  keys                text NOT NULL,
  created_at          text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX doc_block_keys_matter_idx ON doc_block_keys (matter_id);

CREATE TABLE section_views (
  user_id     text NOT NULL,
  matter_id   text NOT NULL,
  block_key   text NOT NULL,
  text_hash   text NOT NULL,
  ms          integer NOT NULL DEFAULT 0,
  updated_at  text NOT NULL,
  PRIMARY KEY (user_id, matter_id, block_key, text_hash)
);
