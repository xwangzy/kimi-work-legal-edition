-- 0105_v55_governance.sql — V55 G0⑤⑥⑦⑧、G1a、G1c（内核侧）：本所治理文件、删除与解除保全的确认记录、核对码次数、擦除前上报、审计链头、恢复份额分发。

-- 本所治理文件（控制面签名信封 kwl-firm-governance，7 天有效）：风控名单、通知谁、使用统计开关、保留期缺省、确认记录、离职停用。
CREATE TABLE firm_governance (
  tenant_id   text PRIMARY KEY,
  version     integer NOT NULL,
  body_json   text NOT NULL,
  accepted_at text NOT NULL
);

-- 风控 / 质控角色的任命与结束（由治理文件推出；留历史，审计与界面用）。
CREATE TABLE risk_appointments (
  tenant_id    text NOT NULL,
  user_id      text NOT NULL,
  appointed_by text NOT NULL,
  confirmed_by text NOT NULL,
  at           text NOT NULL,
  ended_at     text,
  PRIMARY KEY (tenant_id, user_id, at)
);

-- 见过的确认记录（删除 / 解除保全）。治理文件只列没过期的；同事的删除声明可能晚到，按“声明那一刻有没有有效的确认”判，所以另存。
CREATE TABLE matter_confirmation_records (
  confirmation_id text PRIMARY KEY,
  tenant_id       text NOT NULL,
  matter_id       text NOT NULL,
  action          text NOT NULL CHECK (action IN ('delete','release_hold')),
  requested_by    text NOT NULL,
  owners_json     text NOT NULL,
  confirmed_by    text NOT NULL,
  confirmed_at    text NOT NULL,
  expires_at      text NOT NULL,
  seen_at         text NOT NULL
);
CREATE INDEX matter_confirmation_records_idx ON matter_confirmation_records (matter_id, action);

-- 入组核对码比对次数（连续不一致三次即拒绝）。
CREATE TABLE join_check_attempts (
  join_request_id text PRIMARY KEY,
  mismatches      integer NOT NULL DEFAULT 0,
  locked_at       text,
  updated_at      text NOT NULL
);

-- 待发给控制面的上报（设备签名）：本人告警的回答、成员移出的计数、托管使用。发成之前一直留着，按 next_at 退避重试。
CREATE TABLE cp_outbox (
  outbox_id  integer PRIMARY KEY AUTOINCREMENT,
  tenant_id  text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('device_receipt','member_removal','escrow_use','join_check')),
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

-- 等上报被确认之后才擦除的事项副本（本人被移出）。
CREATE TABLE pending_wipes (
  matter_id  text PRIMARY KEY,
  event_id   text,
  noted_at   text NOT NULL,
  wiped_at   text
);

-- 控制面每日链头（每天取一次，存下即不许变）。
CREATE TABLE cp_audit_heads (
  tenant_id text NOT NULL,
  date      text NOT NULL,
  seq       integer NOT NULL,
  hash      text NOT NULL,
  signed_at text NOT NULL,
  stored_at text NOT NULL,
  PRIMARY KEY (tenant_id, date)
);

-- 团队事项保留期下限：结过案的重新打开再结案，不能比上一次定的更短。只在本机。
CREATE TABLE matter_retention_floor (
  matter_id   text PRIMARY KEY,
  floor_until text NOT NULL
);

-- 恢复托管份额的分发（创始电脑）：一份一行，导出、读回核对、签收都记时刻；删除回执四行。不存份额内容，只存摘要。
CREATE TABLE escrow_distribution (
  tenant_id    text PRIMARY KEY,
  private_hash text NOT NULL,
  recovery_pub_sha256 text NOT NULL,
  total        integer NOT NULL,
  threshold    integer NOT NULL,
  started_at   text NOT NULL,
  verified_at  text,
  deleted_at   text,
  receipt_json text
);
CREATE TABLE escrow_share_custody (
  tenant_id   text NOT NULL,
  share_no    text NOT NULL,
  holder      text NOT NULL,
  medium      text NOT NULL,
  share_sha256 text NOT NULL,
  exported_at text NOT NULL,
  verified_at text,
  acknowledged_at text,
  PRIMARY KEY (tenant_id, share_no)
);
-- 每次使用托管（恢复事项密钥）：哪几位持有人、哪台电脑、哪个事项；通知到了没有看 cp_outbox。
CREATE TABLE escrow_uses (
  use_id     text PRIMARY KEY,
  tenant_id  text NOT NULL,
  matter_id  text NOT NULL,
  device_id  text NOT NULL,
  used_by    text NOT NULL,
  holders_json text NOT NULL,
  reason     text,
  at         text NOT NULL
);
