// 从 src/blocklist.json 生成自己服务器用的四套规则。名单更新后跑 npm run build-server。
// 仓库里生成的文件不要手改。
// traefik 那套可以带参数另出一份成品，写到仓库外的目录：
//   node scripts/build-server.mjs --out 目录 [--domain example.com --domain www.example.com]
//     [--http web] [--https websecure] [--priority 2147483647] [--port 18403]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { AGENTS, LINK, MESSAGE } from "../src/rules.js";

const list = JSON.parse(readFileSync(new URL("../src/blocklist.json", import.meta.url), "utf8"));

// domains 空着就是拦全部域名。2147483647 比入口层自动跳转那条内部路由高 1。
export const TRAEFIK_DEFAULTS = { domains: [], http: ["web"], https: ["websecure"], priority: 2147483647, port: 18403 };

/** traefik v2 的动态配置、回应程序和它的 systemd 单元。 */
export function renderTraefik(options = {}) {
  const o = { ...TRAEFIK_DEFAULTS, ...options };
  const need = (ok, what) => {
    if (!ok) throw new Error(`参数不对：${what}`);
  };
  need(o.domains.every((d) => /^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(d)), "域名只写主机名，中文域名写 xn-- 形式");
  need([...o.http, ...o.https].every((e) => /^[A-Za-z0-9_-]+$/.test(e)), "入口名");
  need(o.http.length || o.https.length, "http 和 https 至少要有一个入口");
  need(Number.isSafeInteger(o.priority) && o.priority > 0, "priority");
  need(Number.isInteger(o.port) && o.port > 0 && o.port < 65536, "port");
  const head = `# 由 scripts/build-server.mjs 生成。名单日期 ${list.generated}，共 ${list.merged.length} 个网段。`;
  const goList = (items) => `list${items.map((i) => ` "${i}"`).join("")}`;
  const match = `ClientIP(${list.merged.map((p) => `\`${p}\``).join(", ")}) || HeadersRegexp(\`User-Agent\`, \`(?i)(${AGENTS.join("|")})\`)`;
  const router = (name, entry, tls) => `{{- if ${entry} }}
    ${name}:
      entryPoints: {{ toJson ${entry} }}
      rule: '{{ $rule }}'
      priority: {{ $priority }}
      middlewares: [bandu-block-headers, bandu-block-page, bandu-block-deny]
      service: bandu-block-reply${tls ? "\n      tls: {}" : ""}
{{- end }}`;

  const config = `${head}
# traefik v2 的动态配置。安装、检查、退回见 README.md。
# 放进动态配置目录前先写成别的后缀，再改名。不要在目录里直接编辑。
# 整个文件会先过一遍 Go 模板。

# 要拦的域名，只改下面这一行。只写 list 就是拦全部域名。
# 只拦几个时写成 list "example.com" "www.example.com"，没列出的域名不受影响。
{{- $domains := ${goList(o.domains)} }}
# 现有的入口名。没有的一类写成 list
{{- $http := ${goList(o.http)} }}
{{- $https := ${goList(o.https)} }}
# 要大于现有路由里最大的 priority
{{- $priority := ${o.priority} }}
# 回应程序的地址
{{- $reply := "http://127.0.0.1:${o.port}" }}

{{- $match := "${match}" }}
{{- $rule := printf "!Path(\`/robots.txt\`) && (%s)" $match }}
{{- if $domains }}{{ $rule = printf "Host(\`%s\`) && %s" (join "\`, \`" $domains) $rule }}{{ end }}

http:
  routers:
${router("bandu-block-http", "$http", false)}
${router("bandu-block-https", "$https", true)}

  middlewares:
    bandu-block-headers:
      headers:
        customResponseHeaders:
          Content-Type: 'text/plain; charset=utf-8'
          Cache-Control: 'no-store'
          Link: '${LINK}'
    # 把 403 的正文换成回应程序给的那一句。回应程序停了，状态码仍是 403。
    bandu-block-page:
      errors:
        status: ["403"]
        service: bandu-block-reply
        query: "/"
    # 谁也不在这个名单里，所以一律 403
    bandu-block-deny:
      ipWhiteList:
        sourceRange: ["255.255.255.255/32"]

  services:
    bandu-block-reply:
      loadBalancer:
        servers:
          - url: '{{ $reply }}'
`;

  const reply = `#!/usr/bin/env python3
${head}
"""给 traefik 提供那一句话。只听本机，不记日志。用法：reply.py 端口"""
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

BODY = "${MESSAGE}".encode()


class Reply(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 120
    # 返回头和正文分两次写出。不关掉合包等待的话，每个请求会多等约 40 毫秒
    disable_nagle_algorithm = True

    def version_string(self):
        return "bandu-reply"

    def answer(self):
        self.send_response(403)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(BODY)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(BODY)

    do_GET = do_HEAD = answer

    def log_message(self, *args):
        pass


# 要能在 Python 3.6 上跑，那一版没有现成的多线程 HTTP 服务类
class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    request_queue_size = 128


Server(("127.0.0.1", int(sys.argv[1])), Reply).serve_forever()
`;

  const unit = `${head}
[Unit]
Description=bandu block reply for traefik
After=network.target

[Service]
ExecStart=/usr/bin/python3 -I /usr/local/lib/bandu-block/reply.py ${o.port}
DynamicUser=yes
ProtectSystem=strict
ProtectHome=yes
Restart=always
RestartSec=1

[Install]
WantedBy=multi-user.target
`;
  return { "bandu-block.yml": config, "bandu-reply.py": reply, "bandu-reply.service": unit };
}

