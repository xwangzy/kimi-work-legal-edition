#!/bin/zsh
T=/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/tools
cd $T; for x in 5811:甲 5812:乙 5813:丙 5814:丁; do p=${x%%:*}; n=${x##*:}; N=200000 node inv.mjs $p artifacts.list "{\"matter_id\":\"${MID:-mat_85636ca1-618f-49b4-9c87-c91998d5997b}\"}" > /private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/al-$p.json; python3 -c "
import json,sys; d=json.load(open('/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/qa-a/al-$p.json'))['artifacts']; a=[x for x in d if x.get('artifact_version_id')=='$1']
print('$n', a[0].get('status') if a else 'missing')"; done
