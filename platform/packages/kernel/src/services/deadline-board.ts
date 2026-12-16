/**
 * 事项期限总表（V55 04 §3.6，A5、A5b）。三类放在一处：送达触发的（由送达登记推出）、文书载明的（举证期限、开庭，律师录入）、
 * 不由送达触发的（诉讼时效、保全续行、申请执行——起算日由律师填并写明依据，系统只计算和提醒）。
 *
 * - 第二人确认：第二人看到的只有送达凭证与两个空格，看不到第一人填的日期、类型和算出来的截止日；填完比对，不一致两边都报警。
 * - 登记一改，之前的确认就作废（确认指向的是那一条登记记录的编号）。
 * - 没有第二人确认的一直显示提示；只有一位能写的成员时没有第二人，提示常驻。
 * - 由送达推出的日期每次都按现行的送达登记现算，不信期限那条记录里存的：两个人同时改（一个更正送达日、一个改负责人），
 *   后写的会把旧日期带回来，比算错更危险。谁负责单独记一条，同理不碰日期。
 */
import { DEADLINE_TYPES, type DeadlineMatterType } from "@zr-legal/firm-trust";
import { createXlsx } from "@zr-legal/docx-engine";
import { DomainError, newId } from "@zr-legal/domain";
import { calcDeadline, proceduralPeriod, PROCEDURAL_PERIOD_TYPES, type CalcDeadlineParams, type ProceduralPeriodType } from "../tools/tools/deadline.ts";
import type { FlowDeps } from "./review-flow.ts";
import { deriveDeadlines, servedDoc, SERVED_HOW, type DerivedDeadline } from "./served-documents.ts";
import { latestBySubject, listRecords, writeRecord, type WorkRecord } from "./work-records.ts";

export const DOUBLE_ENTRY_NOTE = "请同时在本所期限登记中登记";
export const NOT_COVERED = "不处理：在途时间、扣除期间、当事人约定的特别算法、没有收录的商事仲裁机构规则、公告送达、申请不予执行仲裁裁决的期限、上诉费预交期限。";

export interface ServiceView {
  service_id: string;
  doc_type: string;
  doc_label: string;
  served_on: string;
  foreign: boolean;
  simple: boolean;
  institution: string | null;
  served_to: string;
  served_how: string;
  document_version_id: string | null;
  case_no: string | null;
  checker: string | null;
  author: string;
  at: string;
  record_id: string;
  check: { state: "none" | "ok" | "mismatch"; by: string | null; at: string | null; diff: string[] };
}

export interface DeadlineView {
  deadline_id: string;
  name: string;
  category: "service" | "stated" | "standing";
  due: string | null;
  start: string | null;
  start_basis: string | null;
  rule_kind: string | null;
  basis: string | null;
  note: string | null;
  owner: string | null;
  service_id: string | null;
  document_version_id: string | null;
  proc_key: string | null;
  confirm: "strict" | "default" | "none";
  author: string;
  at: string;
  status: "open" | "done" | "void";
  /** 登记那一刻算出来的日期和现在算的不一样（更正过送达、放假安排有变）：原来的日期。due 一律是现在算的 */
  registered_due: string | null;
}

interface ServiceBody {
  doc_type: string;
  served_on: string;
  foreign: boolean;
  simple: boolean;
  institution: string | null;
  served_to: string;
  served_how: string;
  document_version_id: string | null;
  case_no: string | null;
  checker: string | null;
  active: boolean;
}

const KEYS = [["served_on", "送达日"], ["doc_type", "文书类型"], ["foreign", "当事人在境内有没有住所"], ["simple", "是否简易程序"], ["institution", "仲裁机构"]] as const;

