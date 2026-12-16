# V55 A8 内部参考基线：同一道题、同样的材料，直接给同一个模型（不经过产品：没有方法、法规库、计算工具、争点、独立复核），一次成稿。
# 题库材料全部虚构。密钥只从钥匙串读进本进程内存，不打印、不落盘。用法：python3 eval/plain-kimi.py <输出目录> <题目标签>…
import concurrent.futures, json, os, re, ssl, subprocess, sys, time, urllib.request, zipfile
from pathlib import Path
import xml.etree.ElementTree as ET
HERE = Path(__file__).parent
MODEL = os.environ.get("PROBE_MODEL", "kimi-k3.1-pro-highspeed")
key = subprocess.run(["security", "find-generic-password", "-a", "kwl-demo", "-s", "kwl-demo-maas-key", "-w"], capture_output=True, text=True).stdout.strip()
assert key, "钥匙串里没有密钥"
cards = {c["tag"]: c for c in json.loads((HERE / "cards/cards16.json").read_text())}
def text(p):
    if p.suffix == ".docx":
        x = zipfile.ZipFile(p).read("word/document.xml").decode()
        return "\n".join(t for t in ("".join(re.findall(r"<w:t(?: [^>]*)?>([^<]*)", q)) for q in re.findall(r"<w:p[ >].*?</w:p>", x, re.S)) if t.strip())
    if p.suffix == ".xlsx":
        z, n = zipfile.ZipFile(p), "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
        ss = ["".join(t.text or "" for t in i.iter(n + "t")) for i in ET.fromstring(z.read("xl/sharedStrings.xml"))] if "xl/sharedStrings.xml" in z.namelist() else []
        def cell(c):
            v = c.find(n + "v")
            if c.get("t") == "inlineStr": return "".join(t.text or "" for t in c.iter(n + "t"))
            return "" if v is None else ss[int(v.text)] if c.get("t") == "s" else v.text
        return "\n\n".join("\n".join(" | ".join(cell(c) for c in r) for r in ET.fromstring(z.read(f)).iter(n + "row")) for f in sorted(x for x in z.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", x)))
    return p.read_text()
DOC = {"m13-cross-exam": "《质证意见》", "m14-agency": "《代理词》", "m25-labor-arb-defense": "《劳动仲裁答辩书》，并附证据目录和提交前核对清单", "m06-pleading": "《民事起诉状》，并附证据目录和提交前核对清单"}
def run(tag, out):
    c, m = cards[tag], cards[tag]["matter"]
    f = "\n".join(f"{k}：{'；'.join(v) if isinstance(v, list) else v}" for k, v in c["fields"].items())
    u = f"我是律师，代理{m['client']}（{m['stance']}），对方是{m['counter']}，案由：{m['type']}。今天是{m['asOf']}。请根据下面的材料起草{DOC.get(tag, '文书')}，写成可以直接用的完整文书。\n补充说明：{c['extra']}\n{f}\n" + "\n".join(c.get("answers", [])) + "\n\n" + "\n\n".join(f"===== 材料：{Path(x).name} =====\n{text(HERE / 'materials' / x)}" for x in c["files"])
    q = urllib.request.Request("https://maas.jointpilot.com/v1/chat/completions", data=json.dumps({"model": MODEL, "messages": [{"role": "user", "content": u}], "max_tokens": int(os.environ.get("PLAIN_MAX_TOKENS", 32000))}).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    t = time.time()
    with urllib.request.urlopen(q, timeout=1500, context=ssl.create_default_context()) as r:
        d = json.loads(r.read())
    out.mkdir(parents=True, exist_ok=True)
    (out / f"{tag}.md").write_text(d["choices"][0]["message"]["content"])
    (out / f"{tag}.json").write_text(json.dumps({"model": MODEL, "seconds": round(time.time() - t), "usage": d.get("usage"), "finish": d["choices"][0]["finish_reason"]}, ensure_ascii=False))
    print(tag, round(time.time() - t), "秒", d.get("usage"), d["choices"][0]["finish_reason"], flush=True)
with concurrent.futures.ThreadPoolExecutor(3) as ex:
    list(ex.map(lambda t: run(t, Path(sys.argv[1])), sys.argv[2:]))
