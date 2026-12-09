-- 0100_b78_card_prefills.sql — 第 78 批：开始面板“AI 读材料预填”。
--   一行一次预填：只记谁、哪个事项、哪张卡、状态与读了几份材料（预填出的值只回给界面，不在这里留存）。
--   出站闸门凭 prefill_id（pfl_…）核对：存在、在做、本人本所本事项——与运行同一套事项授权、数据级别与令牌化（gate-host authorizePrefill）。
--   去向记录（egress_records）与用量（usage_records）的 run_id 为 prefill_id。
CREATE TABLE card_prefills (
  prefill_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  matter_id text NOT NULL,
  card text NOT NULL,
  status text NOT NULL,
  docs integer NOT NULL DEFAULT 0,
  fields integer NOT NULL DEFAULT 0,
  error text,
  created_at text NOT NULL,
  finished_at text
);
CREATE INDEX card_prefills_matter ON card_prefills (matter_id, created_at);
