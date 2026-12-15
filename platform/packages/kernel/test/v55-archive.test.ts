/**
 * V55 恢复第 8 项：签发后另存到律所指定的文件夹。真文件系统：不覆盖、重名另取名、写后读回核对、文件夹不在不代建、网络盘不回应限时、
 * 只看的成员与没签发的不许存、两种版本各自成败、存过的不重复存。人名、公司名全部虚构。
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocx, projectDocx } from "@zr-legal/docx-engine";
import { policyRelaxations, strictestTemplate, validatePolicyBody } from "@zr-legal/firm-trust";
import { makeKernel, type TestKernel } from "./helpers.ts";
import { newMatter, putArtifact } from "./v55-helpers.ts";
import { ArchiveError, checkFolder, folderSegments, putCopy, safeSegment } from "../src/services/archive-copy.ts";

const temps: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), "kwl-archive-"));
  temps.push(d);
  return d;
};
const code = (c: string) => (e: unknown) => e instanceof ArchiveError && e.code === c;
const b = (s: string): Buffer => Buffer.from(s);
const left = (dir: string): string[] => readdirSync(dir).filter((x) => x.endsWith(".part"));
const root = typeof process.getuid === "function" && process.getuid() === 0;

let k: TestKernel;
before(async () => {
  k = await makeKernel({ ZR_FIRM_ARCHIVE_LAYOUT: "year_matter" }, "archive-firm");
});
after(async () => {
  await k.kernel.close();
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

test("写一份：不覆盖别人的文件，重名另取名，内容一样不再存，写完没有临时文件", async () => {
  const dir = tmp();
  const at = { dir, appData: "/nonexistent-app", segments: ["甲公司案", "对外版"], filename: "答辩状.docx" };
  mkdirSync(join(dir, "甲公司案", "对外版"), { recursive: true });
  writeFileSync(join(dir, "甲公司案", "对外版", "答辩状.docx"), "别人放的");
  const one = await putCopy({ ...at, bytes: b("第一稿") });
  assert.equal(one.rel, join("甲公司案", "对外版", "答辩状（2）.docx"));
  assert.equal(one.sha256, createHash("sha256").update("第一稿").digest("hex"));
  assert.equal(readFileSync(join(dir, "甲公司案", "对外版", "答辩状.docx"), "utf8"), "别人放的");
  assert.deepEqual(await putCopy({ ...at, bytes: b("第一稿") }), { ...one, same: true });
  assert.equal((await putCopy({ ...at, bytes: b("第二稿") })).rel, join("甲公司案", "对外版", "答辩状（3）.docx"));
  assert.deepEqual(left(join(dir, "甲公司案", "对外版")), []);
  if (process.platform !== "win32") assert.notEqual(statSync(join(dir, one.rel)).mode & 0o044, 0, "放在律所文件夹里的文件同事要能打开");
  // 不支持硬链接的盘：改走带“已存在就失败”的复制，照样不覆盖
  const noLink = async (): Promise<never> => { throw Object.assign(new Error("x"), { code: "ENOTSUP" }); };
  assert.equal((await putCopy({ ...at, bytes: b("第四稿"), fs: { link: noLink } })).rel, join("甲公司案", "对外版", "答辩状（4）.docx"));
});

test("写不成的各种情形：说得出原因，不留半个文件，也不代建不在的文件夹", async () => {
  const dir = tmp();
  const at = { appData: "/nonexistent-app", segments: ["案"], filename: "函.docx", bytes: b("x") };
  const gone = join(dir, "没接上的网络盘");
  await assert.rejects(putCopy({ ...at, dir: gone }), code("dir_missing"));
  assert.equal(existsSync(gone), false);
  await assert.rejects(checkFolder(gone, "/nonexistent-app"), code("dir_missing"));
  // 应用自己的数据目录、相对路径
  await assert.rejects(putCopy({ ...at, dir, appData: dir }), code("bad_path"));
  await assert.rejects(checkFolder("共享盘", "/nonexistent-app"), code("bad_path"));
  // 中间一层被换成链接：不跟出去
  const other = tmp();
  symlinkSync(other, join(dir, "案"), "junction");
  await assert.rejects(putCopy({ ...at, dir }), code("bad_path"));
  assert.deepEqual(readdirSync(other), []);
  rmSync(join(dir, "案"));
  // 读回来对不上：删掉刚写的
  await assert.rejects(putCopy({ ...at, dir, fs: { readFile: (async () => b("坏的")) as any } }), code("changed"));
  assert.deepEqual(readdirSync(join(dir, "案")), []);
  // 没有权限
  if (process.platform !== "win32" && !root) {
    chmodSync(join(dir, "案"), 0o500);
    await assert.rejects(putCopy({ ...at, dir }), code("no_permission"));
    chmodSync(join(dir, "案"), 0o700);
  }
  // 网络盘不回应：到点就说，迟到的那一步不再落位
  let go: () => void = () => {};
  const hang = new Promise<void>((r) => (go = r));
  const slow = (async (...a: [string]) => (await hang, readFileSync(a[0]))) as any;
  writeFileSync(join(dir, "案", "函.docx"), "y");
  await assert.rejects(putCopy({ ...at, dir, ms: 80, fs: { readFile: slow } }), code("timeout"));
  go();
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(readdirSync(join(dir, "案")), ["函.docx"]);
  assert.equal(readFileSync(join(dir, "案", "函.docx"), "utf8"), "y");
});

test("文件夹怎么分、名字怎么取；律所只能从几种里建议，不算放宽", () => {
  const t = "甲/乙:合同*纠纷 ";
  assert.deepEqual(folderSegments("matter", t, "2026-12-16", "external"), ["甲_乙_合同_纠纷", "对外版"]);
  assert.deepEqual(folderSegments("matter_month", t, "2026-12-16", "internal"), ["甲_乙_合同_纠纷", "2026-12", "内部稿"]);
  assert.deepEqual(folderSegments("year_matter", t, "2026-12-16", "external"), ["2026", "甲_乙_合同_纠纷", "对外版"]);
  assert.deepEqual(folderSegments("flat", t, "2026-12-16", "external"), ["对外版"]);
  assert.equal(safeSegment("..\\..\\etc"), "_.._etc");
  assert.equal(safeSegment("CON"), "_CON");
  assert.equal(safeSegment("结尾有点. "), "结尾有点");
  assert.equal(safeSegment("…/"), "…_");
  assert.equal(safeSegment(" . "), "未命名");
  const body = { ...strictestTemplate(), archive_layout: "flat" as const };
  assert.equal(validatePolicyBody(body).ok, true);
  assert.deepEqual(policyRelaxations(body), []);
  assert.equal(validatePolicyBody({ ...body, archive_layout: "../x" }).ok, false);
  assert.deepEqual(policyRelaxations({ ...strictestTemplate(), dictation: "on" }), ["dictation:on"]);
});

const signed = async (): Promise<{ m: string; a: string }> => {
  const id = k.kernel.identity;
  const m = await newMatter(k, { title: "甲公司货款催收（虚构）" });
  const a = putArtifact(k, m, createDocx("催款函", [{ heading: "事由", paragraphs: ["请贵公司于收函后七日内付清货款。"] }]), { tenant: id.tenantId, user: id.userId, filename: "催款函.docx" });
  return { m, a };
};
const sign = async (a: string): Promise<void> => {
  const art = k.kernel.db.get<any>(`SELECT sha256 FROM artifact_versions WHERE artifact_version_id = ?`, [a]);
  await k.inv("review.submit", { artifact_version_id: a });
  const v = await k.inv("signoff.view", { artifact_version_id: a });
  for (const c of v.confirm) await k.inv("signoff.confirm", { artifact_version_id: a, item: c.item, state: c.state, action: "confirm" });
  const w = await k.inv("signoff.view", { artifact_version_id: a });
  assert.deepEqual(w.blockers, []);
  await k.inv("review.approve", { artifact_version_id: a, decision: "approved", expected_sha256: art.sha256 });
};

test("接口：没签发、没选文件夹都拦；签发后两种版本各存一份，再点不重复，被改过的不覆盖；进审计、随事项删除记录", { timeout: 60_000 }, async () => {
  const { m, a } = await signed();
  const dir = tmp();
  await assert.rejects(k.inv("archive.set", { layout: "flat" }), (e: any) => e.detail?.reason === "no_dir");
  await assert.rejects(k.inv("archive.set", { dir: join(dir, "没有") }), /找不到那个文件夹/);
  await assert.rejects(k.inv("archive.set", { dir: k.dir }), /不能用/);
  assert.equal((await k.inv("archive.check")).code, "no_dir");
  let s = await k.inv("archive.set", { dir });
  assert.equal(s.effective, "year_matter", "没自己选分法：按律所建议");
  assert.equal(s.auto, false);
  assert.match(s.sample, /^\d{4} . 甲公司与乙公司买卖合同纠纷 . 对外版$/);
  await assert.rejects(k.inv("archive.set", { layout: "../x" }), /没有这种/);
  s = await k.inv("archive.set", { layout: "matter", auto: true });
  assert.deepEqual([s.dir !== null, s.effective, s.auto], [true, "matter", true]);
  assert.equal((await k.inv("archive.check")).ok, true);
  await assert.rejects(k.inv("archive.save", { artifact_version_id: a }), /签发之后/);
  await sign(a);
  const at = join(dir, "甲公司货款催收（虚构）");
  const r = await k.inv("archive.save", { artifact_version_id: a });
  assert.deepEqual(r.results.map((x: any) => [x.form, x.state]), [["internal", "saved"], ["external", "saved"]], JSON.stringify(r.results));
  const files = r.results.map((x: any) => readFileSync(join(dir, x.where)));
  assert.match(projectDocx(files[0]).blocks.map((x: any) => x.text).join("\n"), /七日内付清/);
  assert.notDeepEqual(files[0], files[1]);
  assert.deepEqual(readdirSync(at).sort(), ["内部稿", "对外版"].sort());
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM work_records WHERE kind = 'export.external' AND subject_id = ?`, [a]).n, 1, "对外版照常留下导出记录");
  const acts = k.kernel.db.all<any>(`SELECT action FROM audit_events WHERE object_id = ?`, [a]).map((x: any) => x.action);
  assert.ok(acts.includes("artifact.archived_internal") && acts.includes("artifact.archived_external"), acts.join());
  // 再点：两份都在，不多存
  const again = await k.inv("archive.save", { artifact_version_id: a });
  assert.deepEqual(again.results.map((x: any) => x.state), ["same", "same"]);
  // 有人改了律所文件夹里的那份：不覆盖，另存一份
  writeFileSync(join(dir, r.results[1].where), "被改过");
  const third = await k.inv("archive.save", { artifact_version_id: a, forms: ["external"] });
  assert.equal(third.results.length, 1);
  assert.match(third.results[0].where, /（2）\.docx$/);
  assert.equal(readFileSync(join(dir, r.results[1].where), "utf8"), "被改过");
  // 文件夹被移走：如实说，能重试；接回来后照常
  const away = `${dir}-away`;
  temps.push(away);
  renameSync(dir, away);
  const bad = await k.inv("archive.save", { artifact_version_id: a, forms: ["internal"] });
  assert.deepEqual([bad.results[0].state, bad.results[0].code], ["failed", "dir_missing"]);
  assert.equal(existsSync(dir), false);
  assert.equal((await k.inv("archive.list", { artifact_version_id: a })).copies.find((c: any) => c.form === "internal").state, "failed");
  renameSync(away, dir);
  assert.equal((await k.inv("archive.save", { artifact_version_id: a, forms: ["internal"] })).results[0].state, "same");
  assert.equal((await k.inv("archive.list", { artifact_version_id: a })).copies.find((c: any) => c.form === "internal").state, "saved", "上一次的“没存成”盖掉");
  // 只看的成员：不给往外写
  k.kernel.db.run(`UPDATE matter_members SET matter_role = 'viewer' WHERE matter_id = ?`, [m]);
  await assert.rejects(k.inv("archive.save", { artifact_version_id: a }), (e: any) => e.code === "forbidden");
  k.kernel.db.run(`UPDATE matter_members SET matter_role = 'owner' WHERE matter_id = ?`, [m]);
  // 事项删除后记录不留（文件在律所的文件夹里，不去动它）
  await k.inv("matters.close", { matter_id: m });
  const rows = (): number => k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM archive_copies WHERE matter_id = ?`, [m]).n;
  assert.ok(rows() > 0);
  await k.inv("matters.purge", { matter_id: m, confirm_title: "甲公司货款催收（虚构）", early: true, reason: "客户书面要求提前删除" });
  assert.equal(rows(), 0);
  assert.equal(existsSync(join(dir, r.results[0].where)), true);
  // 不是自己的成果：看不到
  await assert.rejects(k.inv("archive.list", { artifact_version_id: "av_none" }), (e: any) => e.code === "not_found");
  assert.equal((await k.inv("archive.clear")).dir, null);
});
