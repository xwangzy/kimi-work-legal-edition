/**
 * V55 G0⑧：一条不变式——“某台设备、某个成员能做什么”只认律所根签发、且进了控制面设备目录的证书。
 * 对抗六条（方案 G0⑧ h 的原列）与正常路径三条，全部用真实控制面、真实中继与各自的内核；
 * 攻击者的位置：持有律所根私钥、能离线签任意证书，但不经控制面登记。
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, generateDeviceKeys, issueDeviceCertificate, signBytes, unwrapMatterKey, type DeviceCertificate } from "@zr-legal/keys";
import { openSegmentBody, parseSegment, scanSegments, sealSegment, writeSegment, type KeyRow, type SyncRow } from "@zr-legal/sync";
import { createKernel } from "../src/index.ts";
import { certInDirectory, directoryConflicts, ownStamp, unlistedDevices, upsertDirectoryDevice } from "../src/device-directory.ts";
import { noteTrustReports } from "../src/services/firm-duties.ts";
import { getDeviceKeys, getFirmRootPrivateKey } from "../src/devices.ts";
import { chainView, MEMBER_EVENTS_TABLE, writeEvent } from "../src/member-log.ts";
import { writeRecord } from "../src/services/work-records.ts";
import { TEAM_BASIS, importText, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudCp, type CloudCp } from "./cloud-cp.ts";
import { folderExport, folderImport } from "./directory-helper.ts";

const FIRM = "v55dir-firm";
const TID = `ten_${FIRM}`;
const usr = (s: string) => `usr_${FIRM}_${s}`;
const dev = (s: string) => `dev_${FIRM}_${s}`;
type K = { kernel: Awaited<ReturnType<typeof createKernel>>; dir: string; inv: (m: string, p?: any) => Promise<any> };
let cloud: CloudCp;
let kA: TestKernel;
let kB: K;
let kC: K;
let rootPrivate: string;

async function second(slug: string): Promise<K> {
  const ws = mkdtempSync(join(tmpdir(), `kwl-v55dir-${slug}-`));
  mkdirSync(join(ws, FIRM, "keys"), { recursive: true });
  copyFileSync(join(kA.dir, FIRM, "keys", "firm-root.json"), join(ws, FIRM, "keys", "firm-root.json"));
  const kernel = await createKernel({ dataDir: ws, firmSlug: FIRM, userSlug: slug, env: { ...process.env, ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off" } });
  return { kernel, dir: ws, inv: (m, p) => kernel.invoke(m, p) };
}

before(async () => {
  cloud = await startCloudCp({ tenant: TID, seats: 12 });
  kA = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_RELAY_SYNC_MS: "off" }, FIRM);
  await kA.inv("control_plane.sync");
  kB = await second("bob");
  kC = await second("carol");
  for (const k of [kB, kC, kA, kB, kC]) await k.inv("control_plane.sync");
  const { draft } = await kA.inv("firm_policy.create_draft", { kind: "policy", body: { max_mode: "default", auto_preauthorizations: [], fetch_allowlist_extra: [], l3a_standard_model: "deny", share_relay: "allow" } });
  await kA.inv("firm_policy.sign", { draft_id: draft.draft_id, expected_digest: draft.digest });
  await kA.inv("firm_policy.publish", { draft_id: draft.draft_id });
  await cloud.feed.refresh();
  for (const k of [kB, kC]) await k.inv("control_plane.sync");
  rootPrivate = getFirmRootPrivateKey(join(kA.dir, FIRM, "keys")).privateKeyPem;
});
after(async () => {
  for (const k of [kB, kC]) await k?.kernel.close().catch(() => {});
  await kA?.kernel.close();
  await cloud?.close();
});

const sync = async (...ks: (K | TestKernel)[]) => {
  for (const k of ks) await k.inv("relay.sync");
};
const newMatter = async (k: K | TestKernel, title: string): Promise<string> =>
  (await k.inv("matters.create", { title, stance: "原告", consent_status: "not_required", collab_scope: "team", share_basis: TEAM_BASIS })).matter.matter_id;

/** 离线签出的一台设备：律所根签名有效，从没进过控制面目录。 */
function forge(member: string, role = "lawyer", deviceId = `dev_forged_${randomUUID().slice(0, 8)}`) {
  const keys = generateDeviceKeys();
  const cert = issueDeviceCertificate(rootPrivate, {
    certId: `crt_${randomUUID()}`,
    memberId: member,
    deviceId,
    role,
    signPublicKeyPem: keys.signPublicKeyPem,
    encPublicKeyPem: keys.encPublicKeyPem,
    issuedAt: new Date(Date.now() - 60_000).toISOString(),
    expiresAt: new Date(Date.now() + 300 * 86400_000).toISOString(),
  } as never);
  return { deviceId, keys, cert };
}
type Signer = { deviceId: string; keys: { signPrivateKeyPem: string }; cert: DeviceCertificate };
const realDevice = (k: K | TestKernel): Signer => {
  const d = k.kernel.syncDeps().keyctx.device;
  return { deviceId: d.deviceId, keys: getDeviceKeys(join(k.dir, FIRM, "keys")), cert: d.cert };
};
/** 事项此刻的密钥（从持钥者电脑上取：攻击者自己就是在册成员）。 */
function matterKeyOf(k: K | TestKernel, m: string): { epoch: number; key: Uint8Array } {
  const d = k.kernel.syncDeps().keyctx.device;
  const r = k.kernel.db.get<{ epoch: number; wrapped_key: string }>(`SELECT epoch, wrapped_key FROM matter_keys WHERE matter_id = ? AND wrapped_for = ? ORDER BY epoch DESC LIMIT 1`, [m, d.deviceId])!;
  return { epoch: r.epoch, key: unwrapMatterKey(r.wrapped_key, d.keys.encPrivateKeyPem) };
}
/** 用改过的客户端封一段，放进一个新文件夹（介质），返回文件夹。 */
function seal(signer: Signer, m: string, mk: { epoch: number; key: Uint8Array }, rows: { t: string; pk: string; row: Record<string, unknown> }[], keyRows: KeyRow[] = [], directory?: { version: number; digest: string }): { share: string; sid: string } {
  const share = mkdtempSync(join(tmpdir(), "kwl-v55dir-share-"));
  const sid = `seg_${signer.deviceId}_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`;
  const sealed = sealSegment({
    header: { segment_id: sid, device_id: signer.deviceId, matter_id: m, from_lamport: 1, to_lamport: 1, key_epoch: mk.epoch, event_count: rows.length, created_at: new Date().toISOString(), device_cert_json: JSON.stringify(signer.cert), ...(directory ? { directory } : {}) },
    keyRows,
    rows: rows.map((r) => ({ ...r, src_device: signer.deviceId, src_lamport: 9_000_000 })) as SyncRow[],
    matterKey: mk.key,
    signer: signer.keys.signPrivateKeyPem,
  });
  writeSegment(share, TID, signer.deviceId, sid, sealed);
  return { share, sid };
}
const deviceRowOf = (c: DeviceCertificate, over: Record<string, unknown> = {}) => ({
  device_id: c.deviceId,
  tenant_id: TID,
  member_id: c.memberId,
  role: c.role,
  sign_pub_pem: c.signPublicKeyPem,
  enc_pub_pem: c.encPublicKeyPem,
  cert_json: JSON.stringify(c),
  status: "active",
  revoked_at: null,
  key_epoch_at_issue: 1,
  ...over,
});
const wraps = (k: K | TestKernel, m: string) => [...new Set(k.kernel.db.all<{ wrapped_for: string }>(`SELECT wrapped_for FROM matter_keys WHERE matter_id = ?`, [m]).map((r) => r.wrapped_for))].sort();
const membersOf = (k: K | TestKernel, m: string) => k.kernel.db.all<{ user_id: string }>(`SELECT user_id FROM matter_members WHERE matter_id = ? AND removed_at IS NULL ORDER BY user_id`, [m]).map((r) => r.user_id);
const audits = (k: K | TestKernel, action: string) => k.kernel.db.all<{ object_id: string }>(`SELECT object_id FROM audit_events WHERE action = ?`, [action]).map((r) => r.object_id);
const chainDeps = (k: K | TestKernel) => k.kernel.syncDeps() as never;

