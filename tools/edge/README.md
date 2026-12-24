# bandu.studio 拦截程序和部署说明

这份说明写给拿到账号以后动手的人。`Cloudflare` 这一层写好并在本机测过，还没有部署。服务器用的规则已经在用，见 [`server/`](server/README.md)。

网站放在 `GitHub Pages`。它不能按 IP 拦，也不能自定义返回内容。
所以在前面加一层 `Cloudflare Workers` 免费版。

```
访客 → Cloudflare 上的拦截程序 → GitHub Pages
              └ 命中：403「对方是邪恶的公司，禁止访问」
```

自己有服务器时，另用 [`server/`](server/README.md) 里的规则。

## 拦什么

下面任一条命中就拦。

| 看什么 | 拦哪些 |
|---|---|
| 来源网络编号 | `AS399358`、`AS400243`、`AS401551`、`AS4167` |
| 来源地址 | `src/blocklist.json` 里的 101 个网段 |
| 浏览器标识 | 下面五个词，不分大小写 |

五个词：`ClaudeBot`、`Claude-SearchBot`、`Claude-Agent`、`Claude-Web`、`anthropic-ai`。

不按 `Claude-User` 和 `Claude-Code` 拦。用户在自己电脑上用 `Claude Code` 读网页，带的就是这两个词。
来源是用户自己的地址。抵制的是这家公司，不是用它模型的人。
这家公司的机器带这两个词来，照样被地址和网络编号拦住。

网站的 `robots.txt`、协议、声明页和页面脚本仍列着这两个词。

- 返回状态码 403，正文只有那一句话。
- 返回头带 `Link: <https://bandu.studio/license/>; rel="blocked-by"`。这是 RFC 7725 的写法。
- `/robots.txt` 例外，照常给。对方官方说明写了：拦 IP 会让爬虫读不到它。
- 其他请求原样放行。不改内容，不加脚本，不记录访客 IP。
- 程序出错时放行。

`AS60808` 也登记给了 `Anthropic`，但故意不拦。
它现在宣告的 `209.249.57.0/24` 属于 `Mitel Networks`，拦了会误伤。

`GitHub` 上的仓库页面没有按 IP 拦的功能。仓库那边只能靠协议声明。

## 名单

