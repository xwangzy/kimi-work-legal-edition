#!/bin/zsh
# sp.sh <标签> [端口:名…]：四台电脑同一材料的 send_preview，比对真名与代号
S=/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad
R="/Users/wangzeyu/Documents/Coding/Kimi Work Legal/.claude/worktrees/b74-qa/research/2026-11-28-V48-团队协作闭环与离所交接/evidence/qa-a/raw"
TAG=$1; shift; LIST=${@:-5811:jia 5812:yi 5813:bing 5814:ding}
MID=${MID:-mat_85636ca1-618f-49b4-9c87-c91998d5997b}; DOC=${DOC:-docv_c1595ecd-c1ae-43ce-92f7-4401d3399758}
cd $S/tools
for x in ${=LIST}; do p=${x%%:*}; n=${x##*:}; N=20000 node inv.mjs $p materials.send_preview "{\"matter_id\":\"$MID\",\"document_version_id\":\"$DOC\"}" > "$R/$TAG-$n.json"; done
python3 - "$R" "$TAG" ${=LIST} <<'PY'
import json,sys,re
R,TAG=sys.argv[1],sys.argv[2]
for x in sys.argv[3:]:
    n=x.split(":")[1]
    try: d=json.load(open(f"{R}/{TAG}-{n}.json"))
    except Exception: print(n,"ERR",open(f"{R}/{TAG}-{n}.json").read()[:200]); continue
    t=d.get("sent_text","")
    if not t: print(n, json.dumps(d,ensure_ascii=False)[:200]); continue
    names=[x for x in ['陈思远','林国栋','周卫东','老周','赵丽娟','赵姐','孙浩然','王晓雯'] if x in t]
    print(n, "realnames:",names, "tokens:",sorted(set(re.findall(r'〔[^〕]{1,30}〕',t))))
PY
