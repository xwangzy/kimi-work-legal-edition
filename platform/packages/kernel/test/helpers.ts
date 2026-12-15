/** 内核测试辅助：每文件一个临时工作区；mock 提供方（离线可跑）。 */
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Kernel } from "../src/index.ts";

/**
 * 测试夹具法规库（v9.4 第 19 批 S-07）：随包种子 + 虚构的《律师法》2026 修正本与 38→41 条号迁移，只用来测“改号拦截与改引建议”。
 * 随包法规库（content/lawdb/dist）不再含虚构版本；内核用例缺省用夹具，测随包内容的用例显式指 dist。
 */
export const LAWDB_FIXTURE = fileURLToPath(new URL("../../../content/lawdb/test-fixtures/lawdb-renumber-demo.sqlite", import.meta.url));
export const LAWDB_SHIPPED = fileURLToPath(new URL("../../../content/lawdb/dist/lawdb.sqlite", import.meta.url));

process.env.ZR_INTERNAL_SECRET = process.env.ZR_INTERNAL_SECRET ?? "kwl-test-secret-0123456789abcdef";

/**
 * 第 74 批安全修复 FX2（SR-P3-5）：新建团队共享事项、或把只有我改为团队共享时，内核要求同时给共享依据（缺了 400 share_basis_required）。
 * 既有用例统一带这一项（它们要核对的是同步、成员链、令牌等行为，与依据内容无关）。
 */
export const TEAM_BASIS = { basis: "engagement_team" } as const;

export interface TestKernel {
  kernel: Kernel;
  dir: string;
  inv: (method: string, params?: Record<string, unknown>) => Promise<any>;
}

/**
 * 构建产物检查（V18 第 43 批）：新检出的目录里没有法规库、助手设定、工具清单、方法这些构建产物时，内核会一直等而不报错，
 * 用例表现为挂起。这里先查一遍，缺了就直接失败并说明怎么补。
 */
const PREREQS: [string, string][] = [
  ["content/lawdb/dist/lawdb.sqlite", "npm run build:lawdb"],
  ["content/lawdb/test-fixtures/lawdb-renumber-demo.sqlite", "npm run build:lawdb"],
  ["content/agent-profile/dist/legal-agent.manifest.json", "npm run build:agent-profile"],
  ["content/tool-manifest/dist/tool-manifest.lock.json", "npm run build:tool-manifest"],
  ["content/skills/dist/skills.manifest.json", "npm run build:skills"],
];
export function missingPrereqs(exists: (p: string) => boolean = existsSync): string[] {
  return PREREQS.filter(([rel]) => !exists(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)))).map(([rel, cmd]) => `${rel}（${cmd}）`);
}
function assertPrereqs(): void {
  const miss = missingPrereqs();
  if (miss.length > 0) throw new Error(`缺少构建产物，内核用例无法运行：${miss.join("；")}。在 platform/ 下先运行 npm run pretest（或直接 npm test）。`);
}

export async function makeKernel(env: Record<string, string> = {}, slug = "test-firm"): Promise<TestKernel> {
  assertPrereqs();
  const dir = mkdtempSync(join(tmpdir(), "kwl-test-"));
  const { createKernel } = await import("../src/index.ts");
  const kernel = await createKernel({
    dataDir: dir,
    firmSlug: slug,
    userSlug: "test-lawyer",
    // 唯一引擎是 kap-host（K9-1：SDK 宿主已退役）；须跑通模型请求的用例另起云端 v0（cloud-v0.ts）并传其环境
    // 独立复核（V13 第 38 批）缺省关：已有用例按脚本数模型调用与成果数；复核用例（b38-independent-review）显式打开
    env: { ...process.env, ZR_MODEL_PROVIDER: "mock", ZR_LAWDB_FILE: process.env.ZR_LAWDB_FILE ?? LAWDB_FIXTURE, ZR_LAWDB_ALLOW_TEST_FIXTURE: "1", ZR_INDEPENDENT_REVIEW: "off", ...env },
  });
  return { kernel, dir, inv: (m, p) => kernel.invoke(m, p) };
}

/**
 * 第 75 批（V49，S-3 方案 A）：持有律所根的电脑开通“同事之间同步”（含确认另一位管理员发起的开通）前，须先在这台电脑上导出整机恢复包。
 * 既有用例核对的是同步本身，在开通前统一导出一份；不持根或已导出过的电脑什么也不做。返回是否导出了。
 */