test("对抗①：目录外另签的设备拿不到包裹——段延后不收、设备行就算塞进设备表，补包裹、加人、轮换都不包给它，并告警", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗一");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  const x = forge(usr("carol"));
  const { share, sid } = seal(x, m, matterKeyOf(kB, m), [{ t: "devices", pk: x.deviceId, row: deviceRowOf(x.cert) }]);
  const r = await folderImport(kB, { share_dir: share });
  assert.deepEqual(r.dispositions.map((d) => [d.segment_id, d.outcome]), [[sid, "deferred"]]);
  assert.equal(kB.kernel.db.get(`SELECT 1 AS x FROM devices WHERE device_id = ?`, [x.deviceId]), undefined);
  assert.ok(unlistedDevices(kB.kernel.db, TID).some((d) => d.device_id === x.deviceId && d.member_id === usr("carol")));
  assert.ok(audits(kB, "device.unlisted_seen").includes(x.deviceId));
  // 退一步：设备行已经在设备表里（例如升级之前收下的）——选设备仍只看目录表
  const dr = deviceRowOf(x.cert);
  kB.kernel.db.run(`INSERT INTO devices (${Object.keys(dr).join(",")}) VALUES (${Object.keys(dr).map(() => "?").join(",")})`, Object.values(dr));
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("test-lawyer") });
  await kB.inv("matters.members.remove", { matter_id: m, user_id: usr("test-lawyer") });
  await sync(kB, kB);
  assert.ok(chainView(chainDeps(kB), m).maxEpoch >= 2, "移出触发了轮换");
  assert.deepEqual(wraps(kB, m).filter((d) => d !== "recovery"), [dev("bob"), dev("carol"), dev("test-lawyer")].sort());
  assert.ok(!wraps(kB, m).includes(x.deviceId));
});

