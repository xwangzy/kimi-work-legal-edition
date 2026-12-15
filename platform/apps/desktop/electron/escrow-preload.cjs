/** 恢复份额工具窗口的最小 IPC 桥（escrow-window.cjs）：只有这一个通道，与主界面的 kwl:* 不相通。 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("escrowTool", {
  op: (name, params) => ipcRenderer.invoke("kwl-escrow:op", name, params ?? {}),
  onGone: (cb) => ipcRenderer.on("kwl-escrow:gone", () => cb()),
});
