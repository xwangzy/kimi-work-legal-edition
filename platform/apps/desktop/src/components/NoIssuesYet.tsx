import type { Desk } from "./AnalysisDesk.tsx";

/** 要件、风险两页没有争点时的样子。 */
export function NoIssuesYet({ desk, next }: { desk: Desk; next: string }) {
  const { locked, dispute } = desk;
  return (
    <div className="cw-empty an-empty">
      <p>{locked ? "还没有争点。" : dispute ? `还没有争点。先在“争点”里列出双方的主张，${next}` : "这一页按争点来写，适合诉讼和仲裁。审合同、尽调的风险逐条写在成果里。"}</p>
      {!locked && (
        <button type="button" className={dispute ? "btn-primary" : "btn-link"} onClick={() => desk.go("issues")}>
          {dispute ? "去列争点" : "有争议要处理，去列争点"}
        </button>
      )}
    </div>
  );
}
