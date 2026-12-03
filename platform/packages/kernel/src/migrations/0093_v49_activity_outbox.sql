-- 0093_v49_activity_outbox.sql — 第 75 批（V49）客户活跃与留存指标 P1：律师端使用统计的本机发件箱。
--
--   用途：只记 4 种使用事件——任务开始（task.started）、任务结束（task.finished）、成果确认（deliverable.approved）、
--   成果导出 / 登记外发（deliverable.exported），随控制面同步发给平台运营（POST /v1/devices/activity），用于服务跟进与产品改进。
--   **不含任何事项、文件、对话内容**：没有事项 / 任务 / 成果编号、标题、文件名、当事人、方法代码与自由文本；
--   每行只有事件编号（本机随机钥的 HMAC，云端反推不出本机对象编号、不同电脑之间不可关联）、类型、截到分钟的时刻，
--   以及按类型白名单组装的枚举与小整数（matter_first / result / deliverables / attempt / action）。设备与成员由设备签名确定，不在表里。
--   写入与业务状态变更同一事务（services/activity-outbox.ts noteActivity）；事件编号为主键，INSERT OR IGNORE 天然幂等。
--   sent_at：云端确认（accepted 或 duplicate）的时刻，保留 7 天后删；dropped：云端拒收的原因代码（too_old / rate_limited）
--   或本机判定（too_old：超过 40 天没有发出；rejected：整批被拒三次；invalid：本机复核字段不合白名单），dropped_at 起保留 7 天后删。
--   只在本机，不进同步、不进中继、不进备份以外的任何导出（账本快照随加密备份；生成事件编号的 activity_key 不在账本里，见 activity-outbox.ts）。
CREATE TABLE activity_outbox (
  event_id    text PRIMARY KEY,
  type        text NOT NULL CHECK (type IN ('task.started','task.finished','deliverable.approved','deliverable.exported')),
  at          text NOT NULL,
  attrs       text NOT NULL DEFAULT '{}',
  created_at  text NOT NULL,
  sent_at     text,
  attempts    integer NOT NULL DEFAULT 0,
  dropped     text,
  dropped_at  text
);
CREATE INDEX activity_outbox_pending ON activity_outbox (sent_at, created_at);
