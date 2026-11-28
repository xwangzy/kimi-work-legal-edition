#!/bin/zsh
cd /private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/tools
N=100000 node inv.mjs 5814 matters.list '{}' | python3 -c "
import json,sys
d=json.load(sys.stdin)
sys.exit(0 if ('code' in d or len(d.get('matters',[]))==0) else 1)"
