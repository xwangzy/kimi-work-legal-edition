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
