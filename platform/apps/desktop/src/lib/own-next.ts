/**
 * 打字时发现这一版之后又有了新版：只有后面每一版都是我自己存的，才能把没存上的字带到最新版去。
 * 中间夹着同事的版本就返回 null，由页面提示先合并。版本清单按先后排好（内核 doc-page-api.ts）。
 */
export function ownNextId(versions: readonly { artifact_version_id: string; by: string }[], current: string, latest: string, me: string): string | null {
  const at = versions.findIndex((v) => v.artifact_version_id === current);
  if (at < 0 || latest === current) return null;
  const later = versions.slice(at + 1);
  return later.some((v) => v.artifact_version_id === latest) && later.every((v) => v.by === me) ? latest : null;
}
