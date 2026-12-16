/**
 * 客户授权依据留痕（D-216，迁移 0072）。
 *
 * 授权依据是“每一份委托合同”或客户单独的书面同意，不是律师个人的一次声明：每个事项记录可核对的出处（basis_ref）、
 * 记录时告知客户的 AI 次处理者清单版本（basis_notice_version）。次处理者清单变更（版本号变化）后，
 * 按当前清单覆盖不了的旧清单记录的事项须重新确认（noticeCovered；版本为空的同样须重新确认，D-225）——
 * 模型推理在内核、闸门、宿主与网关摘要里同一口径拦下（egress/gate-host.ts authorizationStateOf）。
 *
 * 本模块只放常量与纯函数（另有只读审计表的 authorizationHistory，D-225），闸门（egress/gate-host.ts）、内核接口与事项归档共用。
 */

/** AI 次处理者清单：随版本号一起告知客户；清单内容或角色变化时须换新版本号。团队共享事项与只有我的事项是同一份（第 74 批 D-323）。 */
export const AI_SUBPROCESSORS = {
  version: "sp-2026-12b",
  items: [
    // 12-16 合规评审：两段服务分开写——法律网关不存正文是产品自己做到的；MaaS 平台的留存口径还没有书面确认，不能一起写成“不保存”
    { name: "中软国际（法律网关）", role: "转发 AI 请求，不保存正文；保存账号、用量与调用记录" },
    { name: "中软国际（MaaS 平台）", role: "向 Kimi 发起模型调用；是否留存内容、留多久，待书面确认" },
    { name: "月之暗面", role: "Kimi 模型推理；不用于训练、不保留，待书面确认" },
    // 第 78 批（用户 12-08 指令：次处理者清单列入 KHA、天眼查、华宇元典）：只在律师逐次确认的专业数据库检索、通用办公任务里用到
    { name: "月之暗面（托管智能体 KHA）", role: "专业数据库检索与通用办公任务的托管执行环境；任务结束即删除会话与上传的文件" },
    { name: "天眼查", role: "企业工商、司法与经营风险数据；只收到律师确认的企业名称或统一社会信用代码" },
    { name: "华宇元典", role: "法规与案例检索；只收到一般性法律问题（不含当事人名称、姓名）" },
    { name: "北大法宝、威科先行（本所自有订阅）", role: "法规、案例检索与引用核验；律师本人授权，由律师电脑直接连接，只收到一般性法律问题与法规名称" },
  ],
} as const;

/**
 * 第 78 批：上一版清单 sp-2026-11（只有中软国际、月之暗面两项）。它覆盖模型推理（这两项的角色没有变），所以按它记的授权**不要求**
 * 重新确认就能继续用 AI；但它没有告知托管智能体与专业数据库——L2 以上事项发起专业数据库检索须按当前清单重新确认（externalNoticeCovered）。
 */
export const PREVIOUS_NOTICE_VERSION = "sp-2026-11";
/** 12-16 以前的当前清单：服务方一个不少，只是把 MaaS 平台并在“中软国际”一项里、没写留存待确认。按它记的授权继续有效；新记的按现在这份。 */
export const MERGED_NOTICE_VERSION = "sp-2026-12";

/** 专业数据库检索、通用办公（托管智能体与数据库服务方）要求的清单版本：只有当前清单告知了这些次处理者。纯函数。 */
export function externalNoticeCovered(version: string | null | undefined): boolean {
  return version === AI_SUBPROCESSORS.version || version === MERGED_NOTICE_VERSION;
}

/**
 * 第 73 批（V47，P2-3）曾给团队共享事项另记一份清单 sp-2026-11-team（把“同事之间同步时保存加密副本”写进了 AI 次处理者）。
 * 第 74 批（D-323，D-312 独立复核）：同事之间同步与 AI 数据处理是两件事——撤回 AI 授权不停同步，转团队共享也不改变 AI 处理。
 * 团队共享事项的 AI 次处理者清单回到与只有我相同；中软保存加密副本改写为“同事之间同步的服务方”（SHARE_SYNC_SERVICE），
 * 只出现在共享依据与数据去向的“选团队共享时已发生”一段，不进 AI 授权记录。
 * 按旧团队清单记录的授权覆盖的范围比现在宽（收窄）：视为已覆盖，不要求重新确认（noticeCovered）。
 */
export const LEGACY_TEAM_NOTICE_VERSION = "sp-2026-11-team";

