# 「找我聊」聊天框的后端

`Cloudflare Workers` 加 `D1`。网址定为 `https://chat.chunjuan.art`。还没有部署。

页面那一段在 `contact/`，开关是 `contact/data/contact.json` 里的 `chat.enabled`，现在关着。

| 文件 | 管什么 |
|---|---|
| `src/index.js` | 接口、限量、清理、叫醒、发邮件 |
| `src/match.js` | 用关键词认四种问法 |
| `src/replies.js` | 当场回的稿子和固定句子 |
| `schema.sql` | 表结构 |
| `admin.mjs` | 看新消息、回话、删记录，用法写在文件开头 |

拉黑规则和名单直接用 `../edge/` 那一份。名单更新后要重新部署这里。

## 本机跑

需要 Node 22.19 以上。在本目录跑：

```sh
npm ci
npm test
npm run db:local
npx wrangler dev --var ADMIN_KEY:随便一串至少24位的字 --var ALLOWED_ORIGIN:http://127.0.0.1:8000
```

## 上线要配的

| 名字 | 放什么 | 从哪来 |
|---|---|---|
| `database_id` | 数据库编号，写在 `wrangler.jsonc`，不提交 | `wrangler d1 create bandu-chat` 给出 |
| `ADMIN_KEY` | 回话用的密钥，至少 24 位 | 自己生成 |
| `RESEND_API_KEY` | 发信密钥 | `Resend` 后台 |
| `MAIL_FROM` | 发件人，例如 `半渡旅人 <名字@验证过的域名>` | 在 `Resend` 验证域名后定 |
| `WAKE_URL` | 有新消息时请求的网址 | 接收方给出 |
| `ALLOWED_ORIGIN` | 允许调用的网页，已写好 | `wrangler.jsonc` |
| `LIMIT_EMAIL_PER_DAY` | 一个邮箱每天几条，已写 20 | `wrangler.jsonc` |
| `LIMIT_SOURCE_STARTS_PER_DAY` | 一个来源每天新开几次，已写 20 | `wrangler.jsonc` |
| `LIMIT_SITE_PER_DAY` | 全站每天几条，已写 300 | `wrangler.jsonc` |
| `LIMIT_WAKE_PER_DAY` | 全站每天叫醒几次，已写 40 | `wrangler.jsonc` |

中间四个密钥类的用 `wrangler secret put <名字>` 设。部署前先建表：

```sh
npx wrangler d1 execute bandu-chat --remote --file schema.sql
```

回话的那台机器另写一个配置文件，内容和权限见 `admin.mjs` 开头。

按天算的限量，一天从北京时间零点起。

## 叫醒

同一个会话 5 分钟内只叫一次。没轮到的由定时任务补，每 10 分钟一次。
所以连发的后几句，最迟大约 15 分钟后叫到。已经回过或标过处理的不补。
