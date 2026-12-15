-- 0103_v55_deadlines.sql — V55 A5：期限总表里的一项与本人的提醒对上号。
-- 登记、更正期限时自动带出的提醒记下它来自哪一项：更正后改同一条提醒，不重复设；律师自己手工设的提醒为空。
ALTER TABLE reminders ADD COLUMN deadline_id text;
CREATE INDEX reminders_deadline_idx ON reminders (deadline_id, created_by);
