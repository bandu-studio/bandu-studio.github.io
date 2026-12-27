# 「找我聊」聊天框的后端

`Cloudflare Workers` 加 `D1`。网址是 `https://chat.chunjuan.art`。

页面上是右下角的聊天小窗。脚本、样式和头像是 `assets/chat.*` 和 `assets/chat-avatar.jpg`。
现在只挂在「找我聊」页。开关是 `contact/data/contact.json` 里的 `chat.enabled`。

别的页要挂，加一行。页面里带 `data-chat-open` 的按钮也能打开小窗，先写上 `hidden`。

```html
<script src="/assets/chat.js?v=版本" data-api="https://chat.chunjuan.art" defer></script>
```

| 文件 | 管什么 |
|---|---|
| `src/index.js` | 接口、限量、清理、叫醒、发邮件 |
| `src/desk.js` | 回话页的接口、登录、发送，给状态页的一行 |
| `src/desk-page.js` | 回话页的网页、样式和脚本 |
| `src/lib.js` | 两边共用的小工具 |
| `src/match.js` | 用关键词认四种问法 |
| `src/replies.js` | 当场回的稿子和固定句子 |
| `schema.sql` | 表结构 |
| `upgrade-desk.sql` | 旧库加回话页的表 |
| `upgrade-gate.sql` | 旧库加密码登录的表 |
| `make-config.mjs` | 出一份部署用的配置 |
| `admin.mjs` | 看新消息、回话、删记录，用法写在文件开头 |

拉黑规则和名单直接用 `../edge/` 那一份。名单更新后要重新部署这里。

## 回话和寄信

| 命令 | 内容去哪 | 寄什么信 |
|---|---|---|
| `admin.mjs reply` | 只在窗口里 | 客人不在看时寄一封通知，不带聊天内容 |
| `admin.mjs mail` | 寄到邮箱，窗口里也看得到 | 你写的标题和正文，末尾加链接 |

- 通知寄出以后，他开着窗口来取过消息，才会寄下一封。
- 每条回话记一个词：`通知了`、`通知过了`、`不用发`、`没发成`。跟进信记 `跟进信`。
- 跟进信没寄成就不存进会话，命令退出 1。
- `mail` 不把客人的话标成处理过。不用再回的另跑 `done`。
- 直接 `reply` 或 `done`，这个会话等着的稿子跟着收掉。`mail` 不动稿子。

## 回话页「半渡网站留言」

价钱和答应的事先拟稿，在这一页上点头才发。
这一页只从家里打开。直接开后端网址的 `/desk` 是 404。

| 命令 | 做什么 |
|---|---|
| `admin.mjs draft <会话号> <看到第几条> <类别> <文件>` | 拟一份稿子 |
| `admin.mjs drafts` | 看稿子的状态，不带内容 |
| `admin.mjs set-password` | 出一条一次性的设密码路径，24 小时内有效 |
| `admin.mjs logout-all` | 局域网登录过的全部退出 |

- 类别只有六种：`价钱`、`接不接`、`交期`、`见面`、`寄信`、`拿不准`。
- `寄信` 的文件格式和 `mail` 一样。页面上点「发送」就寄出去。
- 一个会话只留一份等着的稿子，再存就换掉旧的。
- 状态有四种：`等着`、`发了`、`改过再发`、`不回`。收掉的稿子不再列。
- 页面上点「发送」，只把那时看得到的话标成处理过。
- 点「不回」先等 5 秒，能撤回。5 秒内关掉页面，就当没点。
- 稿子拟到的话，`new`、`pending` 和叫醒都不再提。之后客人又说的照旧。

### 谁能打开

浏览器只连家里那台机器，由它上面的转发程序把 `/desk` 底下的请求转给后端。
转发程序先删掉浏览器带来的同名头，再加这三个：

| 请求头 | 放什么 |
|---|---|
| `X-Desk-Key` | 和后端的 `GATE_KEY` 一样的钥匙 |
| `X-Desk-Way` | `tailnet` 或 `lan` |
| `X-Desk-Origin` | 浏览器看到的那个源，`协议://主机:端口`，结尾不带斜杠 |

