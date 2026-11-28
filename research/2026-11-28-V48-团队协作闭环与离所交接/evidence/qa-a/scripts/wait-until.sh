#!/bin/zsh
# wait-until.sh <秒> <命令…>：每 5 秒跑一次命令，成功（退出 0）即返回
end=$(( $(date +%s) + $1 )); shift
until eval "$@" ; do [ $(date +%s) -ge $end ] && { echo timeout; exit 1; }; sleep 5; done