export function listServices(deps: FlowDeps, matterId: string): ServiceView[] {
  const recs = listRecords(deps, matterId, ["service.set", "service.check"]);
  const sets = latestBySubject(recs.filter((r) => r.kind === "service.set") as WorkRecord<ServiceBody>[]);
  const member = new Set(deps.db.all<{ u: string }>(`SELECT user_id AS u FROM matter_members WHERE matter_id = ? AND removed_at IS NULL`, [matterId]).map((x) => x.u));
  const out: ServiceView[] = [];
  for (const [id, r] of sets) {
    const b = r.body;
    if (!b.active) continue;
    // 指定过第二人的，别人填的不算（总表上看得到日期，不是独立核对）；没有指定、或指定的人已经不在事项里的，谁先核都算
    const checks = recs.filter((c) => (!b.checker || !member.has(b.checker) || c.author === b.checker) && c.kind === "service.check" && c.subject_id === id && c.body.checked_record === r.record_id && c.author !== r.author);
    const c = checks[checks.length - 1];
    const diff = c && !same(c.body, b) ? KEYS.filter(([k]) => (c.body[k] ?? null) !== (b[k] ?? null)).map(([, l]) => l) : [];
    out.push({ service_id: id, doc_type: b.doc_type, doc_label: servedDoc(b.doc_type)?.label ?? b.doc_type, served_on: b.served_on, foreign: b.foreign, simple: b.simple, institution: b.institution ?? null, served_to: b.served_to, served_how: b.served_how, document_version_id: b.document_version_id ?? null, case_no: b.case_no ?? null, checker: b.checker ?? null, author: r.author, at: r.at, record_id: r.record_id, check: { state: !c ? "none" : diff.length > 0 ? "mismatch" : "ok", by: c?.author ?? null, at: c?.at ?? null, diff } });
  }
  return out.sort((a, b) => a.served_on.localeCompare(b.served_on));
}
// 一致与否由各台电脑自己比，不信记录里写的 match
const same = (a: Record<string, unknown>, b: ServiceBody): boolean => KEYS.every(([k]) => (a[k] ?? null) === ((b as unknown as Record<string, unknown>)[k] ?? null));

/** 按现行的送达登记、现行的放假安排重算。算不出来（规则库没有了这一类）返回 undefined：照登记的显示。 */
function current(category: string, ruleKind: string | null, start: string | null, svc: ServiceView | undefined): { due: string | null; start: string | null; name?: string; basis?: string | null; note?: string | null } | null | undefined {
  try {
    if (category === "service" && svc && ruleKind) {
      const n = deriveDeadlines(svc).find((x) => x.rule_kind === ruleKind);
      return n ? { due: n.due, start: svc.served_on, name: n.name, basis: n.basis.slice(0, 1000) || null, note: n.notes.join("；").slice(0, 1000) || null } : null;
    }
    if (category === "standing" && start && ruleKind) return { due: computeStanding(ruleKind, start).due, start };
  } catch {
    // 落到下面
  }
  return undefined;
}

export function listDeadlines(deps: FlowDeps, matterId: string): DeadlineView[] {
  const recs = listRecords(deps, matterId, ["deadline.set", "deadline.close", "deadline.owner"]);
  const closes = latestBySubject(recs.filter((r) => r.kind === "deadline.close"));
  const owners = latestBySubject(recs.filter((r) => r.kind === "deadline.owner"));
  const svcs = new Map(listServices(deps, matterId).map((x) => [x.service_id, x]));
  const out: DeadlineView[] = [];
  for (const [id, r] of latestBySubject(recs.filter((x) => x.kind === "deadline.set"))) {
    const b = r.body;
    if (b.category === "service" && !svcs.has(b.service_id)) continue;
    const now = current(b.category, b.rule_kind ?? null, b.start ?? null, b.service_id ? svcs.get(b.service_id) : undefined);
    if (now === null) continue; // 送达登记更正成别的文书：这一项不再适用
    const c = closes.get(id);
    const v = { name: b.name as string, due: (b.due ?? null) as string | null, start: (b.start ?? null) as string | null, basis: (b.basis ?? null) as string | null, note: (b.note ?? null) as string | null, ...now };
    out.push({
      deadline_id: id,
      category: b.category,
      rule_kind: b.rule_kind ?? null,
      ...v,
      start_basis: b.start_basis ?? null,
      owner: (owners.has(id) ? owners.get(id)!.body.owner : b.owner) ?? null,
      service_id: b.service_id ?? null,
      document_version_id: b.document_version_id ?? null,
      proc_key: b.proc_key ?? null,
      confirm: b.confirm,
      author: r.author,
      at: r.at,
      status: c ? c.body.status : "open",
      registered_due: now && b.due && b.due !== now.due ? b.due : null,
    });
  }
  return out.filter((d) => d.status !== "void").sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.name.localeCompare(b.name));
}

