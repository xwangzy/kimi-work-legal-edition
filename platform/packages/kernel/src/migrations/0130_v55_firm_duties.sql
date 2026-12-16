-- 0130_v55_firm_duties.sql — V55 04 §9.3 恢复范围第 8 项：发件箱另收三类——每日计数（device_counts，只有三个数）、
-- kwl:managed-transaction（重建表）
-- 删除本机团队事项密钥后的回执（key_wipe，只有指令编号与条数）、系统失败的用量返还（refund，只有请求编号与原因代号）、
-- 作者电脑后来进了目录才生效的成员改动（late_event）、两台电脑收到的设备目录不一样（directory_conflict）。
CREATE TABLE cp_outbox_new (
  outbox_id  integer PRIMARY KEY AUTOINCREMENT,
  tenant_id  text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('device_receipt','member_removal','escrow_use','join_check','office','label','device_counts','key_wipe','refund','late_event','directory_conflict')),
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

-- 作者电脑不在目录里而没有生效的成员改动（只记目录已经看过、仍没有这台电脑的；单纯目录落后不算）。后来进了目录、这条生效了，通知风控。
CREATE TABLE chain_late_events (
  event_id      text PRIMARY KEY,
  matter_id     text NOT NULL,
  kind          text NOT NULL,
  author_device text NOT NULL,
  author        text NOT NULL,
  received_at   text NOT NULL,
  effective_at  text
);

-- 同所各台电脑手里的设备目录：每个版本见过的每一种摘要各一行（本机的与同事段头里签过名的）。同一版本出现两种就是对不上。
CREATE TABLE directory_seen (
  tenant_id text NOT NULL,
  version   integer NOT NULL,
  digest    text NOT NULL,
  device_id text NOT NULL,
  own       integer NOT NULL DEFAULT 0,
  seen_at   text NOT NULL,
  PRIMARY KEY (tenant_id, version, digest)
);
