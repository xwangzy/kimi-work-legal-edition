#!/bin/zsh
cd /private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/tools
for p in 5811 5813; do N=100000 node inv.mjs $p matters.members.list '{"matter_id":"mat_85636ca1-618f-49b4-9c87-c91998d5997b"}' | python3 -c "
import json,sys; d=json.load(sys.stdin); sys.exit(0 if d.get('deleted_by_owner') else 1)" || exit 1; done
