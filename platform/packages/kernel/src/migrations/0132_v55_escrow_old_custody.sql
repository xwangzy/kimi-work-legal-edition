-- V55 G0⑤：重新分发之后，以前那次分发的保管人名单留底。旧份额仍能打开换钥之前的事项，用了要记对人。
CREATE TABLE escrow_share_custody_old (
  tenant_id    text NOT NULL,
  private_hash text NOT NULL,
  share_no     text NOT NULL,
  holder       text NOT NULL,
  exported_at  text NOT NULL,
  PRIMARY KEY (tenant_id, private_hash, share_no, holder)
);