- 钥匙不对，`/desk` 底下一律 404，和不存在的路径回的一样。`GATE_KEY` 没配或不到 24 位也一样。
- `tailnet` 来的直接当登录过。别的值都当 `lan`，要输密码。
- 改数据的接口，`Origin` 要等于 `X-Desk-Origin`。
- 转发程序的出口地址和浏览器的 `User-Agent` 照样过拉黑规则。

### 密码

- 设密码和重设都用 `set-password`。它只打路径 `/desk#set.<凭证>`，接在家里的地址后面打开。
- 链接只能用一次，24 小时内有效。重跑命令，旧链接作废。
- 新密码存好以前旧的照用。存好以后，局域网登录过的全部退出。
- 密码 8 到 200 位。页面上没有改密码的入口。
- 登录后关掉浏览器就没了，最多 12 小时。有的浏览器开了「继续上次浏览」会把它留下。
- 15 分钟内错 5 次，等 15 分钟。每天最多错 50 次，按北京时间分天。重设密码不清次数。
- 库里只存 `PBKDF2-SHA256` 加盐 2 万圈的结果，再用 `HASH_KEY` 搅一道。换了 `HASH_KEY` 要重设密码。
- 2 万圈在开发机的本地运行环境里约 2.5 毫秒。线上免费版每次上限 10 毫秒。

### 给状态页的一行

`GET /status/<STATUS_KEY>.json`。没配钥匙回 404。只有条数和时间，没有话、邮箱和会话号。
`detail_url` 和问题里的 `link` 只给路径 `/desk`。

- `data.waiting_count` 数会话：有稿子等着的，加上没稿子、客人的话满 10 分钟没处理的。
- `data.oldest_waiting_at` 是其中最早那一句的时间，没有就是 `null`。
- `state`：条数是 0 为 `ok`，大于 0 为 `warn`。有话满 60 分钟没人看为 `bad`。
- `problems` 里是对象，有 `title`、`detail`、`since`、`link` 四样。没有问题是空数组。

## 旧库升级

库里已经有数据时，先跑升级，再部署。顺序反了，回话页、叫醒、定时任务和回话命令都会出错。

```sh
npx wrangler d1 execute <库名> --remote --file upgrade-desk.sql -c <部署用的配置>
npx wrangler d1 execute <库名> --remote --file upgrade-gate.sql -c <部署用的配置>
npx wrangler secret put STATUS_KEY -c <部署用的配置>
npx wrangler secret put GATE_KEY -c <部署用的配置>
npm ci && npm test && npx wrangler deploy -c <部署用的配置>
```

这两份只加表和索引。旧程序在新表上照常跑，要退回旧版不用改库。
换成密码登录以后，后端网址的回话页立刻打不开。等家里的转发程序装好再部署。

## 本机跑

需要 Node 22.19 以上。在本目录跑：

```sh
npm ci
npm test
npm run db:local
npx wrangler dev --var ADMIN_KEY:随便一串至少24位的字 --var HASH_KEY:另一串至少24位的字 --var ALLOWED_ORIGIN:http://127.0.0.1:8000
```

## 怎么关、怎么重开

现在是关着的。页面和后端各有一个开关。

| 开关 | 在哪 | 关 | 开 |
|---|---|---|---|
| 页面上的小窗 | `contact/data/contact.json` 的 `chat.enabled` | `false` | `true` |
| 后端收不收新话 | `wrangler.jsonc` 里 `vars` 的 `CHAT_CLOSED` | `"1"` | 删掉这一行 |

关着时：

- `POST /start` 和 `POST /send` 回 503 和一句去处。库里不写东西，不叫醒。
- `GET /poll`、回话页、管理命令、状态那一行照旧。库里的记录不动，90 天清理照旧。
- 拿回信里的旧链接打开「找我聊」页，看到一句去处，地址里的凭证抹掉。
- 所以这时在窗口里回的话，客人在新开的页面上看不到。通知邮件仍写着「也能接着聊」。
- `assets/chat.*` 留着，还开着的旧页要用。

重开分两步：

1. 删掉 `CHAT_CLOSED`，照下面的办法部署后端。
2. `enabled` 改回 `true`，跑 `python3 tools/build_contact.py build` 和 `check`，推 `main`。