const s = (v: unknown, n: number): string | null => (typeof v === "string" && v.trim() ? [...v.trim()].slice(0, n).join("") : null);
const day = (v: unknown, what: string): string => {
  const t = typeof v === "string" ? v : "";
  if (!/^\d{4}-\d\d-\d\d$/.test(t) || Number.isNaN(Date.parse(`${t}T00:00:00Z`)) || new Date(`${t}T00:00:00Z`).toISOString().slice(0, 10) !== t) throw new DomainError("validation", `${what}不是一个日期`, 422);
  return t;
};

function facts(p: Record<string, unknown>, today: string): Pick<ServiceBody, "doc_type" | "served_on" | "foreign" | "simple" | "institution"> {
  const doc = servedDoc(String(p.doc_type ?? ""));
  if (!doc) throw new DomainError("validation", "请选文书类型", 422);
  const served = day(p.served_on, "送达日");
  if (served > today) throw new DomainError("validation", "送达日不能晚于今天", 422);
  return { doc_type: doc.key, served_on: served, foreign: p.foreign === true, simple: doc.key === "arb_notice" && p.simple === true, institution: doc.key === "arb_notice" ? s(p.institution, 40) : null };
}

export interface BoardOpts {
  today: string;
  isMember: (userId: string) => boolean;
  /** 能在本事项里写的成员：只看的人填不了第二人核对，指定了也等不到 */
  canWrite: (userId: string) => boolean;
}

/** 登记或更正一次送达：推出的期限一并写下；更正后类型变了、不再适用的期限作废。 */
export function setService(deps: FlowDeps, matterId: string, userId: string, p: Record<string, unknown>, o: BoardOpts): string {
  const old = p.service_id ? listServices(deps, matterId).find((x) => x.service_id === p.service_id) : null;
  if (p.service_id && !old) throw new DomainError("not_found", "找不到这次送达", 404);
  const f = facts(p, o.today);
  const to = s(p.served_to, 200);
  if (!to) throw new DomainError("validation", "请填送达给了谁：当事人本人、法定代表人还是代理人，各自的期限分别起算", 422);
  const how = s(p.served_how, 40);
  if (!how || !SERVED_HOW.includes(how)) throw new DomainError("validation", "请选送达方式", 422);
  if (how === "公告送达") throw new DomainError("validation", "公告送达的期限不在计算范围内：请按公告载明的日期登记为“文书载明的期限”", 422, { reason: "public_notice" });
  const checker = s(p.checker, 80);
  if (checker && (checker === userId || !o.canWrite(checker))) throw new DomainError("validation", "第二人须是本事项里另一位能编辑的成员（只看的成员填不了核对）", 422);
  const id = old?.service_id ?? newId("workItem");
  writeRecord(deps, { matterId, kind: "service.set", subjectId: id, author: userId, body: { ...f, served_to: to, served_how: how, document_version_id: s(p.document_version_id, 80), case_no: s(p.case_no, 100), checker, active: true } });
  const now = listDeadlines(deps, matterId).filter((d) => d.service_id === id);
  const next = deriveDeadlines(f);
  for (const n of next) {
    const cur = now.find((d) => d.rule_kind === n.rule_kind);
    writeRecord(deps, { matterId, kind: "deadline.set", subjectId: cur?.deadline_id ?? newId("workItem"), author: userId, body: derivedBody(n, id, f.served_on, cur?.owner ?? null) });
  }
  for (const d of now) if (!next.some((n) => n.rule_kind === d.rule_kind)) writeRecord(deps, { matterId, kind: "deadline.close", subjectId: d.deadline_id, author: userId, body: { status: "void", note: "送达登记更正后不再适用" } });
  return id;
}

const derivedBody = (n: DerivedDeadline, serviceId: string, start: string, owner: string | null): Record<string, unknown> => ({
  name: n.name,
  category: "service",
  due: n.due,
  start,
  rule_kind: n.rule_kind,
  basis: n.basis.slice(0, 1000) || null,
  note: n.notes.join("；").slice(0, 1000) || null,
  owner,
  service_id: serviceId,
  proc_key: n.proc_key,
  confirm: n.confirm,
});

export function removeService(deps: FlowDeps, matterId: string, userId: string, serviceId: string): void {
  const v = listServices(deps, matterId).find((x) => x.service_id === serviceId);
  if (!v) throw new DomainError("not_found", "找不到这次送达", 404);
  const { service_id: _i, doc_label: _l, author: _a, at: _t, record_id: _r, check: _c, ...b } = v;
  writeRecord(deps, { matterId, kind: "service.set", subjectId: serviceId, author: userId, body: { ...b, active: false } });
}

