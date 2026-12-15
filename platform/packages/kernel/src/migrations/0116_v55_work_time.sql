-- V55 M：度量只写本机账本。页面上有操作的时长、系统拦过哪几处、律师自报的产品外时间。不同步、不上报；律师自己导出只含数值的汇总。
CREATE TABLE work_time (
  session_id text PRIMARY KEY,
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  matter_id  text NOT NULL,
  page       text NOT NULL CHECK (page IN ('run','doc','issues','facts','signoff','signoff_own','export')),
  subject_id text,
  started_at text NOT NULL,
  seconds    integer NOT NULL CHECK (seconds >= 0 AND seconds <= 43200),
  updated_at text NOT NULL
);
CREATE INDEX work_time_matter_idx ON work_time (matter_id, user_id, started_at);
-- 系统在签发前拦过的地方：同一份文书的同一处只记一次（后来改掉了也还在）。
CREATE TABLE check_hits (
  matter_id text NOT NULL,
  lineage   text NOT NULL,
  item      text NOT NULL,
  kind      text NOT NULL,
  inferred  integer NOT NULL DEFAULT 0 CHECK (inferred IN (0,1)),
  first_at  text NOT NULL,
  PRIMARY KEY (matter_id, lineage, item)
);
CREATE TABLE outside_minutes (
  matter_id text NOT NULL,
  lineage   text NOT NULL,
  user_id   text NOT NULL,
  minutes   integer NOT NULL CHECK (minutes >= 0 AND minutes <= 6000),
  at        text NOT NULL,
  PRIMARY KEY (matter_id, lineage, user_id)
);
