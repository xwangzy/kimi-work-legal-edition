-- 第 74 批（V48，D-324）：团队共享的“共享依据”（凭什么可以让这几位同事看到全部材料与成果；D-312 独立复核 §4）。
--
--   matter_share_basis：把事项设为团队共享（新建时或转换时）、或补记时，负责人记下的依据。只增不改，最新一条为当前依据。
--     basis       engagement_team 委托合同 / 授权委托书约定由本所律师团队承办；client_consent 已另行告知客户并取得同意；other 其他（必填一句说明）。
--     note        选“其他”时的说明（至多 100 字）；另两项为 NULL。
--     ref         出处（合同编号或文件名，至多 60 字；可空）。
--     recorded_by 记录人（设置它的负责人成员编号）；recorded_at 记录时间。
--     author_device / author_sig / author_cert  记录它的电脑、对全部字段的设备签名、该电脑的证书（律所根签发）：
--                 放在事项段“总是附带的行”里（按事项密钥加密），成员电脑原样转发；收到的电脑核验签名、证书成员 = 记录人、记录人是负责人之后才收。
--   不是客户授权闸门（是否同步由律所规则决定），也不替代 AI 授权；没有依据的团队事项照常同步，界面提示负责人补记。
--   不加 matters 的列：0.12.0 的内核收到带新列的事项行会整段回滚；新表旧内核直接忽略。删除事项时一并清除；个人事项不记、不出段。
CREATE TABLE matter_share_basis (
  record_id     text PRIMARY KEY,
  matter_id     text NOT NULL REFERENCES matters(matter_id),
  tenant_id     text NOT NULL,
  basis         text NOT NULL CHECK (basis IN ('engagement_team', 'client_consent', 'other')),
  note          text,
  ref           text,
  recorded_by   text NOT NULL,
  recorded_at   text NOT NULL,
  author_device text NOT NULL,
  author_sig    text NOT NULL,
  author_cert   text NOT NULL
);
CREATE INDEX matter_share_basis_matter ON matter_share_basis (matter_id, recorded_at);