关的时候反过来，先撤页面，再部署后端。

## 部署：试用的和正式的分开

`wrangler.jsonc` 里的数据库编号是占位。部署前另出一份配置，它不进仓库。

```sh
npx wrangler d1 create bandu-chat-trial
node make-config.mjs --name bandu-chat-trial --database-id <上一步给的编号> --domain <试用域名> --origin <试用网页的来源>
npx wrangler d1 execute bandu-chat-trial --remote --file schema.sql -c wrangler.bandu-chat-trial.local.jsonc
npx wrangler secret put ADMIN_KEY -c wrangler.bandu-chat-trial.local.jsonc
npx wrangler secret put HASH_KEY -c wrangler.bandu-chat-trial.local.jsonc
npm test && npx wrangler deploy -c wrangler.bandu-chat-trial.local.jsonc
```

- 正式的用 `--name bandu-chat --domain chat.chunjuan.art`，`--origin` 不用给。
- 试用的不能用正式的名字或域名，程序会拒绝。
- 每条 `wrangler` 命令都带 `-c`。漏了会用仓库里那份。
- 不要用 `npm run deploy` 部署，它用的是仓库里那份。

## 上线要配的

| 名字 | 放什么 | 从哪来 |
|---|---|---|
| `ADMIN_KEY` | 回话用的密钥，至少 24 位 | 自己生成 |
| `HASH_KEY` | 算来源记号的密钥，至少 24 位。没配就开不了新会话 | 自己生成 |
| `RESEND_API_KEY` | 发信密钥 | `Resend` 后台 |
| `MAIL_FROM` | 发件人，例如 `半渡旅人 <名字@验证过的域名>` | 在 `Resend` 验证域名后定 |
| `WAKE_URL` | 有新消息时请求的网址。可以不配 | 接收方给出 |
| `STATUS_KEY` | 状态那一行的钥匙，至少 24 位。可以不配 | 自己生成，只用字母、数字和短横线 |
| `GATE_KEY` | 转发程序进回话页的钥匙，至少 24 位。没配就打不开回话页 | 自己生成，两边配一样的 |
| `LIMIT_EMAIL_PER_DAY` | 一个邮箱每天几条，已写 20 | `wrangler.jsonc` |
| `LIMIT_SOURCE_STARTS_PER_DAY` | 一个来源每天新开几次，已写 20 | `wrangler.jsonc` |
| `LIMIT_SITE_PER_DAY` | 全站每天几条，已写 300 | `wrangler.jsonc` |
| `LIMIT_WAKE_PER_DAY` | 全站每天叫醒几次，已写 300 | `wrangler.jsonc` |

`LIMIT_` 开头的以外，都用 `wrangler secret put <名字>` 设。

回话的那台机器另写一个配置文件，内容和权限见 `admin.mjs` 开头。

按天算的限量，一天从北京时间零点起。

## 叫醒

客人一发话就请求 `WAKE_URL`，只带会话号，不带话和邮箱。当场回过的也叫。没配 `WAKE_URL` 就什么都不做。

- 同一个会话两次叫醒至少隔 15 秒。15 秒内又来的话，等满 15 秒补叫一次。
- 全站每天最多 300 次。
- 叫失败的、到了上限的，由定时任务补，每 10 分钟一次。
- 已经回过或标过处理的不补。

## 定时检查

`node admin.mjs pending` 只回答有没有新消息：有是 0，没有是 3，出错是 1。
它只看最新一条没处理的客人消息。

| 什么时候 | 报不报 |
|---|---|
| 第一次看到 | 报 |
| 第一次报过以后满 10 分钟，还没处理 | 再报一次 |
| 第一次报过以后满 60 分钟，还没处理 | 再报一次 |
| 之后 | 不报，由每天早上那次检查接手 |

- 来了更新的消息，从头算。处理过了就不报。
- 检查停得久，两个时间点都过了，也只补报一次。
- 记号在 `~/.config/bandu-chat/seen`，按后端网址分开记。旧格式的记号当作刚报过一次。
- 不配 `WAKE_URL` 时，靠它决定叫不叫人。
