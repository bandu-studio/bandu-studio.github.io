# 自己服务器用的拦截规则

四套规则从同一份名单生成，不要手改。名单更新后跑 `npm run build-server`。
`traefik` 和防火墙这两套，2026-12-24 起在真机上用着。`nginx` 和 `Caddy` 两套只在隔离的网络命名空间里测过。

| 文件 | 管什么 |
|---|---|
| `nginx/` 下两个 | 网页层：返回 403 和那一句话 |
| `caddy/bandu-block.caddy` | 同上，给 `Caddy` 用 |
| `traefik/` 下三个 | 同上，给 `traefik v2.10` 用 |
| `nftables/bandu-block.nft` | 网络层：拦对方连进来的其他端口 |

网页层按地址和五个浏览器标识拦，`/robots.txt` 例外。
不按 `Claude-User` 和 `Claude-Code` 拦，因为用户自己电脑上的 `Claude Code` 带的就是它们。
名单内的地址带这两个词，照样拦。
服务器规则只按地址拦，不按网络编号。名单是生成那天的，不会自己更新。

**顺序：先装网页层，再装防火墙。**
防火墙放行 80 和 443。没装网页层的话，对方仍能打开这两个端口上的网站。

下面的命令都在本目录跑。

## nginx

1. 安装：

```sh
sudo cp nginx/bandu-block-http.conf /etc/nginx/conf.d/ && sudo cp nginx/bandu-block-server.conf /etc/nginx/snippets/
```

2. 在每个要拦的 `server { }` 开头加一行：

```nginx
include snippets/bandu-block-server.conf;
```

3. 检查并生效：

```sh
sudo nginx -t && sudo nginx -s reload
```

4. 退回：

```sh
sudo sed -i --follow-symlinks '/bandu-block-server/d' /etc/nginx/sites-enabled/* && sudo rm /etc/nginx/conf.d/bandu-block-http.conf && sudo nginx -s reload
```

这里按 `Debian` 和 `Ubuntu` 的目录写。`HTTPS` 的 `server` 也要加那一行。

## Caddy

1. 安装：

```sh
sudo cp caddy/bandu-block.caddy /etc/caddy/
```

2. 在 `Caddyfile` 里加三处：

```caddy
{
	order route first
}
import /etc/caddy/bandu-block.caddy

example.com {
	import bandu_block
	# 站点原有内容
}
```

3. 检查：

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
```

4. 退回：

```sh
sudo sed -i '/bandu.block/d; /order route first/d' /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

`order route first` 让拦截排在跳转和 `handle` 前面。
站点里原来就用了 `route` 的，装完要单独核一遍。
退回后如果剩下一对空的全局括号，手工删掉。

## traefik

给 `traefik v2.10` 用。写法只在 `v2.10.7` 上测过。默认拦这台上的全部域名，挂 80 和 443 两个入口。
其他入口不挂这条规则，由下面的 `nftables` 管。

| 文件 | 管什么 |
|---|---|
| `traefik/bandu-block.yml` | 动态配置，放进目录就生效，不用重启 |
| `traefik/bandu-reply.py` | 回应程序，只给出那一句话 |
| `traefik/bandu-reply.service` | 让回应程序常驻 |

回应程序只听 `127.0.0.1:18403`，不记日志。
需要 `Python 3.6` 以上、`systemd 239` 以上。

### 装之前要核的

下面把动态配置目录记作 `/path/to/dynamic`，容器名记作 `traefik`。

1. 版本是 `2.10`：

```sh
docker exec traefik traefik version
```

2. 静态配置用的是 `providers.file.directory`，`watch` 没有关掉。用 `filename` 的装不了。
3. 查现有的入口名。找 `:80` 和 `:443` 各叫什么：

```sh
docker exec traefik cat /etc/traefik/traefik.yml
docker inspect traefik --format '{{json .Config.Cmd}}'
```

默认成品用 `web` 和 `websecure`。名字不同就按下面「换参数」改。

4. 查现有路由写过的 `priority`。动态配置和容器标签都要查：

```sh
grep -rniE 'priority' /path/to/dynamic
docker ps -q | xargs docker inspect --format '{{json .Config.Labels}}' | grep -oiE '"traefik[^"]*priority":"[^"]*"'
```

没写 `priority` 的路由，优先级等于规则的长度，不用管。
写了的要小于 2147483647。有更大或相等的，生成时用 `--priority` 设得更高。
`/api/rawdata` 开着的话，也能在那里核每条路由。

