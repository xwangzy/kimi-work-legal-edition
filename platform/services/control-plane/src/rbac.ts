/**
 * 平台人员的角色与权限（第 46 批，契约 §2.2）。
 *
 * - 权限名沿用 ops-auth 的 OPS_PERMISSIONS（support / relay / notify 的名册仍用那一套，这里不改它），另加读权限按域拆分与人员权限。
 * - 角色 → 权限：系统管理员 = 全部平台权限（第 75 批，见 ALL_PERMISSIONS）；其余角色是固定表；一人 1–3 个角色；
 *   客户运营与开通专员互斥（沿用“开通租户 ⟂ 发创始开通码”的职责分离，D-106）。
 * - 危险操作（人员、系统设置、路由写、终止订阅、整体删除）要求 10 分钟内复核过（server.ts opsRoute）。
 * - 边界：这里的权限都是“平台运营管理”范围（客户、账号、电脑、套餐、额度、用量、计费、路由、系统设置、人员）。控制面不存律师的事项、
 *   文书与客户材料；律师端接口（/v1/me/*、/v1/firm/*）对平台人员会话一律拒绝（member_only），持有全部平台权限也进不去。
 */
import { OPS_PERMISSION_CONFLICTS, OPS_PERMISSIONS, type OpsPermission } from "@zr-legal/ops-auth";

/**
 * 第 56 批（D-222）：`price.manage`——改价目表（售价与成本单价）。原先改价目要 `route.manage`（只有系统管理员有），改套餐要 `plan.manage`
 * （只有客户运营有）：一个人配不完一个按金额计费的套餐。价目是计费口径、不是上游路由，单列一项权限，系统管理员与客户运营都有；
 * 系统管理员另给 `plan.manage`（部署后往往只有这一个引导账号，套餐目录是平台配置，不涉“开通租户 ⟂ 发开通码”的职责分离）。
 */
/**
 * 第 62 批：`registration.read`（看注册策略、注册邀请码、短信发送记录）与 `registration.manage`（改注册策略、生成与停用注册邀请码、
 * 看与导出完整的码）。短信通道配置（AppKey 等）仍是系统设置，要 `settings.manage`。
 */
/** V55 D5：`billing.manage`——录合同、出结算单、登记开票与收款、处理返还。危险操作（要复核）；财务与客户运营都有。 */
export const CP_EXTRA_PERMISSIONS = ["account.read", "usage.read", "billing.read", "route.read", "system.read", "staff.manage", "settings.manage", "account.support", "price.manage", "registration.read", "registration.manage", "billing.manage"] as const;
export type CpPermission = OpsPermission | (typeof CP_EXTRA_PERMISSIONS)[number];

export const READ_PERMISSIONS: readonly CpPermission[] = ["tenant.read", "account.read", "usage.read", "billing.read", "route.read", "system.read", "registration.read"];

/**
 * 第 75 批（A2）：全部平台权限 = ops-auth 的 OPS_PERMISSIONS ∪ 控制面的 CP_EXTRA_PERMISSIONS（去重、排序）。
 * 系统管理员直接取这个并集，不再手工列——以后新加的管理权限只要加进这两张名单之一，系统管理员自动就有（用例逐条核对路由所需权限都在其中）。
 * 其中 support.read / support.delete / relay.reset / tenant.purge 在控制面没有路由：那三个服务只认签名运营名册与个人私钥，不认控制台会话。
 */
export const ALL_PERMISSIONS: readonly CpPermission[] = [...new Set<CpPermission>([...OPS_PERMISSIONS, ...CP_EXTRA_PERMISSIONS])].sort();

export const PLATFORM_ROLES = ["sysadmin", "operator", "issuer", "finance", "support", "viewer"] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