| 来源 | 网段数 | 在线更新 |
|---|---|---|
| `ARIN`、`RIPE`、`APNIC` 登记记录 | 23 | 不更新 |
| [官方接口地址页](https://platform.claude.com/docs/en/api/ip-addresses) | 5 | 不更新 |
| [`bots.json`](https://claude.com/crawling/bots.json) | 15 | 每天 |
| [`sail`](https://claude.com/.well-known/sail) | 83 | 每天 |
| `RIPEstat` 的宣告网段 | 3 | 每天 |

去重合并后是 101 个网段，其中 IPv6 有 3 个。日期是 2026-12-23。

- 程序每天拉一次在线来源。拉不到就用内置的那一份。
- 在 `Cloudflare` 上能否拉到这些来源，部署前测不了。
- 名单为空、格式不对就不用。
- IPv4 短于 `/16`、IPv6 短于 `/32` 也不用。
- 已停用的五个 `34.162.*` 地址不拦。它们可能已归别人。

更新内置名单，在本目录跑：

```sh
npm run update-list && npm run build-server && npm test
```

登记记录那 23 条写在 `scripts/update-list.mjs` 里。改它以前先重新核登记信息。

## 测试

需要 Node 22.19 以上。在本目录跑：

```sh
npm ci
npm test
```

服务器规则那组还要 `nft`、`nginx`、`caddy`。缺了会显示「没测」。
`traefik` 那组要 `traefik v2.10.7` 和 `openssl`，缺了同样显示「没测」。
`Ubuntu` 上可以跑 `sh scripts/get-test-tools.sh` 取 `nft`、`nginx`、`traefik`。它只解包，不安装。

## 部署

### 1. 在 `Cloudflare` 加域名

1. 注册账号，添加 `bandu.studio`，选免费套餐。
2. 引导页问到 AI 爬虫时，三项都选允许。
3. 不打开 `Bot Preference Sync`。它会改写 `robots.txt`。
4. 先不要换域名服务器。

选错的话，`GPTBot` 这类访客会被 `Cloudflare` 拦掉。

### 2. 核对导入的解析记录

下面是 2026-12-23 从公网查到的全部记录。逐条对上，少了就手工补。

| 类型 | 名称 | 值 | 代理状态 |
|---|---|---|---|
| `A` | `@` | `185.199.108.153` | 已代理 |
| `A` | `@` | `185.199.109.153` | 已代理 |
| `AAAA` | `@` | `2606:50c0:8000::153` | 已代理 |
| `AAAA` | `@` | `2606:50c0:8001::153` | 已代理 |
| `CNAME` | `www` | `bandu-studio.github.io` | 已代理 |
| `TXT` | `_github-pages-challenge-bandu-studio` | `d5acdfef3c6689a1ceb680225751cb` | 仅 DNS |

`TXT` 那条是 `GitHub` 组织的域名验证，不能丢。

公网查询只能查猜得到的名称。下面几样要登录 `DNSPod` 才能核：

- 有没有别的子域名记录。
- 根域名是否另有两条 `A` 和两条 `AAAA`。
- 有没有按线路分开的解析，或暂停中的记录。

`GitHub` 文档推荐四条 `A` 和四条 `AAAA`。公网现在各只看到两条。
另外四个值是 `185.199.110.153`、`185.199.111.153`、`2606:50c0:8002::153`、`2606:50c0:8003::153`。
建议一起补上。

没查到 `MX` 和 `CAA` 记录。域名没有开 `DNSSEC`。

### 3. 换域名服务器之前先设好

| 位置 | 设成 |
|---|---|
| `SSL/TLS` 加密模式 | `Full (strict)`，手动指定 |
| `Rocket Loader` | 关 |
| `Bot Fight Mode` | 关 |
| `Web Analytics` | 关 |
| `Email Address Obfuscation` | 关 |

中间两项和后两项会往页面里加脚本或拦正常访客。
`Bot Fight Mode` 可能挡住微信和百度，而且没法单独放行。

加密模式按[官方文档](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/)选 `Full (strict)`。
它会验证 `GitHub Pages` 的证书。不要选 `Flexible`。

### 4. 换域名服务器

域名在 `DNSPod` 注册。现在的服务器是这两个：

```
appear.dnspod.net
dahlia.dnspod.net
```

1. 记下这两个，退回时要用。
2. 在域名管理里换成 `Cloudflare` 给的两个。
3. 等 `Cloudflare` 显示域名已激活。
4. `DNSPod` 里原有的解析记录不要删。

### 5. 部署程序

在本目录跑：

```sh
npm ci
npm test
npx wrangler login
npx wrangler deploy
```

路由写在 `wrangler.jsonc` 里，部署时自动挂上：

- `bandu.studio/*`
- `www.bandu.studio/*`

配置里没有账号编号和密钥。

### 6. 把超额行为设成放行

免费版每天 10 万次请求，世界时零点清零。超出后也要放行。

1. 打开 `bandu-edge` 的 `Settings`。
2. 在 `Domains & Routes` 里编辑每一条路由。
3. 超额行为选 `Fail open`。

选 `Fail closed` 的话，超额后访客看到 `1027` 错误页。
依据是[官方限额说明](https://developers.cloudflare.com/workers/platform/limits/#daily-requests)。
每次部署以后回来看一眼这个设置。

放行期间拦截失效。页面里的脚本仍然会把那家的浏览器标识挡住。

## 验收

```sh
curl -i -A 'ClaudeBot/1.0' https://bandu.studio/
curl -I -A 'ClaudeBot/1.0' https://bandu.studio/
curl -i -A 'ClaudeBot/1.0' https://bandu.studio/robots.txt
curl -I -A 'Mozilla/5.0' https://bandu.studio/
curl -I -A 'GPTBot/1.1' https://bandu.studio/
curl -s https://bandu.studio/d34b98191571c2b75428badf406902a8.txt | sha256sum
node scripts/check-pages.mjs https://bandu.studio
```

1. 第一条返回 403，正文是那一句话。
2. 第二条返回 403，没有正文。
3. 第三、四、五条返回 200。
4. 指纹应是 `0107ddf0a3c25c7ff162272043098ee4c6116654ce3fd967b1767abb4cee71c0`。
5. 最后一条：两种对方标识只显示那一句。
6. 用手机网络和微信各打开一次网站。
7. 音乐页试听几首，拖动一下进度条。

按 IP 和网络编号拦，从外面没法伪造来源。这两项看本机测试。
大陆访问经过 `Cloudflare` 以后快不快，没有测过。

## 证书续期

`GitHub` 现在的证书由 `Let's Encrypt` 签发，2027-03-02 到期。

`GitHub` 签证书时要查到域名指向它自己。
开了代理以后，查到的是 `Cloudflare` 的地址。
两家官方文档都没有保证这种情况能自动续。社区里有续期失败的报告。
证书过期后，`Full (strict)` 会让访客看到 `526` 错误。

2027-02-01 查一次：

```sh
echo | openssl s_client -connect 185.199.108.153:443 -servername bandu.studio 2>/dev/null | openssl x509 -noout -enddate
```

到期日还停在 2027-03-02，就手动续：

1. 在 `Cloudflare` 把上表五条改成「仅 DNS」。
2. 在仓库的 `Pages` 设置里删掉自定义域名。
3. 重新填回 `bandu.studio` 并保存。
4. 等证书签好，重新勾上强制 `HTTPS`。
5. 把五条改回「已代理」。

第 1 到第 5 步之间不拦截。
第 2 步可能让仓库里的 `CNAME` 文件被删。做完核对它还在。

这件事以后每两到三个月要看一次。

## 退回

按需要做到哪一步就停。

1. 只停拦截：删掉两条路由。马上生效。
2. 不经过 `Cloudflare`：把解析记录改成「仅 DNS」。
3. 完全退回：在 `DNSPod` 换回原来两个域名服务器。

网页里的脚本拦截不受这三步影响。要撤它就回退那次提交。

## 参考过的社区做法

只读了说明，没有运行，没有照抄代码。

| 项目 | 看到的要点 |
|---|---|
| [LEXUGE/robotic](https://github.com/LEXUGE/robotic) | 现在的说明只写着 `Removed` |
| [KiteSilk/antfirewall](https://github.com/KiteSilk/antfirewall) | 要放行回程包，要读 `sail` |
| [wang2/451-anthropic](https://github.com/wang2/451-anthropic) | 登记网段的清单，故意不拦 `AS60808` |
| [xaronnn/anthropic-ip-blocklist](https://github.com/xaronnn/anthropic-ip-blocklist) | 几种网页服务器的写法 |
| [DejavuMoe/fuxkANT](https://github.com/DejavuMoe/fuxkANT) | 容器要管转发链。它的严格版拦了 `Mitel` 网段 |

已知的坑有两个。没放行回程包的规则，会断掉本机访问 `Claude`。
拦 `209.249.57.0/24` 会误伤 `Mitel`。这里两个坑都有测试。
