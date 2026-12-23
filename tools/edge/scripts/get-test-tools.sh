#!/bin/sh
# 把服务器规则测试要用的 nft 和 nginx 解包到 tools/edge/.tools，不安装、不要 root。
# 只支持 Debian、Ubuntu。caddy 请自己装好，或用环境变量 CADDY_BIN 指路径。
set -eu
dir="$(cd "$(dirname "$0")/.." && pwd)/.tools"
rm -rf "$dir" && mkdir -p "$dir/debs" "$dir/root"
cd "$dir/debs"
apt-get download nginx nginx-common nftables libnftables1 libnftnl11 libmnl0 libjansson4 libpcre2-8-0 libedit2
for f in *.deb; do dpkg -x "$f" ../root; done
echo "放在 $dir"