/** 第二人打开时看到的：只有凭证，没有第一人填的任何一样。 */
export function blindService(deps: FlowDeps, matterId: string, serviceId: string, userId: string): { service_id: string; document_version_id: string | null; registered_by: string } {
  const v = listServices(deps, matterId).find((x) => x.service_id === serviceId);
  if (!v) throw new DomainError("not_found", "找不到这次送达", 404);
  if (v.author === userId) throw new DomainError("conflict", "登记的人不能自己做第二人确认", 409);
  return { service_id: serviceId, document_version_id: v.document_version_id, registered_by: v.author };
}

export function checkService(deps: FlowDeps, matterId: string, serviceId: string, userId: string, p: Record<string, unknown>, o: BoardOpts): { match: boolean; diff: string[]; mine: DerivedDeadline[]; registered: DerivedDeadline[] } {
  const v = listServices(deps, matterId).find((x) => x.service_id === serviceId);
  if (!v) throw new DomainError("not_found", "找不到这次送达", 404);
  if (v.author === userId) throw new DomainError("conflict", "登记的人不能自己做第二人确认", 409);
  // 指定了第二人的只收他的：别的成员在总表上看得到日期，填的不是独立核对
  if (v.checker && v.checker !== userId && o.isMember(v.checker)) throw new DomainError("conflict", "这次送达指定了另一位同事核对，请由他来填", 409);
  if (v.check.by === userId && v.check.state !== "none") throw new DomainError("conflict", "你已经核对过这一次登记。登记更正后会再请你核对", 409);
  const f = facts(p, o.today);
  const ok = same(f as unknown as Record<string, unknown>, v as unknown as ServiceBody);
  writeRecord(deps, { matterId, kind: "service.check", subjectId: serviceId, author: userId, body: { ...f, checked_record: v.record_id, match: ok } });
  return { match: ok, diff: KEYS.filter(([k]) => (f[k] ?? null) !== (v[k] ?? null)).map(([, l]) => l), mine: deriveDeadlines(f), registered: deriveDeadlines(v) };
}

/** 不由送达触发、可以计算的：诉讼时效、申请执行、保全到期与续行、申请再审、第三人撤销之诉、诉前保全后起诉、劳动仲裁时效。 */
export const STANDING_TYPES: readonly { key: string; label: string; start_means: string; params: Omit<CalcDeadlineParams, "start"> }[] = (["civil_limitation", "labor_arbitration_limitation", "enforcement_application", "retrial_application", "third_party_revocation_suit", "pre_action_preservation_suit", "preservation_renewal"] as ProceduralPeriodType[])
  .map((type) => ({ key: type as string, label: proceduralPeriod(type)!.label, start_means: proceduralPeriod(type)!.start_means, params: { type } as Omit<CalcDeadlineParams, "start"> }))
  .concat((["deposit", "movable", "immovable_or_rights"] as const).map((asset) => ({ key: `preservation_expiry:${asset}`, label: proceduralPeriod("preservation_expiry", { asset })!.label, start_means: proceduralPeriod("preservation_expiry", { asset })!.start_means, params: { type: "preservation_expiry" as ProceduralPeriodType, asset } })));

export function computeStanding(kind: string, start: string): { name: string; due: string | null; basis: string; notes: string[]; steps: string[] } {
  const t = STANDING_TYPES.find((x) => x.key === kind);
  if (!t || !PROCEDURAL_PERIOD_TYPES.includes(t.params.type!)) throw new DomainError("validation", "没有这一类期限", 422);
  const r = calcDeadline({ ...t.params, start } as CalcDeadlineParams);
  // 保全到期要的是续行申请的最后一天
  const due = kind.startsWith("preservation_expiry") ? (r.renewal_deadline ?? r.deadline) : r.deadline;
  return { name: kind.startsWith("preservation_expiry") ? `申请续行保全（${t.label}）` : t.label, due, basis: r.procedural!.basis.map((b) => `《${b.law}》${b.article}`).join("、"), notes: r.warnings, steps: r.steps };
}

