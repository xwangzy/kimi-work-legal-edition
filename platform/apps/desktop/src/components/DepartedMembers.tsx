/**
 * 设置 → 账号与团队 → 离所同事（复核 R15A-05）：你负责的团队事项里，还有电脑已全部停用的成员（多为离所、也可能在换电脑）。
 * 移出他会换新的事项密钥（界面不讲密钥），他手里的旧电脑拿不到此后的新内容；还在换电脑的同事等新电脑到位后再加回即可。没有这样的成员时不显示。
 * 第 74 批（D-313）：内核起也列出团队体系里已离开团队的人（被移出 / 退出 / 停用；电脑并没有停用）——说法按原因写（lib/team-matters.ts），
 * 不再一律说“电脑都已停用”。
 */
import { useEffect, useState } from "react";
import { members } from "../api.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { memberLabel } from "../lib/offboarding.ts";
import { departedItemQuestion, departedItemTag, departedLead, teamFaultText } from "../lib/team-matters.ts";

export function DepartedMembers() {
  const [items, setItems] = useState<Awaited<ReturnType<typeof members.departedInMatters>>["items"]>([]);
  const [msg, setMsg] = useState("");
  const load = () =>
    members
      .departedInMatters()
      .then((r) => setItems(r.items))
      .catch(() => setItems([]));
  useEffect(() => {
    void load();
  }, []);
  if (items.length === 0 && !msg) return null;
  return (
    <div className="device-row">
      <div className="device-k">离所同事</div>
      <div>
        <div className="lead-note">{departedLead(items)}</div>
        {items.map((x) => {
          const who = memberLabel({ name: x.name, member_id: x.user_id, is_me: false });
          const ask = departedItemQuestion(who, x.reason);
          return (
            <div key={`${x.matter_id}-${x.user_id}`}>
              「{x.title}」· {who}
              {departedItemTag(x.reason, x.removed_from_firm)}{" "}
              <ConfirmButton
                label="移出事项"
                className="btn-ghost btn-danger btn-sm"
                question={ask.question}
                confirmLabel={ask.confirm}
                onConfirm={async () => {
                  try {
                    await members.removeDepartedFromMatter(x.matter_id, x.user_id);
                    setMsg("已移出：他的电脑拿不到此后的新内容");
                  } catch (e) {
                    // 第 74 批：中软还没确认、要先接手同步管理等原因按律师层的话说（内核原句）
                    setMsg(teamFaultText(e));
                  }
                  void load();
                }}
              />
            </div>
          );
        })}
        {msg && (
          <p className="muted" role="status">
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}
