/** V55 G0⑤：恢复份额没有交给保管人之前，本所任何一台电脑都不建团队事项（真实控制面，开通电脑报、治理文件带下去）。 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-escrow-firmwide-secret-01234567";
process.env.ZR_ESCROW_GATE = "on";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TEAM_BASIS } from "./helpers.ts";
import { TeamCloud, call, type Member } from "./team-cloud.ts";

let t: TeamCloud;
let mate: Member;
before(async () => {
  t = await TeamCloud.start("v55ef");
  mate = await t.join("yi", "律师乙");
});
after(async () => t?.close());
const team = (m: Member) => call(m.k, "matters.create", { title: "团队事项（虚构）", stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS });
const refused = (e: any) => (assert.equal(e?.detail?.reason, "escrow_not_distributed", `${e?.code} ${e?.message}`), true);

test("没分发：两台电脑都不建，说法各对各的；分发之后都能建；个人事项一直能建", { timeout: 600_000 }, async () => {
  await t.syncAll(t.admin, mate);
  await t.syncAll(t.admin, mate);
  assert.equal(t.tenant.governance.escrow_custody?.state, "pending");
  await assert.rejects(team(t.admin), refused);
  await assert.rejects(team(mate), (e: any) => refused(e) && /找本所管理员/.test(e.message));
  assert.ok((await call(mate.k, "matters.create", { title: "自己的（虚构）", stance: "原告", consent_status: "not_required" })).matter.matter_id);
  // 同事的电脑报不了这一项
  assert.equal(mate.k.db.get(`SELECT 1 AS x FROM cp_outbox WHERE dedupe_key LIKE 'custody:%'`), undefined);

  const who = ["甲", "乙", "丙", "丁", "保管箱"];
  const usb = who.map((_, i) => mkdtempSync(join(tmpdir(), `kwl-ef${i}-`)));
  await call(t.admin.k, "escrow.begin", { holders: who });
  for (let i = 0; i < 5; i++) await call(t.admin.k, "escrow.export_share", { share_no: i + 1, holder: who[i], dir: usb[i] });
  for (const i of [0, 1, 2]) await call(t.admin.k, "escrow.verify_share", { path: usb[i] });
  for (let i = 0; i < 5; i++) await call(t.admin.k, "escrow.acknowledge", { share_no: i + 1, holder: who[i] });
  await call(t.admin.k, "escrow.finish", { os_backup: "none" });
  await t.syncAll(t.admin, mate);
  await t.syncAll(t.admin, mate);
  assert.equal(t.tenant.governance.escrow_custody?.state, "settled");
  assert.ok((await team(mate)).matter.matter_id);
  assert.equal(t.admin.k.db.all(`SELECT 1 AS x FROM cp_outbox WHERE dedupe_key LIKE 'custody:%'`).length, 2, "状态没变不重复报");
});