export function render() {
  const head = `# 由 scripts/build-server.mjs 生成，不要手改。名单日期 ${list.generated}，共 ${list.merged.length} 个网段。`;
  const v4 = list.merged.filter((p) => !p.includes(":"));
  const v6 = list.merged.filter((p) => p.includes(":"));
  const agents = AGENTS.join("|");

  const nginxHttp = `${head}
# 放进 http { } 里，整个 nginx 只引一次。
# 判断用 $remote_addr，也就是直连地址。前面有反向代理时的取法见 README.md。

geo $bandu_ip {
    default 0;
${list.merged.map((p) => `    ${p} 1;`).join("\n")}
}

map $http_user_agent $bandu_ua {
    default 0;
    "~*(${agents})" 1;
}

# 顺序不能换：先放过 /robots.txt，再看地址和浏览器标识
map "$bandu_ip$bandu_ua:$uri" $bandu_block {
    default 0;
    "~^..:/robots\\.txt$" 0;
    "~^1" 1;
    "~^01" 1;
}
`;

  const nginxServer = `${head}
# 放进每个要拦的 server { } 里，写在 return 和 rewrite 前面。

error_page 418 = @bandu_blocked;
if ($bandu_block) {
    return 418;
}
location @bandu_blocked {
    default_type "text/plain; charset=utf-8";
    add_header Cache-Control "no-store" always;
    add_header Link '${LINK}' always;
    return 403 "${MESSAGE}";
}
`;

  const respond = (m) => `	route @${m} {
		header Content-Type "text/plain; charset=utf-8"
		header Cache-Control "no-store"
		header Link \`${LINK}\`
		respond "${MESSAGE}" 403
	}`;
  const caddy = `${head}
# 用法见 README.md：全局块里写 order route first，站点块里写 import bandu_block。
# client_ip 默认就是直连地址。只有全局配了 trusted_proxies 才会读代理传来的地址。

(bandu_block) {
	@bandu_ip {
		not path /robots.txt
		client_ip ${list.merged.join(" ")}
	}
	@bandu_ua {
		not path /robots.txt
		header_regexp User-Agent (?i)(${agents})
	}
${respond("bandu_ip")}
${respond("bandu_ua")}
}
`;

  const set = (name, type, items) => `	set ${name} {
		type ${type}
		flags interval
		elements = {
${items.map((p) => `			${p}`).join(",\n")}
		}
	}`;
  const verdicts = (family, name, extra) =>
    [
      `ct state new ${family} saddr @${name} meta l4proto tcp ${extra} { 80, 443 } accept`,
      `ct state new ${family} saddr @${name} meta l4proto udp ${extra} 443 accept`,
      `ct state new ${family} saddr @${name} meta l4proto tcp reject with tcp reset`,
      `ct state new ${family} saddr @${name} reject`,
    ].map((l) => `		${l}`);
  const nft = `${head}
# 只拦对方主动连进来的新连接。本机和容器主动访问对方的往返流量不受影响。
# 安装、检查、退回的命令见 README.md。只动自己这张表 inet bandu_block。

# 外网网卡名。装之前改成这台机器的，多块网卡用逗号隔开。
define wan = { "eth0" }

table inet bandu_block
delete table inet bandu_block

table inet bandu_block {
${set("v4", "ipv4_addr", v4)}

${set("v6", "ipv6_addr", v6)}

	# 连到本机的连接。80 和 443 留给网页服务器返回那句话。
	chain input {
		type filter hook input priority filter - 10; policy accept;
		ct state established,related accept
${[...verdicts("ip", "v4", "th dport"), ...verdicts("ip6", "v6", "th dport")].join("\n")}
	}

	# 经本机转给容器的连接。端口按对方连进来时的原端口算，不按容器里的端口。
	chain forward {
		type filter hook forward priority filter - 10; policy accept;
		ct state established,related accept
		iifname != $wan accept
${[...verdicts("ip", "v4", "ct original proto-dst"), ...verdicts("ip6", "v6", "ct original proto-dst")].join("\n")}
	}
}
`;
  return {
    "server/nginx/bandu-block-http.conf": nginxHttp,
    "server/nginx/bandu-block-server.conf": nginxServer,
    "server/caddy/bandu-block.caddy": caddy,
    "server/nftables/bandu-block.nft": nft,
    ...Object.fromEntries(Object.entries(renderTraefik()).map(([name, text]) => [`server/traefik/${name}`, text])),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const many = { type: "string", multiple: true };
  const one = { type: "string" };
  const { values } = parseArgs({ options: { out: one, domain: many, http: many, https: many, priority: one, port: one } });
  if (Object.keys(values).length === 0) {
    for (const [path, text] of Object.entries(render())) writeFileSync(new URL(`../${path}`, import.meta.url), text);
    console.log("写了 server/ 下的七个文件");
  } else {
    if (!values.out) throw new Error("带参数时 --out 必须有");
    const names = (v) => v?.filter(Boolean);
    const options = { domains: values.domain, http: names(values.http), https: names(values.https) };
    if (values.priority) options.priority = Number(values.priority);
    if (values.port) options.port = Number(values.port);
    for (const key of Object.keys(options)) if (options[key] === undefined) delete options[key];
    mkdirSync(values.out, { recursive: true });
    for (const [name, text] of Object.entries(renderTraefik(options))) writeFileSync(join(values.out, name), text);
    console.log(`traefik 的成品写到 ${values.out}`);
  }
}
