/**
 * 第 78 批：开始面板“AI 读材料预填”——经出站闸门（事项令牌化、四项依据）调模型；回来在本机还原真名、逐字核对摘句；
 * 立场栏不预填；单选只收选项；四项依据未齐不发出；闸门只认在做的、本人的预填令牌。
 */
process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "b78-prefill-secret-0123456789abcdef";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { importText, makeKernel, type TestKernel } from "./helpers.ts";
import { startCloudV0, type CloudV0 } from "./cloud-v0.ts";
import { normForQuote, prefillableFields, verifyPrefill, clipDocs, PREFILL_DOC_CHARS } from "../src/services/card-prefill.ts";
import { TOKEN_RE } from "@zr-legal/tokenizer";

let tk: TestKernel;
let cloud: CloudV0;
before(async () => {
  cloud = await startCloudV0({ tenant: "ten_b78-prefill-firm" });
  tk = await makeKernel({ ...cloud.env, ZR_MODEL_PROVIDER: "upstream", ZR_KERNEL_TCP: "off" }, "b78-prefill-firm");
});
after(async () => {
  await tk.kernel.close();
  await cloud.close();
});

const FIELDS = [
  { key: "side", label: "我方地位", kind: "select", options: ["原告", "被告"] },
  { key: "plaintiff", label: "原告", kind: "text" },
  { key: "amount", label: "标的额", kind: "text" },
  { key: "court", label: "管辖法院", kind: "select", options: ["北京市朝阳区人民法院", "北京市海淀区人民法院"] },
  { key: "signed", label: "合同签订日", kind: "date" },
  { key: "claims", label: "诉讼请求", kind: "list" },
];
const COMPLAINT = "民事起诉状\n原告：王小明，男，1980年1月1日出生。\n被告：北京某某科技有限公司。\n诉讼请求：一、判令被告支付货款人民币 120 万元；二、判令被告支付违约金 6 万元。\n事实与理由：双方于2024年3月5日签订《买卖合同》……\n此致\n北京市朝阳区人民法院";

test("本机核对：摘句逐字找到才算核实；序号写错照样找；找不到标出；单选只收选项；日期规范；立场栏不预填", () => {
  const docs = [{ filename: "起诉状.txt", text: COMPLAINT }];
  const raw = JSON.stringify({
    fields: [
      { key: "plaintiff", value: "王小明", doc: 3, quote: "原告：王小明，男，1980年1月1日出生。", confidence: "high" },
      { key: "amount", value: "人民币 120 万元", doc: 0, quote: "判令被告支付货款人民币120万元", confidence: "high" },
      { key: "court", value: "北京市第一中级人民法院", doc: 0, quote: "北京市朝阳区人民法院", confidence: "high" },
      { key: "signed", value: "2024年3月5日", doc: 0, quote: "这句原文里没有", confidence: "high" },
      { key: "claims", value: ["支付货款 120 万元", "支付违约金 6 万元"], doc: 0, quote: "二、判令被告支付违约金 6 万元", confidence: "medium" },
      { key: "nope", value: "x" },
    ],
  });
  const v = verifyPrefill("```json\n" + raw + "\n```", prefillableFields(FIELDS as never), docs);
  const by = Object.fromEntries(v.map((x) => [x.key, x]));
  assert.equal(by.plaintiff!.verified, true, "序号写错（3）也在唯一一份里找到");
  assert.equal(by.plaintiff!.source!.doc, 0);
  assert.equal(by.amount!.verified, true, "空白不同照样算逐字找到");
  assert.equal(by.court, undefined, "选项里没有的单选不收");
  assert.equal(by.signed!.value, "2024-03-05");
  assert.equal(by.signed!.verified, false);
  assert.equal(by.signed!.confidence, "low");
  assert.match(by.signed!.note!, /原文里没找到/);
  assert.deepEqual(by.claims!.value, ["支付货款 120 万元", "支付违约金 6 万元"]);
  assert.equal(v.some((x) => x.key === "side"), false);
  assert.equal(prefillableFields(FIELDS as never).some((f) => f.key === "side"), false);
  assert.equal(normForQuote("“甲 方”…"), '"甲方"');
  assert.equal(verifyPrefill("不是 JSON", FIELDS as never, docs).length, 0);
  assert.equal(clipDocs([{ filename: "a", text: "x".repeat(PREFILL_DOC_CHARS + 10) }]).clipped, true);
});

