-- V55 恢复第 8 项：成果签发后另存到律所指定的文件夹。
-- archive_settings：这台电脑上、这位律师选的位置与分文件夹的办法；不同步、不上云。
CREATE TABLE archive_settings (
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  dir        text NOT NULL,
  layout     text CHECK (layout IS NULL OR layout IN ('matter','matter_month','year_matter','flat')),
  auto       integer NOT NULL DEFAULT 0 CHECK (auto IN (0,1)),
  updated_at text NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
-- archive_copies：存过哪几份。只记相对位置、摘要值与结果；文件本身在律所的文件夹里，删除事项不会去删它。
CREATE TABLE archive_copies (
  copy_id             text PRIMARY KEY,
  tenant_id           text NOT NULL,
  matter_id           text NOT NULL,
  artifact_version_id text NOT NULL,
  user_id             text NOT NULL,
  form                text NOT NULL CHECK (form IN ('internal','external')),
  root_hash           text NOT NULL,
  rel_path            text,
  sha256              text,
  status              text NOT NULL CHECK (status IN ('saved','failed')),
  error_code          text,
  created_at          text NOT NULL
);
CREATE INDEX archive_copies_artifact_idx ON archive_copies (artifact_version_id, user_id, created_at);
