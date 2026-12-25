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
| `src/match.js` | 用关键词认四种问法 |
| `src/replies.js` | 当场回的稿子和固定句子 |
| `schema.sql` | 表结构 |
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
- 上线只要重新部署后端和网页。表结构没变，线上的库不用改。

## 本机跑

需要 Node 22.19 以上。在本目录跑：

```sh
npm ci
npm test
npm run db:local
npx wrangler dev --var ADMIN_KEY:随便一串至少24位的字 --var HASH_KEY:另一串至少24位的字 --var ALLOWED_ORIGIN:http://127.0.0.1:8000
```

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
| `LIMIT_EMAIL_PER_DAY` | 一个邮箱每天几条，已写 20 | `wrangler.jsonc` |
| `LIMIT_SOURCE_STARTS_PER_DAY` | 一个来源每天新开几次，已写 20 | `wrangler.jsonc` |
| `LIMIT_SITE_PER_DAY` | 全站每天几条，已写 300 | `wrangler.jsonc` |
| `LIMIT_WAKE_PER_DAY` | 全站每天叫醒几次，已写 300 | `wrangler.jsonc` |

前五个用 `wrangler secret put <名字>` 设。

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
