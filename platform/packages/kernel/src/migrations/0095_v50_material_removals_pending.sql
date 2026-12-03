-- 0095_v50_material_removals_pending.sql — 第 76 批 R4-10：收到同事的移除时本机还没有这份材料的登记行。
--
--   之前：整段因 removal_document_pending 回滚、延后，同段里的其它改动一起卡住；登记行一直到不了（加入较晚、旧段已过保留期）就一直卡。
--   现在：段照常应用，只把这一条移除记在这里（发出这一段的成员与电脑已核对：移除的人就是他、是本事项能写的成员）；
--   之后哪一段带来了登记行，同一事务里按材料核对“是负责人或导入者”（D-355）再生效，生效或拒收后删掉这一行。
--   只有编号、移除的人与时刻、来源电脑，不含任何材料内容。删除事项时一并清除。
CREATE TABLE material_removals_pending (
  document_version_id text NOT NULL,
  matter_id           text NOT NULL REFERENCES matters (matter_id),
  removed_by          text NOT NULL,
  removed_at          text NOT NULL,
  reason              text NOT NULL DEFAULT 'removed_by_lawyer' CHECK (reason IN ('removed_by_lawyer')),
  from_device         text NOT NULL,
  received_at         text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (document_version_id, removed_by)
);
CREATE INDEX material_removals_pending_matter_idx ON material_removals_pending (matter_id);
