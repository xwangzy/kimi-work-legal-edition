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
