/**
 * 法规库包构建流水线（方案 v5.0 第 4 篇 §9、第 5 篇 §2）：
 * sources/*.json（人工采集形态种子）→ 签名只读 SQLite 包（dist/lawdb.sqlite + lawdb.manifest.json）。
 * 现状（2026-11-22，V32）：41 部按官方发布文本采集并与第二官方来源比对（含数据出境三部规章、个人信息出境认证办法；《律师法》两版已换成国家法律法规数据库官方 Word 全文），
 * 第 78 批、V55 批后共 53 部（社会保险法、劳务派遣暂行规定、住房公积金管理条例两版为 V55 批），数目以用例为准；
 * 另有法规目录 1 部（《网络数据安全管理条例》，只登记名称、施行日与总条数，不收正文）；
 * 不自动化抓取国家法律法规数据库；商业源未签约前不得入库。
 * 另构建测试夹具包 test-fixtures/lawdb-renumber-demo.sqlite（随包种子 + 夹具里演绎的《律师法》“2026 修正本”（68 条、演绎文本）与 38→41 条号迁移，
 * 只用于测试改号拦截机制；v9.4 第 19 批 S-07）——安装包与内容分发只取 dist/，夹具不随包。
 * 2026-11-20 起随包种子已含真实的《律师法》2026 修正本（2026-08-28 修改决定，2026-09-01 施行，65 条，只收第四十一条）与 38→41 迁移：
 * 夹具里同 lsv_id 的版本覆盖种子版本，条号迁移按（原版本, 新版本, 主题）去重——夹具包仍是演绎文本，与真实修正本无关。
 * 用法：npm run build:lawdb（根目录）。
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openLawdb } from "@zr-legal/lawdb";
import { contentSummary, createPackageDb, ensureContentSigningKey, insertLaw, insertRegistry, loadJson, signAndWriteManifest } from "./lib/build-util.mjs";
import { releaseContentSigningKey } from "../../scripts/lib/dev-content-keys.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const distDir = join(here, "dist");
const outFile = join(distDir, "lawdb.sqlite");
const fixtureFile = join(here, "test-fixtures", "lawdb-renumber-demo.sqlite");

// 第 60 批 H2：设 KWL_CONTENT_SIGNING_KEY_FILE 时用生产内容签名密钥（scripts/lib/dev-content-keys.mjs releaseContentSigningKey）
const key = releaseContentSigningKey(root) ?? ensureContentSigningKey(join(root, "content", "keys"));
const registry = loadJson(join(here, "sources", "source_registry.json"));
const lawsDoc = loadJson(join(here, "sources", "laws.json"));
// 节假日表随法规库签名分发（v9.4 第 21 批）：每年一行，签名覆盖
const holidaysDoc = loadJson(join(here, "sources", "holidays.json"));

const fixtureDoc = loadJson(join(here, "sources", "test-fixtures", "renumber-demo.json"));

/** 夹具叠加：把被叠加法规的旧版本改为已修改、追加虚构新版本与迁移登记（不改随包种子文件本身）。 */
function withFixture(laws, overlay) {
  const out = structuredClone(laws);
  for (const o of overlay) {
    const law = out.find((l) => l.law_id === o.law_id);
    if (!law) throw new Error(`夹具叠加的法规不在种子里：${o.law_id}`);
    const old = law.versions.find((v) => v.lsv_id === o.supersede.lsv_id);
    if (!old) throw new Error(`夹具叠加的版本不在种子里：${o.supersede.lsv_id}`);
    old.superseded = o.supersede.superseded;
    old.effectiveness = o.supersede.effectiveness;
    for (const nv of o.add_versions) {
      const i = law.versions.findIndex((v) => v.lsv_id === nv.lsv_id);
      if (i >= 0) law.versions[i] = nv;
      else law.versions.push(nv);
    }
    const key = (r) => `${r.from_lsv_id}|${r.to_lsv_id}|${r.topic}`;
    const seen = new Set((law.renumbering ?? []).map(key));
    law.renumbering = [...(law.renumbering ?? []), ...o.renumbering.filter((r) => !seen.has(key(r)))];
  }
  return out;
}

function build(file, laws, purpose) {
  const db = createPackageDb(file);
  db.transaction(() => {
    insertRegistry(db, registry);
    for (const law of laws) insertLaw(db, law);
    for (const y of holidaysDoc.years) db.prepare(`INSERT INTO holidays (year, doc) VALUES (?, ?)`).run(y.year, JSON.stringify(y));
  })();
  const manifest = signAndWriteManifest(db, file, { kind: "full", builtAt: new Date().toISOString(), privateKeyPem: key.privateKeyPem, publicKeyPem: key.publicKeyPem, ...(purpose ? { purpose } : {}) });
  const summary = contentSummary(db);
  db.close();
  return { manifest, summary };
}

const { manifest, summary } = build(outFile, lawsDoc.laws);
const fixture = build(fixtureFile, withFixture(lawsDoc.laws, fixtureDoc.overlay), "test_fixture");

// 自检：按运行时同一路径加载验签
const check = openLawdb(outFile, { expectedSignerPubPem: key.publicKeyPem });
const st = check.status();
check.close();

console.log(`[build:lawdb] 内容签名公钥指纹: ${manifest.signer_key_id}`);
console.log(`[build:lawdb] 产物: ${outFile}（+ lawdb.manifest.json）`);
console.log(`[build:lawdb] 包版本: ${manifest.package_version} · ${st.laws_count} 部 / ${st.versions_count} 版本 / ${st.articles_count} 条正文`);
console.log(`[build:lawdb] 内容表行数: ${JSON.stringify(summary)}`);
console.log(`[build:lawdb] 节假日表: ${holidaysDoc.years.map((y) => y.year).join("、")} 年`);
console.log(`[build:lawdb] 测试夹具（不随包）: ${fixtureFile} · 条号迁移 ${fixture.summary.renumbering ?? "?"} 组`);
console.log(`[build:lawdb] 注意：官方采集版本多数未采集公报期号（V32 入库的规章已登记公报期号、未采集页码）；法规目录一档只登记条数与施行日、不收正文；测试夹具里的《律师法》“2026 修正本”是演绎文本`);
