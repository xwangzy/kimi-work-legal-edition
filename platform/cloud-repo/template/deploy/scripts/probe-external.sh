#!/usr/bin/env bash
# 第 76 批（O-6，2026-12-01 8446 事件）：从服务器**外部**核对六个对外端口真的通、证书是同一把。
#
# verify-capabilities.sh 只连本机回环（127.0.0.1），云安全组 / 外层防火墙丢了某个端口它看不出来——
# 2026-12-01 线上中继 8446 没在安全组放行，回环核对全部 ✓，律师端却一直“暂时连不上 Kimi Work”。
#
# 在哪里跑：服务器以外的一台电脑，或用 GitHub 工作流 external-probe（临时运行器，见运维手册 5.3）。
#   不要在服务器本机跑（回环 / 同机 NAT 不经过安全组）；不要在开着 Clash 等 TUN 模式代理的电脑上跑
#   （TUN 会替任何端口先答应连接，关着的端口也显示“通”）。脚本对本机代理变量一律不走（--noproxy '*'），TUN 只能靠人关。
#
#   bash deploy/scripts/probe-external.sh <控制面主机名或 IP> [--cacert <演示 CA 证书>] [--ports "443 8443 8444 8445 8446"] [--console-host <控制台主机名>]
#   --cacert        演示 CA / 纯公网 IP 部署（/etc/kwl/public/demo-ca.crt 拷出来）；公共 CA 不用
#   --ports         只核其中几个（缺省六个里除 80 外的五个：控制台 443、控制面 8443、网关 8444、检索 8445、中继 8446）
#   --console-host  控制台与控制面不同主机名时（域名部署常见：console.<域> 与 cp.<域>）；缺省同一主机
# 退出码：0 全部通过；1 有端口不通或证书不符；2 用法错误。
set -uo pipefail
host=""; cacert=""; ports="443 8443 8444 8445 8446"; console_host=""
while [ $# -gt 0 ]; do
  case "$1" in
    --cacert) cacert="${2:-}"; shift 2 ;;
    --ports) ports="${2:-}"; shift 2 ;;
    --console-host) console_host="${2:-}"; shift 2 ;;
    -h|--help) sed -n 2,17p "$0"; exit 0 ;;
    -*) echo "✖ 不认识的参数 $1"; exit 2 ;;
    *) [ -z "$host" ] && host="$1" || { echo "✖ 多余的参数 $1"; exit 2; }; shift ;;
  esac
done
[ -n "$host" ] || { echo "用法：bash $0 <控制面主机名或 IP> [--cacert <证书>] [--ports \"443 8443 8444 8445 8446\"] [--console-host <主机名>]"; exit 2; }
[ -z "$cacert" ] || [ -f "$cacert" ] || { echo "✖ --cacert 文件不在：$cacert"; exit 2; }
# 第 76 批（独立审查 R4-14）：--ports 逐个核是端口号（1～65535）——否则会拼进地址被报成“连不上”，误导排障
[ -n "${ports// /}" ] || { echo "✖ --ports 是空的"; exit 2; }
for p in $ports; do
  if ! [[ "$p" =~ ^[0-9]{1,5}$ ]] || [ "$p" -lt 1 ] || [ "$p" -gt 65535 ]; then echo "✖ --ports 里的“$p”不是端口号（1～65535，空格分隔）"; exit 2; fi
done
command -v curl >/dev/null && command -v openssl >/dev/null || { echo "✖ 需要 curl 与 openssl"; exit 2; }
console_host="${console_host:-$host}"

