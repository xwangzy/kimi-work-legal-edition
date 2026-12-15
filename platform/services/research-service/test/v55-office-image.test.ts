/** V55 G0②：通用办公代理不收图片附件（全部用户）——按名字拒、改了扩展名按内容也拒、修改轮同样拒；拒了就不上传、不领租约、不计费。 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devSeatKeyPair, issueSeatToken } from "@zr-legal/seat-token";
import { createResearchService, type KhaApi, type ResearchLedger } from "../src/index.ts";
import { imageAttachment, sniffImage } from "../src/office-image.ts";

const { privateKey, publicKey } = devSeatKeyPair();
const dir = mkdtempSync(join(tmpdir(), "kwl-office-img-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const att = (name: string, b: Buffer) => ({ name, size: b.byteLength, sha256: sha(b), b64: b.toString("base64") });
const pad = (head: number[] | string) => Buffer.concat([Buffer.from(head as never), Buffer.alloc(200, 1)]);
const bmp = Buffer.concat([Buffer.from("BM"), Buffer.alloc(12), Buffer.from([40, 0, 0, 0]), Buffer.alloc(60)]);
const IMAGES: Record<string, Buffer> = {
  png: pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: pad([0xff, 0xd8, 0xff, 0xe0]),
  gif: pad("GIF89a"),
  bmp,
  tiff: pad([0x49, 0x49, 0x2a, 0x00]),
  webp: pad("RIFF\u0001\u0001\u0001\u0001WEBPVP8 "),
  heif: pad("\u0000\u0000\u0000\u0018ftypheic"),
  svg: Buffer.from('﻿<?xml version="1.0"?>\n<!-- x -->\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  "data-uri": Buffer.from("data:image/png;base64,iVBORw0KGgo="),
};

test("按内容认图片：常见格式都认得；正常文件不误伤", () => {
  for (const [k, b] of Object.entries(IMAGES)) assert.equal(sniffImage(b), k, k);
  for (const b of [pad([0x50, 0x4b, 0x03, 0x04]), pad("%PDF-1.7\n"), Buffer.from("BM 是一种缩写，本所常用。".repeat(5)), Buffer.from("姓名,金额\n甲,100"), Buffer.from("# 标题\n\n正文里提到 <svg> 标签"), Buffer.from("II 期工程说明")]) assert.equal(sniffImage(b), null, b.toString().slice(0, 12));
  assert.equal(imageAttachment([att("说明.txt", Buffer.from("文字")), att("证件.TXT", IMAGES.jpeg!)]), "证件.TXT");
  assert.equal(imageAttachment([]), null);
});

test("图片附件：新任务与修改轮都 400 office_attachment_image，改成 .txt / .pdf / .docx 也一样；什么都没发出去", async () => {
  const sent: string[] = [];
  const kha = new Proxy({}, { get: (_t, k) => async () => (sent.push(String(k)), k === "createSession" ? { id: "sesn_1", status: "idle" } : k === "getSession" ? { id: "sesn_1", status: "idle", updated_at: new Date().toISOString(), usage: {} } : k === "listEvents" || k === "listFs" ? [] : { id: "file_1" }) }) as never;
  let leases = 0;
  const ledger = { lease: async () => ({ lease_id: `l${++leases}`, sources: [], price_version: 1 }), settle: async () => undefined } as unknown as ResearchLedger;
  let skew = 0;
  const svc = createResearchService({ now: () => Date.now() + skew, keys: new Map([["k1", publicKey]]), kha: {} as KhaApi, agentId: "a", environmentId: "e", dir, ledger, pollMs: 3_600_000, office: { agentId: "o", kha, turnTimeoutMs: 60_000 } });
  await new Promise<void>((r) => svc.server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(svc.server.address() as AddressInfo).port}/v1/office/jobs`;
  const tok = issueSeatToken({ tid: "t1", uid: "u1", sid: "s1", dev: "d1", kid: "k1", aud: ["search"] } as never, privateKey);
  const post = async (path: string, attachments: unknown[]) => {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json" }, body: JSON.stringify({ request: { v: 1, mode: "ppt", prompt: "做成汇报", attachments } }) });
    return { status: r.status, json: (await r.json()) as any };
  };
  try {
    for (const a of [att("现场.png", IMAGES.png!), att("现场.txt", IMAGES.png!), att("证件.pdf", IMAGES.jpeg!), att("扫描.docx", IMAGES.tiff!), att("照片.jpg", Buffer.from("按名字就拒"))]) {
      const r = await post("", [att("说明.txt", Buffer.from("正常附件")), a]);
      assert.deepEqual([r.status, r.json.error.code], [400, "office_attachment_image"], a.name);
      assert.match(r.json.error.message, /暂不支持图片附件/);
    }
    assert.deepEqual([sent.length, leases], [0, 0], "不上传、不建会话、不领租约");
    const ok = await post("", [att("说明.txt", Buffer.from("正常附件"))]);
    assert.equal(ok.status, 202);
    skew = 5 * 60_000; // 这一轮超时结束；任务还开着，可以提修改
    for (let i = 0; i < 3; i++) await svc.officeTick();
    const n = [sent.filter((x) => x === "uploadFile").length, leases];
    const again = await post(`/${ok.json.job_id}/messages`, [att("补充.md", IMAGES.webp!)]);
    assert.deepEqual([again.status, again.json.error.code], [400, "office_attachment_image"]);
    assert.deepEqual([sent.filter((x) => x === "uploadFile").length, leases], n);
  } finally {
    svc.server.closeAllConnections();
    svc.server.close();
  }
});
