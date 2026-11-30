/**
 * 第 74 批（v1.9.0）共享中继的部署模板：
 * - 10a F-7：开机时中继先于控制面起来、先失败一次——附加单元让 kwl@relay 排在本机控制面之后；kwl@.service 没有角色配置就跳过（多机部署时 Wants= 无害）；
 *   install / upgrade / relay-setup 都装附加单元；cloud-serve 首次取订阅等控制面最多约 20 秒（签名不符不等）。
 * monorepo（cloud-repo/template/deploy）与独立云端仓库（deploy/）两种目录布局都能跑。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const deploy = existsSync(join(root, "deploy/scripts/relay-config.mjs")) ? join(root, "deploy") : join(root, "cloud-repo/template/deploy");
const docs = existsSync(join(root, "docs/运维手册.md")) && existsSync(join(root, "deploy/scripts/relay-config.mjs")) ? join(root, "docs") : join(root, "cloud-repo/template/docs");
const read = (p: string) => readFileSync(p, "utf8");

test("F-7：中继附加单元排在本机控制面之后；模板单元没有角色配置即跳过；三个脚本都装附加单元；脚本语法", () => {
  const dropIn = read(join(deploy, "systemd/kwl@relay.service.d/10-after-control-plane.conf"));
  assert.match(dropIn, /^\[Unit\]\nAfter=kwl@control-plane\.service\nWants=kwl@control-plane\.service\n/m);
  const unit = read(join(deploy, "systemd/kwl@.service"));
  assert.match(unit, /^ConditionPathExists=\/etc\/kwl\/%i\.json$/m, "控制面在另一台主机：本机那个实例跳过，不反复重启");
  assert.match(unit, /^ExecStart=\/usr\/bin\/node scripts\/cloud-serve\.mjs --config \/etc\/kwl\/%i\.json$/m, "条件与启动用的配置是同一个文件");
  for (const s of ["install.sh", "upgrade.sh", "relay-setup.sh"]) {
    const sh = read(join(deploy, "scripts", s));
    assert.match(sh, /install -d -m 0755 \/etc\/systemd\/system\/kwl@relay\.service\.d/, s);
    assert.match(sh, /deploy\/systemd\/kwl@relay\.service\.d\/10-after-control-plane\.conf"? \/etc\/systemd\/system\/kwl@relay\.service\.d\/10-after-control-plane\.conf/, s);
    const r = spawnSync("bash", ["-n", join(deploy, "scripts", s)], { encoding: "utf8" });
    assert.equal(r.status, 0, `${s}：${r.stderr}`);
  }
  // relay-setup：装完附加单元后 daemon-reload，再起服务
  const rs = read(join(deploy, "scripts/relay-setup.sh"));
  assert.ok(rs.indexOf("10-after-control-plane.conf") < rs.indexOf("systemctl daemon-reload") && rs.indexOf("systemctl daemon-reload") < rs.indexOf("systemctl restart kwl@relay"));
  // cloud-serve：首次取订阅最多等约 20 秒，签名不符不等
  const cs = read(join(root, "scripts/cloud-serve.mjs"));
  assert.match(cs, /KWL_FEED_START_WAIT_MS \?\? 20_000/);
  assert.match(cs, /if \(feed\.lastOk \|\| \(feed\.stats\?\.rejected \?\? 0\) > 0 \|\| Date\.now\(\) >= startBy\) break;/);
  assert.match(read(join(docs, "运维手册.md")), /kwl@relay\.service\.d\/10-after-control-plane\.conf/);
});

test("C-5：relay.json 支持 tenant_max_bytes（样例写明缺省 50 GiB）；越界或写到别的角色即拒绝启动（最先核对，不等订阅控制面）；指标只有租户与字节，不带事项编号", async () => {
  const sample = JSON.parse(read(join(deploy, "config/relay.example.json")));
  assert.equal(sample.tenant_max_bytes, 50 * 1024 ** 3);
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(join(tmpdir(), "kwl-b74-c5-"));
  const run = (cfg: Record<string, unknown>) => {
    const f = join(dir, `cfg-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify(cfg));
    return spawnSync(process.execPath, [join(root, "scripts/cloud-serve.mjs"), "--config", f], { encoding: "utf8", timeout: 30_000 });
  };
  for (const bad of [0, 1024, 1.5, "50G", 2 * 1024 ** 5]) {
    const r = run({ role: "relay", listen: { host: "127.0.0.1", port: 0 }, tenant_max_bytes: bad });
    assert.equal(r.status, 2, String(bad));
    assert.match(r.stderr, /tenant_max_bytes 须为 67108864（64 MiB）～ 1125899906842624（1 PiB）之间的整数字节/, String(bad));
  }
  const wrongRole = run({ role: "gateway", listen: { host: "127.0.0.1", port: 0 }, tenant_max_bytes: 64 * 1024 ** 2 });
  assert.match(wrongRole.stderr, /tenant_max_bytes 只用于共享中继/);
  // 范围内的值通过这一步（往下因为没有证书等别的配置拒绝——说明不是卡在 tenant_max_bytes）
  const ok = run({ role: "relay", listen: { host: "127.0.0.1", port: 0 }, tenant_max_bytes: 64 * 1024 ** 2 });
  assert.doesNotMatch(ok.stderr, /tenant_max_bytes/);
  // 指标：cloud-serve 把中继的 metrics() 交给可观测性模块（同一指标监听：回环或带令牌）
  const cs = read(join(root, "scripts/cloud-serve.mjs"));
  assert.match(cs, /name: "kwl_relay_tenant_bytes", help: "[^"]+", type: "gauge", values: m\.tenants\.map\(\(t\) => \[\{ tid: t\.tid \}, t\.bytes\]\)/);
  assert.match(cs, /kwl_relay_tenant_max_bytes/);
  assert.match(cs, /kwl_relay_disk_free_bytes/);
  assert.doesNotMatch(cs.slice(cs.indexOf("kwl_relay_tenant_bytes") - 400, cs.indexOf("kwl_relay_disk_total_bytes")), /mid|matter/, "不带事项编号");
  // @ts-expect-error 脚本工具模块（.mjs，无类型声明）
  const { createObs } = await import("../../../scripts/lib/obs.mjs");
  const obs = createObs({ role: "relay", serviceMetrics: () => [{ name: "kwl_relay_tenant_bytes", help: "x", type: "gauge", values: [[{ tid: "ten_B74firm" }, 1234]] }] });
  assert.match(obs.metricsText(), /kwl_relay_tenant_bytes\{role="relay",tid="ten_B74firm"\} 1234/, "租户编号可含大写");
});

test("运维手册（第 74 批）：重置 ≠ 删除；删除后每日备份 14 份内仍在、访问日志 190 天内有随机编号；容量与水位", () => {
  const h = read(join(docs, "运维手册.md"));
  assert.match(h, /重置 ≠ 删除/);
  assert.match(h, /每日备份.*14 份/);
  assert.match(h, /访问日志.*190 天/);
  assert.match(h, /tenant_max_bytes/);
  assert.match(h, /kwl_relay_tenant_bytes/);
});

test("D-322：缺省套餐说明按实测口径（审合同含修订稿、问答），≤ 60 字、不再写“常规任务”；运维手册写明线上已存的目录要在控制台改；过时文档已更正", async () => {
  const { CNY_CATALOG, DEFAULT_CATALOG } = await import("../src/billing.ts");
  const trial = CNY_CATALOG.plans.find((p) => p.id === "trial")!;
  assert.equal(trial.note, "自助注册试用 14 天，84 元额度（按价目计），审合同（含修订稿）约 2～3 单，问答可用数百次");
  assert.equal(DEFAULT_CATALOG.plans.find((p) => p.id === "trial")!.note, "自助注册试用 14 天，2,000 万 token，审合同（含修订稿）约 2～3 单，问答可用数百次");
  // 修复 FX5（B·QB-3）：两次实测 22.7 / 36.5 元一单，写区间、两端取下限（标准 210、专业 525、旗舰 1,260、试用 84）
  assert.deepEqual(CNY_CATALOG.plans.map((p) => /约 (\d+～\d+) 单/.exec(p.note ?? "")?.[1]), ["5～9", "14～23", "34～55", "2～3"]);
  for (const p of CNY_CATALOG.plans) {
    const [lo, hi] = /约 (\d+)～(\d+) 单/.exec(p.note ?? "")!.slice(1).map(Number);
    assert.deepEqual([lo, hi], [Math.floor(p.seat_quota / 36.5), Math.floor(p.seat_quota / 22.7)], `${p.id}：按 36.5～22.7 元 / 单折算`);
  }
  assert.deepEqual(DEFAULT_CATALOG.plans.map((p) => /约 (\d+～\d+) 单/.exec(p.note ?? "")?.[1]), ["5～9", "14～23", "34～55", "2～3"], "tokens 目录沿用同一组单数");
  for (const p of [...CNY_CATALOG.plans, ...DEFAULT_CATALOG.plans]) {
    assert.ok((p.note ?? "").length <= 60, `${p.id}：控制台说明至多 60 字`);
    assert.doesNotMatch(p.note ?? "", /常规任务/);
    assert.match(p.note ?? "", /审合同（含修订稿）约 \d+～\d+ 单，问答可用/);
  }
  const billing = read(join(root, "services/control-plane/src/billing.ts"));
  assert.doesNotMatch(billing, /约 5 单/, "删掉与说明自相矛盾的注释");
  assert.match(billing, /只有两个样本/, "估算依据写在注释里");
  assert.match(billing, /36\.5 元 \/ 单/, "第二个样本（B·QB-3）写在注释里");
  // FX10（M5）：1.9.0 启动迁移自动换仍是旧版缺省原文的说明；运营改过的需手工核对
  assert.match(read(join(docs, "运维手册.md")), /1\.9\.0 首次启动时自动迁移一次/);
  assert.match(read(join(docs, "运维手册.md")), /若说明被运营改过（哪怕一个字）、额度改过、或是自建的套餐，迁移不动——需手工核对/);
  const old = join(root, "docs/部署-云端控制台与桌面端对接.md");
  const { existsSync: ex } = await import("node:fs");
  if (ex(old)) {
    const d = read(old);
    assert.doesNotMatch(d, /每席每月约 (80|200|480) 单常规任务/);
    assert.match(d, /第 74 批（D-322）更正/);
  }
});
