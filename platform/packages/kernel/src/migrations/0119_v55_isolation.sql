-- 0119_v55_isolation.sql — V55 04 §6.5 隔离最小版。
-- matter_isolations：治理文件里的隔离名单在本机的投影（每次收到治理文件整表重写）；active = 0 表示撤销已生效。
-- 撤销要负责人提出、风控确认；提出人是不是负责人由本机成员链核，不是的 active 仍为 1。
CREATE TABLE matter_isolations (
  tenant_id    text NOT NULL,
  matter_id    text NOT NULL,
  allowed_json text NOT NULL,
  set_by       text NOT NULL,
  at           text NOT NULL,
  release_json text,
  active       integer NOT NULL CHECK (active IN (0,1)),
  PRIMARY KEY (matter_id, tenant_id)
);
-- 给人看的查询一律用这个视图：在册，且这个事项没有把他隔离在外。成员管理、交接、同步仍用 matter_members。
CREATE VIEW open_matter_members AS
  SELECT mm.* FROM matter_members mm
   WHERE mm.removed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM matter_isolations i WHERE i.matter_id = mm.matter_id AND i.active = 1 AND mm.user_id NOT IN (SELECT value FROM json_each(i.allowed_json)));
