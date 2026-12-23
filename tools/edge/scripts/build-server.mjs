// 从 src/blocklist.json 生成自己服务器用的三套规则。名单更新后跑 npm run build-server。
// 生成的文件不要手改。
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { AGENTS, LINK, MESSAGE } from "../src/rules.js";

const list = JSON.parse(readFileSync(new URL("../src/blocklist.json", import.meta.url), "utf8"));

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
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [path, text] of Object.entries(render())) writeFileSync(new URL(`../${path}`, import.meta.url), text);
  console.log("写了 server/ 下的四个文件");
}
