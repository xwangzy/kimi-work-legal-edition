/** 关窗、退出前先存没存的字（V55 评审 P0-1）：没有没存的段不介入；存完照走；存不上问一句；界面没应答按还剩算。 */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const { createUnsavedGuard } = createRequire(import.meta.url)("../../../apps/desktop/electron/unsaved-guard.cjs") as any;

function setup(reply: (n: number) => number | null, answer = 0) {
  const ipc = new EventEmitter();
  const asked: string[] = [];
  const wc: any = new EventEmitter();
  wc.id = 7;
  let sends = 0;
  wc.send = (ch: string, token: number) => {
    assert.equal(ch, "kwl:save-now");
    const left = reply(++sends);
    if (left !== null) setImmediate(() => ipc.emit("kwl:saved", { sender: wc }, token, left));
  };
  const win: any = new EventEmitter();
  Object.assign(win, { webContents: wc, closed: 0, isDestroyed: () => win.closed > 0, isMinimized: () => false, show() {}, close() {
    let stop = false;
    win.emit("close", { preventDefault: () => (stop = true) });
    if (!stop) win.closed++;
  } });
  const dialog = { showMessageBox: async (_w: unknown, o: any) => (asked.push(o.message), { response: answer }) };
  const g = createUnsavedGuard({ ipcMain: ipc, dialog, windows: () => (win.closed ? [] : [win]), fromAppMainFrame: (e: any) => e.sender === wc, waitMs: 60 });
  g.attach(win);
  const report = (n: unknown, sender: any = wc): void => void ipc.emit("kwl:unsaved", { sender }, n);
  return { g, win, asked, report, sends: () => sends };
}
const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("没有没存的段：关窗、退出都不介入", () => {
  const s = setup(() => 0);
  assert.equal(s.g.any(), false);
  s.win.close();
  assert.equal(s.win.closed, 1);
  assert.equal(s.sends(), 0);
});

test("有没存的：先让界面存，存完自己关，不问", async () => {
  const s = setup(() => 0);
  s.report(2);
  assert.equal(s.g.any(), true);
  s.win.close();
  s.win.close();
  assert.equal(s.win.closed, 0);
  await tick();
  assert.equal(s.win.closed, 1);
  assert.equal(s.sends(), 1, "连着关两次只叫存一次");
  assert.deepEqual(s.asked, []);
});

test("存不上：问一句；选回去看看就不关，选不要了才关", async () => {
  const a = setup(() => 1, 0);
  a.report(1);
  a.win.close();
  await tick();
  assert.equal(a.win.closed, 0);
  assert.deepEqual(a.asked, ["有 1 段还没有存上"]);
  const b = setup(() => 1, 1);
  b.report(1);
  b.win.close();
  await tick();
  assert.equal(b.win.closed, 1);
});

test("界面没有应答：限时后按报过的段数问；别的框架报的数不算", async () => {
  const s = setup(() => null, 0);
  s.report(3, { id: 9 });
  assert.equal(s.g.any(), false);
  s.report("3");
  assert.equal(s.g.any(), false);
  s.report(3);
  assert.equal(await s.g.settle(), false);
  assert.deepEqual(s.asked, ["有 3 段还没有存上"]);
});
