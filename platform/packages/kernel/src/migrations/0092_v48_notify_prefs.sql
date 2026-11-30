-- 0092_v48_notify_prefs.sql — 第 74 批 FX9（产品评分 M6）：“等你复核 / 被退回”的桌面系统通知可以关。
--
--   notify_prefs：律师本人在这台电脑上的通知偏好（review = 同事交给你复核、退回你提交的成果时发系统通知；缺省开，没有行即为开）。
--   不含案件信息；只在本机，不同步、不上云。通知本身只写“某某请你复核 1 份成果”，不写事项名称、当事人与文件名。
CREATE TABLE notify_prefs (
  tenant_id  text NOT NULL,
  user_id    text NOT NULL,
  review     integer NOT NULL DEFAULT 1 CHECK (review IN (0, 1)),
  updated_at text NOT NULL,
  PRIMARY KEY (tenant_id, user_id)
);
