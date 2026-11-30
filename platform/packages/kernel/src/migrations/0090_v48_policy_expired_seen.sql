-- 0090_v48_policy_expired_seen.sql — 第 74 批（V48）虚机律所版复验 F-8：规则已过期之后才登记的电脑，如实说“本所规则已过期”。
--
--   问题：过期之后才登记的电脑同步时把那份（控制面签名核验过的）规则按“已过期”拒收，本机从没接受过任何规则，
--   于是生效规则的回退原因是“还没收到”，成员看到“还没收到最新的本所规则，联网后自动恢复”，管理员的行写“未开通”——与事实不符。
--   firm_policy_expired_seen：本机从没接受过规则时，记下最近一份“控制面签名有效、只因已过期而拒收”的规则原文（每租户一行，按版本只增）。
--   只供说法与续期底稿：生效规则仍为最严模板、不带任何放宽项（governance.effectivePolicy）；收到并接受了任何一份规则后不再使用。
--   只在本机，不进同步。
CREATE TABLE firm_policy_expired_seen (
  tenant_id text PRIMARY KEY,
  version   integer NOT NULL,
  doc_json  text NOT NULL,
  seen_at   text NOT NULL
);
