/** 用例里的内核替身：按路由给出用途（真实内核按任务登记判定，见 packages/kernel/test/v55-purposes.test.ts）。 */
import type { EgressPurpose } from "@zr-legal/firm-trust/purposes";
import type { GatePurpose } from "../src/index.ts";

export const useFor = (p: GatePurpose): EgressPurpose => (p === "model" ? "task" : p === "research" ? "prodb" : p);
