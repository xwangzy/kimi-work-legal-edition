#!/bin/zsh
# pollrun.sh <端口> <run_id> [最长秒]：等到不是 running/queued 为止
T=/private/tmp/claude-501/-Users-wangzeyu--claude-spares-spare-SZdxW4/3b82ab4b-bcba-4839-a123-9b5c51aafa8b/scratchpad/tools
end=$(( $(date +%s) + ${3:-1500} )); last=""
while [ $(date +%s) -lt $end ]; do
  st=$(cd $T && N=400 node inv.mjs $1 runs.get "{\"run_id\":\"$2\"}" | grep -m1 '"status"' | sed -E 's/.*"status": "([^"]+)".*/\1/')
  [ "$st" != "$last" ] && echo "$(date +%T) $2 $st" && last=$st
  case $st in running|queued|"") sleep 10;; *) exit 0;; esac
done
echo timeout
