/**
 * 签发前的系统核对与人工核对项（原在 pages/Review.tsx；V55 起签发页与成果详情页共用一份）：引用核对、论断与依据、材料缺口、待补占位、
 * 论点未确认的理由、本所方法的检查项。勾选只作留痕，哪些没勾不能签由后台再核一遍。
 */
import { useMemo, useState } from "react";
import { CitationClaims } from "./CitationClaims.tsx";
import { citationChecklist, citationNeeds, citationsAllowSign, type ArtifactCitations, type CitationTicks } from "../lib/citation-review.ts";
import { checkItemText } from "../lib/review-flow.ts";

const tidy = (t: string): string => t.replace(/\s+/g, " ").trim();

export function useSignChecks(data: any) {
  // 材料缺口已告知客户（Astra M-2）：有没读到的材料时，签发须勾选，写进签发留痕
  const [gapsAck, setGapsAck] = useState(false);
  // 待补占位（第 28 批）：【待填】【待确认】等还在文件里时，签发须勾选“已知悉，发出前补齐”
  const [placeholdersAck, setPlaceholdersAck] = useState(false);
  // 论点未经确认就签发的理由（10-23 拍板）：签发必过项，写进签发记录
  const [outlineReason, setOutlineReason] = useState("");
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [cticks, setCticks] = useState<CitationTicks>({ cases: false, outside: false, unchecked: false, timing: false });
  // 律师点开或收起过就按律师的（决定完最后一条不自动收起）
  const [claimsOpen, setClaimsOpen] = useState<boolean | null>(null);
  // 论断—依据的逐条决定（C-03）：决定后用内核返回的最新核验结果，不必整页重载
  const [claimsOverride, setClaimsOverride] = useState<{ id: string; c: ArtifactCitations | null } | null>(null);
  const items: string[] = data?.lawyer_checklist?.items ?? [];
  // 成果的引用核对（第 13 批复核 B13-U01/U02/U03）：分组列出、逐类勾选、勾选不齐不能签发
  const runCases = Number(data?.completeness?.run_case_offline ?? 0) || 0;
  const artCites: ArtifactCitations | null | undefined = claimsOverride && claimsOverride.id === data?.artifact_version_id ? claimsOverride.c : data?.completeness?.artifact_citations;
  const cneeds = useMemo(() => citationNeeds(artCites, runCases), [artCites, runCases]);
  const gaps = Number(data?.material_gaps ?? 0) || 0;
  const placeholders: { total: number; kinds: { text: string; n: number }[] } = data?.placeholders ?? { total: 0, kinds: [] };
  const internalOnly = data?.audience === "internal";
  const outlineOpen = data?.outline_unconfirmed === true;
  const outlineShort = outlineOpen && [...tidy(outlineReason)].length < 4;
  /** 还差什么才能签（一句话）；没有就是 null。 */
  const lack: string | null = !citationsAllowSign(cneeds, cticks)
    ? cneeds.counts.wrong > 0
      ? "有引用核对不通过，要先改正"
      : cneeds.counts.supportPending > 0 || cneeds.counts.unsupported > 0
        ? "“论断与依据”还没有逐条确认"
        : "引用核对还没勾完"
    : gaps > 0 && !gapsAck
      ? "有没读到的材料，要先确认知悉"
      : placeholders.total > 0 && !placeholdersAck
        ? "文件里还有待补占位，要先确认知悉"
        : outlineShort
          ? "要写不确认论点就签发的理由"
          : null;
  /** 签发留痕：人工核对的勾选只作留痕（不代表系统验证）。 */
  const checklist = (ack: boolean) => ({
    reviewed_open_items: ack,
    lawyer_checked: [...checked].sort((a, b) => a - b),
    lawyer_items: items.length,
    lawyer_checklist_sha256: data?.lawyer_checklist?.sha256 ?? null,
    skill: data?.lawyer_checklist?.skill ?? null,
    ...citationChecklist(cneeds, cticks),
    // 内部稿与对外稿的确认语不同（复核 RB16B-08）：内部稿只确认“已知悉、结论未覆盖”，对外稿确认“缺口已在文件中写明、随文件告知客户”
    ...(gaps > 0 ? { gaps_disclosed: gapsAck, material_gaps: gaps, gaps_statement: internalOnly ? "acknowledged_not_covered" : "disclosed_in_document" } : {}),
    ...(outlineOpen ? { outline_unconfirmed_reason: tidy(outlineReason) } : {}),
    ...(placeholders.total > 0 ? { placeholders_acknowledged: placeholdersAck, placeholders: placeholders.total } : {}),
    at: new Date().toISOString(),
  });
  return { gapsAck, setGapsAck, placeholdersAck, setPlaceholdersAck, outlineReason, setOutlineReason, checked, setChecked, cticks, setCticks, claimsOpen, setClaimsOpen, setClaimsOverride, items, runCases, artCites, cneeds, gaps, placeholders, internalOnly, outlineOpen, lack, checklist };
}
export type SignChecksState = ReturnType<typeof useSignChecks>;