name_of() {
  case "$1" in
    443) echo "控制台" ;; 8443) echo "控制面" ;; 8444) echo "法律模型网关" ;; 8445) echo "检索" ;; 8446) echo "共享中继" ;; *) echo "端口 $1" ;;
  esac
}
# 证书公钥钉住值（SHA-256 / base64，与客户端钉住集同一算法）
# 只在这个端口刚刚 200 之后调（端口不通时 s_client 会等到系统连接超时）；取不到公钥输出空（不能把空输入的摘要当钉住值）
pin_of() {
  local h="$1" p="$2" pub
  pub=$(echo | openssl s_client -connect "$h:$p" -servername "$h" 2>/dev/null | openssl x509 -noout -pubkey 2>/dev/null)
  [ -n "$pub" ] || return 0
  printf '%s\n' "$pub" | openssl pkey -pubin -outform der 2>/dev/null | openssl dgst -sha256 -binary | base64
}
ca=(); [ -n "$cacert" ] && ca=(--cacert "$cacert")

echo "外部核对 $host（控制台 $console_host）$(date -u +%Y-%m-%dT%H:%M:%SZ)，本机 $(uname -sm)"
if [ -n "${HTTPS_PROXY:-}${https_proxy:-}${ALL_PROXY:-}${all_proxy:-}" ]; then echo "– 本机设了代理变量：本脚本不走代理（--noproxy '*'）"; fi
if [ "$(uname -s)" = Darwin ] && route -n get 1.1.1.1 2>/dev/null | grep -q 'interface: utun'; then
  echo "⚠ 本机默认路由走 utun（多半是 TUN 模式代理）：关着的端口也可能显示通，结果不可信，换一台电脑或用 GitHub 工作流 external-probe"
fi

bad=0; cp_pin=""; relay_pin=""
for p in $ports; do
  h="$host"; [ "$p" = 443 ] && h="$console_host"
  path=/readyz; [ "$p" = 443 ] && path=/
  out=$(curl -sS --noproxy '*' ${ca[@]+"${ca[@]}"} --connect-timeout 8 --max-time 15 -o /dev/null -w '%{http_code}' "https://$h:$p$path" 2>&1)
  rc=$?
  code="${out: -3}"
  if [ $rc -eq 0 ] && [ "$code" = 200 ]; then
    echo "✓ $(name_of "$p") https://$h:$p$path 200"
    [ "$p" = 8443 ] && cp_pin=$(pin_of "$host" 8443)
    [ "$p" = 8446 ] && relay_pin=$(pin_of "$host" 8446)
  elif [ $rc -eq 7 ] || [ $rc -eq 28 ]; then
    echo "✖ $(name_of "$p") https://$h:$p 连不上（curl $rc）：云安全组 / 外层防火墙 / ufw 没放行 $p/tcp，或服务没起（服务器上 verify-capabilities.sh 都 ✓ 时多半是安全组）"; bad=1
  elif [ $rc -eq 60 ] || [ $rc -eq 35 ] || [ $rc -eq 51 ]; then
    echo "✖ $(name_of "$p") https://$h:$p 证书不被信任或主机名不符（curl $rc）：演示 CA 部署加 --cacert；公共 CA 部署检查证书是否为这个主机名签发"; bad=1
  else
    echo "✖ $(name_of "$p") https://$h:$p$path 应答 ${code:-无}（curl $rc）"; bad=1
  fi
done
# 客户端的中继钉住集照抄控制面的：两张证书的公钥必须相同（服务器上 verify-capabilities.sh 核的是文件，这里核的是外面真正拿到的）
if [ -n "$cp_pin" ] && [ -n "$relay_pin" ]; then
  if [ "$cp_pin" = "$relay_pin" ]; then echo "✓ 外部看到的共享中继与控制面证书公钥相同（$cp_pin）"; else echo "✖ 外部看到的共享中继证书公钥（$relay_pin）与控制面（$cp_pin）不同：前面有别的 TLS 终结或证书没换齐"; bad=1; fi
elif printf ' %s ' "$ports" | grep -q ' 8443 ' && printf ' %s ' "$ports" | grep -q ' 8446 '; then
  echo "– 控制面或中继不通（见上），这次没核两者证书公钥是否相同"; bad=1
fi
[ $bad = 0 ] && echo "全部通过" || echo "有缺项：按上面每行的提示处理后再跑一次"
exit $bad
