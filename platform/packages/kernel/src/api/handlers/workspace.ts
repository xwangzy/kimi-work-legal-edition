/**
 * 工作文件夹：本机文件夹与事项的对应、同步与落盘。
 */
import { DomainError, sha256Hex, validation } from "@zr-legal/domain";
import { GUIDE_STEP_KEYS, WORKSPACE_ROLES, accountMetaOf, inviteCodeOf, kindOf, personOf, teamNameOf, validAid, workspaceItems } from "../../services/workspaces.ts";
import { type Identity } from "../../identity.ts";
import { accountErrorText } from "../../account-session.ts";
import { type Handler, audit } from "../model.ts";
import type { ApiContext } from "./context.ts";

export function createWorkspaceHandlers(cx: ApiContext) {
  /** 第 44 批账号接口：需要控制面与本机会话存放处（开发形态没有）。 */
  /**
   * 第 72 批（V46，D-305，契约 02 §7）：工作空间与团队。内核只做代理（账号会话 + 设备签名，经闸门的控制面通道）；
   * 云端没有对应能力（/v1/meta.features）时返回 { supported: false }（界面据此隐藏入口），不抛错。
   * workspaces.switch / teams.join / teams.leave 的结果与第 68 批“换账号登录”同形（deps.account.switchTo：同档案直接进 / 新档案开通 / 满额抛带电脑列表的 409）。
   */
  function workspaceHandlers(): Record<string, Handler> {
    const has = async (f: string): Promise<boolean> => {
      if (!cx.deps.controlPlane || !cx.deps.account) return false;
      const fs = (await cx.deps.account.features?.()) ?? null;
      return !!fs && fs.includes(f);
    };
    const unsupported = (extra: Record<string, unknown> = {}) => ({ supported: false, ...extra });
    const aidOf = (v: unknown): string => {
      if (!validAid(v)) throw validation("工作空间编号不合法");
      return v;
    };
    const memberAidOf = (v: unknown): string => {
      if (!validAid(v)) throw validation("成员编号不合法");
      return v;
    };
    /** 切换类应答（与登录同形）→ 与“换账号登录”同一条路。应答就是当前这个工作空间时不切换。 */
    const switchWith = (j: Record<string, unknown>, id: Identity, action: string): Record<string, unknown> => {
      const acc = (j.account ?? {}) as Record<string, unknown>;
      const cur = cx.deps.account?.current?.() ?? { tid: id.tenantId, member_slug: "" };
      if (acc.tid === cur.tid && acc.member_slug === cur.member_slug) {
        cx.deps.account?.noteMeta?.(j);
        return { ok: true, switched: false, same: true };
      }
      if (!cx.deps.account?.switchTo) throw new DomainError("conflict", accountErrorText("device_mismatch"), 409);
      const r = cx.deps.account.switchTo(j);
      audit(cx.db, id, action, "user", id.userId, undefined, cx.keyctx);
      return r;
    };
    const localOnlyCurrent = (): Record<string, unknown> | null => {
      const s = cx.deps.account?.session() ?? null;
      const kind = cx.deps.account?.meta?.()?.workspace_kind ?? null;
      return s && kind ? { aid: s.aid, tid: s.tid, kind, name: s.name, role: s.role, status: "active", current: true, local_profile: true } : null;
    };
    const handlers: Record<string, Handler> = {
      "workspaces.list": async (_p, id) => {
        const cp = cx.requireCpAccount();
        const profiles = cx.deps.account?.localProfiles?.() ?? [];
        const cur = cx.deps.account?.current?.() ?? null;
        if (!(await has("workspaces"))) {
          // 旧云端：只给当前一项（/v1/auth/me 取得到就用它，取不到用本机会话）；没有切换入口
          let me: Record<string, unknown> | null = null;
          try {
            me = await cp.account("GET", "/v1/auth/me");
            cx.deps.account?.noteMeta?.(me);
          } catch {
            me = null;
          }
          const acc = (me?.account ?? null) as Record<string, unknown> | null;
          const kind = cx.deps.account?.meta?.()?.workspace_kind ?? (acc ? (acc.personal === true ? "personal" : acc.personal === false ? "team" : null) : null);
          const one = acc && kind ? workspaceItems([{ aid: acc.aid, tid: acc.tid, kind, name: (acc.org as { name?: unknown } | undefined)?.name ?? acc.name, role: acc.role, status: "active", current: true }], profiles, cur) : [];
          const current = one[0] ?? localOnlyCurrent();
          return unsupported({ ...(current ? { current } : {}), workspaces: current ? [current] : [] });
        }
        const j = await cx.accountCp(() => cp.account("GET", "/v1/auth/workspaces"));
        const list = workspaceItems(j.workspaces, profiles, cur);
        const current = list.find((w) => w.current) ?? null;
        if (current) cx.deps.account?.noteMeta?.({ workspace: { kind: current.kind } });
        const person = personOf(j.person);
        // 第 74 批（D-317）：云端会为离开团队时没有别的工作空间的人开个人工作室（退出团队的入口与说明据此）；同时记下别的工作空间个数（U-5）
        cx.deps.account?.noteMeta?.({ workspaces: j.workspaces, ...(person && typeof person.exit_studio_trial === "boolean" ? { person: { exit_studio_trial: person.exit_studio_trial } } : {}) });
        return { supported: true, exit_studio: await has("team_exit_studio"), ...(person ? { person } : {}), ...(current ? { current } : {}), workspaces: list };
      },
      "workspaces.switch": async (p, id) => {
        const cp = cx.requireCpAccount();
        const aid = aidOf(p?.aid);
        if (!(await has("workspaces"))) return unsupported();
        if (cx.deps.account?.session()?.aid === aid) return { ok: true, switched: false, same: true };
        const j = await cx.accountCp(() => cp.account("POST", "/v1/auth/workspaces/switch", { aid, client: cx.clientInfo(), account_switch: true }));
        return switchWith(j, id, "account.workspace_switch");
      },
      "workspace.upgrade": async (p, id) => {
        const cp = cx.requireCpAccount();
        const name = teamNameOf(p?.name);
        if (!name) throw validation("团队名称须为 2～40 个字");
        if (!(await has("workspaces"))) return unsupported();
        const j = await cx.accountCp(() => cp.account("POST", "/v1/workspace/upgrade", { name }));
        // 本机状态随即改为团队（界面据 workspace_kind 显示团队功能）；许可与策略随下一次同步更新，这里立即同步一次
        // 第 72 批（复测 N8）：连同新名称一起记下（本机律所名称随之改为团队名，对外文书署名等读它）
        cx.deps.account?.noteMeta?.({ workspace: { kind: kindOf((j.workspace as { kind?: unknown } | undefined)?.kind) ?? "team", tid: id.tenantId, name: typeof (j.workspace as { name?: unknown } | undefined)?.name === "string" ? (j.workspace as { name: string }).name : name } });
        audit(cx.db, id, "workspace.upgrade_team", "tenant", id.tenantId, sha256Hex(name), cx.keyctx);
        void cp.sync().catch(() => undefined);
        return { ok: true, ...(j.workspace && typeof j.workspace === "object" ? { workspace: j.workspace } : {}) };
      },
      "teams.join": async (p, id) => {
        const cp = cx.requireCpAccount();
        const code = inviteCodeOf(p?.code);
        if (!code) throw validation("邀请码是 16 位字母与数字（形如 XXXX-XXXX-XXXX-XXXX）");
        if (!(await has("workspaces"))) return unsupported();
        const j = await cx.accountCp(() => cp.account("POST", "/v1/teams/join", { code, client: cx.clientInfo(), account_switch: true }));
        return switchWith(j, id, "team.join");
      },
      "teams.leave": async (_p, id) => {
        const cp = cx.requireCpAccount();
        if (!(await has("workspaces"))) return unsupported();
        const j = await cx.accountCp(() => cp.account("POST", "/v1/teams/leave", { client: cx.clientInfo(), account_switch: true }));
        // 应答带切回的工作空间（主账号或另一工作空间的切换应答）：可能就是应答本身，也可能在 switch 字段里
        const sw = (j.switch && typeof j.switch === "object" ? j.switch : j) as Record<string, unknown>;
        audit(cx.db, id, "team.leave", "tenant", id.tenantId, undefined, cx.keyctx);
        if (typeof sw.session_token !== "string" || !sw.account) return { ok: true, switched: false, left: true };
        return { ...switchWith(sw, id, "account.workspace_switch"), left: true };
      },
      "team.invites.list": async () => {
        const cp = cx.requireCpAccount();
        if (!(await has("team_invites"))) return unsupported({ invites: [] });
        return { supported: true, ...(await cx.accountCp(() => cp.account("GET", "/v1/team/invites"))) };
      },
      "team.invites.create": async (p, id) => {
        const cp = cx.requireCpAccount();
        const name = typeof p?.name === "string" ? p.name.replace(/\s+/g, " ").trim() : "";
        if ([...name].length < 1 || [...name].length > 40) throw validation("请填写被邀请人的姓名（至多 40 个字）");
        const role = p?.role ?? "lawyer";
        if (!WORKSPACE_ROLES.includes(role)) throw validation("角色须为管理员、合伙人、律师或助理");
        const hint = p?.phone_hint === undefined || p?.phone_hint === null || p?.phone_hint === "" ? null : String(p.phone_hint).replace(/\s+/g, "");
        if (hint !== null && !/^[0-9*]{4,11}$/.test(hint)) throw validation("手机号提示只填数字（可只填后四位）");
        if (!(await has("team_invites"))) return unsupported();
        const r = await cx.accountCp(() => cp.account("POST", "/v1/team/invites", { name, role, ...(hint ? { phone_hint: hint } : {}) }));
        audit(cx.db, id, "team.invite_create", "tenant", id.tenantId, undefined, cx.keyctx);
        // 邀请码明文只此一次（云端只存 HMAC）：原样交界面显示，本机不留
        return { supported: true, ...r };
      },
      "team.invites.revoke": async (p, id) => {
        const cp = cx.requireCpAccount();
        const iid = typeof p?.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p.id) ? p.id : null;
        if (!iid) throw validation("邀请编号不合法");
        if (!(await has("team_invites"))) return unsupported();
        await cx.accountCp(() => cp.account("POST", `/v1/team/invites/${iid}/revoke`, {}));
        audit(cx.db, id, "team.invite_revoke", "invite", iid, undefined, cx.keyctx);
        return { supported: true, ok: true };
      },
      "team.members.list": async () => {
        const cp = cx.requireCpAccount();
        if (!(await has("workspaces"))) return unsupported({ members: [] });
        // 第 74 批（D-316）：云端有交接计数能力时，成员行的 handover（null = 他的电脑没上报过）才有意义；旧云端界面照旧
        return { supported: true, handover_supported: await has("member_handover"), exit_studio_supported: await has("team_exit_studio"), ...(await cx.accountCp(() => cp.account("GET", "/v1/firm/members"))) };
      },
      // 第 74 批（D-316）：他的电脑上报过还有没交接的事项时，管理员勾选“放弃交接”才带 waive_handover（云端据此放行并记审计）
      "team.members.remove": async (p, id) => memberAction(p, id, "remove", p?.waive_handover === true ? { waive_handover: true } : {}),
      "team.members.disable": async (p, id) => memberAction(p, id, "disable", {}),
      "team.members.enable": async (p, id) => memberAction(p, id, "enable", {}),
      "team.members.role": async (p, id) => {
        if (!WORKSPACE_ROLES.includes(p?.role)) throw validation("角色须为管理员、合伙人、律师或助理");
        const r = await memberAction(p, id, "role", { role: p.role });
        // 第 76 批第二轮评分 N1：团队的角色只在云端改，本机成员表原来不跟——这位成员之后换电脑，确认时就成了“申请被改动过”。
        // 在本机改的角色（云端已接受）同步到本机已有的成员行；不新建成员行，也不动本机自己的那一行（它跟本机证书走）
        const slug = (r as any)?.member?.member_slug;
        if (r.ok && typeof slug === "string" && /^[a-z0-9][a-z0-9_-]{0,47}$/.test(slug)) {
          const uid = `usr_${cx.config.firmSlug}_${slug}`;
          const mapped = ({ admin: "firm_admin", partner: "partner", lawyer: "lawyer", assistant: "paralegal" } as Record<string, string>)[p.role];
          if (mapped && uid !== id.userId) cx.db.run(`UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?`, [mapped, id.tenantId, uid]);
        }
        return r;
      },
      "team.members.limits": async (p, id) => {
        const v = p?.device_limit;
        if (!(v === null || (Number.isSafeInteger(v) && v >= 1 && v <= 99))) throw validation("电脑上限须为 1～99 的整数，或不单独设置（跟随套餐）");
        return memberAction(p, id, "limits", { device_limit: v });
      },
      "team.members.seat": async (p, id) => {
        const cp = cx.requireCpAccount();
        const aid = memberAidOf(p?.aid);
        if (typeof p?.assign !== "boolean") throw validation("assign 须为 true（分配席位）或 false（释放席位）");
        if (!(await has("workspaces"))) return unsupported();
        const r = await cx.accountCp(() => cp.account("POST", `/v1/firm/seats/${aid}/${p.assign ? "assign" : "release"}`, {}));
        audit(cx.db, id, p.assign ? "team.seat_assign" : "team.seat_release", "user", aid, undefined, cx.keyctx);
        return { supported: true, ok: true, ...r };
      },
      "team.policy.memberDevice": async (p, id) => {
        const cp = cx.requireCpAccount();
        const policy = p?.policy;
        if (policy !== "auto" && policy !== "approve") throw validation("policy 须为 auto（直接登记）或 approve（须管理员确认）");
        if (!(await has("workspaces"))) return unsupported();
        const r = await cx.accountCp(() => cp.account("PUT", "/v1/firm/policy/member-device", { policy }));
        audit(cx.db, id, "team.policy_member_device", "tenant", id.tenantId, sha256Hex(policy), cx.keyctx);
        return { supported: true, ok: true, ...r };
      },
      // 第 72 批（U-2，D-304）：这台由账号签发钥登记的团队成员电脑申请接收团队共享事项（管理员在律所根电脑上核对 12 位核对码后确认）。
      // state：confirmed（已可接收）/ none / pending（带核对码）/ rejected / expired / withdrawn；云端没有这项能力时 { supported: false }
      "team.deviceShare.status": async () => {
        cx.requireCpAccount();
        const ds = cx.deps.deviceShare;
        if (!ds) return unsupported();
        if (ds.issuer() === "firm_root") return { supported: true, ...ds.confirmedView() };
        if (!(await has("device_share_confirm"))) return unsupported({ issuer: ds.issuer() });
        return { supported: true, ...(await ds.status()) };
      },
      "team.deviceShare.request": async () => {
        cx.requireCpAccount();
        const ds = cx.deps.deviceShare;
        if (!ds) return unsupported();
        if (ds.issuer() === "firm_root") return { supported: true, state: "confirmed", issuer: "firm_root" };
        if (!(await has("device_share_confirm"))) return unsupported({ issuer: ds.issuer() });
        return { supported: true, ...(await ds.request()) };
      },
      "team.deviceShare.withdraw": async () => {
        cx.requireCpAccount();
        const ds = cx.deps.deviceShare;
        if (!ds) return unsupported();
        return { supported: true, ...(await ds.withdraw()) };
      },
      // 第 72 批（补测 D5）：被拒 / 过期的结果一直保留到重新申请或这里“知道了”
      "team.deviceShare.dismiss": async () => {
        cx.requireCpAccount();
        const ds = cx.deps.deviceShare;
        if (!ds) return unsupported();
        return { supported: true, ...ds.dismiss() };
      },
      "account.onboarding": async (p) => {
        const cp = cx.requireCpAccount();
        if (!(await has("onboarding_state"))) return unsupported({ completed_at: null, dismissed_at: null });
        const m = cx.deps.account?.meta?.() ?? null;
        const fresh = m?.onboarding && Date.now() - Date.parse(m.fetched_at) < 5 * 60_000 && p?.refresh !== true;
        if (!fresh) {
          const j = await cx.accountCp(() => cp.account("GET", "/v1/auth/me"));
          cx.deps.account?.noteMeta?.(j);
        }
        const ob = cx.deps.account?.meta?.()?.onboarding ?? null;
        // 第 75 批（复评 P1-4）：五步按账号记（steps）、看过导览按账号记（tour_seen_at）；旧云端不给这两项（steps_supported: false）
        return { supported: true, completed_at: ob?.completed_at ?? null, dismissed_at: ob?.dismissed_at ?? null, steps_supported: Array.isArray(ob?.steps), steps: ob?.steps ?? [], tour_seen_at: ob?.tour_seen_at ?? null };
      },
      "account.onboardingMark": async (p) => {
        const cp = cx.requireCpAccount();
        // 第 75 批（复评 P1-4）：steps（五步中本机已完成的键）与 tour_seen（看过导览）——只有步骤名，没有事项、文件或内容
        const steps = Array.isArray(p?.steps) ? GUIDE_STEP_KEYS.filter((k) => (p.steps as unknown[]).includes(k)) : [];
        const body = {
          ...(p?.completed === true ? { completed: true } : {}),
          ...(p?.dismissed === true ? { dismissed: true } : {}),
          ...(p?.tour_seen === true ? { tour_seen: true } : {}),
          ...(steps.length > 0 ? { steps } : {}),
        };
        if (Object.keys(body).length === 0) throw validation("请给 completed / dismissed / tour_seen: true，或 steps");
        if (!(await has("onboarding_state"))) return unsupported({ ok: false });
        // 旧云端（没有 onboarding_steps）只认完成 / 关闭：另两项不发，免得被拒
        const extra = await has("onboarding_steps");
        const sent = extra ? body : { ...(body.completed ? { completed: true } : {}), ...(body.dismissed ? { dismissed: true } : {}) };
        if (Object.keys(sent).length === 0) return { ok: false, supported: false };
        const r = await cx.accountCp(() => cp.account("POST", "/v1/me/onboarding", sent));
        // 应答带回时间戳时记下；不带时按本次动作在本机补记（只置不清）
        const prev = cx.deps.account?.meta?.()?.onboarding ?? { completed_at: null, dismissed_at: null };
        const now = new Date().toISOString();
        cx.deps.account?.noteMeta?.(accountMetaOf(r) ? r : { account_onboarding: { completed_at: prev.completed_at ?? (body.completed ? now : null), dismissed_at: prev.dismissed_at ?? (body.dismissed ? now : null) } });
        return { ok: true };
      },
    };
    // 云端已有这项能力、而本机出站闸门的控制面白名单还没放行这条路径（cp_path_not_allowed：闸门与内核不同步的安装包）——
    // 与旧云端同样降级为 { supported: false }，界面隐藏入口，不报“没有完成”
    for (const [name, h] of Object.entries(handlers)) {
      handlers[name] = async (p, id) => {
        try {
          return await h(p, id);
        } catch (e) {
          if ((e as { detail?: { reason?: unknown } })?.detail?.reason === "cp_path_not_allowed" || (e as { code?: unknown })?.code === "cp_path_not_allowed") return unsupported({ reason: "gate_path_not_allowed" });
          throw e;
        }
      };
    }
    return handlers;
    async function memberAction(p: any, id: Identity, action: "remove" | "disable" | "enable" | "role" | "limits", body: Record<string, unknown>): Promise<Record<string, unknown>> {
      const cp = cx.requireCpAccount();
      const aid = memberAidOf(p?.aid);
      if (!(await has("workspaces"))) return unsupported();
      const r = await cx.accountCp(() => cp.account("POST", `/v1/firm/members/${aid}/${action}`, body));
      // 第 73 批：同事名单随之变化（移出、停用、改角色）——下次用名单时现取
      cx.rosterMem = null;
      audit(cx.db, id, `team.member_${action}`, "user", aid, undefined, cx.keyctx);
      return { supported: true, ok: true, ...r };
    }
  }
  return { workspaceHandlers };
}
