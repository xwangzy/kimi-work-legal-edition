/** 这个方法按理先要有、本事项还没有的东西（事实、对方主张、风险卡）：开始前说一句，不拦。 */
import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "../api.ts";

export function NeedsLine({ matterId, skill }: { matterId: string; skill: string | null | undefined }): ReactNode {
  const [missing, setMissing] = useState<{ key: string; text: string }[]>([]);
  useEffect(() => {
    let live = true;
    setMissing([]);
    if (skill) void invoke<{ missing: { key: string; text: string }[] }>("skills.needs", { matter_id: matterId, skill }).then((r) => live && setMissing(r.missing)).catch(() => undefined);
    return () => void (live = false);
  }, [matterId, skill]);
  return missing.length > 0 ? (
    <p className="lk-hint" role="status">
      {missing.map((m) => m.text).join("；")}。
    </p>
  ) : null;
}
