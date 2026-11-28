import json,sys,re,collections
p=sys.argv[1]
rows=[json.loads(l) for l in open(p,encoding='utf-8') if l.strip()]
print("requests:",len(rows), collections.Counter((r.get('path','').split('?')[0],r.get('status')) for r in rows).most_common(8))
names=['陈思远','林国栋','周卫东','老周','赵丽娟','赵姐','孙浩然','王晓雯']
allt=collections.Counter(); hits=collections.Counter()
for r in rows:
    b=r.get('body','')
    try: b=json.dumps(json.loads(b),ensure_ascii=False)
    except Exception: pass
    for n in names:
        if n in b: hits[n]+=1
    for t in re.findall(r'〔[^〕]{1,30}〕',b): allt[t]+=1
print("real-name hits (requests containing):",dict(hits))
print("tokens:",dict(allt))