test("对抗②：在册设备发来的设备行换掉自己的加密公钥——不收、记告警，包裹仍用目录里的那把", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗二");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  const real = realDevice(kC);
  const other = generateDeviceKeys();
  const before = kB.kernel.db.get<{ enc_pub_pem: string }>(`SELECT enc_pub_pem FROM devices WHERE device_id = ?`, [real.deviceId])!.enc_pub_pem;
  // 行里换公钥；连证书也一并用根私钥重签的变体同样不收
  const resigned = issueDeviceCertificate(rootPrivate, { ...(({ signature: _s, ...c }) => c)(real.cert as DeviceCertificate & { signature: string }), certId: `crt_${randomUUID()}`, encPublicKeyPem: other.encPublicKeyPem } as never);
  for (const row of [deviceRowOf(real.cert, { enc_pub_pem: other.encPublicKeyPem }), deviceRowOf(resigned)]) {
    const { share } = seal(real, m, matterKeyOf(kB, m), [{ t: "devices", pk: real.deviceId, row }]);
    await folderImport(kB, { share_dir: share });
  }
  // 段头也换成重签的证书：公钥不同，不在目录里——整段延后
  const { share: s3 } = seal({ ...real, cert: resigned }, m, matterKeyOf(kB, m), [{ t: "devices", pk: real.deviceId, row: deviceRowOf(resigned) }]);
  assert.equal((await folderImport(kB, { share_dir: s3 })).dispositions[0]!.outcome, "deferred");
  assert.equal(kB.kernel.db.get<{ enc_pub_pem: string }>(`SELECT enc_pub_pem FROM devices WHERE device_id = ?`, [real.deviceId])!.enc_pub_pem, before);
  assert.ok(kB.kernel.db.get(`SELECT 1 AS x FROM sync_conflicts WHERE kind = 'device_row_invalid' AND detail LIKE '%enc_key%' AND detail LIKE ?`, [`%${real.deviceId}%`]));
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("test-lawyer") });
  await kB.inv("matters.members.remove", { matter_id: m, user_id: usr("test-lawyer") });
  const w = kB.kernel.db.get<{ wrapped_key: string }>(`SELECT wrapped_key FROM matter_keys WHERE matter_id = ? AND wrapped_for = ? ORDER BY epoch DESC LIMIT 1`, [m, real.deviceId])!;
  assert.ok(unwrapMatterKey(w.wrapped_key, kC.kernel.syncDeps().keyctx.device.keys.encPrivateKeyPem), "新纪元仍包给目录里的公钥");
  assert.throws(() => unwrapMatterKey(w.wrapped_key, other.encPrivateKeyPem));
});