/** 当前清单覆盖得了的已记录版本（当前版本本身，以及范围比它宽的旧版本）。 */
const COVERED_NOTICE_VERSIONS: ReadonlySet<string> = new Set([AI_SUBPROCESSORS.version, MERGED_NOTICE_VERSION, PREVIOUS_NOTICE_VERSION, LEGACY_TEAM_NOTICE_VERSION]);

/** 记录时的次处理者清单版本是否被当前清单覆盖（不必重新确认）。为空（未记版本）不算覆盖。纯函数。 */
export function noticeCovered(version: string | null | undefined): boolean {
  return typeof version === "string" && COVERED_NOTICE_VERSIONS.has(version);
}

/**
 * 同事之间同步的服务方（D-323）：选团队共享时就已发生（律所开通同事之间同步），不是 AI 次处理者、不受单个事项的 AI 授权约束。
 * 角色原话与开通“同事之间同步”的确认框一致（服务方打不开）；第 74 批（D-320）负责人删除团队共享事项时删除，D-330 起写“删除后 7 天内清除”（中软按 7 天软删除）。
 */
export const SHARE_SYNC_SERVICE = { name: "中软国际", role: "同事之间同步的服务方：保存加密副本，打不开内容；负责人删除事项后 7 天内清除，备份里的旧副本再过 14 天内清除" } as const;

export type CollabScopeLike = string | null | undefined;

/** 事项范围对应的 AI 次处理者清单：第 74 批（D-323）起团队共享与只有我相同（参数保留，调用方不必改）。 */
export function subprocessorsFor(_scope: CollabScopeLike): { version: string; items: readonly { name: string; role: string }[] } {
  return AI_SUBPROCESSORS;
}

/** 事项范围对应的“当前”次处理者清单版本（新记录按它记；已记录的按 noticeCovered 判断是否须重新确认）。 */
export function noticeVersionFor(scope: CollabScopeLike): string {
  return subprocessorsFor(scope).version;
}

/** 数据去向的一条（开始前确认的授权卡、授权记录、估价的完整说明共用）。 */
export interface DataFlowEntry {
  key: "local" | "colleagues" | "zr_relay" | "ai_forward";
  label: string;
  text: string;
  /**
   * 第 73 批（产品评分 G5 第 3 条）：这条去向什么时候发生——
   * on_team_share = 律所开通同事之间同步、律师选团队共享时就已发生（同事电脑、中软加密副本），不受单个事项的 AI 授权约束；
   * on_ai_use = 用 AI 时才发生（受客户授权约束）；always = 存放位置的说明（案卷只存这台电脑），无论用不用 AI。
   */
  when: "on_ai_use" | "on_team_share" | "always";
  /** 第 73 批：同事电脑一条带人数（不含本人的在册事项成员；不知道为 null）；其余条目没有。 */
  count?: number | null;
}

/**
 * 事项的数据去向（P2-3）：只有我的事项——案卷只存这台电脑；团队共享事项——同事电脑上也有（经加密同步到事项成员的电脑）、
 * 中软作为同事之间同步的服务方保存加密副本（打不开；负责人删除事项后 7 天内清除——第 74 批 D-320、D-323、D-330）。colleagues = 除本人外的在册事项成员数（不知道为 null）。纯函数。
 */
export function dataFlowsFor(scope: CollabScopeLike, colleagues: number | null = null, ai: { endpoint?: string | null; level?: string | null } | null = null): DataFlowEntry[] {
  const base: DataFlowEntry[] =
    scope !== "team"
      ? [{ key: "local", label: "案卷", text: "案卷只存这台电脑", when: "always" }]
      : [
          // 还没加同事（0 人）时不写人数（11-27 实拍：“本所同事 0 人”读着像没有去向）
          {
            key: "colleagues",
            label: "同事电脑",
            count: colleagues,
            text: colleagues === 0 ? "经加密同步到之后加进来的同事电脑；他们电脑上也会有材料与成果" : `经加密同步到事项成员的电脑${colleagues !== null ? `（本所同事 ${colleagues} 人）` : ""}；他们电脑上也有材料与成果`,
            when: "on_team_share",
          },
          // 第 74 批（D-323）：中软在这里是“同事之间同步的服务方”，不是 AI 次处理者
          { key: "zr_relay", label: "中软", text: SHARE_SYNC_SERVICE.role, when: "on_team_share" },
        ];
  const f = aiForwardOf(ai);
  return f ? [...base, f] : base;
}

