/** 成员链用例共用：虚构律所的根、成员设备与真实签名的成员事件（不经内核，直接按格式写）。 */
import { createHash } from "node:crypto";
import { canonicalJson, generateDeviceKeys, generateFirmRoot, issueDeviceCertificate, signBytes, type DeviceCertificate } from "@zr-legal/keys";
import { MEMBER_EVENT_V, type ChainEventRow } from "@zr-legal/firm-trust";

export interface Dev {
  id: string;
  uid: string;
  cert: DeviceCertificate;
  priv: string;
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const enc = new TextEncoder();

export function firm(tid: string) {
  const root = generateFirmRoot();
  const device = (uid: string, id = `dev_${uid}`, rootPriv = root.privateKeyPem): Dev => {
    const k = generateDeviceKeys();
    const cert = issueDeviceCertificate(rootPriv, { certId: `crt_${id}`, deviceId: id, memberId: uid, role: "lawyer", signPublicKeyPem: k.signPublicKeyPem, encPublicKeyPem: k.encPublicKeyPem, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: "2036-01-01T00:00:00.000Z" });
    return { id, uid, cert, priv: k.signPrivateKeyPem };
  };
  /** 一个事项的链：events 按写入先后。 */
  const chain = (mid: string) => {
    const payloads = new Map<string, { prev: string[]; lamport: number }>();
    const rows: ChainEventRow[] = [];
    const write = (by: Dev, kind: string, body: Record<string, unknown>, prev: string[], at = "2026-12-01T00:00:00.000Z"): string => {
      const lamport = prev.length ? Math.max(...prev.map((x) => payloads.get(x)!.lamport)) + 1 : 1;
      const p = { v: MEMBER_EVENT_V, tenant: tid, matter_id: mid, kind, prev: [...prev].sort(), lamport, author_device: by.id, at, body };
      const payload = canonicalJson(p);
      const id = sha(payload);
      payloads.set(id, { prev: p.prev, lamport });
      rows.push({ event_id: id, payload, sig: signBytes(by.priv, enc.encode(`${MEMBER_EVENT_V}\n${id}`)), author_cert: canonicalJson(by.cert) });
      return id;
    };
    const key = (epoch: number) => ({ epoch, fp: sha(`${mid}${epoch}`).slice(0, 32), wraps: {} });
    const genesis = (by: Dev, owners = [by.uid], at?: string) => write(by, "genesis", { creator: by.uid, members: owners.map((user) => ({ user, role: "owner" })), key: key(1) }, [], at);
    const member = (by: Dev, user: string, role: string | null, prev: string[], epoch?: number, at?: string) => write(by, "member", { user, role, ...(epoch ? { key: key(epoch) } : {}) }, prev, at);
    const mark = (by: Dev, device: string, prev: string[], at?: string) => write(by, "mark", { device }, prev, at);
    const rekey = (by: Dev, epoch: number, prev: string[], at?: string) => write(by, "rekey", { key: key(epoch), reason: "测试" }, prev, at);
    /** 负责人的删除声明（成员链 deleted 事件，同内核 deleteStatementOf 的形状）。 */
    const statement = (by: Dev, prev: string[], at: string): string => {
      const lamport = prev.length ? Math.max(...prev.map((x) => payloads.get(x)!.lamport)) + 1 : 1;
      const p = { v: MEMBER_EVENT_V, tenant: tid, matter_id: mid, kind: "deleted", prev: [...prev].sort(), lamport, author_device: by.id, at, body: {} };
      return JSON.stringify({ p, sig: signBytes(by.priv, enc.encode(`${MEMBER_EVENT_V}\n${sha(canonicalJson(p))}`)), cert: by.cert });
    };
    return { rows, genesis, member, mark, rekey, write, statement, payloads };
  };
  return { tid, root, device, chain };
}
