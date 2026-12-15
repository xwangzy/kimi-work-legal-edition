-- 0113_v55_artifact_seen.sql — V55 B2b：首页“待我看的稿子”里的“新完成”。只记本人在这台电脑上打开过哪一版，不同步、不上报。
CREATE TABLE artifact_seen (
  artifact_version_id text NOT NULL,
  matter_id           text NOT NULL,
  user_id             text NOT NULL,
  at                  text NOT NULL,
  PRIMARY KEY (artifact_version_id, user_id)
);
CREATE INDEX artifact_seen_matter_idx ON artifact_seen (matter_id);