/** interactive = false 时只列出系统核对的结果，不给勾选（Word 稿在签发页勾选并签发）。 */
export function SignChecks({ data, s, pending, canSign, interactive, tokenMap, onLocate, onChanged }: { data: any; s: SignChecksState; pending: boolean; canSign: boolean; interactive: boolean; tokenMap: Map<string, string | null>; onLocate?: (claim: string) => void; onChanged: () => void }) {
  const { gapsAck, setGapsAck, placeholdersAck, setPlaceholdersAck, outlineReason, setOutlineReason, checked, setChecked, cticks, setCticks, claimsOpen, setClaimsOpen, setClaimsOverride, items, runCases, artCites, cneeds, gaps, placeholders, internalOnly, outlineOpen } = s;
  return (
    <>
              <div id="review-citations" />

              {cneeds.counts.wrong > 0 && (
                <div className="banner banner-red">
                  这些引用核对不通过，要先改正再签发：
                  <ul>
                    {cneeds.wrong.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        {c.reason ? `（${c.reason}）` : ""}
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.wrong > Math.min(20, cneeds.wrong.length) && <div className="muted">另有 {cneeds.counts.wrong - Math.min(20, cneeds.wrong.length)} 条，见成果原文。</div>}
                </div>
              )}
              {cneeds.counts.cases > 0 && (
                <div className="banner banner-orange">
                  {cneeds.cases.length > 0 && cneeds.cases.every((c) => c.source) ? "这些案号在本事项的材料里有，请对着那份文书核对：" : "这些案号系统离线核对不了；材料里没有的，请在裁判文书网等官方来源逐个核对："}
                  <ul>
                    {[...new Map(cneeds.cases.map((c) => [c.raw, c])).values()].slice(0, 20).map((c) => (
                      <li key={c.raw}>
                        {c.raw}
                        {c.source ? <span className="muted">：见《{c.source}》</span> : null}
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.cases - runCases > Math.min(20, cneeds.cases.length) && <div className="muted">另有 {cneeds.counts.cases - runCases - Math.min(20, cneeds.cases.length)} 个，见成果原文。</div>}
                  {runCases > 0 && <div className="muted">另有 {runCases} 个出现在本次任务用到的材料里，见材料原文。</div>}
                  {interactive && (
                  <label>
                    <input type="checkbox" checked={cticks.cases} onChange={(e) => setCticks((t) => ({ ...t, cases: e.target.checked }))} /> 已逐个核对上面的案号
                  </label>
                  )}
                </div>
              )}
              {cneeds.counts.outside > 0 && (
                <div className="banner banner-orange">
                  这些引用系统没法核对（不在本机法规库里，或款项、适用版本与法规库对不上），请逐条查原文核对：
                  <ul>
                    {cneeds.outside.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        {c.reason ? <span className="muted">：{c.reason}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.outside > Math.min(20, cneeds.outside.length) && <div className="muted">另有 {cneeds.counts.outside - Math.min(20, cneeds.outside.length)} 条，见成果原文。</div>}
                  {interactive && (
                  <label>
                    <input type="checkbox" checked={cticks.outside} onChange={(e) => setCticks((t) => ({ ...t, outside: e.target.checked }))} /> 已逐条人工核对上面的引用
                  </label>
                  )}
                </div>
              )}
              {cneeds.counts.timing > 0 && (
                <div className="banner banner-orange">
                  {cneeds.eventDate ? `本事项的事件时点是 ${cneeds.eventDate}。` : ""}这些引用要按事件发生时的版本或本事项的地域再核对一次：
                  <ul>
                    {cneeds.timing.slice(0, 20).map((c, i) => (
                      <li key={i}>
                        {c.raw}
                        <span className="muted">：{c.timing}</span>
                      </li>
                    ))}
                  </ul>
                  {cneeds.counts.timing > Math.min(20, cneeds.timing.length) && <div className="muted">另有 {cneeds.counts.timing - Math.min(20, cneeds.timing.length)} 条，见成果原文。</div>}
                  {interactive && (
                  <label>
                    <input type="checkbox" checked={cticks.timing === true} onChange={(e) => setCticks((t) => ({ ...t, timing: e.target.checked }))} /> 已按事件时点和地域核对上面的引用
                  </label>
                  )}
                </div>
              )}
              {artCites?.checked && (artCites.items ?? []).length > 0 && (
                <details className="pane-fold" open={claimsOpen ?? (cneeds.counts.supportPending > 0 || cneeds.counts.unsupported > 0)} onToggle={(e) => setClaimsOpen(e.currentTarget.open)}>
                  <summary>
                    论断与依据
                    {cneeds.counts.supportPending > 0 ? `（${cneeds.counts.supportPending} 条待你逐条确认）` : cneeds.counts.unsupported > 0 ? `（${cneeds.counts.unsupported} 条标为不支持，须先改正）` : ""}
                  </summary>
                  <CitationClaims
                    artifactVersionId={data.artifact_version_id}
                    citations={artCites}
                    tokenMap={tokenMap}
                    {...(onLocate ? { onLocate } : {})}
                    readOnly={!["draft", "pending_review", "pending_verification"].includes(data.status)}
                    onChanged={(c) => {
                      setClaimsOverride({ id: data.artifact_version_id, c });
                      // 签发前须处理的清单也要跟着变
                      onChanged();
                    }}
                  />
                </details>
              )}
              {cneeds.partial > 0 && <p className="muted">另有 {cneeds.partial} 条引用只核到条号，款项没有核对（法规库没有这一条的正文）。</p>}
              {cneeds.unrecognized > 0 && <p className="muted">文中另有 {cneeds.unrecognized} 处“第X条”系统没认出是哪部法规，请自行核对。</p>}
              {cneeds.unchecked && (
                <div className="banner banner-orange">
                  系统读不出这份文件的文字（例如图片、扫描件、PDF），没有核对其中的引用。如果文中有法条或案号，请人工核对；没有的话勾选即可。
                  {interactive && (
                  <label>
                    <input type="checkbox" checked={cticks.unchecked} onChange={(e) => setCticks((t) => ({ ...t, unchecked: e.target.checked }))} /> 这份文件的引用已人工核对
                  </label>
                  )}
                </div>
              )}

              {interactive && (
                <>
              <div className="section-title">你来核对</div>
              {items.length > 0 ? (
                <>
                  <p className="muted">按本所方法的检查项逐条核对；勾选表示你已人工核对。</p>
                  <ul className="lawyer-checks">
                    {items.map((t, i) => (
                      <li key={i}>
                        <label>
                          <input
                            type="checkbox"
                            checked={checked.has(i)}
                            onChange={(e) =>
                              setChecked((s) => {
                                const n = new Set(s);
                                if (e.target.checked) n.add(i);
                                else n.delete(i);
                                return n;
                              })
                            }
                          />
                          {checkItemText(t)}
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="muted">这类文件没有固定检查项，请按所内要求核对。</p>
              )}
              {gaps > 0 && canSign && (
                <label className="review-ack">
                  <input type="checkbox" checked={gapsAck} onChange={(e) => setGapsAck(e.target.checked)} />
                  {internalOnly
                    ? `本次有 ${gaps} 份材料没有读到：我已知悉，结论没有覆盖这些材料（会写进签发记录）`
                    : `本次有 ${gaps} 份材料没有读到：缺口已在文件中写明，将随文件告知客户（会写进签发记录）`}
                </label>
              )}
              {placeholders.total > 0 && canSign && (
                <label className="review-ack">
                  <input type="checkbox" checked={placeholdersAck} onChange={(e) => setPlaceholdersAck(e.target.checked)} />
                  {`文件里还有 ${placeholders.total} 处待补占位（${placeholders.kinds.slice(0, 3).map((k) => k.text).join("、")}等）：我已知悉，发出前在 Word 里补齐（会写进签发记录）`}
                </label>
              )}
              {outlineOpen && pending && (
                <label className="field review-reason">
                  <span>论点与依据没经你确认就产出了这份成果。不回任务页确认、直接签发的理由（会写进签发记录）</span>
                  <input value={outlineReason} maxLength={200} placeholder="例如：论点已在电话里与合伙人逐条核过" onChange={(e) => setOutlineReason(e.target.value)} aria-label="不确认论点就签发的理由" />
                  {/* 不足 4 字时“确认签发”不可点，说一句为什么（第 25 批走查） */}
                  {outlineReason.trim() !== "" && [...outlineReason.replace(/\s+/g, " ").trim()].length < 4 && <small className="muted">理由至少写 4 个字</small>}
                </label>
              )}
                </>
              )}
    </>
  );
}
