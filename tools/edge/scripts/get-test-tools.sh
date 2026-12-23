#!/bin/sh
# 把服务器规则测试要用的 nft、nginx、traefik 解包到 tools/edge/.tools，不安装、不要 root。
# 只支持 x86_64 的 Debian、Ubuntu。caddy 请自己装好，或用环境变量 CADDY_BIN 指路径。
set -eu
dir="$(cd "$(dirname "$0")/.." && pwd)/.tools"
rm -rf "$dir" && mkdir -p "$dir/debs" "$dir/root"
cd "$dir/debs"
apt-get download nginx nginx-common nftables libnftables1 libnftnl11 libmnl0 libjansson4 libpcre2-8-0 libedit2
for f in *.deb; do dpkg -x "$f" ../root; done
# traefik 用官方发布的 v2.10.7，下载约 39 MB，按官方校验值核对
mkdir -p "$dir/traefik" && cd "$dir/debs"
url=https://github.com/traefik/traefik/releases/download/v2.10.7
pkg=traefik_v2.10.7_linux_amd64.tar.gz
curl -sSfL -O "$url/$pkg" -O "$url/traefik_v2.10.7_checksums.txt"
grep " $pkg\$" traefik_v2.10.7_checksums.txt | sha256sum -c -
tar -xzf "$pkg" -C ../traefik traefik
echo "放在 $dir"
