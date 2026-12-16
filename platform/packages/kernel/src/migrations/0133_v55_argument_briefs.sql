-- V55 说理参考的正文：只在本机，不进运行事件（事件有签名见证、会同步给同事，抹不掉）。
-- 材料被移除或隔离、事项删除时随之删掉。
CREATE TABLE argument_briefs (
  run_id     text PRIMARY KEY,
  matter_id  text NOT NULL,
  body       text NOT NULL,
  created_at text NOT NULL
);
CREATE INDEX argument_briefs_matter_idx ON argument_briefs (matter_id);