/** 律师录入：文书载明的期限只登记与提醒；法定的常设期限由律师给起算日与依据。 */
export function setDeadline(deps: FlowDeps, matterId: string, userId: string, p: Record<string, unknown>, o: BoardOpts): string {
  const old = p.deadline_id ? listDeadlines(deps, matterId).find((d) => d.deadline_id === p.deadline_id) : null;
  if (p.deadline_id && !old) throw new DomainError("not_found", "找不到这一项期限", 404);
  const owner = p.owner === undefined ? (old?.owner ?? null) : s(p.owner, 80);
  if (owner && !o.isMember(owner)) throw new DomainError("validation", "负责人须是本事项的成员", 422);
  const id = old?.deadline_id ?? newId("workItem");
  // 谁负责单独记一条：整条重写会把别人刚改的日期带回旧值
  if (old && owner !== old.owner) writeRecord(deps, { matterId, kind: "deadline.owner", subjectId: id, author: userId, body: { owner } });
  // 由送达推出的只能改负责人；日期随送达登记
  const touched = ["name", "due", "start", "start_basis", "rule_kind", "note", "document_version_id", "proc_key"].some((k) => p[k] !== undefined);
  if (old && (old.category === "service" || !touched)) return id;
  let body: Record<string, unknown>;
  if ((old?.category ?? p.category) === "standing") {
    const kind = String(p.rule_kind ?? old?.rule_kind ?? "");
    const start = day(p.start ?? old?.start, "起算日");
    const sb = s(p.start_basis ?? old?.start_basis, 500);
    if (!sb) throw new DomainError("validation", "请写明起算日的依据：何时起算、有没有中断由你判断，系统只计算", 422);
    const c = computeStanding(kind, start);
    body = { name: s(p.name, 200) ?? c.name, category: "standing", due: c.due, start, rule_kind: kind, basis: c.basis, note: c.notes.join("；").slice(0, 1000) || null, owner, start_basis: sb, proc_key: null, confirm: "none" };
  } else {
    const name = s(p.name ?? old?.name, 200);
    if (!name) throw new DomainError("validation", "请填期限名称", 422);
    body = { name, category: "stated", due: day(p.due ?? old?.due, "截止日"), owner, document_version_id: s(p.document_version_id ?? old?.document_version_id, 80), note: s(p.note ?? old?.note, 1000), proc_key: s(p.proc_key ?? old?.proc_key, 60), confirm: "none" };
  }
  writeRecord(deps, { matterId, kind: "deadline.set", subjectId: id, author: userId, body });
  return id;
}

export function closeDeadline(deps: FlowDeps, matterId: string, userId: string, id: string, status: string, note: string | null): void {
  const d = listDeadlines(deps, matterId).find((x) => x.deadline_id === id);
  if (!d) throw new DomainError("not_found", "找不到这一项期限", 404);
  if (!["done", "void", "open"].includes(status)) throw new DomainError("validation", "状态不对", 422);
  if (status === "void" && d.category === "service") throw new DomainError("validation", "由送达推出的期限不能单独删：请更正或撤销送达登记", 422);
  writeRecord(deps, { matterId, kind: "deadline.close", subjectId: id, author: userId, body: { status, note: s(note, 500) } });
}

export type ConfirmState = "ok" | "mismatch" | "pending" | "alone" | "n/a";

export interface BoardRow extends DeadlineView {
  confirm_state: ConfirmState;
  confirmed_by: string | null;
  /** 请我核对、我还没填：日期与类型不给看 */
  blind: boolean;
}

export interface Board {
  services: (ServiceView & { blind: boolean })[];
  deadlines: BoardRow[];
  /** 要我做第二人确认的 */
  to_check: string[];
  second_person: boolean;
  /** 本所允许一个人确认普通关键期限的几类事项 */
  relaxed: DeadlineMatterType[];
}

/** 这份文书属于哪一类程序（放宽单人确认按这三类设）。 */
export const matterTypeOf = (docType: string): DeadlineMatterType => (docType.startsWith("labor_") ? "labor" : docType.startsWith("arb_") ? "arbitration" : "litigation");

