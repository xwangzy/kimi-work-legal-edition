/**
 * V55 C4 对照：中继用的成员链判定（firm-trust matter-chain.ts）与内核（member-log.ts）必须给出同一个答案。
 * 同一批真实签名的事件（含并发分叉、互相降级、移出者抢写、设备吊销、吊销标记、别的起点）两边各算一遍，逐条比状态、角色与链头。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEventRow, computeMatterChain, type ChainEvent } from "@zr-legal/firm-trust";
import { KernelDb } from "../../../packages/kernel/src/db.ts";
import { chainView } from "../../../packages/kernel/src/member-log.ts";
import { structurallySound } from "../src/chain-store.ts";
import { firm } from "./fixtures/chain-fixture.ts";

/** 可重复的伪随机（失败时能按种子重现）。 */
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test("随机成员历史 150 组：中继与内核的判定逐条一致（状态、角色、链头）", () => {
  const f = firm("ten_parity");
  const users = ["u1", "u2", "u3", "u4", "u5"];
  const devs = new Map(users.map((u) => [u, f.device(u)]));
  const db = new KernelDb(join(mkdtempSync(join(tmpdir(), "kwl-parity-")), "k.db"));
  db.migrate();
  db.run("PRAGMA foreign_keys = OFF");
  const seen = { rejected: 0, pending: 0, valid: 0, revoked: 0 };
  for (let seed = 1; seed <= 150; seed++) {
    const r = rng(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
    const mid = `mat_${randomUUID()}`;
    const ch = f.chain(mid);
    const ids = [ch.genesis(devs.get("u1")!, r() < 0.7 ? ["u1", "u2", "u3"] : ["u1"])];
    for (let i = 0, n = 4 + Math.floor(r() * 12); i < n; i++) {
      const by = devs.get(r() < 0.85 ? pick(["u1", "u2", "u3"]) : pick(users))!;
      const prev = [...new Set(r() < 0.65 ? [ids.at(-1)!] : [pick(ids), ...(r() < 0.5 ? [pick(ids)] : [])])];
      const x = r();
      if (x < 0.75) ids.push(ch.member(by, pick(users), pick([null, "owner", "owner", "owner", "editor", "reviewer", "viewer"]), prev, r() < 0.2 ? 2 + i : undefined));
      else if (x < 0.85) ids.push(ch.rekey(by, 2 + i, prev));
      else if (x < 0.97) ids.push(ch.mark(by, `dev_${pick(users)}`, prev));
      else ids.push(ch.genesis(by));
    }
    const anchors = { tid: f.tid, matterId: mid, rootPublicKeyPem: f.root.publicKeyPem, listed: () => true };
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const events: ChainEvent[] = [];
    ch.rows.forEach((row, i) => {
      const c = checkEventRow(row, anchors, new Date(t0 + i * 60_000).toISOString());
      assert.ok(c.ok, `种子 ${seed} 第 ${i} 条核验`);
      if (!events.some((e) => e.id === c.event.id)) events.push(c.event);
    });
    // 丢一条中间的（缺前序）
    if (r() < 0.2 && events.length > 5) events.splice(2, 1);
    const gone = new Map<string, string>(r() < 0.5 ? [[`dev_${pick(users)}`, new Date(t0 + Math.floor(r() * 12) * 60_000 - 1).toISOString()] as const] : []);
    seen.revoked += gone.size;
    db.run(`DELETE FROM cp_revoked_devices`);
    for (const [d, at] of gone) db.run(`INSERT INTO cp_revoked_devices (tenant_id, device_id, revoked_at, source) VALUES (?,?,?,?)`, [f.tid, d, at, "test"]);
    db.run(`INSERT INTO member_chain (matter_id, root_id, adopted_at) VALUES (?,?,?)`, [mid, ids[0], new Date(t0).toISOString()]);
    for (const e of events) {
      const row = ch.rows.find((x) => x.event_id === e.id)!;
      db.run(`INSERT OR IGNORE INTO member_events (event_id, matter_id, lamport, kind, author_device, author_member, payload, sig, author_cert, via_member, received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [e.id, mid, e.p.lamport, e.p.kind, e.p.author_device, e.member, row.payload, row.sig, row.author_cert, null, e.received]);
    }
    const devices = { revoked: (d: string) => gone.has(d), revokedAt: (d: string) => gone.get(d) ?? null };
    const mine = computeMatterChain(events, ids[0]!, devices);
    const theirs = chainView({ db, tenantId: f.tid } as never, mid);
    const pack = (v: { status: Map<string, unknown>; members: Map<string, { role: string | null }>; heads: string[]; maxEpoch: number }) => ({
      status: [...v.status].sort(([a], [b]) => (a < b ? -1 : 1)),
      roles: [...v.members].map(([u, m]) => [u, m.role]).sort(),
      heads: v.heads,
      epoch: v.maxEpoch,
    });
    assert.deepEqual(pack(mine), pack(theirs), `种子 ${seed}`);
    for (const s of mine.status.values()) seen[s.s] += 1;
    // 中继只存结构成立的：丢掉的不影响结论
    const sound = structurallySound(events, ids[0]!);
    const kept = computeMatterChain(events.filter((e) => sound.keep.has(e.id)), ids[0]!, devices);
    assert.deepEqual(pack(kept).roles, pack(mine).roles, `种子 ${seed}：只存结构成立的事件，角色不变`);
    assert.deepEqual(kept.heads, mine.heads, `种子 ${seed}：链头不变`);
  }
  assert.ok(seen.valid > 300 && seen.rejected > 100 && seen.pending > 20 && seen.revoked > 40, `随机场景须真的覆盖到各种判定：${JSON.stringify(seen)}`);
});