/**
 * 用 AI 时的去向（on_ai_use）：按模型端点说经谁到哪里；不使用模型、或客户要求不上云而不是律所私有端点（用不了 AI）时没有这一条。纯函数。
 */
function aiForwardOf(ai: { endpoint?: string | null; level?: string | null } | null): DataFlowEntry | null {
  if (!ai || !ai.endpoint || ai.endpoint === "none") return null;
  if (ai.level === "L3b" && ai.endpoint !== "private") return null;
  const text =
    ai.endpoint === "private"
      ? "用 AI 时：任务用到的内容发给律所自己的 AI（不经中软）"
      : ai.endpoint === "byok"
        ? "用 AI 时：任务用到的内容先把姓名、证件号、电话等换成代号，直接发给律所自己的 Kimi 账号（不经中软）"
        : "用 AI 时：任务用到的内容先把姓名、证件号、电话等换成代号，经中软转发给 Kimi 模型（月之暗面）；中软的转发服务不保存正文，模型平台是否留存待书面确认";
  return { key: "ai_forward", label: "AI", text, when: "on_ai_use" };
}

/** 律师本人“首次使用 AI 数据去向告知”的版本（user_ai_notice）。 */
export const AI_NOTICE_VERSION = "notice-2026-12b";

/** 四项依据的记录方式（matters.basis_source）。confirmed 为第 48 批的旧值（律师确认 / 逐项记录），继续接受以兼容。 */
export const BASIS_SOURCES = ["engagement_terms", "separate_consent", "confirmed"] as const;
export type BasisSource = (typeof BASIS_SOURCES)[number];

/** 授权依据出处（basis_ref）与律师常用条款出处（default_ref）的长度上限（字）。 */
export const BASIS_REF_MAX = 200;

/** 次处理者清单已更新、须按新清单重新记录时的阻断原因（以“四项依据”开头：阻断类别为 consent）。 */
/**
 * 第 78 批：授权按旧清单记录（只覆盖模型推理）、而这台电脑可以用专业数据库时，开始前确认里给的一句说明（不拦开始：
 * 这次照常用 AI，只是不会检索专业数据库；律师可以按新清单重新记录后再开始）。
 */
export const EXTERNAL_NOTICE_HINT = "本事项的客户授权按旧版清单记录，没有告知专业数据库与托管智能体：这次照常用 AI，但不会检索专业数据库。要用的话，按新清单重新记录一次授权";

/** 开始前确认是否给上面那句说明（纯函数）：依据已齐、L2 及以上（L3b、L4 本就不联网）、清单不覆盖外部检索、且有可用的数据库。 */
export function externalNoticeHint(o: { basisComplete: boolean; level: string; noticeVersion: string | null | undefined; databases: number }): boolean {
  if (!o.basisComplete || o.databases <= 0) return false;
  if (o.level === "L0" || o.level === "L1" || o.level === "L3b" || o.level === "L4") return false;
  return !externalNoticeCovered(o.noticeVersion);
}

export const NOTICE_RECONFIRM_REASON = "四项依据须重新确认：AI 次处理者清单已更新，请按新的清单重新记录客户授权";

/**
 * 四项已齐但没有记下依据出处时的阻断原因（D-225；以“四项依据”开头：阻断类别为 consent，界面给重新确认卡）。
 * 这是 D-216 之前的记录，或“逐项记录”路径留下的；补记一次即可。
 */
export const NEEDS_REF_REASON = "四项依据须补记出处：这是早期记录，缺少客户授权依据的出处，请补记一次";

/** 每次记录或重新确认客户授权时追加的审计事件（D-225）：detail 列存规整 JSON 明文（依据类型、出处、次处理者清单版本、四项），只增不改。 */
export const AUTHORIZATION_AUDIT_ACTION = "matter.ai_authorization";

/** 一条授权记录（D-225；从审计事件读出的明文）。 */
export interface AuthorizationRecordEntry {
  basis_source: string;
  basis_ref: string;
  basis_notice_version: string;
  basis: Record<string, string> | null;
  /** 第 73 批：记录时的事项范围与数据去向（此前的记录没有，为 null）。 */
  scope: "personal" | "team" | null;
  data_flows: DataFlowEntry[] | null;
  recorded_by_id: string;
  recorded_at: string;
}

/**
 * 事项的授权记录历史（新的在前）。只读审计表与团队共享事项的签名授权记录（matter_ai_authorizations，第 74 批 FX5）；内核接口与事项归档共用。
 * 团队共享事项里同事记录、经核验收下的授权记录（记了依据类型的那些）一并列出；同一次记录（审计 detail 带签名记录编号，第 74 批 FX5 起团队共享事项的每次记录）只列一次；本机没收下的签名记录对应的审计行不列。
 */
