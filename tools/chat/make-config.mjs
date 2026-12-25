#!/usr/bin/env node
// 照 wrangler.jsonc 出一份部署用的配置，换上自己的名字、数据库编号和域名。出来的文件不进仓库。
//
//   node make-config.mjs --name <名字> --database-id <编号> --domain <域名> [--origin <网页来源>]
//
// 出来的是 wrangler.<名字>.local.jsonc，部署和建表时用 -c 指它。
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

function die(message) {
  console.error(message);
  process.exit(1);
}

let args;
try {
  args = parseArgs({ options: { name: { type: "string" }, "database-id": { type: "string" }, domain: { type: "string" }, origin: { type: "string" } } }).values;
} catch (error) {
  die(error.message);
}
const { name, domain, origin, "database-id": id } = args;
if (!name || !id || !domain) die("用法：--name <名字> --database-id <编号> --domain <域名> [--origin <网页来源>]");
if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name)) die("名字只用小写字母、数字和短横线");
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) || /^[0-]+$/.test(id)) die("数据库编号不对，用 wrangler d1 create 给的那一串");
if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) die("域名只写主机名，不带 https:// 和路径");
if (origin && !/^(https:\/\/[^/\s]+|http:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/.test(origin)) die("网页来源写成 https://主机名，结尾不带斜杠");

// wrangler.jsonc 里的注释都是整行的
const base = JSON.parse(readFileSync(new URL("./wrangler.jsonc", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, ""));
const official = base.routes[0].pattern;
if ((name === base.name) !== (domain === official)) die(`正式的名字 ${base.name} 和正式的域名 ${official} 只能一起用`);
if (name !== base.name && !origin) die("试用的要给 --origin，免得正式网页能调到它");
if (name !== base.name && origin === base.vars.ALLOWED_ORIGIN) die("试用的不能放行正式网页");

base.name = name;
base.routes = [{ pattern: domain, custom_domain: true }];
base.d1_databases = [{ binding: "DB", database_name: name, database_id: id }];
if (origin) base.vars.ALLOWED_ORIGIN = origin;

const file = `wrangler.${name}.local.jsonc`;
writeFileSync(new URL(`./${file}`, import.meta.url), `${JSON.stringify(base, null, 2)}\n`);
console.log(`写了 ${file}`);
