-- 0089_v48_ai_authorization_sync.sql — 第 74 批（V48）修复 FX5：团队共享事项的客户授权随同步（真实端到端验收 A·P2-1）。
--
--   问题：事项行以建事项那台电脑为准（同步时其他电脑写的事项行不收、负责人的事项行覆盖本机），一起办成员记录的客户授权
--   只在他自己电脑上生效，负责人与其他成员仍是“客户授权：尚未记录”，开跑时又被要求记一次；负责人的事项行一到，记录人自己电脑上也被改回待记录。
--
--   matter_ai_authorizations：团队共享事项的客户授权记录（只增不改）。能写的在册成员每次改动客户授权（记录、重新确认、改四项、撤回），
--     本机写一条“改动之后的授权快照”——consent_status、basis（四项）、basis_source、basis_ref、basis_notice_version 五列原样——
--     由记录它的电脑做设备签名（证书由律所根签发），带记录时本机成员链的链头（chain_heads，规整 JSON 数组，随签名）。
--     放在事项段“总是附带的行”里（按事项密钥加密，中继只见密文），任何成员电脑原样转发；收到的电脑核验证书、签名、
--     “证书成员 = 记录人”、记录人在记录时是本事项能写的在册成员（按成员链因果）、记录电脑当时未停用、记录时刻不在将来、
--     快照本身合规（必须有四项；记了依据类型的必须有出处与次处理者清单版本；团队事项不收“当事人拒绝”）之后才收。
--   事项的客户授权以最新一条（按 min(记录时刻, 本机收下时刻) 取新、同刻按本机收下的先后）为准，写回本机事项行的五列；
--     出站闸门、宿主、网关摘要与内核前置检查照旧只读事项行（authorizationStateOf）——放开的依据只来自核验过的记录，不放宽到无依据。
--     有授权记录的团队事项，同步来的事项行不再改这五列。
--   accepted_at 本机收下（或写下）的时刻：只在本机、不随同步。
--   不加 matters 的列：0.12.0 的内核收到带新列的事项行会整段回滚；新表旧内核直接忽略。删除事项时一并清除；个人事项不记、不出段。
CREATE TABLE matter_ai_authorizations (
  record_id            text PRIMARY KEY,
  matter_id            text NOT NULL REFERENCES matters(matter_id),
  tenant_id            text NOT NULL,
  consent_status       text NOT NULL,
  basis                text NOT NULL,
  basis_source         text,
  basis_ref            text,
  basis_notice_version text,
  recorded_by          text NOT NULL,
  recorded_at          text NOT NULL,
  author_device        text NOT NULL,
  author_sig           text NOT NULL,
  author_cert          text NOT NULL,
  chain_heads          text NOT NULL,
  accepted_at          text NOT NULL
);
CREATE INDEX matter_ai_authorizations_matter ON matter_ai_authorizations (matter_id, recorded_at);