5. 端口 18403 没人用：`ss -ltn | grep 18403` 应当没有输出。
6. `/usr/bin/python3` 是 3.6 以上，`systemd` 是 239 以上。用下面两条命令查：

```sh
/usr/bin/python3 --version
systemctl --version
```

7. 现有配置里没有叫 `bandu-block` 开头的名字。

### 安装

在本目录跑，先把第一段换成自己的目录：

```sh
D=/path/to/dynamic; sudo install -D -m 644 traefik/bandu-reply.py /usr/local/lib/bandu-block/reply.py && sudo install -m 644 traefik/bandu-reply.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable bandu-reply && sudo systemctl restart bandu-reply && sudo install -m 644 traefik/bandu-block.yml "$D/.bandu-block.tmp" && sudo mv "$D/.bandu-block.tmp" "$D/bandu-block.yml"
```

最后两步是整份一次放好。先写成 `.tmp`，`traefik` 不读这个后缀。
再在同一个目录里改名，改名是一步完成的。
不要用编辑器直接改目录里的文件，也不要用 `cp` 直接覆盖。

### 检查

把 `example.com` 换成这台上的一个域名：

```sh
for u in http://example.com/ https://example.com/; do curl -ksi -A ClaudeBot --resolve example.com:80:127.0.0.1 --resolve example.com:443:127.0.0.1 "$u"; echo; done
```

两个都应当是 403 和那一句话。

| 看到什么 | 原因 |
|---|---|
| 原网站内容或跳转 | 没生效。看 `docker logs traefik`，多半是入口名不对 |
| 403 和 `Bad Gateway` | 回应程序没起来。看 `systemctl status bandu-reply` |

再用浏览器打开每个网站，核对证书和页面都和原来一样。

### 退回

```sh
sudo rm /path/to/dynamic/bandu-block.yml && sleep 5 && sudo systemctl disable --now bandu-reply
```

### 换参数

在 `tools/edge` 里另出一份成品，再照上面安装：

```sh
node scripts/build-server.mjs --out ~/bandu-traefik --http web --https websecure
```

| 参数 | 默认 | 作用 |
|---|---|---|
| `--domain` | 不写，拦全部 | 只拦列出的域名，可以写多次 |
| `--http` | `web` | 不带加密的入口名，写空串就是没有 |
| `--https` | `websecure` | 带加密的入口名 |
| `--priority` | 2147483647 | 路由优先级 |
| `--port` | 18403 | 回应程序端口 |

安装命令里的两处 `traefik/` 要换成成品目录。
仓库是公开的，带真实域名的成品不要提交。

服务器上没有 `node` 时，改文件开头的几行也行。域名只在 `$domains` 那一行：

```
{{- $domains := list "example.com" "www.example.com" }}
```

改副本，再用安装命令最后两步放回去。

只拦部分域名有一个副作用。列出的域名如果原来用了 `tls.options`，这个要求会失效。
默认拦全部域名时没有这个问题。

### HTTPS 和证书

`HTTPS` 那条路由只写 `tls: {}`，没有 `certResolver`。
默认不写域名，所以它不会让 `traefik` 去申请证书。各域名照旧用自己原来的证书。
入口上设了 `certResolver` 也一样。

### 出问题时会怎样

| 情况 | 结果 |
|---|---|
| 回应程序停了 | 名单内仍是 403，正文变成 `Bad Gateway`。普通访客照常 |
| 运行中目录里有文件写坏 | 保留上一次的配置。目录里的其他改动也暂时不生效 |
| 带着坏文件重启 | 目录里的路由全部丢失，这些网站打不开 |
| 第一次放进去就是坏的 | 原网站照常，没有拦截 |

坏文件指整个目录里任何一个解析不了的文件。这是 `traefik` 自己的行为。

### Docker host 网络

- 容器用 `host` 网络时，规则看到的就是访客的直连地址。
- 回应程序装在宿主机上，容器经 `127.0.0.1` 能连到。
- 改成桥接网络后，这两条都不成立。要重新核。
- 动态配置要挂整个目录，不要只挂单个文件。

### 前面有代理时

规则只看直连地址，访客带的 `X-Forwarded-For` 不算数。
前面有代理或 `CDN` 时，直连地址是代理的，按地址拦会失效。浏览器标识仍然有效。
这时应当在最外面那一层拦。`v2.10` 的 `ClientIP` 不能改成读代理传来的地址。

### 为什么要多一个程序

`v2.10` 没有返回固定正文的中间件，静态配置又不能动。

