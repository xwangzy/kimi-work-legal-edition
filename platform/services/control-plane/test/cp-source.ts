/** 读控制面路由的全部源码（server.ts、model.ts、routes/*），给静态用例用；routes/ 里闭包变量的 cp. 前缀去掉，写法与拆分前一致。 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dirname, "../src");
export function controlPlaneSource(): string {
  return ["server.ts", "model.ts", ...readdirSync(join(SRC, "routes")).sort().map((f) => `routes/${f}`)].map((f) => readFileSync(join(SRC, f), "utf8").replace(/\bcp\./g, "")).join("\n");
}
