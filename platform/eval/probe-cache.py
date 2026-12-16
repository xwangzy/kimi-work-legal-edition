# V55 A3 六个探针（02 §4.6）：缓存在真实上游的行为。材料全是程序拼的虚构文字，不含任何案件信息。
# 密钥只从钥匙串读进本进程内存，不打印、不落盘。用法：python3 -I eval/probe-cache.py <输出.json> [1 2 3 4 5]
# 探针 6（引擎前缀的稳定性）不在这里：看真实任务账本 usage_records 里每个任务首个请求的 tokens_cached_input。
import concurrent.futures, json, random, ssl, subprocess, sys, time, urllib.error, urllib.request

key = subprocess.run(["security", "find-generic-password", "-a", "kwl-demo", "-s", "kwl-demo-maas-key", "-w"], capture_output=True, text=True).stdout.strip()
assert key, "钥匙串里没有密钥"
import os
base, MODEL = "https://maas.jointpilot.com/v1", os.environ.get("PROBE_MODEL", "kimi-k3.1-pro")
out_path, want = sys.argv[1], set(sys.argv[2:] or "12345")
out = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "model": MODEL, "calls": []}

def filler(n_chars, seed):
    r = random.Random(seed)
    w = ["货物", "验收", "仓库", "交付", "数量", "通知", "约定", "期限", "单据", "记录", "说明", "清单", "批次", "运输", "包装", "型号"]
    s = []
    while sum(map(len, s)) < n_chars:
        s.append(f"第{r.randrange(10**6)}条 " + "".join(r.choice(w) for _ in range(12)) + "。")
    return "".join(s)

def ask(label, system, user, max_tokens=16, cache_key=None, ttl=None, effort="low"):
    body = {"model": MODEL, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}], "max_tokens": max_tokens, "reasoning_effort": effort}
    if cache_key: body["prompt_cache_key"] = cache_key
    if ttl: body["prompt_cache_options"] = {"ttl": ttl}
    q = urllib.request.Request(base + "/chat/completions", data=json.dumps(body).encode(), headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    t0 = time.time()
    try:
        with urllib.request.urlopen(q, timeout=900, context=ssl.create_default_context()) as resp:
            d, h, st = json.loads(resp.read()), {k.lower(): v for k, v in resp.headers.items()}, resp.status
    except urllib.error.HTTPError as e:
        rec = {"label": label, "status": e.code, "error": e.read()[:300].decode(errors="replace").replace(key, "***"), "t0": t0, "seconds": round(time.time() - t0, 1)}
        out["calls"].append(rec); print(rec); return rec
    u = d.get("usage") or {}
    rec = {"label": label, "status": st, "t0": t0, "seconds": round(time.time() - t0, 1), "usage": u, "headers": {k: v for k, v in h.items() if "cache" in k or "usage" in k}}
    out["calls"].append(rec)
    det = u.get("prompt_tokens_details") or {}
    print(label, "| 输入", u.get("prompt_tokens"), "命中", det.get("cached_tokens"), "写入", det.get("cache_write_tokens"), "输出", u.get("completion_tokens"), "|", rec["seconds"], "秒", rec["headers"])
    return rec

tag = str(int(time.time()))
try:
    if "5" in want:   # 最小缓存块：逐步加长前缀，各发两次，看第二次从哪一档开始命中
        for n in (200, 500, 900, 1500, 3000, 6000):
            s = filler(n, f"{tag}-5-{n}")
            ask(f"5 前缀约{n}字 首次", s, "只回答：好")
            time.sleep(2)
            ask(f"5 前缀约{n}字 再次", s, "只回答：好")
    if "3" in want:   # 跨会话前缀共享：同前缀、不同缓存键
        s = filler(20000, tag + "-3")
        ask("3 键甲 首次", s, "只回答：好", cache_key=f"p3a-{tag}")
        time.sleep(3)
        ask("3 键乙 同前缀", s, "只回答：是", cache_key=f"p3b-{tag}")
        ask("3 键甲 再次", s, "只回答：行", cache_key=f"p3a-{tag}")
    if "4" in want:   # 并行首写：同时发 10 个相同前缀
        s = filler(20000, tag + "-4")
        with concurrent.futures.ThreadPoolExecutor(10) as ex:
            list(ex.map(lambda i: ask(f"4 并行第{i}个", s, f"只回答数字{i}", cache_key=f"p4-{i}-{tag}"), range(10)))
    if "2" in want:   # 1 小时档的计费：两种写入各是多少
        for ttl in ("5m", "1h"):
            s = filler(20000, f"{tag}-2-{ttl}")
            ask(f"2 {ttl} 首次", s, "只回答：好", cache_key=f"p2{ttl}-{tag}", ttl=ttl)
            time.sleep(2)
            ask(f"2 {ttl} 再次", s, "只回答：是", cache_key=f"p2{ttl}-{tag}", ttl=ttl)
    if "1" in want:   # 长生成后的续期起算点：生成时间超过 5 分钟，结束后立即再发
        s = filler(20000, tag + "-1")
        ask("1 预热", s, "只回答：好", cache_key=f"p1-{tag}")
        ask("1 长生成", s, "写一篇不少于一万二千字的说明文，逐条讲解仓储货物验收的每一个步骤，不要提前结束。", max_tokens=16000, cache_key=f"p1-{tag}")
        ask("1 结束后立即", s, "只回答：是", cache_key=f"p1-{tag}")
finally:
    json.dump(out, open(out_path, "w"), ensure_ascii=False, indent=1)
