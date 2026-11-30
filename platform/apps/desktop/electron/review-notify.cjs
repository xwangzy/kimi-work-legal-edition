/**
 * 第 74 批 FX9（产品评分 M6）：“等你复核 / 被退回”的系统通知正文（主进程用；纯函数，用例 b74-fx9-notify）。
 *
 * 内核在同步收下同事的复核记录后广播 review.notice { kind, count, from_name, artifact_version_id }（packages/kernel/src/services/review-notices.ts）；
 * 这里只认白名单字段并逐个核格式：种类只有两种、份数 1～99、人名去掉控制字符至多 20 字、成果编号格式受限。
 * body 只给应用内提示用（“周时雨请你复核 1 份成果”）；系统通知正文由主进程用固定文字（通知中心会留存、锁屏可见，复核 B4-B14）。
 */
"use strict";

const ID_RE = /^[A-Za-z0-9_-]{4,80}$/;

/** 广播 → 通知（不合格式为 null）。 */
function reviewNoticeOf(msg) {
  if (!msg || msg.type !== "review.notice") return null;
  if (msg.kind !== "assigned" && msg.kind !== "returned") return null;
  if (!Number.isInteger(msg.count) || msg.count < 1) return null;
  const n = Math.min(msg.count, 99);
  const raw = typeof msg.from_name === "string" ? msg.from_name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  const name = raw ? Array.from(raw).slice(0, 20).join("") : null;
  const body =
    msg.kind === "assigned"
      ? name
        ? `${name}请你复核 ${n} 份成果`
        : `有 ${n} 份成果等你复核`
      : name
        ? `${name}退回了 ${n} 份成果`
        : `有 ${n} 份成果被退回`;
  const artifactVersionId = typeof msg.artifact_version_id === "string" && ID_RE.test(msg.artifact_version_id) ? msg.artifact_version_id : null;
  return { body, kind: msg.kind, count: n, from_name: name, artifact_version_id: artifactVersionId };
}

module.exports = { reviewNoticeOf };
