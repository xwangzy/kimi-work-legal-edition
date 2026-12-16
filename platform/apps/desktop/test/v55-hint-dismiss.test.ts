import { test } from "node:test";
import assert from "node:assert/strict";
import { dismiss, dismissed, hintDigest } from "../src/lib/hint-dismiss.ts";
import { setProfileScope } from "../src/lib/profile-scope.ts";

test("点过“不用”的提示：只存摘要，看不出事项与日期；换账号不互相影响", () => {
  const kept = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const key = "mat_0001|开庭|2027-01-20";
  setProfileScope("a".repeat(16));
  assert.equal(dismissed(key), false);
  dismiss(key);
  dismiss(key);
  assert.equal(dismissed(key), true);
  assert.equal(dismissed("mat_0001|开庭|2027-01-21"), false);
  const raw = [...kept].flat().join("\n");
  assert.doesNotMatch(raw, /mat_0001|开庭|2027/);
  assert.deepEqual(JSON.parse([...kept.values()][0]!), [hintDigest(key)], "点两次只记一条");
  setProfileScope("b".repeat(16));
  assert.equal(dismissed(key), false);
  setProfileScope(null);
});
