/**
 * V55 R-15 批量同类文书：十份虚构的生效文书一次发起，逐份读、逐字核、律师定、生成强制执行申请书。
 * 模型请求全部经真实出站闸门（cloud-v0）；人名、单位、案号全部虚构。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "v55-batch-secret-0123456789abcdefgh";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { extractParagraphs } from "@zr-legal/docx-engine";
import { createKernel } from "../src/index.ts";
import { decideAllCitations, LAWDB_FIXTURE, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { newMatter, until } from "./v55-helpers.ts";
import { checkRow, centsIn, datesIn, flatten, lastDay, normalizeInput, sourceOf, type RawField } from "../src/services/batch-fields.ts";
import { takeFields } from "../src/services/batch-docs.ts";
import { bury, extract, ID, isBatchRead, materialOf, SHEETS } from "./v55-batch-fixtures.ts";

const SLUG = "v55-batch";
let k: TestKernel;
let cloud: CloudV0;
before(async () => {
  // 每所并发放到 10：缺省 4 时网关会让其余的排队，十份要四轮
  cloud = await startCloudV0({ tenant: `ten_${SLUG}`, concurrency: 10 });
  k = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, SLUG);
});
after(async () => {
  await k.kernel.close();
  await cloud.close();
});
const putText = async (M: string, name: string, text: string): Promise<string> => (await k.inv("materials.import", { matter_id: M, filename: name, data_base64: Buffer.from(text).toString("base64"), mime: "text/plain" })).document_version_id;
const view = (M: string, b: string): Promise<any> => k.inv("batches.view", { matter_id: M, batch_id: b });
const settle = async (M: string, b: string): Promise<any> => {
  await until(async () => (await view(M, b)).rows.every((r: any) => r.state !== "reading"));
  return view(M, b);
};
const fieldOf = (row: any, key: string): any => row.fields.find((f: any) => f.key === key);
const opens = (row: any): string[] => [...row.fields.filter((f: any) => ["differ", "doubt", "missing"].includes(f.state)).map((f: any) => f.key), ...row.notes.filter((n: any) => n.state === "open").map((n: any) => n.key)];
const say = (over: (text: string, x: any) => void = () => {}) => (body: any) => {
  const t = isBatchRead(body) ? materialOf(body) : null;
  if (t === null) return null;
  const x = extract(t);
  over(t, x);
  return { content: JSON.stringify(x) };
};
const set = (M: string, b: string, d: string, key: string, value: string): Promise<any> => k.inv("batches.field", { matter_id: M, batch_id: b, document_version_id: d, key, action: "set", value });
const textOf = (aid: string): string => {
  const r = k.kernel.db.get<any>(`SELECT storage_uri FROM artifact_versions WHERE artifact_version_id = ?`, [aid])!;
  return extractParagraphs((k.kernel as any).blobs.read(r.storage_uri)).map((p: any) => p.text).join("\n");
};

let M10 = "";
let B10 = "";
const DOC: string[] = [];

test("十份一批：字段逐项与原件一致；错案号、错金额、替扫描件补字、编造的证件号全部标出，别处不误标", { timeout: 120_000 }, async () => {
  M10 = await newMatter(k, { client_name: "柏青禾", counterparty: "欧阳明远" });
  for (const s of SHEETS) DOC.push(await putText(M10, s.name, s.text));
  const sent: string[] = [];
  cloud.model.script = (body: any) => {
    if (isBatchRead(body)) sent.push(JSON.stringify(body));
    return say(bury)(body);
  };
  const made = await k.inv("batches.create", { matter_id: M10, docs: DOC });
  B10 = made.batch.batch_id;
  assert.ok(made.rows.every((r: any) => r.state === "reading"));
  const v = await settle(M10, B10);
  // 一致率：应当取到的值逐项等于原件；埋了错的四处单列
  const planted = new Map([[6, "case_no"], [7, "m1.amount"], [8, "r1.name"], [9, "r1.id"]]);
  let right = 0;
  let total = 0;
  for (const [i, s] of SHEETS.entries())
    for (const [key, want] of Object.entries(s.want)) {
      if (planted.get(i) === key) continue;
      total += 1;
      const f = fieldOf(v.rows[i], key);
      if (f?.state === "ok" && f.value === want) right += 1;
      else assert.fail(`${s.name} ${key}：${JSON.stringify(f)}，应为 ${want}`);
    }
  assert.equal(right, total);
  assert.ok(total >= 45, `核了 ${total} 项`);
  // 埋的四处都标“和原件不同”，能给出原件写法的给出来
  assert.deepEqual([...planted].map(([i, key]) => [key, fieldOf(v.rows[i], key).state]), [["case_no", "differ"], ["m1.amount", "differ"], ["r1.name", "differ"], ["r1.id", "differ"]]);
  assert.equal(fieldOf(v.rows[6], "case_no").suggest, "（2026）虚0102民初119号");
  assert.match(fieldOf(v.rows[7], "m1.amount").why, /原件写的是218,600元/);
  assert.deepEqual([fieldOf(v.rows[8], "r1.name").value, fieldOf(v.rows[8], "r1.name").suggest], ["远帆物流有限公司", "远帆物流有限司"], "显示的是读到的值，没有悄悄改");
  // 除了埋的、原件本来没写的、要律师自己填的，没有别的被标出来
  const usual = ["effective_on", "paid", "court"];
  for (const [i, r] of v.rows.entries()) assert.deepEqual(opens(r).filter((x) => !usual.includes(x) && x !== planted.get(i) && !fieldOf(r, x)?.why?.includes("没有读到")), [], SHEETS[i]!.name);
  // 每一处一致的都带原文
  for (const r of v.rows) for (const f of r.fields) if (f.state === "ok") assert.ok(f.quote && f.quote.length > 0, f.key);
  // 合计按分算，不经模型
  assert.equal(v.rows[0].total_cents, 12_270_000);
  assert.equal(v.rows[2].total_cents, 6_065_000, "分期的两笔不重复计");
  // 真名、证件号不出门；一份一次调用、费用记在本事项
  assert.equal(sent.length, 10);
  for (const s of sent) for (const name of ["柏青禾", "欧阳明远", ID[0]!]) assert.equal(s.includes(name), false, `${name} 没有明文发出`);
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM short_tasks WHERE matter_id = ? AND kind = 'batch' AND status = 'done'`, [M10])!.n, 10);
});

test("没核对完的不能生成；改过的值记在律师名下；核对好的先生成，文书和表逐项一致", { timeout: 120_000 }, async () => {
  const d = DOC[0]!;
  await assert.rejects(k.inv("batches.make", { matter_id: M10, batch_id: B10 }), /先核对完/);
  let r = (await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [d] })).results[0];
  assert.deepEqual([r.artifact_version_id, r.reason], [null, "open"]);
  // 没履行过、向哪个法院申请：一次填到还空着的各份
  await k.inv("batches.field", { matter_id: M10, batch_id: B10, key: "paid", action: "set", value: "0", empty: true });
  await k.inv("batches.field", { matter_id: M10, batch_id: B10, key: "court", action: "set", value: "云州市青石区人民法院", empty: true });
  await assert.rejects(k.inv("batches.field", { matter_id: M10, batch_id: B10, key: "case_no", action: "set", value: "1", empty: true }), /逐份填/);
  let v = await set(M10, B10, d, "effective_on", "2026年3月25日");
  let row = v.rows[0];
  assert.deepEqual(opens(row), []);
  assert.equal(fieldOf(row, "effective_on").state, "edited");
  assert.ok(fieldOf(row, "effective_on").by, "记下是谁填的");
  assert.equal(fieldOf(row, "due_on").value, "2026年4月7日", "3 月 25 日起算十日遇清明顺延");
  assert.match(row.apply_by.date, /^2028-/);
  // 没确认核对好也不能生成；确认的是看到的那一组值
  r = (await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [d] })).results[0];
  assert.equal(r.reason, "unchecked");
  await assert.rejects(k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: d, rev: "旧的" }), (e: any) => e.detail.reason === "changed");
  await assert.rejects(k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: DOC[6], rev: v.rows[6].rev }), (e: any) => e.detail.reason === "open");
  v = await k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: d, rev: row.rev });
  assert.equal(v.rows[0].state, "checked");
  // 核对好之后又改了：要重新看
  v = await set(M10, B10, d, "paid", "2万元");
  assert.equal(v.rows[0].state, "ready");
  assert.equal(v.rows[0].rest_cents, 10_270_000);
  v = await k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: d, rev: v.rows[0].rev });
  v = await k.inv("batches.make", { matter_id: M10, batch_id: B10 });
  assert.equal(v.results.length, 1, "只生成核对好的那一份，别的不受影响");
  assert.equal(v.rows[0].state, "made");
  assert.deepEqual(v.rows[0].doc.differs, []);
  const text = textOf(v.results[0].artifact_version_id);
  for (const t of ["申请执行人：柏青禾", `公民身份号码${ID[0]}`, "被执行人：欧阳明远", "（2026）虚0102民初31号", "共计122,700元", "已经履行的20,000元，尚欠102,700元", "第二百六十四条", "此致", "云州市青石区人民法院"]) assert.ok(flatten(text).includes(flatten(t)), `${t}\n${text}`);
  assert.equal(/〔|undefined|null/.test(text), false, text);
  const list = await k.inv("artifacts.list", { matter_id: M10 });
  const a = list.artifacts.find((x: any) => x.artifact_version_id === v.results[0].artifact_version_id);
  assert.equal(a.filename, "强制执行申请书-欧阳明远（2026）虚0102民初31号.docx");
  assert.equal(a.status, "draft");
  // 没改过再点：不出重复的文书
  assert.equal((await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [d] })).results[0].reason, "same");
  // 表里又改了：文书还是旧的，重新核对、重新生成，成为同一件的下一版
  v = await set(M10, B10, d, "paid", "0");
  assert.equal(v.rows[0].state, "stale");
  v = await k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: d, rev: v.rows[0].rev });
  assert.equal(v.rows[0].state, "stale");
  v = await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [d] });
  assert.equal(v.rows[0].doc.version, 2);
  assert.equal(textOf(v.results[0].artifact_version_id).includes("尚欠"), false);
});

test("同一名被执行人的两份判决：两件申请书各有各的名字，在成果里不叠成一件", { timeout: 60_000 }, async () => {
  const d = DOC[9]!;
  for (const f of (await k.inv("batches.view", { matter_id: M10, batch_id: B10 })).rows[9].fields.filter((x: any) => ["missing", "differ"].includes(x.state))) await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d, key: f.key, action: "skip" });
  let v = await k.inv("batches.view", { matter_id: M10, batch_id: B10 });
  assert.deepEqual(opens(v.rows[9]), []);
  await k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: d, rev: v.rows[9].rev });
  v = await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [d] });
  const names = (await k.inv("artifacts.list", { matter_id: M10 })).artifacts.map((x: any) => x.filename).filter((x: string) => x.startsWith("强制执行申请书-欧阳明远"));
  assert.deepEqual([...new Set(names)].sort(), ["强制执行申请书-欧阳明远（2026）虚0102民初177号.docx", "强制执行申请书-欧阳明远（2026）虚0102民初31号.docx"]);
  assert.equal(v.rows[9].doc.version, 1);
});

test("有疑问的可以照用，和原件对不上的只能改；撤回、略过、加减当事人与款项都留痕", { timeout: 60_000 }, async () => {
  const d7 = DOC[6]!;
  await assert.rejects(k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "case_no", action: "keep" }), /对不上/);
  await assert.rejects(k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "case_no", action: "skip" }), /不能略过/);
  let v = await set(M10, B10, d7, "case_no", "（2026）虚0102民初119号");
  let f = fieldOf(v.rows[6], "case_no");
  assert.deepEqual([f.state, f.why, f.read], ["edited", null, "（2026）虚0102民初191号"], "AI 读到的仍看得到");
  v = await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "case_no", action: "clear" });
  assert.equal(fieldOf(v.rows[6], "case_no").state, "differ", "撤回后回到原来的样子");
  // 加一笔、去掉一笔
  v = await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "m", action: "add", value: "500", label: "保全费" });
  assert.equal(fieldOf(v.rows[6], "m3.amount").value, "500元");
  assert.equal(v.rows[6].total_cents, 7_735_000);
  v = await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "m3", action: "drop" });
  assert.equal(fieldOf(v.rows[6], "m3.amount"), undefined);
  await assert.rejects(k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "r1", action: "drop" }), /至少要留一名/);
  await assert.rejects(set(M10, B10, d7, "issued_on", "下个月"), /日期写成/);
  await assert.rejects(set(M10, B10, d7, "zzz", "1"), /没有这一项/);
  // 去掉受理费：主文写了由对方负担，提醒补上或说明
  v = await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: "m2", action: "drop" });
  const n = v.rows[6].notes.find((x: any) => x.key === "n:fee:85000");
  assert.match(n.text, /诉讼费用 850元 由对方负担/);
  v = await k.inv("batches.field", { matter_id: M10, batch_id: B10, document_version_id: d7, key: n.key, action: "keep" });
  assert.equal(v.rows[6].notes.find((x: any) => x.key === n.key).state, "kept");
});

test("先发一份再并行；十份用时不超过单份的三倍；读到一半停下的可以接着读", { timeout: 60_000 }, async () => {
  const s1 = "v55-batch-speed";
  const cloud = await startCloudV0({ tenant: `ten_${s1}`, concurrency: 10 });
  const own = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, s1);
  const shared = k;
  k = own;
  try {
  const M = await newMatter(k);
  const docs: string[] = [];
  for (const s of SHEETS) docs.push(await putText(M, s.name, s.text));
  let live = 0;
  let peak = 0;
  let alone = true;
  let first = true;
  cloud.model.script = async (body: any) => {
    live += 1;
    peak = Math.max(peak, live);
    if (first && live > 1) alone = false;
    await new Promise((r) => setTimeout(r, 1200));
    first = false;
    live -= 1;
    return say()(body);
  };
  const t0 = Date.now();
  const b = (await k.inv("batches.create", { matter_id: M, docs })).batch.batch_id;
  await settle(M, b);
  const all = Date.now() - t0;
  const t1 = Date.now();
  const one = (await k.inv("batches.create", { matter_id: M, docs: [docs[0]] })).batch.batch_id;
  await settle(M, one);
  const single = Date.now() - t1;
  assert.equal(alone, true, "第一份读完之前没有别的请求");
  assert.ok(peak > 4 && peak <= 9, `并行 ${peak}`);
  assert.ok(all <= single * 3, `十份 ${all} ms，单份 ${single} ms`);
  console.log(`十份 ${all} ms，单份 ${single} ms，${(all / single).toFixed(2)} 倍`);
  // 停：正在读的不落库，其余不再发；接着读只读没读的
  const c = (await k.inv("batches.create", { matter_id: M, docs: docs.slice(0, 4) })).batch.batch_id;
  await until(async () => live > 0);
  let v = await k.inv("batches.stop", { matter_id: M, batch_id: c });
  assert.ok(v.rows.every((r: any) => r.state === "unread"), JSON.stringify(v.rows.map((r: any) => r.state)));
  await new Promise((r) => setTimeout(r, 1500));
  v = await view(M, c);
  assert.ok(v.rows.every((r: any) => r.state === "unread" && r.fields.length === 0));
  cloud.model.script = say();
  await k.inv("batches.read", { matter_id: M, batch_id: c });
  v = await settle(M, c);
  assert.ok(v.rows.every((r: any) => r.state === "open"), JSON.stringify(v.rows.map((r: any) => [r.state, r.why])));
  } finally {
    k = shared;
    await own.kernel.close();
    await cloud.close();
  }
});

test("两份没读成：写明原因、不影响别的、可以单独再读；律师填过的重读后还在；重启后状态都在", { timeout: 60_000 }, async () => {
  const s2 = "v55-batch-restart";
  const cl = await startCloudV0({ tenant: `ten_${s2}` });
  const env = { ...cl.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" };
  const t = await makeKernel(env, s2);
  let kernel: any = t.kernel;
  const inv = (m: string, p?: any): Promise<any> => kernel.invoke(m, p);
  try {
    const M = await newMatter({ inv });
    const docs: string[] = [];
    for (const s of SHEETS.slice(0, 4)) docs.push((await inv("materials.import", { matter_id: M, filename: s.name, data_base64: Buffer.from(s.text).toString("base64"), mime: "text/plain" })).document_version_id);
    let bad = true;
    cl.model.script = (body: any) => (bad && /民初57号|民初88号/.test(materialOf(body) ?? "") ? { content: "抱歉，没法处理。" } : say()(body));
    const b = (await inv("batches.create", { matter_id: M, docs, title: "第一批" })).batch.batch_id;
    const done = async (): Promise<any> => {
      await until(async () => (await inv("batches.view", { matter_id: M, batch_id: b })).rows.every((r: any) => r.state !== "reading"));
      return inv("batches.view", { matter_id: M, batch_id: b });
    };
    let v = await done();
    assert.deepEqual(v.rows.map((r: any) => r.state), ["open", "failed", "failed", "open"]);
    assert.match(v.rows[1].why, /可以再读一次/);
    await inv("batches.field", { matter_id: M, batch_id: b, document_version_id: docs[0], key: "effective_on", action: "set", value: "2026-03-25" });
    bad = false;
    await inv("batches.read", { matter_id: M, batch_id: b, docs: [docs[1]] });
    v = await done();
    assert.deepEqual(v.rows.map((r: any) => r.state), ["open", "open", "failed", "open"]);
    // 重读第一份：律师填的生效日期留着
    await inv("batches.read", { matter_id: M, batch_id: b, docs: [docs[0]] });
    v = await done();
    assert.equal(fieldOf(v.rows[0], "effective_on").value, "2026年3月25日");
    // 正在读的时候退出：重新打开后没读完的写明还没读，能接着读
    cl.model.script = async (body: any) => {
      await new Promise((r) => setTimeout(r, 3000));
      return say()(body);
    };
    const c = (await inv("batches.create", { matter_id: M, docs: docs.slice(0, 2), title: "第二批" })).batch.batch_id;
    await kernel.close();
    kernel = await createKernel({ dataDir: t.dir, firmSlug: s2, userSlug: "test-lawyer", env: { ...process.env, ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ...env } as NodeJS.ProcessEnv });
    const again = await inv("batches.view", { matter_id: M, batch_id: b });
    assert.deepEqual(again.rows.map((r: any) => [r.state, r.why, r.rev]), v.rows.map((r: any) => [r.state, r.why, r.rev]));
    const l = await inv("batches.list", { matter_id: M });
    assert.deepEqual(l.batches.map((x: any) => [x.title, x.total, x.unread]), [["第二批", 2, 2], ["第一批", 4, 0]]);
    cl.model.script = say();
    await inv("batches.read", { matter_id: M, batch_id: c });
    await until(async () => (await inv("batches.view", { matter_id: M, batch_id: c })).rows.every((r: any) => r.state === "open"));
  } finally {
    await kernel.close().catch(() => {});
    await cl.close();
  }
});

test("没有 AI 使用依据、敏感、不使用 AI 的事项：不发请求、说清原因；照着原件手工填照样核对、生成", { timeout: 60_000 }, async () => {
  let calls = 0;
  cloud.model.script = (body: any) => {
    calls += 1;
    return say()(body);
  };
  const X = (await k.inv("matters.create", { title: "没有依据（虚构）", stance: "原告" })).matter.matter_id;
  const high = await newMatter(k, { confidentiality: "high" });
  const none = await newMatter(k, { model_endpoint: "none" });
  for (const M of [X, high, none]) {
    const d = await putText(M, SHEETS[1]!.name, SHEETS[1]!.text);
    const v = await k.inv("batches.create", { matter_id: M, docs: [d] });
    if (M === high && !v.ai_block) continue; // 敏感事项有私有端点等例外时按现有规则
    assert.ok(v.ai_block, "说清为什么不能让 AI 读");
    assert.equal(v.rows[0].state, "unread");
    await assert.rejects(k.inv("batches.read", { matter_id: M, batch_id: v.batch.batch_id }), (e: any) => e.code === "forbidden" && !!e.detail.ai_block);
  }
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 0);
  // 手工填一份
  const d = await putText(X, "调解书.txt", SHEETS[2]!.text);
  let v = await k.inv("batches.create", { matter_id: X, docs: [d] });
  const b = v.batch.batch_id;
  for (const [key, value] of Object.entries({ doc_name: "民事调解书", issuer: "云州市青石区人民法院", case_no: "（2026）虚0102民初88号", issued_on: "2026-4-1", effective_on: "2026年4月2日", "a1.name": "柏青禾", "r1.name": "沐云舒", orders: "一、被告沐云舒偿还原告柏青禾借款60,000元，分两期支付，2026年5月31日前支付30,000元，2026年8月31日前支付30,000元", due: "2026年5月31日前支付30,000元，2026年8月31日前支付30,000元", paid: "0", court: "云州市青石区人民法院" })) v = await set(X, b, d, key, value);
  for (const key of ["a1.id", "a1.address", "r1.id", "r1.address"]) v = await k.inv("batches.field", { matter_id: X, batch_id: b, document_version_id: d, key, action: "skip" });
  for (const [label, value] of [["借款", "6万元"], ["案件受理费", "650"]]) v = await k.inv("batches.field", { matter_id: X, batch_id: b, document_version_id: d, key: "m", action: "add", label, value });
  for (const n of v.rows[0].notes.filter((x: any) => x.state === "open")) v = await k.inv("batches.field", { matter_id: X, batch_id: b, document_version_id: d, key: n.key, action: "keep" });
  assert.deepEqual(opens(v.rows[0]), []);
  assert.equal(fieldOf(v.rows[0], "due_on").value, "2026年8月31日", "分期的取最后一期");
  await k.inv("batches.check", { matter_id: X, batch_id: b, document_version_id: d, rev: v.rows[0].rev });
  v = await k.inv("batches.make", { matter_id: X, batch_id: b });
  assert.equal(v.rows[0].state, "made", JSON.stringify(v.results));
  assert.match(textOf(v.results[0].artifact_version_id), /被执行人：沐云舒。/);
  assert.equal(calls, 0);
});

test("原件移出事项：不给内容、不能生成；删掉一批，生成的文书还在；删除事项后记录全清", { timeout: 60_000 }, async () => {
  cloud.model.script = say();
  const M = await newMatter(k, { title: "要删掉的事项（虚构）" });
  const d = await putText(M, SHEETS[1]!.name, SHEETS[1]!.text);
  const e = await putText(M, SHEETS[0]!.name, SHEETS[0]!.text);
  const b = (await k.inv("batches.create", { matter_id: M, docs: [d, e] })).batch.batch_id;
  let v = await settle(M, b);
  k.kernel.db.run(`UPDATE document_versions SET quarantined_at = ? WHERE document_version_id = ?`, [new Date().toISOString(), d]);
  v = await view(M, b);
  assert.deepEqual([v.rows[0].state, v.rows[0].fields.length], ["gone", 0]);
  assert.equal(JSON.stringify(v.rows[0]).includes("石桥重工"), false);
  await assert.rejects(set(M, b, d, "paid", "0"), /移出/);
  assert.equal((await k.inv("batches.make", { matter_id: M, batch_id: b, docs: [d] })).results[0].reason, "gone");
  await assert.rejects(k.inv("batches.create", { matter_id: M, docs: [d] }), /已经不在/);
  await assert.rejects(k.inv("batches.create", { matter_id: M10, docs: [e] }), /已经不在/, "别的事项的材料放不进来");
  await assert.rejects(k.inv("batches.create", { matter_id: M, docs: [] }), /先选/);
  v = await k.inv("batches.update", { matter_id: M, batch_id: b, docs: [e], title: "改过名" });
  assert.deepEqual([v.batch.title, v.rows.length], ["改过名", 1]);
  await k.inv("batches.update", { matter_id: M, batch_id: b, active: false });
  await assert.rejects(view(M, b), (x: any) => x.code === "not_found");
  assert.equal((await k.inv("batches.list", { matter_id: M })).batches.length, 0);
  // 正在读的时候删除事项：不留记录
  cloud.model.script = async (body: any) => {
    await new Promise((r) => setTimeout(r, 500));
    return say()(body);
  };
  await k.inv("batches.create", { matter_id: M, docs: [e] });
  await k.inv("matters.close", { matter_id: M });
  await k.inv("matters.purge", { matter_id: M, confirm_title: "要删掉的事项（虚构）", early: true, reason: "客户书面要求提前删除" });
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM work_records WHERE matter_id = ?`, [M])!.n, 0);
  assert.equal(k.kernel.db.get<any>(`SELECT COUNT(*) AS n FROM short_tasks WHERE matter_id = ?`, [M])!.n, 0);
});

test("生成的文书走现有的成果页、签发与对外版；逐份签发", { timeout: 60_000 }, async () => {
  const a = k.kernel.db.get<any>(`SELECT artifact_version_id AS id, sha256 FROM artifact_versions WHERE matter_id = ? AND artifact_version_id = ?`, [M10, (await view(M10, B10)).rows[0].doc.artifact_version_id])!;
  const page = (await k.inv("drafts.open", { artifact_version_id: a.id }));
  assert.ok((page.page ?? page).blocks.length > 5);
  await k.inv("review.submit", { artifact_version_id: a.id });
  let s = await k.inv("signoff.view", { artifact_version_id: a.id });
  for (const c of s.checked.filter((x: any) => !x.done)) await k.inv("checks.mark", { artifact_version_id: a.id, item: c.item, action: "false_positive" });
  for (const c of s.confirm) await k.inv("signoff.confirm", { artifact_version_id: a.id, item: c.item, state: c.state, action: "confirm" });
  s = await k.inv("signoff.view", { artifact_version_id: a.id });
  assert.deepEqual(s.blockers, []);
  await decideAllCitations(k.inv, a.id);
  assert.equal((await k.inv("review.approve", { artifact_version_id: a.id, decision: "approved", expected_sha256: a.sha256, checklist: { citations_cases_checked: true } })).decision, "approved");
  const pre = await k.inv("external.preview", { artifact_version_id: a.id, form: "clean" });
  const t = flatten(extractParagraphs(Buffer.from(pre.data_base64, "base64")).map((p: any) => p.text).join("\n"));
  assert.match(t, /虚0102民初31号/);
  assert.doesNotMatch(t, /内部资料|AI辅助|〔/);
  const v = await view(M10, B10);
  assert.equal(v.rows[0].doc.status, "approved");
  // 签发之后表里再改：出新的一版，签发过的那一版不动
  let w = await set(M10, B10, DOC[0]!, "clues", "名下有青石区竹影巷12号房屋一套");
  w = await k.inv("batches.check", { matter_id: M10, batch_id: B10, document_version_id: DOC[0], rev: w.rows[0].rev });
  w = await k.inv("batches.make", { matter_id: M10, batch_id: B10, docs: [DOC[0]] });
  assert.equal(w.rows[0].doc.status, "draft");
  assert.match(textOf(w.results[0].artifact_version_id), /财产线索[\s\S]*房屋一套/);
  assert.equal(k.kernel.db.get<any>(`SELECT status FROM artifact_versions WHERE artifact_version_id = ?`, [a.id])!.status, "approved");
});

// ─── 纯函数 ───

const row = (text: string, fields: RawField[], edits: any[] = [], unsure: any[] = []) => checkRow(sourceOf(text), { fields, edits, unsure, today: "2026-12-16" });
const F = (key: string, value: string, quote: string | null): RawField => ({ key, value, quote });
const stateOf = (r: any, key: string): string[] => {
  const f = r.fields.find((x: any) => x.key === key);
  return [f.state, f.why ?? ""];
};
test("逐字核对：折行、全角、表格分隔不算不同；错一个字算不同；日期认汉字写法；金额认大写", () => {
  const src = "云州市青石区人民法院\n（2026）虚0102民初 3\n1号\n被告：石桥重工有限\n公司，住所地云州市。\n判决如下：\n一、被告石桥重工有限公司支付货款 120，000 元。\n二〇二六年三月五日\n第 1 页\f后页：裁定书于2026年4月1日生效。";
  const r = row(src, [F("case_no", "(2026)虚0102民初31号", "（2026）虚0102民初31号"), F("r1.name", "石桥重工有限公司", "被告：石桥重工有限公司"), F("issued_on", "2026-03-05", "二〇二六年三月五日"), F("m1.label", "货款", "支付货款120,000元"), F("m1.amount", "120000元", "支付货款 120,000元"), F("effective_on", "2026-04-01", "于2026年4月1日生效")]);
  assert.deepEqual(["case_no", "r1.name", "issued_on", "m1.amount", "effective_on"].map((x) => stateOf(r, x)[0]), ["ok", "ok", "ok", "ok", "ok"], JSON.stringify(r.fields.filter((f) => f.value)));
  assert.equal(r.fields.find((f) => f.key === "r1.name")!.value, "石桥重工有限公司");
  assert.equal(r.fields.find((f) => f.key === "effective_on")!.page, 2);
  assert.deepEqual(stateOf(row(src, [F("r1.name", "石桥重型有限公司", "被告：石桥重工有限公司")]), "r1.name")[0], "differ");
  assert.deepEqual(datesIn("二〇二六年十二月三十一日、2026-2-30、2026.3.5"), ["2026-12-31", "2026-03-05"]);
  assert.deepEqual(centsIn("人民币叁万贰仟元整"), [3_200_000]);
});
test("有疑问：生效日期摘错句、主文以外的金额、双方写反、证件号校验位、扫描件认不准的字", () => {
  const src = `云州市青石区人民法院\n（2026）虚0102民初31号\n原告：柏青禾，公民身份号码：110101198003071231。\n被告：欧阳明远，住竹影巷12号。\n原告诉请支付货款150,000元。\n判决如下：\n被告欧阳明远支付货款120,000元。\n2026年3月5日`;
  const r = row(src, [F("effective_on", "2026-03-05", "2026年3月5日"), F("m1.label", "货款", "诉请支付货款"), F("m1.amount", "150,000元", "原告诉请支付货款150,000元"), F("a1.name", "欧阳明远", "被告：欧阳明远"), F("r1.name", "柏青禾", "原告：柏青禾"), F("a1.id", "110101198003071231", "公民身份号码：110101198003071231"), F("r1.address", "竹影巷12号", "住竹影巷12号")], [], [{ start: src.indexOf("影巷"), end: src.indexOf("影巷") + 1, text: "影" }]);
  for (const [key, re] of [["effective_on", /没有说是生效/], ["m1.amount", /不在主文里/], ["a1.name", /被告/], ["r1.name", /原告/], ["a1.id", /校验位/], ["r1.address", /认不准/]] as const) {
    const [s, why] = stateOf(r, key);
    assert.equal(s, "doubt", key);
    assert.match(why!, re);
  }
  // 看过认可：换了值就不算数
  const at = { by: "u", at: "t" };
  const k1 = [{ key: "r1.address", action: "keep", value: null, was: "竹影巷12号", ...at }];
  assert.equal(stateOf(row(src, [F("r1.address", "竹影巷12号", "住竹影巷12号")], k1, [{ start: src.indexOf("影巷"), end: src.indexOf("影巷") + 1, text: "影" }]), "r1.address")[0], "kept");
});
test("主文漏摘一项、少列一名被告、同一笔列两次、申请执行已过二年都提醒", () => {
  const s = SHEETS[5]!.text.replace("2026年5月11日", "2022年5月11日");
  const x = extract(s);
  x.respondents = x.respondents.slice(0, 1);
  x.orders.value = x.orders.value.split("\n")[0];
  x.orders.quote = x.orders.value;
  let r = row(s, takeFields(x, (t) => t));
  assert.ok(r.notes.some((n) => /这一项没有摘进来：二、被告江浸月/.test(n.text)), JSON.stringify(r.notes));
  x.orders = extract(s).orders;
  x.amounts.push(x.amounts[0]!);
  r = row(s, takeFields(x, (t) => t), [{ key: "effective_on", action: "set", value: "2022-06-01", was: null, by: "u", at: "t" }]);
  for (const re of [/还有江浸月，没有列为被执行人/, /列了两次/, /二年已在2024年/]) assert.ok(r.notes.some((n) => re.test(n.text)), `${re} ${JSON.stringify(r.notes)}`);
});
test("履行期没满、生效日期早于文书日期、仲裁裁决填了基层法院也提醒", () => {
  const ed = (key: string, value: string) => ({ key, action: "set", value, was: null, by: "u", at: "t" });
  const arb = (n: number, court: string) => row(SHEETS[n]!.text, takeFields(extract(SHEETS[n]!.text), (t) => t), [ed("court", court)]).notes.some((x) => x.key === "n:level");
  assert.deepEqual([arb(3, "云州市青石区人民法院"), arb(3, "云州市中级人民法院"), arb(4, "云州市青石区人民法院"), arb(0, "云州市青石区人民法院")], [true, false, false, false], "商事仲裁裁决填了基层法院要提醒；劳动仲裁、判决不提");
  const x = takeFields(extract(SHEETS[0]!.text), (t) => t);
  assert.ok(row(SHEETS[0]!.text, x, [ed("effective_on", "2026-12-12")]).notes.some((n) => /没到期之前/.test(n.text)));
  assert.ok(row(SHEETS[0]!.text, x, [ed("effective_on", "2026-03-01")]).notes.some((n) => /早于文书日期/.test(n.text)));
  assert.deepEqual(row(SHEETS[0]!.text, x, [ed("effective_on", "2026-03-25")]).notes, []);
});
test("履行期最后一日与输入校验", () => {
  assert.equal(lastDay("本判决生效之日起十日内", "2026-06-01")!.date, "2026-06-11");
  assert.equal(lastDay("自本裁决送达之日起十日内", "2026-06-01"), null, "从送达起算的不按生效日推");
  assert.equal(lastDay("本判决生效之日起十日内", null), null);
  for (const [key, v, want] of [["paid", "没有", "0.00"], ["m1.amount", "12.5万元", "125000.00"], ["issued_on", "2026.3.5", "2026-03-05"]] as const) assert.deepEqual(normalizeInput(key, v), { value: want });
  for (const [key, v] of [["m1.amount", "0"], ["m1.amount", "大约五万"], ["case_no", "三十一号"], ["effective_on", "2026-02-30"]] as const) assert.ok("error" in normalizeInput(key, v), `${key} ${v}`);
});

test("主文抄漏了一句：标成和原件不同，并给出原件那一段可以直接换上（真实模型跑十份时出过一处）", () => {
  const text = "判决如下：一、被告石桥重工有限公司于本判决生效之日起十五日内支付货款836500元。如果未按期履行，应当加倍支付迟延履行期间的债务利息。案件受理费12165元，由被告负担。";
  const quote = text.slice(text.indexOf("一、"));
  const r = row(text, [{ key: "orders", value: "被告石桥重工有限公司于本判决生效之日起十五日内支付货款836500元。案件受理费12165元，由被告负担。", quote }]);
  const f = r.fields.find((x) => x.key === "orders")!;
  assert.equal(f.state, "differ");
  assert.match(f.suggest!, /加倍支付迟延履行期间/);
});

test("重读之后当事人换了次序：律师改过的号码、住址跟着人走；对不上人的列出来核对，不套到别人头上", () => {
  const src = "云州市青石区人民法院\n民事判决书\n（2026）虚0102民初31号\n原告：柏青禾。\n被告：欧阳明远，住乙区二路2号。\n被告：江浸月，住丙区三路3号。\n判决如下：\n被告欧阳明远、江浸月支付货款120000元。\n2026年3月5日";
  const N = (...r: string[]): RawField[] => [F("a1.name", "柏青禾", null), ...r.map((n, i) => F(`r${i + 1}.name`, n, null))];
  const ed = (key: string, action: string, value: string | null, whom: string) => ({ key, action, value, was: null, by: "u", at: "t", whom });
  const val = (r: any, key: string) => r.fields.find((f: any) => f.key === key)?.value ?? null;
  const edits = [ed("r2.address", "set", "丁区四路4号", "江浸月")];
  assert.equal(val(row(src, N("欧阳明远", "江浸月"), edits), "r2.address"), "丁区四路4号");
  const after = row(src, N("江浸月", "欧阳明远"), edits);
  assert.deepEqual([val(after, "r1.address"), val(after, "r2.address")], ["丁区四路4号", null]);
  // 去掉的那一名也跟着人走
  const drop = row(src, N("江浸月", "欧阳明远"), [ed("r2", "drop", null, "江浸月")]);
  assert.deepEqual(drop.fields.filter((f: any) => /^r\d\.name$/.test(f.key)).map((f: any) => f.value), ["欧阳明远"]);
  // 重读之后没有这个人：不照用，列出来
  const gone = row(src, N("欧阳明远"), edits);
  assert.equal(val(gone, "r1.address"), null);
  assert.ok(gone.notes.some((n: any) => n.key === "n:lost:r2.address" && n.text.includes("江浸月") && n.text.includes("丁区四路4号")), JSON.stringify(gone.notes));
  // 改正了一个认错的字，还是同一个人
  assert.equal(val(row(src, N("欧阳明远", "江浸月"), [ed("r2.address", "set", "丁区四路4号", "江侵月")]), "r2.address"), "丁区四路4号");
  // 律师自己加的第二名，重读读出了另一个人：各占一位
  const mine = row(src, N("欧阳明远", "江浸月"), [ed("r2.name", "set", "沈听澜", "")]);
  assert.deepEqual(mine.fields.filter((f: any) => /^r\d\.name$/.test(f.key)).map((f: any) => f.value), ["欧阳明远", "江浸月", "沈听澜"]);
});
test("日子往前走只多出提醒，不推翻已经核对过的内容", () => {
  const s = SHEETS[0]!.text;
  const at = (effective: string, today: string) => checkRow(sourceOf(s), { fields: takeFields(extract(s), (t) => t), edits: [{ key: "effective_on", action: "set", value: effective, was: null, by: "u", at: "t" }], today });
  const [a, b] = [at("2026-12-10", "2026-12-12"), at("2026-12-10", "2027-06-01")];
  assert.ok(a.notes.some((n) => n.key === "n:early") && !b.notes.some((n) => n.key === "n:early"));
  assert.equal(a.facts, b.facts);
  const late = at("2026-12-10", "2030-01-01");
  assert.ok(late.notes.some((n) => n.key === "n:late" && n.timed));
  assert.equal(late.facts, a.facts);
});
