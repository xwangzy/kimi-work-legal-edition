-- 0120_v55_length_target.sql — V55 恢复第 9 项：修改一份文书时定的目标篇幅（{"max":3000} 或 {"keep":true}）。
-- 跟着工作副本走，合成版本时写进该版本的登记信息；篇幅由内核按正文实际字数数，不问模型。
ALTER TABLE doc_drafts ADD COLUMN length_target text;
