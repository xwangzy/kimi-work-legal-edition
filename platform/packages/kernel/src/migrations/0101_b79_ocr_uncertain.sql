-- 0101_b79_ocr_uncertain.sql — 第 79 批：OCR 认不准的字与关键字段校验不过处（按解析文本的字符区间）。
--   用途：材料片段读取时一并告诉助手；事实引文压到这些字时提醒律师对照原件；案卷“读取情况”列出。
--   与 parse_pages 同生命周期（材料隔离、移除、事项删除时一并删）；不随团队同步（parse_pages 也不同步）。
BEGIN;
CREATE TABLE parse_ocr_uncertain (
  parse_version_id text NOT NULL REFERENCES parse_versions(parse_version_id),
  page_no    integer NOT NULL,
  char_start integer NOT NULL,
  char_end   integer NOT NULL,
  text       text NOT NULL,
  context    text NOT NULL,
  min_p      real NOT NULL,
  key_field  integer NOT NULL DEFAULT 0,
  issue      text
);
CREATE INDEX parse_ocr_uncertain_pv ON parse_ocr_uncertain (parse_version_id, char_start);
COMMIT;