export async function exportRootBackup(target: TestKernel["inv"] | { invoke: (m: string, p?: unknown) => Promise<unknown> } | { inv: TestKernel["inv"] }): Promise<boolean> {
  const inv: TestKernel["inv"] =
    typeof target === "function" ? target : "inv" in target ? target.inv : (m, p) => target.invoke(m, p) as Promise<any>;
  const st = await inv("backup.status");
  if (!st?.firm_root?.held || st.firm_root.packaged_at) return false;
  const out = mkdtempSync(join(tmpdir(), "kwl-root-pkg-"));
  const r = await inv("recovery.create_package", { path: join(out, "整机恢复包.kwr") });
  if (!r?.includes_firm_root) throw new Error(`恢复包没带律所根：${JSON.stringify(r)}`);
  return true;
}

export async function waitRun(inv: TestKernel["inv"], runId: string, timeoutMs = 60_000): Promise<{ run: any; artifacts: any[]; events: any[] }> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const d = await inv("runs.get", { run_id: runId });
    if (["succeeded", "partial", "failed", "cancelled", "timed_out", "expired", "reconciling"].includes(d.run.status)) {
      const ev = await inv("runs.events", { run_id: runId, limit: 500 });
      return { run: d.run, artifacts: d.artifacts, events: ev.events };
    }
    if (Date.now() > deadline) throw new Error(`任务 ${runId} 超时`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

export async function importText(inv: TestKernel["inv"], matterId: string, filename: string, text: string): Promise<any> {
  const r = await inv("materials.import", { matter_id: matterId, filename, data_base64: Buffer.from(text, "utf8").toString("base64"), mime: "text/plain" });
  if (!r.document_version_id) throw new Error(JSON.stringify(r));
  return r;
}

export async function importBytes(inv: TestKernel["inv"], matterId: string, filename: string, buf: Buffer, mime: string): Promise<any> {
  const r = await inv("materials.import", { matter_id: matterId, filename, data_base64: buf.toString("base64"), mime });
  if (!r.document_version_id) throw new Error(JSON.stringify(r));
  return r;
}

export async function runScenario(inv: TestKernel["inv"], matterId: string, scenario: string, extra: Record<string, unknown>, timeoutMs = 60_000): Promise<{ run: any; artifacts: any[]; events: any[] }> {
  const est = await inv("runs.estimate", { matter_id: matterId, scenario, document_version_ids: [], ...extra });
  if (!est.estimate_id) throw new Error(`估价失败: ${JSON.stringify(est)}`);
  const run = await inv("runs.start", {
    matter_id: matterId,
    estimate_id: est.estimate_id,
    idempotency_key: `${scenario}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  });
  if (!run.run_id) throw new Error(`起任务失败: ${JSON.stringify(run)}`);
  return waitRun(inv, run.run_id, timeoutMs);
}

export async function downloadArtifact(inv: TestKernel["inv"], artifactVersionId: string): Promise<Buffer> {
  const r = await inv("artifacts.download", { artifact_version_id: artifactVersionId });
  return Buffer.from(r.data_base64, "base64");
}

export const DEMO_CONTRACT = [
  "股权转让协议（示例文本）",
  "第七条 保密",
  "7.1 乙方应当遵守《律师法》第三十八条规定的保密义务，不得泄露在履行本协议过程中知悉的甲方商业秘密。",
  "7.2 双方其他权利义务适用《民法典》第五百零九条。",
  "联系人：张律师，手机 13800138000（示例）。",
].join("\n");

/**
 * 种一个“执行中”的任务与尝试（v9 第 04 篇 §8：模型/工具令牌必须绑定活动尝试与纪元，端点逐次复核）。
 * 直接驱动 Agent 宿主或端点的测试用它取得真实可用的身份，而不是凭空编造 rid/aid。
 */
export function liveTaskIdentity(
  tk: TestKernel,
  matterId: string,
  label: string,
  scenario = "a1.agent_task",
): { tid: string; uid: string; mid: string; rid: string; aid: string; fence: number } {
  const db = tk.kernel.db;
  const rid = `run_${label}_${Math.random().toString(36).slice(2, 8)}`;
  const aid = `att_${label}_${Math.random().toString(36).slice(2, 8)}`;
  db.run(
    `INSERT INTO runs (run_id, tenant_id, matter_id, scenario, workflow_version, status, idempotency_key, created_by)
     VALUES (?,?,?,?,?,?,?,?)`,
    [rid, tk.kernel.identity.tenantId, matterId, scenario, "test", "running", `idem-${rid}`, tk.kernel.identity.userId],
  );
  db.run(`INSERT INTO attempts (attempt_id, run_id, seq, status, fence_token) VALUES (?,?,1,'running',1)`, [aid, rid]);
  return { tid: tk.kernel.identity.tenantId, uid: tk.kernel.identity.userId, mid: matterId, rid, aid, fence: 1 };
}

/**
 * 等任务结束，期间按 decide 回答确认卡与提问卡（W1：测试扮演律师；不回答的卡片会一直等待，直到有效期过期按拒绝处理）。
 * decide 返回 null = 本轮不处理该卡（例如等另一张卡）；answer 不给出时提问一律跳过。
 */
export async function waitRunAnswering(
  inv: TestKernel["inv"],
  runId: string,
  decide: (card: any) => { decision: "approve" | "reject"; scope?: "once" | "task"; variant?: "original" | "generalized"; feedback?: string } | null,
  timeoutMs = 120_000,
  answer?: (q: any) => Record<string, unknown>,
): Promise<{ run: any; artifacts: any[]; events: any[]; cards: any[] }> {
  const deadline = Date.now() + timeoutMs;
  const cards: any[] = [];
  const seen = new Set<string>();
  for (;;) {
    const d = await inv("runs.get", { run_id: runId });
    if (["succeeded", "partial", "failed", "cancelled", "timed_out", "expired", "reconciling"].includes(d.run.status)) {
      const ev = await inv("runs.events", { run_id: runId, limit: 500 });
      return { run: d.run, artifacts: d.artifacts, events: ev.events, cards };
    }
    const it = await inv("runs.interactions", { run_id: runId }).catch(() => ({ approvals: [], questions: [] }));
    for (const c of it.approvals) {
      if (seen.has(c.approval_id)) continue;
      const r = decide(c);
      if (!r) continue;
      seen.add(c.approval_id);
      cards.push(c);
      await inv("runs.approve", { run_id: runId, approval_id: c.approval_id, object_hash: c.object_hash, nonce: c.nonce, ...r });
    }
    for (const q of it.questions) {
      if (seen.has(q.question_id)) continue;
      seen.add(q.question_id);
      const answers = answer ? answer(q) : Object.fromEntries(q.questions.map((x: any) => [x.id, { kind: "skipped" }]));
      await inv("runs.answer", { run_id: runId, question_id: q.question_id, answers });
    }
    if (Date.now() > deadline) throw new Error(`任务 ${runId} 超时`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

/**
 * 签发前逐条决定成果里每处系统核到的引用（v9.4 第 20 批 C-03 签发必过项）：测别的门禁的用例用它把支持性这一项走完。
 * 返回决定了几条。
 */
export async function decideAllCitations(inv: (m: string, p?: any) => Promise<any>, artifactVersionId: string, decision: "supported" | "acknowledged" = "supported"): Promise<number> {
  const { citations } = await inv("artifacts.citations", { artifact_version_id: artifactVersionId });
  const keys: string[] = (citations?.items ?? []).filter((i: any) => i.kind === "ok" && !i.decision).map((i: any) => i.key);
  for (const cite_key of keys) await inv("citations.decide", { artifact_version_id: artifactVersionId, cite_key, decision });
  return keys.length;
}

/**
 * 修订后全文（V55 G0③ 起任务不再登记清洁稿）：把修订稿下载下来、接受全部修改，供用例核对“改完是什么样”。
 * 产品里的清洁稿由成果页导出流程在修改处理完并签发后生成，见 v55-exports.test.ts。
 */
export async function acceptedOf(tk: { inv: (m: string, p?: Record<string, unknown>) => Promise<any> }, artifactVersionId: string): Promise<Buffer> {
  const { sanitizeDocx } = await import("@zr-legal/docx-engine");
  const d = await tk.inv("artifacts.download", { artifact_version_id: artifactVersionId });
  return sanitizeDocx(Buffer.from(d.data_base64, "base64")).docx;
}