test("内核接口：经闸门令牌化后发出、回来还原真名；四项依据未齐不发出；预填完成后令牌失效", async () => {
  const { matter } = await tk.inv("matters.create", {
    title: "预填测试 买卖合同纠纷",
    stance: "原告",
    basis: { engagement: "confirmed", personal_info: "confirmed", sensitive: "not_applicable", subprocessor: "confirmed" }, basis_source: "engagement_terms", basis_ref: "委托合同第 9 条",
    model_endpoint: "standard",
  });
  await tk.inv("matters.parties.upsert", { matter_id: matter.matter_id, name: "王小明", kind: "person", aliases: [], role: "原告" });
  const doc = await importText(tk.inv, matter.matter_id, "起诉状.txt", COMPLAINT);
  let sentBody = "";
  let sentEffort: unknown = "unset";
  cloud.model.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    if (!text.includes("开始一项法律工作所需的事实")) return null;
    sentBody = text;
    sentEffort = (body as { reasoning_effort?: unknown }).reasoning_effort;
    TOKEN_RE.lastIndex = 0;
    const tok = [...text.matchAll(TOKEN_RE)].map((m) => m[0]).find((t) => t.startsWith("〔自然人"));
    return {
      content: JSON.stringify({
        fields: [
          { key: "plaintiff", value: tok ?? "（无代号）", doc: 0, quote: `原告：${tok}，男`, confidence: "high" },
          { key: "amount", value: "人民币 120 万元", doc: 0, quote: "判令被告支付货款人民币 120 万元", confidence: "high" },
          { key: "side", value: "原告", doc: 0, quote: "原告", confidence: "high" },
        ],
      }),
    };
  };
  try {
    const r = await tk.inv("cards.prefill", { matter_id: matter.matter_id, card_title: "起诉状起草", fields: FIELDS, document_version_ids: [doc.document_version_id] });
    assert.ok(!sentBody.includes("王小明"), "真名没有出这台电脑");
    assert.ok(/〔自然人·/.test(sentBody), "发出的是代号");
    assert.equal(sentEffort, "low", "摘字段用低思考档（真实 K3.1 Pro：缺省档 125 秒，low 30 秒）");
    const by = Object.fromEntries(r.values.map((x: any) => [x.key, x]));
    assert.equal(by.plaintiff.value, "王小明", "回来在本机还原真名");
    assert.equal(by.plaintiff.verified, true);
    assert.equal(by.amount.source.filename, "起诉状.txt");
    assert.equal(by.side, undefined, "立场栏不预填");
    assert.ok(r.tokenized > 0);
    const row = tk.kernel.db.get<{ status: string; fields: number }>(`SELECT status, fields FROM card_prefills WHERE prefill_id = ?`, [r.prefill_id]);
    assert.deepEqual({ ...row }, { status: "done", fields: 2 });
    const eg = tk.kernel.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM egress_records WHERE run_id = ?`, [r.prefill_id]);
    assert.ok(eg!.n > 0, "去向记录照常记");
    // 闸门：预填完成后同一令牌不再认；别人的、在做的分别核对
    const { createGateAuthorizer } = await import("../src/egress/gate-host.ts");
    const { mintTaskToken, taskTokenKey } = await import("../src/identity.ts");
    const authorize = createGateAuthorizer({ db: tk.kernel.db, secret: taskTokenKey(), revoked: { rids: new Set(), jtis: new Set() }, anonSalt: () => Buffer.alloc(32, 1), tokenizerContext: () => ({ keyB64: "", parties: [], table: [], fullPseudonym: false, tableVersion: 0 }), fetchAllowlist: () => [], l3aStandardAllowed: () => false });
    const tid = row && (tk.kernel.db.get<{ tenant_id: string; user_id: string }>(`SELECT tenant_id, user_id FROM card_prefills WHERE prefill_id = ?`, [r.prefill_id]))!;
    const tok = (o: Record<string, unknown> = {}) => mintTaskToken({ tid: tid!.tenant_id, uid: tid!.user_id, mid: matter.matter_id, rid: r.prefill_id, scope: ["model:chat"], ...o } as never, 300);
    assert.equal((authorize({ token: tok(), matterId: matter.matter_id, purpose: "model" }) as any).reason, "prefill_not_running");
    tk.kernel.db.run(`UPDATE card_prefills SET status = 'running' WHERE prefill_id = ?`, [r.prefill_id]);
    assert.equal(authorize({ token: tok(), matterId: matter.matter_id, purpose: "model" }).ok, true);
    assert.equal((authorize({ token: tok({ uid: "usr_other" }), matterId: matter.matter_id, purpose: "model" }) as any).reason, "claims_mismatch");
    assert.equal((authorize({ token: tok({ rid: "pfl_nope" }), matterId: matter.matter_id, purpose: "model" }) as any).reason, "prefill_unknown");
    assert.equal((authorize({ token: tok(), matterId: matter.matter_id, purpose: "search" }) as any).ok, false, "预填令牌只能用于模型推理");
    tk.kernel.db.run(`UPDATE card_prefills SET status = 'done' WHERE prefill_id = ?`, [r.prefill_id]);
  } finally {
    cloud.model.script = null;
  }
  // 四项依据未齐：不发出
  const { matter: m2 } = await tk.inv("matters.create", { title: "预填测试 依据未齐", stance: "原告", consent_status: "pending", model_endpoint: "standard" });
  const d2 = await importText(tk.inv, m2.matter_id, "起诉状.txt", COMPLAINT);
  await assert.rejects(tk.inv("cards.prefill", { matter_id: m2.matter_id, card_title: "起诉状起草", fields: FIELDS, document_version_ids: [d2.document_version_id] }), /没有预填：还没有记录 AI 使用依据/);
});

test("去哪个法院、按什么管辖不预填（12-09 真实预填：合同争议条款被填成“乙方住所地人民法院”“协议管辖”，本案却是专属管辖）", () => {
  const f = prefillableFields([
    { key: "court", label: "拟受理法院", kind: "text" },
    { key: "jurisdiction", label: "管辖依据", kind: "select", options: ["协议管辖", "法定管辖"] },
    { key: "orig_court", label: "原审法院", kind: "text" },
    { key: "due_on", label: "履行期最后一日", kind: "date" },
  ] as never);
  assert.deepEqual(f.map((x) => x.key), ["orig_court", "due_on"]);
});
