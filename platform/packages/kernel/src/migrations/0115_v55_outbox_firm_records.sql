-- V55 G1a：上报发件箱另收两类——通用办公的文件去向（office，只有文件名、大小、摘要值与方向）、对外版导出的标识日志（label，只有时刻、大小、摘要值）。
-- kwl:managed-transaction（重建表）
CREATE TABLE cp_outbox_new (
  outbox_id  integer PRIMARY KEY AUTOINCREMENT,
  tenant_id  text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('device_receipt','member_removal','escrow_use','join_check','office','label')),
  dedupe_key text NOT NULL,
  method     text NOT NULL DEFAULT 'POST',
  path       text NOT NULL,
  body_json  text NOT NULL,
  created_at text NOT NULL,
  attempts   integer NOT NULL DEFAULT 0,
  next_at    text,
  last_error text,
  sent_at    text,
  reply_json text,
  UNIQUE (tenant_id, kind, dedupe_key)
);
INSERT INTO cp_outbox_new SELECT outbox_id, tenant_id, kind, dedupe_key, method, path, body_json, created_at, attempts, next_at, last_error, sent_at, reply_json FROM cp_outbox;
DROP TABLE cp_outbox;
ALTER TABLE cp_outbox_new RENAME TO cp_outbox;
