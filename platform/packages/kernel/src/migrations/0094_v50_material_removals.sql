-- 0094_v50_material_removals.sql — 第 76 批（遗留 U-8）：团队共享事项里律师移除材料的记录，随事项段同步给同事。
--
--   之前：律师在自己电脑上移除一份材料（materials.remove，隔离 reason = removed_by_lawyer）只改本机——登记行的隔离标记
--   不会再随同步发出（导出按 created_at 水位，隔离不改它），同事电脑上已同步到的解析文字与副本块一直留着原文。
--   现在：团队共享事项里移除时同一事务写一行；随事项段（按事项密钥加密）发给同事；同事电脑核对“移除的人是本事项能写的成员、
--   就是发出这一段的人”后，按本机移除同一处理（services/material-removal.ts）：登记行标已移除（留审计）、删解析文字与据此产生的
--   事实、审查意见、审阅表格子、没有其它登记引用的副本块，用过它的成果标“依据材料已被移除”待处置。
--   只有编号、移除的人与时刻，不含任何材料内容。旧版本客户端不认识这张表：段里的这类行按未知表跳过（不报错、不影响同段其它行）。
CREATE TABLE material_removals (
  document_version_id text PRIMARY KEY REFERENCES document_versions (document_version_id),
  matter_id           text NOT NULL REFERENCES matters (matter_id),
  removed_by          text NOT NULL,
  removed_at          text NOT NULL,
  reason              text NOT NULL DEFAULT 'removed_by_lawyer' CHECK (reason IN ('removed_by_lawyer'))
);
CREATE INDEX material_removals_matter_idx ON material_removals (matter_id, removed_at);
