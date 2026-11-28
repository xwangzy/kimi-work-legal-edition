-- 0085_v48_share_basis_causal.sql — 第 74 批（V48）安全修复 FX2：SR-P3-4 共享依据按成员链因果核验、“当前依据”不只按自报时刻。
--
--   matter_share_basis 新增两列：
--     chain_heads  记录它的负责人电脑写这条时本机成员链的链头（规整 JSON 数组，随签名载荷 kwl-share-basis/2 一起签）；
--                  收到的电脑按链头的因果过去判断“记录时是不是在册负责人”（与到达顺序无关，同 D-327 复核事件）。NULL = 第一版（kwl-share-basis/1，没有链头）。
--     accepted_at  本机收下（或写下）这条的时刻：只在本机、不随同步。“当前依据”按 min(记录时刻, 收下时刻) 取最新、同刻按本机收下的先后——
--                  自报的记录时刻不能把一条依据排到本机见到它之前（导入另拒收记录时刻晚于本机时间 5 分钟以上的）。
--   存量行（本批之前收下的）收下时刻记为迁移时刻：自报时刻在将来的也排不到迁移之后写的依据前面。
ALTER TABLE matter_share_basis ADD COLUMN chain_heads text;
ALTER TABLE matter_share_basis ADD COLUMN accepted_at text;
UPDATE matter_share_basis SET accepted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE accepted_at IS NULL;