/** all = 这个角色取全部平台权限（只有系统管理员；今后新增的权限自动包含）。 */
export const ROLE_TABLE: Readonly<Record<PlatformRole, { label: string; note: string; perms: readonly CpPermission[]; all?: true }>> = {
  sysadmin: {
    label: "系统管理员",
    note: "平台运营管理的全部功能（客户、账号、电脑、套餐、额度、用量、计费、模型与路由、注册、系统设置、人员与权限；今后新增的管理功能自动包含）；敏感操作要复核并留审计；看不到律师的事项与文书",
    perms: ALL_PERMISSIONS,
    all: true,
  },
  operator: {
    label: "客户运营",
    note: "律所开通与续订、注册管理与注册邀请码、套餐、价目与额度、合同与结算单、账号与设备；不能发创始开通码",
    perms: ["tenant.manage", "tenant.terminate", "quota.manage", "quota.cap", "plan.manage", "price.manage", "registration.manage", "account.manage", "account.support", "device.revoke", "tenant.read", "account.read", "usage.read", "billing.read", "route.read", "registration.read", "billing.manage"],
  },
  issuer: { label: "开通专员", note: "发与作废创始开通码；看律所与账号", perms: ["activation.issue", "tenant.read", "account.read"] },
  finance: { label: "财务", note: "录合同、出结算单、登记开票与收款；看律所、用量与账单", perms: ["tenant.read", "usage.read", "billing.read", "billing.manage"] },
  support: { label: "客服", note: "帮律师解锁、发重置码、强制下线；看律所、账号、用量与注册记录", perms: ["account.support", "tenant.read", "account.read", "usage.read", "registration.read"] },
  // 控制台评审 P2-6：只读员没有 staff.manage，看不到“人员与权限”——不写“看全部”
  viewer: { label: "只读", note: "看客户、用户、用量、计费、路由、系统与注册记录，不能改；不含人员与权限", perms: [...READ_PERMISSIONS] },
};

/** 互斥的角色对（职责分离只约束非系统管理员的角色组合；系统管理员本身持有全部权限，见 sodOverride）。 */
export const ROLE_CONFLICTS: readonly (readonly [PlatformRole, PlatformRole])[] = [["operator", "issuer"]];

/**
 * 第 75 批（A2）职责分离的兜底：开通租户 ⟂ 发创始开通码（ops-auth OPS_PERMISSION_CONFLICTS，D-106）。普通角色组合不可能同时持有两端
 * （客户运营 ⟂ 开通专员）；只有系统管理员会两端都有。此时用其中任一端的写操作一律按危险操作处理（要求 10 分钟内复核），
 * 运营访问审计另标 sod = "admin_override"，事后可查“同一人既开通又发码”。返回 true = 这一次是职责分离兜底下的操作。
 */
export function sodOverride(perms: readonly CpPermission[], perm: CpPermission | null): boolean {
  if (perm === null) return false;
  for (const [a, b] of OPS_PERMISSION_CONFLICTS) if ((perm === a && perms.includes(b)) || (perm === b && perms.includes(a))) return true;
  return false;
}

/** 危险权限：持有它的写操作要求复核。 */
export const DANGER_PERMISSIONS: ReadonlySet<CpPermission> = new Set<CpPermission>(["staff.manage", "settings.manage", "route.manage", "price.manage", "billing.manage", "tenant.terminate", "tenant.purge"]);

export function permsOf(roles: readonly string[]): CpPermission[] {
  const out = new Set<CpPermission>();
  for (const r of roles) for (const p of ROLE_TABLE[r as PlatformRole]?.perms ?? []) out.add(p);
  return [...out].sort();
}

/** 角色组合的问题（空 = 合格）。 */
export function rolesProblem(roles: unknown): string | null {
  if (!Array.isArray(roles) || roles.length < 1 || roles.length > 3) return "须为 1–3 个角色";
  if (new Set(roles).size !== roles.length) return "角色不要重复";
  for (const r of roles) if (!(PLATFORM_ROLES as readonly string[]).includes(r)) return `没有这个角色：${String(r).slice(0, 20)}`;
  for (const [a, b] of ROLE_CONFLICTS) if (roles.includes(a) && roles.includes(b)) return `“${ROLE_TABLE[a].label}”与“${ROLE_TABLE[b].label}”不能由同一人兼任（职责分离）`;
  return null;
}

export const rolesView = () => PLATFORM_ROLES.map((id) => ({ id, label: ROLE_TABLE[id].label, note: ROLE_TABLE[id].note, all: ROLE_TABLE[id].all === true, perms: [...ROLE_TABLE[id].perms], danger: ROLE_TABLE[id].perms.filter((p) => DANGER_PERMISSIONS.has(p)) }));