export function authorizationHistory(db: { all<T>(sql: string, params?: unknown[]): T[] }, matterId: string): AuthorizationRecordEntry[] {
  const out: AuthorizationRecordEntry[] = [];
  const covered = new Set<string>();
  const signed = db.all<{ record_id: string; basis: string; basis_source: string; basis_ref: string; basis_notice_version: string | null; recorded_by: string; recorded_at: string }>(
    `SELECT record_id, basis, basis_source, basis_ref, basis_notice_version, recorded_by, recorded_at FROM matter_ai_authorizations WHERE matter_id = ? AND basis_source IS NOT NULL AND basis_ref IS NOT NULL`,
    [matterId],
  );
  const signedIds = new Set(signed.map((r) => r.record_id));
  for (const r of db.all<{ actor_id: string; detail_hash: string | null; created_at: string }>(
    `SELECT actor_id, detail_hash, created_at FROM audit_events WHERE action = ? AND object_kind = 'matter' AND object_id = ? ORDER BY audit_event_id DESC`,
    [AUTHORIZATION_AUDIT_ACTION, matterId],
  )) {
    let d: { basis_source?: unknown; basis_ref?: unknown; basis_notice_version?: unknown; basis?: unknown; scope?: unknown; data_flows?: unknown; record_id?: unknown } | null = null;
    try {
      d = JSON.parse(String(r.detail_hash ?? ""));
    } catch {
      d = null;
    }
    if (!d || typeof d.basis_ref !== "string") continue;
    // 带签名记录编号的审计行以签名记录为准：本机收下了这条记录才列（用审计行——它另带记录时的范围与去向），没收下的（核验不通过、还在等）不列
    if (typeof d.record_id === "string") {
      if (!signedIds.has(d.record_id)) continue;
      covered.add(d.record_id);
    }
    out.push({
      basis_source: String(d.basis_source ?? ""),
      basis_ref: d.basis_ref,
      basis_notice_version: String(d.basis_notice_version ?? ""),
      basis: d.basis && typeof d.basis === "object" ? (d.basis as Record<string, string>) : null,
      scope: d.scope === "team" || d.scope === "personal" ? d.scope : null,
      data_flows: Array.isArray(d.data_flows) ? (d.data_flows as DataFlowEntry[]) : null,
      recorded_by_id: r.actor_id,
      recorded_at: r.created_at,
    });
  }
  if (signed.length === covered.size) return out;
  for (const r of signed) {
    if (covered.has(r.record_id)) continue;
    let basis: Record<string, string> | null = null;
    try {
      const b = JSON.parse(r.basis) as unknown;
      basis = b && typeof b === "object" ? (b as Record<string, string>) : null;
    } catch {
      basis = null;
    }
    out.push({ basis_source: r.basis_source, basis_ref: r.basis_ref, basis_notice_version: r.basis_notice_version ?? "", basis, scope: "team", data_flows: null, recorded_by_id: r.recorded_by, recorded_at: r.recorded_at });
  }
  // 两处来源合并后按记录时刻排（新的在前）；同一时刻保持原顺序
  return out.map((e, i) => ({ e, i, t: Date.parse(e.recorded_at) || 0 })).sort((a, b) => b.t - a.t || a.i - b.i).map((x) => x.e);
}

/** 事项的授权记录是否按旧的次处理者清单（版本非空且当前清单覆盖不了；第 74 批 D-323：旧团队清单视为已覆盖）。版本为空（此前的事项、未记来源）不算。 */
export function basisNoticeStale(m: { basis_notice_version?: string | null; collab_scope?: CollabScopeLike }): boolean {
  const v = m.basis_notice_version;
  return typeof v === "string" && v !== "" && !noticeCovered(v);
}

/** 出处文字规整：去首尾空白，空串为 null；非字符串、超长返回错误说明（调用方抛 validation）。 */
export function normalizeRef(v: unknown, what: string): { ok: true; value: string | null } | { ok: false; message: string } {
  if (v === undefined || v === null) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false, message: `${what}须为文字` };
  const s = v.trim();
  if (!s) return { ok: true, value: null };
  if (Array.from(s).length > BASIS_REF_MAX) return { ok: false, message: `${what}至多 ${BASIS_REF_MAX} 字` };
  return { ok: true, value: s };
}
