-- V55 G0②：个人用户第一次用通用办公时的告知确认（每人每版一条，只记版本与时刻）。
CREATE TABLE office_notice_acks (
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  version text NOT NULL,
  acked_at text NOT NULL,
  PRIMARY KEY (tenant_id, user_id, version)
);
