# 自己服务器用的拦截规则

三套规则从同一份名单生成，不要手改。名单更新后跑 `npm run build-server`。
还没有在任何真机上装过，只在隔离的网络命名空间里测过。

| 文件 | 管什么 |
|---|---|
| `nginx/` 下两个 | 网页层：返回 403 和那一句话 |
| `caddy/bandu-block.caddy` | 同上，给 `Caddy` 用 |
| `nftables/bandu-block.nft` | 网络层：拦对方连进来的其他端口 |

网页层按地址和七个浏览器标识拦，`/robots.txt` 例外。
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

## 前面有反向代理时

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

在三个隔离的网络空间里测，共 240 项。

- 名单内地址连 22 和 8080 被拒，连 80 收到 403 和那句话。
- 名单外地址都正常，`209.249.57.0/24` 正常。
- 本机和容器主动连名单内地址，能正常收发。
- 映射给容器的端口同样生效。
- 装完和退回后，原有规则不变。

没测过真实的 `Docker`，容器端口是用地址转换模拟的。
没测过真机重启和 `HTTP/3`。
