-- 0104_v55_device_directory.sql — V55 G0⑧：本机的设备目录表。
--   不变式：凡是“某台设备、某个成员能做什么”的判断（给谁包事项密钥、谁写的成员事件算数、谁签发的同步段能收），
--   依据只来自律所根签发、并且进了控制面设备目录的证书。这张表只由目录摄取写入（本机自己那一行另行写入），
--   同步来的设备行（devices 表）、事件和段里自带的证书都不作依据。
--   - 一台设备换过密钥或归属的，旧的一行留着（is_current = 0）：它只回答“这台设备用这把钥匙是否合法进过目录”，验旧事件用；
--   - 吊销只改状态、不删行；待核对安全码的公钥变更不写进来；
--   - trust = account_ca 的行（账号签发钥登记的电脑）只用来提醒本人“你的名下新登记了一台电脑”，任何判断都不认它；
--   - status = expired：目录列着、证书已过期的设备，认它写过的历史，不再给它包密钥。

CREATE TABLE device_directory (
  tenant_id         text NOT NULL,
  device_id         text NOT NULL,
  key_digest        text NOT NULL,
  member_id         text NOT NULL,
  role              text NOT NULL,
  sign_pub_pem      text NOT NULL,
  enc_pub_pem       text NOT NULL,
  cert_id           text NOT NULL,
  cert_json         text NOT NULL,
  trust             text NOT NULL CHECK (trust IN ('firm_root','account_ca')),
  source            text NOT NULL CHECK (source IN ('self','directory')),
  status            text NOT NULL CHECK (status IN ('active','expired','revoked')),
  is_current        integer NOT NULL DEFAULT 1 CHECK (is_current IN (0,1)),
  directory_version integer,
  first_seen_at     text NOT NULL,
  updated_at        text NOT NULL,
  PRIMARY KEY (tenant_id, device_id, key_digest)
);
CREATE INDEX device_directory_member_idx ON device_directory (tenant_id, member_id, is_current, status);

-- 门控按租户启用：有这一行，就只按目录判断。只用共享目录、没有云端目录的律所永远没有这一行，照旧规则。
--   rev 每次目录表有变化加一（成员链的判定结果缓存据此失效）。
CREATE TABLE device_directory_state (
  tenant_id            text PRIMARY KEY,
  gated_at             text NOT NULL,
  rev                  integer NOT NULL DEFAULT 0,
  directory_version    integer,
  directory_issued_at  text,
  directory_expires_at text,
  applied_at           text
);

-- 见过的、目录里没有的设备（同步段或成员事件里出现的）：一台设备一行，告警只发一次。
CREATE TABLE unlisted_devices (
  tenant_id     text NOT NULL,
  device_id     text NOT NULL,
  member_id     text NOT NULL,
  seen_in       text NOT NULL CHECK (seen_in IN ('segment','member_event','record','device_row')),
  first_seen_at text NOT NULL,
  last_seen_at  text NOT NULL,
  listed_at     text,
  PRIMARY KEY (tenant_id, device_id)
);

-- 本人名下登记的其他电脑：新登记一台就有一条，不点不消失。
CREATE TABLE own_device_notices (
  tenant_id     text NOT NULL,
  device_id     text NOT NULL,
  key_digest    text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('new','existing')),
  trust         text NOT NULL,
  seen_at       text NOT NULL,
  answer        text CHECK (answer IN ('mine','not_mine')),
  answered_at   text,
  reported_at   text,
  PRIMARY KEY (tenant_id, device_id, key_digest)
);