test("对抗③：把自己的设备行改挂到合伙人名下、或自报更高的角色——不收、记告警；给合伙人加事项时这台设备拿不到包裹", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗三");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  const real = realDevice(kC);
  for (const over of [{ member_id: usr("test-lawyer") }, { role: "partner" }, { tenant_id: "ten_other" }]) {
    const { share } = seal(real, m, matterKeyOf(kB, m), [{ t: "devices", pk: real.deviceId, row: deviceRowOf(real.cert, over) }]);
    await folderImport(kB, { share_dir: share });
  }
  const row = kB.kernel.db.get<{ member_id: string; role: string }>(`SELECT member_id, role FROM devices WHERE device_id = ?`, [real.deviceId])!;
  assert.deepEqual([row.member_id, row.role], [usr("carol"), real.cert.role]);
  for (const why of ["member", "role"]) assert.ok(kB.kernel.db.get(`SELECT 1 AS x FROM sync_conflicts WHERE kind = 'device_row_invalid' AND detail LIKE ?`, [`%"why":"${why}"%`]), why);
  // 就算设备表已被改挂（升级之前收下的），新事项只加合伙人：卡萝的电脑也拿不到
  kB.kernel.db.run(`UPDATE devices SET member_id = ? WHERE device_id = ?`, [usr("test-lawyer"), real.deviceId]);
  try {
    const m2 = await newMatter(kB, "只加合伙人");
    await kB.inv("matters.members.add", { matter_id: m2, user_id: usr("test-lawyer") });
    await sync(kB);
    assert.deepEqual(wraps(kB, m2).filter((d) => d !== "recovery"), [dev("bob"), dev("test-lawyer")].sort());
  } finally {
    kB.kernel.db.run(`UPDATE devices SET member_id = ? WHERE device_id = ?`, [usr("carol"), real.deviceId]);
  }
});

