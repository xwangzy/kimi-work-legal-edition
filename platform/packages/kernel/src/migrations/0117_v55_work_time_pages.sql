-- V55：分析台的证据、要件、风险三页也计时。SQLite 改不了 CHECK，重建表。
-- kwl:managed-transaction（重建表）
CREATE TABLE work_time_new (
  session_id text PRIMARY KEY,
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  matter_id  text NOT NULL,
  page       text NOT NULL CHECK (page IN ('run','doc','issues','facts','evidence','elements','risk','signoff','signoff_own','export')),
  subject_id text,
  started_at text NOT NULL,
  seconds    integer NOT NULL CHECK (seconds >= 0 AND seconds <= 43200),
  updated_at text NOT NULL
);
INSERT INTO work_time_new SELECT * FROM work_time;
DROP TABLE work_time;
ALTER TABLE work_time_new RENAME TO work_time;
CREATE INDEX work_time_matter_idx ON work_time (matter_id, user_id, started_at);
