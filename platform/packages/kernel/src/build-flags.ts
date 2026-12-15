/**
 * 构建期常量（scripts/build-kernel.mjs 的 esbuild define 写入）：随客户端分发的制品里恒为 true，直接跑源码（开发、用例）为 false。
 * 只用来关掉“开发形态才有的便利”——不读环境变量、不读配置，装好的产品里打不开。
 */
declare const __KWL_BUNDLED__: boolean | undefined;
export const BUNDLED: boolean = typeof __KWL_BUNDLED__ !== "undefined" && __KWL_BUNDLED__ === true;