test("对抗④：根私钥离线签一张冒充负责人的证书写“加人”事件——事件待定、人不进成员表、密钥不补包；目录更新后仍不成立且不再拦发出，只留告警", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗四");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  await sync(kB, kC, kC);
  const x = forge(usr("bob"));
  // 在卡萝的库里用伪造的设备写这条事件，取出行后删掉；由卡萝（在册设备）的段带给鲍勃——这正是“同所他人转发”的路径
  const { db } = kC.kernel;
  const keyctx = { ...kC.kernel.syncDeps().keyctx, device: { ...kC.kernel.syncDeps().keyctx.device, deviceId: x.deviceId, cert: x.cert, signer: forgedSigner(x.keys.signPrivateKeyPem) } };
  let row: Record<string, unknown> | undefined;
  assert.throws(() => writeEvent({ ...kC.kernel.syncDeps(), keyctx } as never, m, "member", { user: usr("test-lawyer"), role: "owner" }), "卡萝自己的电脑上也不成立");
  row = forgedEvent(kC, m, x, "member", { user: usr("test-lawyer"), role: "owner" });
  assert.equal(db.get(`SELECT 1 AS x FROM member_events WHERE event_id = ?`, [row.event_id]), undefined);
  const { share } = seal(realDevice(kC), m, matterKeyOf(kB, m), [{ t: MEMBER_EVENTS_TABLE, pk: String(row.event_id), row }]);
  const r = await folderImport(kB, { share_dir: share });
  assert.equal(r.dispositions[0]!.outcome, "applied", "转发者在册：段照收，事件存下但不生效");
  const v = chainView(chainDeps(kB), m);
  assert.deepEqual(v.status.get(String(row.event_id)), { s: "pending", why: "author_unlisted" });
  assert.deepEqual(membersOf(kB, m), [usr("bob"), usr("carol")]);
  assert.ok(!wraps(kB, m).includes(dev("test-lawyer")));
  // 目录还没来得及说话：失败即关闭，先停发
  assert.ok(kB.kernel.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'chain_pending'`, [m]));
  // 真负责人照常能移人、加人（伪造的事件不进链头）
  // 目录更新过（签发晚于收到）仍没有这台设备：不再拦
  kB.kernel.db.run(`UPDATE member_events SET received_at = ? WHERE event_id = ?`, [new Date(Date.now() - 3600_000).toISOString(), row.event_id]);
  kB.kernel.db.run(`UPDATE device_directory_state SET rev = rev + 1`); // 视图按版本记忆：直接改库要让它重算
  await kB.inv("control_plane.sync");
  await sync(kB, kB);
  assert.equal(kB.kernel.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'chain_pending'`, [m]), undefined);
  assert.deepEqual(membersOf(kB, m), [usr("bob"), usr("carol")]);
  assert.ok(!wraps(kB, m).includes(dev("test-lawyer")));
  assert.equal(chainView(chainDeps(kB), m).status.get(String(row.event_id))!.s, "pending");
  await importText(kB.inv, m, "照常发出.txt", "材料");
  await sync(kB, kC);
  assert.equal(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).length, 1, "伪造一条事件不能让事项停发");
  // 这台电脑后来被登记进了目录：那条改动跟着生效——要让风控知道，而且只报一次
  const late = () => kB.kernel.db.all<{ event_id: string; effective_at: string | null }>(`SELECT event_id, effective_at FROM chain_late_events WHERE matter_id = ?`, [m]);
  assert.deepEqual(late().map((e) => [e.event_id, e.effective_at]), [[row.event_id, null]]);
  upsertDirectoryDevice(kB.kernel.db, TID, x.cert, { trust: "firm_root", source: "directory", status: "active", version: 999, at: new Date().toISOString() });
  kB.kernel.db.run(`UPDATE device_directory_state SET rev = rev + 1`);
  await sync(kB);
  assert.ok(membersOf(kB, m).includes(usr("test-lawyer")), "前提：事件生效了");
  assert.ok(late()[0]!.effective_at);
  noteTrustReports(kB.kernel.db, TID);
  noteTrustReports(kB.kernel.db, TID);
  const sent = kB.kernel.db.all<{ body_json: string }>(`SELECT body_json FROM cp_outbox WHERE kind = 'late_event'`);
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(sent[0]!.body_json).events[0]).sort(), ["author", "author_device", "effective_at", "event_id", "kind", "matter_id", "received_at"]);
  assert.ok(!sent[0]!.body_json.includes("对抗四"));
});

