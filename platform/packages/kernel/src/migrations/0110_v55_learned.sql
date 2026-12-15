-- 0110_v55_learned.sql — V55 B3、C3、R-29：学到的东西（我的写法、办案要点、我的方法）。
-- 只存本机，不同步；每条带来源事项。团队与本所的共享走“知识库”事项里的记录（library.*），不从这张表同步。
-- kind：style 写法 / point 办案要点 / method 我的方法。status：candidate 待本人确认 / active 生效 / paused 暂停 / retired 已撤回。
-- tier（只有写法有）：format 格式（自动生效） / wording 措辞（可见、可还原，被本人改回两次自动暂停）。
CREATE TABLE learned_items (
  item_id     text PRIMARY KEY,
  tenant_id   text NOT NULL,
  user_id     text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('style','point','method')),
  status      text NOT NULL CHECK (status IN ('candidate','active','paused','retired')),
  tier        text CHECK (tier IN ('format','wording')),
  rule_key    text,
  body        text NOT NULL,
  scope       text NOT NULL DEFAULT '{}',
  source_matter_id text,
  uses        integer NOT NULL DEFAULT 0,
  reverts     integer NOT NULL DEFAULT 0,
  pause_reason text,
  library_matter_id text,
  library_item_id   text,
  signature   text NOT NULL,
  created_at  text NOT NULL,
  updated_at  text NOT NULL
);
CREATE UNIQUE INDEX learned_items_rule_idx ON learned_items (tenant_id, user_id, rule_key) WHERE rule_key IS NOT NULL AND status <> 'retired';
CREATE INDEX learned_items_user_idx ON learned_items (tenant_id, user_id, kind, status);

-- 同一种改法见过几次、在哪份稿子里（只记规则键与成果编号；凑够次数才成为写法）
CREATE TABLE learned_signals (
  tenant_id text NOT NULL,
  user_id   text NOT NULL,
  rule_key  text NOT NULL,
  artifact_version_id text NOT NULL,
  matter_id text NOT NULL,
  n         integer NOT NULL,
  at        text NOT NULL,
  PRIMARY KEY (tenant_id, user_id, rule_key, artifact_version_id)
);

-- 哪次任务用了哪几条：成果的“依据”栏、要点的反查、撤回时列出受影响的文书
CREATE TABLE learned_uses (
  item_id   text NOT NULL,
  run_id    text NOT NULL,
  matter_id text NOT NULL,
  -- 团队事项里成员不都在来源事项时，是否由本人逐次确认过；确认框里列过哪些成员
  confirmed_members text,
  at        text NOT NULL,
  PRIMARY KEY (item_id, run_id)
);
CREATE INDEX learned_uses_run_idx ON learned_uses (run_id);
