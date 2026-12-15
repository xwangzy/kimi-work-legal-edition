-- 0106_v55_risk_role.sql — V55 G0⑦：成员角色加“风控 / 质控”（risk）。SQLite 改不了 CHECK，按仓库惯例重建表。
-- kwl:managed-transaction（重建 memberships；外键由迁移器关闭并在提交前 foreign_key_check）
CREATE TABLE memberships_new (
  membership_id text PRIMARY KEY,
  tenant_id     text NOT NULL REFERENCES tenants(tenant_id),
  user_id       text NOT NULL REFERENCES users(user_id),
  role          text NOT NULL CHECK (role IN ('firm_admin','knowledge_admin','partner','lawyer','paralegal','it','finance','risk')),
  authz_version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id)
);
INSERT INTO memberships_new (membership_id, tenant_id, user_id, role, authz_version) SELECT membership_id, tenant_id, user_id, role, authz_version FROM memberships;
DROP TABLE memberships;
ALTER TABLE memberships_new RENAME TO memberships;
