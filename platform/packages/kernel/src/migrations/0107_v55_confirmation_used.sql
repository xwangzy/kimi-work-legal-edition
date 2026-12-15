-- V55 G0⑥（契约 §3）：解除保全的确认只用一次。删除一次就没有了，天然只用一次；解除保全之后可以再设保全，
-- 14 天内同一份确认不能拿来再解除一次——用过的编号记在这台电脑上。
CREATE TABLE matter_confirmation_uses (
  confirmation_id text PRIMARY KEY,
  tenant_id       text NOT NULL,
  matter_id       text NOT NULL,
  action          text NOT NULL,
  used_at         text NOT NULL
);
