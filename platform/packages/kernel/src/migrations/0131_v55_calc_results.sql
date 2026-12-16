-- V55 04 §12.3：计算工具算出来的数，按事项留底，签发页据此标“未复算”。
-- 只存数值（分），不存算式、当事人与说明；只在本机，不同步、不上云；删除事项时一并清掉。
CREATE TABLE calc_results (
  calc_id    text PRIMARY KEY,
  matter_id  text NOT NULL,
  run_id     text NOT NULL,
  tool       text NOT NULL,
  cents      text NOT NULL,
  created_at text NOT NULL
);
CREATE INDEX calc_results_matter_idx ON calc_results (matter_id);
