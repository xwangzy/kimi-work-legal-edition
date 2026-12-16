"use strict";
/**
 * 关窗、退出、装更新之前先把没存的字存掉（V55 评审 P0-1）。
 * 界面有没存的段时报一个数；要退出时主进程请界面先存，等它回话（限时）；还剩没存上的，问一句再决定退不退。
 * 没有没存的段时完全不介入：退出路径和原来一样。
 */
const WAIT_MS = 2_500;

function createUnsavedGuard({ ipcMain, dialog, windows, fromAppMainFrame, waitMs = WAIT_MS }) {
  const counts = new Map();
  const waiting = new Map();
  const passed = new WeakSet();
  let seq = 0;
  let asking = null;

  ipcMain.on("kwl:unsaved", (e, n) => {
    if (!fromAppMainFrame(e)) return;
    const id = e.sender.id;
    if (Number.isInteger(n) && n > 0) {
      if (!counts.has(id)) e.sender.once("destroyed", () => counts.delete(id));
      counts.set(id, n);
    } else counts.delete(id);
  });
  ipcMain.on("kwl:saved", (e, token, left) => {
    if (!fromAppMainFrame(e)) return;
    const w = waiting.get(token);
    if (w && w.sender === e.sender.id) w.done(Number.isInteger(left) && left > 0 ? left : 0);
  });

  const dirtyOf = (win) => (win.isDestroyed() ? 0 : (counts.get(win.webContents.id) ?? 0));
  const flush = (win) =>
    new Promise((resolve) => {
      const token = ++seq;
      const id = win.webContents.id;
      const done = (left) => {
        clearTimeout(t);
        waiting.delete(token);
        resolve(left);
      };
      // 界面没有应答（卡住、崩溃）：按还剩报过的那么多算
      const t = setTimeout(() => done(counts.get(id) ?? 0), waitMs);
      waiting.set(token, { sender: id, done });
      win.webContents.send("kwl:save-now", token);
    });

  /** 存完返回 true；还有没存上的，律师选了仍然退出才返回 true。同时来的几次合成一次。 */
  const settle = (wins = windows()) => {
    asking ??= (async () => {
      for (const win of wins) {
        if (dirtyOf(win) === 0) continue;
        const left = await flush(win);
        if (left === 0 || win.isDestroyed()) {
          if (!win.isDestroyed()) counts.delete(win.webContents.id);
          continue;
        }
        if (win.isMinimized()) win.restore();
        win.show();
        const r = await dialog.showMessageBox(win, { type: "warning", title: "还有没存上的内容", message: `有 ${left} 段还没有存上`, detail: "现在退出，这几段就没有了。可以先回去把它们复制出来，或等后台服务恢复后再试。", buttons: ["回去看看", "不要了，退出"], defaultId: 0, cancelId: 0, noLink: true });
        if (r.response !== 1) return false;
        if (!win.isDestroyed()) counts.delete(win.webContents.id);
      }
      return true;
    })().finally(() => (asking = null));
    return asking;
  };

  return {
    any: () => windows().some((w) => dirtyOf(w) > 0),
    settle,
    attach(win) {
      win.on("close", (e) => {
        if (passed.has(win) || dirtyOf(win) === 0) return;
        e.preventDefault();
        void settle([win]).then((ok) => {
          if (!ok || win.isDestroyed()) return;
          passed.add(win);
          win.close();
        });
      });
    },
  };
}

module.exports = { createUnsavedGuard, WAIT_MS };
