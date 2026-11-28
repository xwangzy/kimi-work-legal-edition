import json,sys,re
p,out=sys.argv[1],sys.argv[2]
names=['陈思远','林国栋','周卫东','老周','赵丽娟','赵姐','孙浩然','王晓雯']
with open(out,'w') as f:
  f.write("# 丙电脑（qa-a3）经出站记录代理 127.0.0.1:18799 → 网关 18752 的模型请求摘要（请求体只在 scratchpad 保留，这里只记摘要）\n")
  for l in open(p,encoding='utf-8'):
    r=json.loads(l); j=json.loads(r['body']); m=j.get('messages',[]); s=json.dumps(m,ensure_ascii=False)
    goal='乙的任务（律师函）' if '起草一份律师函' in s else ('丙的任务（时间轴）' if '事实时间轴' in s else '其他')
    toks=sorted(set(re.findall(r'〔[^〕]{1,30}〕',s)))
    f.write(json.dumps({"t":r['t'],"path":r['path'],"status":r['status'],"req_bytes":r['req_bytes'],"messages":len(m),"goal":goal,"session":j.get('prompt_cache_key'),"real_names_in_body":[n for n in names if n in s],"tokens":toks},ensure_ascii=False)+"\n")
print(open(out).read()[-3000:])