test("各台电脑彼此比对设备目录：段头带版本与摘要、随段签名；同一版本摘要不同即告警并报给风控，不停用任何人", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "比对目录");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  for (const k of [kB, kC]) await k.inv("control_plane.sync");
  await importText(kB.inv, m, "一.txt", "材料");
  await sync(kB, kC, kC);
  const mine = ownStamp(kB.kernel.db, TID).directory!;
  assert.deepEqual(ownStamp(kC.kernel.db, TID).directory, mine, "同一版目录，两台电脑算出来一样");
  assert.deepEqual(directoryConflicts(kB.kernel.db, TID), []);
  assert.deepEqual((await kB.inv("devices.unlisted")).conflicts, []);
  // 卡萝的电脑收到的是另一份
  const theirs = "ab".repeat(32);
  const { share } = seal(realDevice(kC), m, matterKeyOf(kB, m), [], [], { version: mine.version, digest: theirs });
  await folderImport(kB, { share_dir: share });
  const c = directoryConflicts(kB.kernel.db, TID);
  assert.deepEqual(c.map((y) => [y.version, y.mine, y.theirs, y.peer_device]), [[mine.version, mine.digest, theirs, dev("carol")]]);
  assert.match((await kB.inv("devices.unlisted")).conflicts[0].text, /收到的本所设备目录，和这台电脑的不一样/);
  noteTrustReports(kB.kernel.db, TID);
  noteTrustReports(kB.kernel.db, TID);
  assert.equal(kB.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM cp_outbox WHERE kind = 'directory_conflict'`)!.n, 1);
  await importText(kB.inv, m, "二.txt", "照常能写");
  await sync(kB, kC);
  assert.equal(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).length, 2, "只告警：不停发、不停用");
});

test("对抗⑤：冒名签发与冒名第二人确认——离线冒负责人之名写的记录不计入", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗五");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  await sync(kB, kC, kC);
  const x = forge(usr("bob"));
  const deps = kC.kernel.syncDeps();
  const forgedDeps = { ...deps, keyctx: { ...deps.keyctx, device: { ...deps.keyctx.device, deviceId: x.deviceId, cert: x.cert, signer: forgedSigner(x.keys.signPrivateKeyPem) } } };
  const recs: Record<string, unknown>[] = [];
  for (const [kind, subjectId, body] of [
    ["signoff.confirm", "av_forged", { item: "quote:1", state: "ok", action: "confirm" }],
    ["deadline.close", "dl_forged", { status: "done" }],
  ] as const) {
    const rec = writeRecord(forgedDeps as never, { matterId: m, kind, subjectId, author: usr("bob"), body });
    recs.push(kC.kernel.db.get<Record<string, unknown>>(`SELECT * FROM work_records WHERE record_id = ?`, [rec.record_id])!);
    kC.kernel.db.run(`DELETE FROM work_records WHERE record_id = ?`, [rec.record_id]);
  }
  const { share, sid } = seal(realDevice(kC), m, matterKeyOf(kB, m), recs.map((row) => ({ t: "work_records", pk: String(row.record_id), row })));
  // 目录还没机会说话：整段延后
  assert.equal((await folderImport(kB, { share_dir: share })).dispositions[0]!.outcome, "deferred");
  // 目录已经看过仍没有：段里其余内容照收，这两条拒收
  agedDirectory(kB);
  const r = await folderImport(kB, { share_dir: share });
  assert.deepEqual(r.dispositions.map((d) => [d.segment_id, d.outcome]), [[sid, "applied"]]);
  for (const row of recs) assert.equal(kB.kernel.db.get(`SELECT 1 AS x FROM work_records WHERE record_id = ?`, [row.record_id]), undefined, String(row.kind));
  assert.ok(audits(kB, "device.unlisted_seen").includes(x.deviceId));
});

test("对抗⑥：没有成员链的首同步段不收（原来会按第 11 批成员行引导）；共享文件夹同步与所内节点授权不提供", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "对抗六");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  const s0 = mkdtempSync(join(tmpdir(), "kwl-v55dir-s0-"));
  await folderExport(kB, { share_dir: s0, matter_id: m });
  const seg = parseSegment(scanSegments(s0, TID).candidates[0]!.content)!;
  const mk = matterKeyOf(kB, m);
  const rows = openSegmentBody(seg, mk.key).filter((r) => r.t !== MEMBER_EVENTS_TABLE);
  const { share } = seal(realDevice(kB), m, mk, rows as never, seg.key_rows ?? []);
  const r = await folderImport(kC, { share_dir: share });
  assert.equal(r.dispositions[0]!.outcome, "deferred");
  assert.equal(kC.kernel.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [m]), undefined, "事项没有引导进来");
  assert.equal(kC.kernel.db.get(`SELECT 1 AS x FROM matter_keys WHERE matter_id = ?`, [m]), undefined);
  // 反向对照：同一份内容带着链就收
  assert.equal((await folderImport(kC, { share_dir: s0 })).dispositions[0]!.outcome, "applied");
  for (const call of [kB.inv("sync.export", { share_dir: s0 }), kB.inv("sync.import", { share_dir: s0 })]) await assert.rejects(call, (e: any) => e.code === "forbidden" && e.detail?.reason === "folder_sync_disabled");
  await assert.rejects(kB.inv("matters.node_authorize", { matter_id: m }), (e: any) => e.code === "forbidden" && e.detail?.reason === "node_not_listed");
});

test("正常①：目录滞后到达——同事新电脑发来的段先留着、它写的成员事件先待定，目录到了即全部生效；事件不丢、已有成员与内容不动", { timeout: 180_000 }, async () => {
  const kE = await second("erin");
  try {
    for (const k of [kE, kE]) await k.inv("control_plane.sync");
    await cloud.feed.refresh();
    // 艾琳的电脑刚登记，卡萝的目录还停在这之前
    const m = await newMatter(kE, "目录滞后");
    await kE.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
    await importText(kE.inv, m, "第一份.txt", "一");
    await sync(kE, kC, kC);
    assert.equal(certInDirectory(kC.kernel.db, TID, kE.kernel.syncDeps().keyctx.device.cert), false, "前提：卡萝的目录里没有艾琳的电脑");
    assert.equal(kC.kernel.db.get(`SELECT 1 AS x FROM matters WHERE matter_id = ?`, [m]), undefined);
    assert.ok(unlistedDevices(kC.kernel.db, TID).some((d) => d.device_id === dev("erin")));
    await kC.inv("control_plane.sync");
    await sync(kC, kC);
    assert.deepEqual(membersOf(kC, m), [usr("carol"), usr("erin")], "留着的段在目录到了之后收下，不用对方重发");
    assert.deepEqual(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).map((d) => d.filename), ["第一份.txt"]);
    assert.ok(!unlistedDevices(kC.kernel.db, TID).some((d) => d.device_id === dev("erin")), "进了目录即不再列为“目录里没有的电脑”");
    // 已有事项：把卡萝的目录退回到艾琳登记之前，艾琳再加人、加材料
    kC.kernel.db.run(`DELETE FROM device_directory WHERE device_id = ?`, [dev("erin")]);
    kC.kernel.db.run(`UPDATE device_directory_state SET applied_at = NULL, directory_issued_at = ?, rev = rev + 1 WHERE tenant_id = ?`, [new Date(Date.now() - 3600_000).toISOString(), TID]);
    await kE.inv("matters.members.add", { matter_id: m, user_id: usr("bob") });
    await importText(kE.inv, m, "第二份.txt", "二");
    await sync(kE, kC, kC);
    assert.ok([...chainView(chainDeps(kC), m).status.values()].some((x) => x.s === "pending" && x.why === "author_unlisted") || !membersOf(kC, m).includes(usr("bob")));
    assert.deepEqual(membersOf(kC, m), [usr("carol"), usr("erin")], "待定期间没有人被移出");
    assert.deepEqual(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).map((d) => d.filename), ["第一份.txt"], "已有内容不受影响");
    await kC.inv("control_plane.sync");
    await sync(kC, kC);
    assert.deepEqual(membersOf(kC, m), [usr("bob"), usr("carol"), usr("erin")]);
    assert.deepEqual(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).map((d) => d.filename).sort(), ["第一份.txt", "第二份.txt"].sort());
    assert.ok([...chainView(chainDeps(kC), m).status.values()].every((x) => x.s === "valid"), "没有丢下的待定事件");
    assert.equal(kC.kernel.db.get(`SELECT 1 AS x FROM sync_alerts WHERE matter_id = ? AND kind = 'chain_pending'`, [m]), undefined);
  } finally {
    await kE.kernel.close();
  }
});

test("正常②：目录过期、控制面不可用——按最后一次有效内容使用：已承认的事件不失效，已登记的设备照常收新密钥", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "目录过期");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  await sync(kB, kC, kC);
  const past = new Date(Date.now() - 86400_000).toISOString();
  const saved = kB.kernel.db.get<{ body_json: string }>(`SELECT body_json FROM cp_documents WHERE tenant_id = ? AND kind = 'directory'`, [TID])!.body_json;
  cloud.setControlPlaneAvailable(false);
  try {
    kB.kernel.db.run(`UPDATE cp_documents SET body_json = ? WHERE tenant_id = ? AND kind = 'directory'`, [JSON.stringify({ ...JSON.parse(saved), expires_at: past }), TID]);
    kB.kernel.db.run(`UPDATE device_directory_state SET directory_expires_at = ?, rev = rev + 1 WHERE tenant_id = ?`, [past, TID]);
    assert.ok([...chainView(chainDeps(kB), m).status.values()].every((s) => s.s === "valid"));
    assert.deepEqual(membersOf(kB, m), [usr("bob"), usr("carol")]);
    await kB.inv("matters.members.add", { matter_id: m, user_id: usr("test-lawyer") });
    assert.ok(wraps(kB, m).includes(dev("test-lawyer")));
  } finally {
    cloud.setControlPlaneAvailable(true);
    kB.kernel.db.run(`UPDATE cp_documents SET body_json = ? WHERE tenant_id = ? AND kind = 'directory'`, [saved, TID]);
  }
});

test("正常③：证书续签（换编号、不换钥）之后验旧事件——不丢事件、不换出成员、不擦数据", { timeout: 180_000 }, async () => {
  const m = await newMatter(kB, "证书续签");
  await kB.inv("matters.members.add", { matter_id: m, user_id: usr("carol") });
  await importText(kB.inv, m, "旧证书时的材料.txt", "旧");
  await sync(kB, kC, kC);
  const old = kB.kernel.syncDeps().keyctx.device.cert;
  const renewed = issueDeviceCertificate(rootPrivate, { ...(({ signature: _s, ...c }) => c)(old as DeviceCertificate & { signature: string }), certId: `crt_${randomUUID()}`, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 365 * 86400_000).toISOString() } as never);
  // 走真实登记：控制面收下同一编号、同一密钥的新证书，目录随之换成新证书编号
  const reg = await cloud.deviceCall(TID, { cert: renewed, signPrivateKeyPem: realDevice(kB).keys.signPrivateKeyPem }, "POST", "/v1/devices/register", { tid: TID, cert: renewed });
  assert.ok(reg.status < 300, JSON.stringify(reg));
  await kC.inv("control_plane.sync");
  assert.equal(kC.kernel.db.get<{ cert_id: string }>(`SELECT cert_id FROM device_directory WHERE device_id = ? AND is_current = 1`, [old.deviceId])!.cert_id, (renewed as { certId: string }).certId);
  assert.ok(certInDirectory(kC.kernel.db, TID, old), "旧证书代表的同一台设备仍算进过目录");
  assert.ok([...chainView(chainDeps(kC), m).status.values()].every((s) => s.s === "valid"));
  assert.deepEqual(membersOf(kC, m), [usr("bob"), usr("carol")]);
  assert.equal(((await kC.inv("matters.get", { matter_id: m })).documents as any[]).length, 1);
});

// ─── 攻击者的工具 ───

function forgedSigner(priv: string) {
  return { signSync: (b: Uint8Array) => signBytes(priv, Buffer.from(b)), sign: async (b: Uint8Array) => signBytes(priv, Buffer.from(b)) };
}
/** 直接按格式写一条成员事件（不经本机的成立核验）。 */
function forgedEvent(k: K | TestKernel, m: string, x: ReturnType<typeof forge>, kind: string, body: Record<string, unknown>): Record<string, unknown> {
  const v = chainView(chainDeps(k), m);
  const prev = [...v.heads].sort();
  const p = { v: v.events.get(prev[0]!)!.p.v, tenant: TID, matter_id: m, kind, prev, lamport: Math.max(...prev.map((id) => v.events.get(id)!.p.lamport)) + 1, author_device: x.deviceId, at: new Date().toISOString(), body };
  const payload = canonicalJson(p);
  const id = createHash("sha256").update(payload).digest("hex");
  return { event_id: id, matter_id: m, payload, sig: signBytes(x.keys.signPrivateKeyPem, Buffer.from(`${p.v}\n${id}`)), author_cert: JSON.stringify(x.cert), author_member: x.cert.memberId, author_device: x.deviceId, received_at: new Date().toISOString() };
}
/** 目录的签发时刻晚于本机收下那一段的时刻（等于“之后又来过一次目录，仍没有这台设备”）。 */
function agedDirectory(k: K | TestKernel): void {
  k.kernel.db.run(`UPDATE device_directory_state SET directory_issued_at = ? WHERE tenant_id = ?`, [new Date(Date.now() + 3600_000).toISOString(), TID]);
}
