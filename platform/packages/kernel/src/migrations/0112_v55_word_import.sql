-- V55 C2：Word 导回。word_imports 是“看过预览、还没导入”的文件（内容按事项密钥加密存在块里，24 小时后清掉）；
-- held_artifacts 是来自外部、导入者还没同意给同事看的版本，不随事项同步发出。两张表都只在本机。
CREATE TABLE word_imports (
  import_id        text PRIMARY KEY,
  tenant_id        text NOT NULL,
  user_id          text NOT NULL,
  matter_id        text NOT NULL,
  artifact_version_id text NOT NULL,
  base_version_id  text,
  filename         text NOT NULL,
  storage_uri      text NOT NULL,
  external         integer NOT NULL DEFAULT 0,
  created_at       text NOT NULL
);
CREATE INDEX word_imports_matter_idx ON word_imports (matter_id, user_id);
CREATE TABLE held_artifacts (
  artifact_version_id text PRIMARY KEY,
  matter_id  text NOT NULL,
  held_by    text NOT NULL,
  at         text NOT NULL
);
CREATE INDEX held_artifacts_matter_idx ON held_artifacts (matter_id);
