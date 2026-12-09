-- 0098_b78_prodb_connections.sql — 第 78 批（D-378）：律所自有订阅的专业数据库连接（北大法宝、威科先行官方 MCP）。
--   一行一个数据源：律师本人在系统浏览器里用本所订阅账号授权（OAuth 2.1 授权码 + PKCE + 动态注册）后由内核写入。
--   令牌只在本表（工作区数据库按账号档案各有一把密钥、页级加密）：不上传云端、不交给托管智能体、不进日志与诊断包。
--   status      connected（可用）/ needs_reauth（刷新令牌失效或被撤销，须重新授权）
--   client_id   动态注册得到的公开客户端编号（每次连接重新注册）
--   endpoints   授权、换令牌、撤销地址与受保护资源（JSON；均已核对在该数据源的固定主机白名单里）
--   access_expires_at / refresh_expires_at  到期时刻（ISO；未知为空）
--   calls       本机累计调用次数（只作显示；北大法宝积分以其控制台为准）
CREATE TABLE prodb_connections (
  source text PRIMARY KEY CHECK (source IN ('pkulaw','wkinfo')),
  status text NOT NULL CHECK (status IN ('connected','needs_reauth')),
  client_id text NOT NULL,
  endpoints text NOT NULL,
  scope text,
  access_token text NOT NULL,
  refresh_token text,
  access_expires_at text,
  refresh_expires_at text,
  connected_at text NOT NULL,
  refreshed_at text,
  last_used_at text,
  last_error text,
  calls integer NOT NULL DEFAULT 0
);