| 做法 | 结论 |
|---|---|
| 拒绝型中间件出 403，`errors` 换正文 | 采用。回应程序停了仍是 403 |
| 整条路由转给回应程序 | 不用。程序停了变成 502 |
| 插件 | 不能用，要改静态配置 |
| 只用自带的内部服务 | 做不到，没有一个能给出自定义的字 |

## 前面有反向代理时

这一节说的是 `nginx` 和 `Caddy`。

默认只信直连地址，访客自己带的 `X-Forwarded-For` 不算数。
前面有代理时，直连地址是代理的。要写明信哪个代理。

`nginx` 在 `server { }` 里加：

```nginx
set_real_ip_from <代理的地址>;
real_ip_header X-Forwarded-For;
real_ip_recursive on;
```

`Caddy` 在全局括号里加：

```caddy
servers {
	trusted_proxies static <代理的地址>
}
```

只填自己的代理。填成全网的话，任何人都能伪造来源。

## nftables

它只拦对方主动连进来的新连接。
本机和容器主动访问 `Claude` 不受影响，回程包一个不拦。

| 对方连什么 | 结果 |
|---|---|
| 80、443 | 放给网页服务器 |
| 其他端口 | 直接拒绝 |
| 映射给容器的端口 | 同上，按对方连的原端口算 |

先用 `ip route show default` 看外网网卡名。下面假设是 `eth0`。

1. 安装：

```sh
WAN=eth0; sed "s/\"eth0\"/\"$WAN\"/" nftables/bandu-block.nft | sudo nft -f -
```

2. 检查：

```sh
sudo nft list table inet bandu_block
```

3. 退回：

```sh
sudo nft delete table inet bandu_block
```

- 只动自己的表 `inet bandu_block`，不清空、不改动已有规则。
- 重复安装不出错。
- 装之前已经连上的连接不会断。
- 机器重启后规则失效，要再装一次。
- 要开机自动装，先看 `/etc/nftables.conf`。它开头常有清空全部规则的一行。
- 网卡名填错时，容器端口那部分不起作用。
- 经 `Docker` 用户态代理进来的连接，容器看到的不是对方地址。

## 测过什么

`nginx`、`Caddy`、`nftables` 三套在三个隔离的网络空间里测，共 250 项。

- 名单内地址连 22 和 8080 被拒，连 80 收到 403 和那句话。
- 名单外地址都正常，`209.249.57.0/24` 正常。
- 本机和容器主动连名单内地址，能正常收发。
- 映射给容器的端口同样生效。
- 装完和退回后，原有规则不变。

没测过真实的 `Docker`，容器端口是用地址转换模拟的。
没测过真机重启和 `HTTP/3`。

`traefik` 那套用官方的 `v2.10.7` 程序，在两个隔离的网络空间里测。

- `HTTP`、`HTTPS`、入口自动跳转，`IPv4`、`IPv6`。
- 和普通路由混放，含写了 `priority` 的和规则很长的。
- 证书和装之前一样，没有向签发机构发请求。
- 放进、删掉、写坏文件，停掉回应程序。全程普通访客没有失败请求。
- 浏览器标识的判断和 `nginx` 那份一致。
- 没测过真实的 `Docker`、真实签发的证书和 `systemd` 安装过程。
- 回应程序在 `Python 3.6.8` 和 `3.12.3` 上各跑过一遍上面这组测试。
- `service` 文件过了 `systemd 255` 的 `systemd-analyze verify`。
- `systemd 239` 只对照官方更新记录和手册核过版本，没有实跑。

回应程序另有一组单独的测试。有 `Python 3.6` 就实跑，没有就只查源码写法。
把它的位置写进环境变量 `PYTHON36_BIN`，再跑 `npm test`。
上面的端到端测试用环境变量 `REPLY_PYTHON` 指定回应程序的 `Python`。

装前装后各压一次，单条连接的中位耗时如下。日期是 2026-12-23。

| 访客 | 装前 | 装后 |
|---|---|---|
| 名单外，`HTTP` | 0.41 毫秒 | 0.42 毫秒 |
| 名单外，`HTTPS` | 0.43 毫秒 | 0.44 毫秒 |
| 名单内，`HTTP`，装后是 403 | 0.42 毫秒 | 0.44 毫秒 |

重新量延迟：

```sh
TRAEFIK_BIN=$PWD/../.tools/traefik/traefik unshare --user --map-root-user --net --mount python3 ../test/server/netns_traefik_test.py --bench
```