/** 写给某一位成员看的总表。relaxed：律所风控允许单人确认的事项类型（strict 的在团队事项里不生效）。 */
export function board(deps: FlowDeps, matterId: string, userId: string, o: { writers: readonly string[]; team: boolean; relaxed?: (type: DeadlineMatterType) => boolean }): Board {
  const services = listServices(deps, matterId);
  const blind = new Set(services.filter((v) => v.checker === userId && v.author !== userId && v.check.state === "none").map((v) => v.service_id));
  const second = o.writers.length > 1;
  const deadlines = listDeadlines(deps, matterId).map((d): BoardRow => {
    const v = d.service_id ? services.find((x) => x.service_id === d.service_id) : undefined;
    const need = v && (d.confirm === "strict" ? true : d.confirm === "default" && !(o.team && o.relaxed?.(matterTypeOf(v.doc_type))));
    const confirm_state: ConfirmState = !need ? "n/a" : v!.check.state === "ok" ? "ok" : v!.check.state === "mismatch" ? "mismatch" : second ? "pending" : "alone";
    const hide = !!v && blind.has(v.service_id);
    return { ...d, ...(hide ? { due: null, start: null, rule_kind: null, basis: null, note: null, registered_due: null, name: "等你独立核对后显示" } : {}), confirm_state, confirmed_by: v?.check.state === "ok" ? v.check.by : null, blind: hide };
  });
  return {
    services: services.map((v) => ({ ...v, blind: blind.has(v.service_id), ...(blind.has(v.service_id) ? { doc_type: "", doc_label: "等你独立核对", served_on: "", served_to: "", served_how: "", case_no: null, institution: null } : {}) })),
    deadlines,
    to_check: [...blind],
    second_person: second,
    relaxed: o.team && o.relaxed ? DEADLINE_TYPES.filter(o.relaxed) : [],
  };
}

export const CONFIRM_TEXT: Readonly<Record<ConfirmState, string>> = { ok: "已由两人确认", mismatch: "两人填的不一致", pending: `未经第二人确认 · ${DOUBLE_ENTRY_NOTE}`, alone: `没有第二人 · ${DOUBLE_ENTRY_NOTE}`, "n/a": "" };

// ─── 导出：留在本机的两种文件 ───

export interface ExportRow extends BoardRow {
  matter_id: string;
  matter_title: string;
  owner_name: string | null;
}

export function boardXlsx(rows: readonly ExportRow[], services: ReadonlyMap<string, ServiceView>): Buffer {
  const kind = { service: "送达触发", stated: "文书载明", standing: "常设" } as const;
  return createXlsx([
    {
      name: "期限表",
      rows: [
        ["事项编号", "事项", "期限", "截止日", "类别", "起算日", "送达对象", "送达方式", "依据", "负责人", "确认情况", "状态", "备注"],
        ...rows.map((d) => {
          const v = d.service_id ? services.get(d.service_id) : undefined;
          return [d.matter_id, d.matter_title, d.name, d.due ?? "须人工确定", kind[d.category], d.start ?? "", v?.served_to ?? "", v?.served_how ?? "", [d.basis, d.start_basis].filter(Boolean).join("；"), d.owner_name ?? "", CONFIRM_TEXT[d.confirm_state], d.status === "done" ? "已完成" : "未完成", d.note ?? ""];
        }),
      ],
    },
  ]);
}

const ics = (t: string): string => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** RFC 5545：每行不超过 75 个字节，超出的折行。 */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length === 0 ? 75 : 74)) {
      out.push(cur);
      cur = "";
    }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}
export function boardIcs(rows: readonly ExportRow[], stamp: Date): Buffer {
  const at = stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const next = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10).replace(/-/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kimi Work Legal//Deadlines//ZH", "CALSCALE:GREGORIAN"];
  for (const d of rows) {
    if (!d.due || d.status === "done") continue;
    const warn = d.confirm_state === "ok" || d.confirm_state === "n/a" ? "" : `\n${CONFIRM_TEXT[d.confirm_state]}`;
    lines.push("BEGIN:VEVENT", `UID:${d.deadline_id}@kimi-work-legal`, `DTSTAMP:${at}`, `DTSTART;VALUE=DATE:${d.due.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${next(d.due)}`, `SUMMARY:${ics(`${d.name} · ${d.matter_title}`)}`, `DESCRIPTION:${ics(`${d.basis ?? d.note ?? ""}${warn}`.trim())}`, "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${ics(d.name)}`, "TRIGGER:-P3D", "END:VALARM", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return Buffer.from(lines.map(fold).join("\r\n") + "\r\n", "utf8");
}
