-- 0080_v48_review_signoff.sql — 第 74 批（V48，D-327）：成果复核与签发跨成员闭环；F-5 材料用途随团队事项同步。
-- kwl:managed-transaction（重建 document_roles 放开 role 非空；与新表同一事务，中途失败整体回滚）
--
-- 1) artifact_review_events：复核事件（提交 / 改交给 / 撤回 / 退回意见），只追加；载荷由作者设备签名、编号即载荷摘要；
--    带作者写它时本机的成员链链头（复核资格按链上的因果过去判断）与按成果合并的序号（seq，判断先后）。随团队事项段同步。
--    artifact_version_id 不设外键：事件可能先于成果到达本机（成果在另一位同事的段里），推算状态时找不到成果的先不算。
-- 2) deliveries 增签名三列：团队事项的“已发出”登记由登记人设备签名；只同步元数据（note 不同步）。
-- 3) artifact_review_state：本机按事件推算的复核进度（不同步；services/review-flow.ts 推算）。待办与首页据此找“交给我的”。
-- 4) document_roles：团队事项里“清除用途”记为空用途的一行（随同步传给同事，较新者为准）；个人事项照旧删除。

CREATE TABLE artifact_review_events (
  event_id            text PRIMARY KEY,
  tenant_id           text NOT NULL,
  matter_id           text NOT NULL REFERENCES matters(matter_id),
  artifact_version_id text NOT NULL,
  artifact_sha256     text NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('submit','assign','withdraw','return')),
  author_id           text NOT NULL,
  author_device       text NOT NULL,
  assignee_id         text,
  note                text,
  seq                 integer NOT NULL,
  at                  text NOT NULL,
  payload             text NOT NULL,
  signature           text NOT NULL,
  author_cert         text NOT NULL,
  created_at          text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX artifact_review_events_art_idx ON artifact_review_events (artifact_version_id, seq);
CREATE INDEX artifact_review_events_matter_idx ON artifact_review_events (matter_id, created_at);

ALTER TABLE deliveries ADD COLUMN signer_device_id text;
ALTER TABLE deliveries ADD COLUMN signature text;
ALTER TABLE deliveries ADD COLUMN signed_payload text;

CREATE TABLE artifact_review_state (
  artifact_version_id text PRIMARY KEY,
  matter_id           text NOT NULL,
  status              text,
  submitted_by        text,
  submitted_at        text,
  assignee_id         text,
  approved_by         text,
  approved_at         text,
  returned_by         text,
  returned_at         text,
  return_note         text,
  sent_by             text,
  sent_at             text,
  invalid             integer NOT NULL DEFAULT 0,
  updated_at          text NOT NULL
);
CREATE INDEX artifact_review_state_assignee_idx ON artifact_review_state (assignee_id, status);
CREATE INDEX artifact_review_state_matter_idx ON artifact_review_state (matter_id);

CREATE TABLE document_roles_new (
  document_version_id text PRIMARY KEY REFERENCES document_versions (document_version_id),
  matter_id text NOT NULL REFERENCES matters (matter_id),
  role text CHECK (role IS NULL OR role IN ('ours', 'theirs', 'reference')),
  set_by text NOT NULL,
  set_at text NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO document_roles_new (document_version_id, matter_id, role, set_by, set_at) SELECT document_version_id, matter_id, role, set_by, set_at FROM document_roles;
DROP TABLE document_roles;
ALTER TABLE document_roles_new RENAME TO document_roles;
CREATE INDEX document_roles_matter_idx ON document_roles (matter_id);
