/**
 * 通用办公的附件不收图片（V55 G0②：对全部用户）。按扩展名的那道在 research-contract 的 validateOfficeRequest（本机、闸门、云端同一份）；
 * 这里是云端自己的第二道：改了扩展名的图片按文件头认出来。扫描成 PDF、嵌在 Word 里的图片认不出来，由律师电脑在发出前处理。
 */
const at = (b: Uint8Array, i: number, sig: readonly number[]): boolean => b.length >= i + sig.length && sig.every((x, k) => b[i + k] === x);
const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.subarray(from, Math.min(to, b.length)));

/** 按内容认图片；返回格式名，不是图片为 null。 */
export function sniffImage(b: Uint8Array): string | null {
  if (at(b, 0, [0x89, 0x50, 0x4e, 0x47])) return "png";
  if (at(b, 0, [0xff, 0xd8, 0xff])) return "jpeg";
  if (/^GIF8[79]a/.test(ascii(b, 0, 6))) return "gif";
  // “BM”开头的文本也有：再核位图信息头的长度
  if (at(b, 0, [0x42, 0x4d]) && b.length > 18 && [12, 40, 52, 56, 64, 108, 124].includes(b[14]!) && b[15] === 0 && b[16] === 0 && b[17] === 0) return "bmp";
  if (at(b, 0, [0x49, 0x49, 0x2a, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2a]) || at(b, 0, [0x49, 0x49, 0x2b, 0x00]) || at(b, 0, [0x4d, 0x4d, 0x00, 0x2b])) return "tiff";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "webp";
  if (ascii(b, 4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1|avif|avis)/.test(ascii(b, 8, 12))) return "heif";
  if (at(b, 0, [0x00, 0x00, 0x01, 0x00]) || at(b, 0, [0x00, 0x00, 0x02, 0x00])) return "ico";
  if (ascii(b, 0, 4) === "8BPS") return "psd";
  if (at(b, 0, [0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20]) || at(b, 0, [0xff, 0x4f, 0xff, 0x51])) return "jp2";
  if (at(b, 0, [0xff, 0x0a]) || at(b, 0, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20])) return "jxl";
  if (at(b, 0, [0xd7, 0xcd, 0xc6, 0x9a]) || (at(b, 0, [0x01, 0x00, 0x00, 0x00]) && ascii(b, 40, 44) === " EMF")) return "wmf";
  const head = ascii(b, 0, 1024).replace(/^ï»¿/, "").trimStart();
  if (/^(<\?xml[\s\S]*?\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE\s+svg[\s\S]*?>\s*)?<svg[\s>]/i.test(head)) return "svg";
  // 内嵌图片的文本（data:image/…;base64）也是图片
  if (/^data:image\//i.test(head)) return "data-uri";
  return null;
}

/** 附件里内容是图片的第一个；没有为 null。 */
export function imageAttachment(atts: readonly { name: string; b64: string }[]): string | null {
  for (const a of atts) {
    // 只解开头 4 KB（base64 每 4 个字符 3 字节）
    if (sniffImage(Buffer.from(a.b64.slice(0, 5464), "base64"))) return a.name;
  }
  return null;
}
