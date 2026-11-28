-- 第 74 批（V48，D-326）：团队共享事项的令牌钥匙、令牌表与当事人词典随事项段同步（按事项密钥加密，中继只见密文；个人事项零字节出本机）。
--
--   matter_token_keys 新增三列：这把令牌钥匙的来源电脑与来源签名。
--     团队事项只认一把令牌钥匙——成员链起点作者那台电脑的钥匙；起点作者电脑对“事项 + 钥匙指纹 + 来源电脑”签名（设备签名，证书由律所根签发），
--     同事电脑之间可以原样转发，收到的电脑核验签名与“来源电脑 = 起点作者”之后才采用。NULL = 本机自己生成、还没有成为团队那一把的钥匙。
--   matter_token_history_keys：本机历史钥匙（这台电脑在拿到团队那一把之前自己生成的钥匙）。只在本机、不同步；
--     只用来核验与还原本机旧代号（这台电脑以前的成果里用的代号）。
--   matter_token_history：不再用于令牌化、只用于还原的代号行——本机历史钥匙下的旧代号，以及团队钥匙下同一原文的另一种代号形态
--     （短编号冲突时另一台电脑用了 10 位形态）。每一行都按所属钥匙重算 HMAC 核过；只在本机、不同步。
--   matter_token_rejects：同步收到、按事项钥匙重算 HMAC 对不上而拒收的代号行（告警；只记代号、来源电脑与原因，不记原文）。
--   matter_token_sync_state：令牌行的导出水位（按本机行序号 seq；两种介质各一份）。升级后第一次导出把本机已有的团队钥匙代号行全部发出一次。
ALTER TABLE matter_token_keys ADD COLUMN origin_device text;
ALTER TABLE matter_token_keys ADD COLUMN origin_sig text;
ALTER TABLE matter_token_keys ADD COLUMN origin_cert text;

CREATE TABLE matter_token_history_keys (
  matter_id     text NOT NULL REFERENCES matters(matter_id),
  key_fp        text NOT NULL,
  key_b64       text NOT NULL,
  origin_device text,
  demoted_at    text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (matter_id, key_fp)
);

CREATE TABLE matter_token_history (
  matter_id  text NOT NULL REFERENCES matters(matter_id),
  key_fp     text NOT NULL,
  token      text NOT NULL,
  category   text NOT NULL,
  value      text NOT NULL,
  normalized text NOT NULL,
  source     text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (matter_id, key_fp, token)
);

CREATE TABLE matter_token_rejects (
  matter_id   text NOT NULL REFERENCES matters(matter_id),
  token       text NOT NULL,
  from_device text NOT NULL,
  reason      text NOT NULL,
  first_at    text NOT NULL,
  last_at     text NOT NULL,
  hits        integer NOT NULL DEFAULT 1,
  PRIMARY KEY (matter_id, token, from_device)
);

CREATE TABLE matter_token_sync_state (
  matter_id text NOT NULL,
  medium    text NOT NULL CHECK (medium IN ('folder', 'relay')),
  last_seq  integer NOT NULL DEFAULT 0,
  updated_at text NOT NULL,
  PRIMARY KEY (matter_id, medium)
);
