"""在隔离的网络命名空间里测服务器规则。不碰本机网络和本机防火墙。

由 test/server.test.mjs 这样调起：
  unshare --user --map-root-user --net --mount python3 netns_test.py
需要 nft、nginx、caddy。不在 PATH 里时用环境变量 NFT_BIN、NGINX_BIN、CADDY_BIN 指路径。

三个空间：server 装规则，peer 扮演外网来访者，box 扮演映射了端口的容器。
"""
import http.client
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve()
SERVER = HERE.parents[2] / "server"
MESSAGE = "对方是邪恶的公司，禁止访问"
NFT = os.environ.get("NFT_BIN", "nft")
NGINX = os.environ.get("NGINX_BIN", "nginx")
CADDY = os.environ.get("CADDY_BIN", "caddy")

LISTED = ["160.79.104.10", "153.61.99.1", "216.73.216.5", "2607:6bc0::10"]
UNLISTED = ["198.51.100.10", "209.249.57.5", "2001:db8::10"]
AGENTS = ["ClaudeBot", "Claude-SearchBot", "Claude-Agent", "Claude-Web", "anthropic-ai"]
# 用户在自己电脑上用 Claude Code 读网页时带的标识。只按地址决定拦不拦
LOCAL_CLIENT = "Claude-User (claude-code/2.1.355; +https://support.anthropic.com/)"
SERVER_IP = {4: "10.200.0.1", 6: "fd00:200::1"}
PUBLISH_IP = {4: "10.200.0.3", 6: "fd00:200::3"}  # 80 和 443 映射给容器时用的地址
PAYLOAD = 256 * 1024


def fam(ip):
    return 6 if ":" in ip else 4


# ---------------------------------------------------------------- 在某个空间里跑的小程序

def serve(ports):
    """TCP：收到多少回多少。UDP：原样回。"""
    def tcp(port):
        s = socket.create_server(("::", port), family=socket.AF_INET6, dualstack_ipv6=True, backlog=64)

        def one(c):
            with c:
                c.settimeout(5)
                try:
                    while data := c.recv(65536):
                        c.sendall(data)
                except OSError:
                    pass
        while True:
            c, _ = s.accept()
            threading.Thread(target=one, args=(c,), daemon=True).start()

    def udp(ip, port):
        s = socket.socket(socket.AF_INET6 if fam(ip) == 6 else socket.AF_INET, socket.SOCK_DGRAM)
        s.bind((ip, port))
        while True:
            data, who = s.recvfrom(4096)
            s.sendto(data, who)

    for p in ports:
        if p.startswith("udp:"):
            _, ip, port = p.split(",")[0], *p[4:].rsplit("/", 1)
            threading.Thread(target=udp, args=(ip, int(port)), daemon=True).start()
        else:
            threading.Thread(target=tcp, args=(int(p),), daemon=True).start()
    print("ready", flush=True)
    threading.Event().wait()


def probe(src, dst, port):
    """建连接、发一大段、原样收回。打印 ok、refused 或错误名。"""
    s = socket.socket(socket.AF_INET6 if fam(dst) == 6 else socket.AF_INET)
    s.settimeout(3)
    try:
        if src != "-":
            s.bind((src, 0))
        s.connect((dst, int(port)))
        blob = os.urandom(PAYLOAD)
        t = threading.Thread(target=s.sendall, args=(blob,))
        t.start()
        got = bytearray()
        while len(got) < PAYLOAD and (d := s.recv(65536)):
            got += d
        t.join()
        print("ok" if bytes(got) == blob else "short")
    except ConnectionRefusedError:
        print("refused")
    except OSError as e:
        print(type(e).__name__)


def udp_probe(src, dst, port):
    s = socket.socket(socket.AF_INET6 if fam(dst) == 6 else socket.AF_INET, socket.SOCK_DGRAM)
    s.settimeout(2)
    try:
        if src != "-":
            s.bind((src, 0))
        s.connect((dst, int(port)))
        s.send(b"ping")
        print("ok" if s.recv(100) == b"ping" else "bad")
    except ConnectionRefusedError:
        print("refused")
    except OSError as e:
        print(type(e).__name__)


def web(src, dst, port, method, path, ua, xff="-"):
    c = http.client.HTTPConnection(dst, int(port), timeout=3, source_address=(src, 0) if src != "-" else None)
    headers = {"User-Agent": ua, "Host": "example.test"}
    if xff != "-":
        headers["X-Forwarded-For"] = xff
    try:
        c.request(method, path, headers=headers)
        r = c.getresponse()
        print(repr((r.status, r.read().decode("utf-8", "replace"), {k.lower(): v for k, v in r.getheaders()})))
    except ConnectionRefusedError:
        print("refused")
    except OSError as e:
        print(type(e).__name__)


# ---------------------------------------------------------------- 主流程

children = []
failures = []
passed = 0


def check(label, got, want):
    global passed
    if got == want:
        passed += 1
    else:
        failures.append(f"{label}：应当是 {want!r}，实际 {got!r}")


def sh(*cmd, ns=None, **kw):
    full = (["nsenter", "-t", str(ns), "-n"] if ns else []) + list(cmd)
    r = subprocess.run(full, capture_output=True, text=True, **kw)
    if r.returncode:
        raise SystemExit(f"命令失败：{' '.join(full)}\n{r.stderr}")
    return r.stdout.strip()


def helper(*args, ns=None):
    return sh(sys.executable, str(HERE), *args, ns=ns, timeout=20)


def spawn(cmd, ns=None, ready=False, **kw):
    full = (["nsenter", "-t", str(ns), "-n"] if ns else []) + cmd
    p = subprocess.Popen(full, stdout=subprocess.PIPE if ready else subprocess.DEVNULL, text=True, **kw)
    children.append(p)
    if ready and p.stdout.readline().strip() != "ready":
        raise SystemExit("测试服务没起来")
    return p


def new_ns():
    p = spawn(["unshare", "--net", "sleep", "600"])
    mine = os.readlink("/proc/self/ns/net")
    for _ in range(100):
        if os.readlink(f"/proc/{p.pid}/ns/net") != mine:
            return p.pid
        time.sleep(0.02)
    raise SystemExit("建不出网络空间")


def wait_port(port):
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            return
        except OSError:
            time.sleep(0.05)
    raise SystemExit(f"端口 {port} 没起来")


def topology():
    peer, box = new_ns(), new_ns()
    sh("ip", "link", "set", "lo", "up")
    for ns, near, far in ((peer, "eth0", "up0"), (box, "docker0", "up0")):
        sh("ip", "link", "add", near, "type", "veth", "peer", "name", "tmp0")
        sh("ip", "link", "set", "tmp0", "netns", str(ns))
        sh("ip", "link", "set", "tmp0", "name", far, ns=ns)
        sh("ip", "link", "set", near, "up")
        sh("ip", "link", "set", far, "up", ns=ns)
        sh("ip", "link", "set", "lo", "up", ns=ns)

    def addr(a, dev, ns=None):
        sh("ip", "addr", "add", a, "dev", dev, *(["nodad"] if ":" in a else []), ns=ns)

    for a in ("10.200.0.1/24", "10.200.0.3/24", "fd00:200::1/64", "fd00:200::3/64"):
        addr(a, "eth0")
    for a in ("10.200.0.2/24", "fd00:200::2/64"):
        addr(a, "up0", peer)
    for a in LISTED + UNLISTED:
        addr(f"{a}/{128 if ':' in a else 32}", "up0", peer)
        sh("ip", "route", "add", f"{a}/{128 if ':' in a else 32}", "via", "fd00:200::2" if ":" in a else "10.200.0.2", "dev", "eth0")
    for a in ("172.30.0.1/24", "fd00:30::1/64"):
        addr(a, "docker0")
    for a in ("172.30.0.2/24", "fd00:30::2/64"):
        addr(a, "up0", box)
    sh("ip", "route", "add", "default", "via", "172.30.0.1", ns=box)
    sh("ip", "-6", "route", "add", "default", "via", "fd00:30::1", ns=box)
    Path("/proc/sys/net/ipv4/ip_forward").write_text("1")
    Path("/proc/sys/net/ipv6/conf/all/forwarding").write_text("1")
    return peer, box


NAT = """
table ip testnat {
  chain pre { type nat hook prerouting priority dstnat; policy accept;
    ip daddr 10.200.0.1 tcp dport { 8088, 8443 } dnat to 172.30.0.2:80
    ip daddr 10.200.0.1 tcp dport 9000 dnat to 172.30.0.2:9000
    ip daddr 10.200.0.3 tcp dport 80 dnat to 172.30.0.2:8000
    ip daddr 10.200.0.3 tcp dport 443 dnat to 172.30.0.2:9000
  }
  chain post { type nat hook postrouting priority srcnat; policy accept;
    ip saddr 172.30.0.0/24 oifname "eth0" masquerade
  }
}
table ip6 testnat {
  chain pre { type nat hook prerouting priority dstnat; policy accept;
    ip6 daddr fd00:200::1 tcp dport { 8088, 8443 } dnat to [fd00:30::2]:80
    ip6 daddr fd00:200::1 tcp dport 9000 dnat to [fd00:30::2]:9000
    ip6 daddr fd00:200::3 tcp dport 80 dnat to [fd00:30::2]:8000
    ip6 daddr fd00:200::3 tcp dport 443 dnat to [fd00:30::2]:9000
  }
  chain post { type nat hook postrouting priority srcnat; policy accept;
    ip6 saddr fd00:30::/64 oifname "eth0" masquerade
  }
}
table inet existing {
  set keep { type ipv4_addr; elements = { 192.0.2.1 } }
  chain input { type filter hook input priority filter; policy accept; ip saddr @keep drop; }
}
"""


def start_web(tmp):
    root = tmp / "www"
    root.mkdir()
    (root / "index.html").write_text("origin-index")
    (root / "robots.txt").write_text("origin-robots")
    conf = tmp / "nginx.conf"
    conf.write_text(f"""
user root;
daemon off;
master_process off;
pid {tmp}/nginx.pid;
error_log {tmp}/nginx.err;
events {{}}
http {{
    access_log off;
    client_body_temp_path {tmp}/t1; proxy_temp_path {tmp}/t2; fastcgi_temp_path {tmp}/t3;
    uwsgi_temp_path {tmp}/t4; scgi_temp_path {tmp}/t5;
    include {SERVER}/nginx/bandu-block-http.conf;
    server {{
        listen 80; listen [::]:80;
        include {SERVER}/nginx/bandu-block-server.conf;
        root {root};
    }}
    # 前面有反向代理时的写法，照 server/README.md
    server {{
        listen 8083; listen [::]:8083;
        set_real_ip_from 10.200.0.2;
        real_ip_header X-Forwarded-For;
        real_ip_recursive on;
        include {SERVER}/nginx/bandu-block-server.conf;
        root {root};
    }}
    # 站点自己带跳转时，拦截仍在跳转前面
    server {{
        listen 8081; listen [::]:8081;
        include {SERVER}/nginx/bandu-block-server.conf;
        location / {{ return 301 https://example.test$request_uri; }}
    }}
}}
""")
    spawn([NGINX, "-p", str(tmp), "-e", str(tmp / "nginx.err"), "-c", str(conf)])
    caddyfile = tmp / "Caddyfile"
    caddyfile.write_text(f"""
{{
	admin off
	auto_https off
	order route first
	servers :8084 {{
		trusted_proxies static 10.200.0.2
	}}
}}
import {SERVER}/caddy/bandu-block.caddy
:8084 {{
	import bandu_block
	respond "origin-proxied"
}}
:8082 {{
	import bandu_block
	redir /old /new
	handle /api/* {{
		respond "origin-api"
	}}
	handle {{
		respond "origin-caddy"
	}}
}}
""")
    env = {**os.environ, "HOME": str(tmp), "XDG_DATA_HOME": str(tmp), "XDG_CONFIG_HOME": str(tmp)}
    log = open(tmp / "caddy.err", "w")
    spawn([CADDY, "run", "--adapter", "caddyfile", "--config", str(caddyfile)], env=env, stderr=log)
    for port in (80, 8081, 8082, 8083, 8084):
        wait_port(port)


def ask(peer, src, port, method="GET", path="/", ua="Mozilla/5.0 Chrome/141", xff="-"):
    out = helper("web", src, SERVER_IP[fam(src)], str(port), method, path, ua, xff, ns=peer)
    return eval(out) if out.startswith("(") else out  # 只解析自己打印的元组


def web_checks(peer, ports):
    for name, port, ok_body in ports:
        def status(src, **kw):
            r = ask(peer, src, port, **kw)
            return r if isinstance(r, str) else (r[0], r[1])

        for src in LISTED:
            r = ask(peer, src, port)
            check(f"{name} {src} 拿到 403 和那句话", r if isinstance(r, str) else r[:2], (403, MESSAGE))
            if not isinstance(r, str):
                check(f"{name} {src} 类型", r[2].get("content-type"), "text/plain; charset=utf-8")
                check(f"{name} {src} Link", r[2].get("link"), '<https://bandu.studio/license/>; rel="blocked-by"')
                check(f"{name} {src} 不缓存", r[2].get("cache-control"), "no-store")
        check(f"{name} HEAD 不带正文", status(LISTED[0], method="HEAD"), (403, ""))
        for path in ("/", "/api/x", "/old"):
            check(f"{name} 名单内 {path}", status(LISTED[0], path=path), (403, MESSAGE))
        for src in UNLISTED:
            for agent in AGENTS:
                check(f"{name} {src} 标识 {agent}", status(src, ua=f"x {agent.lower()}/1"), (403, MESSAGE))
            if ok_body:
                check(f"{name} {src} 普通访客", status(src), (200, ok_body))
        for src in UNLISTED:
            check(f"{name} 名单外 {src} 带本机标识放行", status(src, ua=LOCAL_CLIENT), status(src))
        for src in LISTED:
            check(f"{name} 名单内 {src} 带本机标识仍拦", status(src, ua=LOCAL_CLIENT), (403, MESSAGE))
        check(f"{name} 只写 Claude 不拦", status(UNLISTED[0], ua="Claude"), (200, ok_body) if ok_body else status(UNLISTED[0]))
        # 默认只信直连地址
        check(f"{name} 伪造的 X-Forwarded-For 不算数", status(UNLISTED[0], xff=LISTED[0]), status(UNLISTED[0]))
        check(f"{name} 名单内伪造成名单外也照拦", status(LISTED[0], xff=UNLISTED[0]), (403, MESSAGE))


def main():
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        peer, box = topology()
        start_web(tmp)
        spawn([sys.executable, str(HERE), "serve", "22", "443", "8080"], ready=True)
        spawn([sys.executable, str(HERE), "serve", "80", "8000", "9000"], ns=box, ready=True)
        spawn([sys.executable, str(HERE), "serve", "22", "443", "8080",
               *[f"udp:{ip}/53" for ip in LISTED]], ns=peer, ready=True)
        time.sleep(0.3)

        # 一、只有网页层规则，还没装防火墙
        web_checks(peer, [("nginx", 80, "origin-index"), ("nginx 带跳转", 8081, None), ("caddy", 8082, "origin-caddy")])
        for name, port, body in (("nginx", 80, "origin-robots"), ("caddy", 8082, "origin-caddy")):
            r = ask(peer, LISTED[0], port, path="/robots.txt", ua="ClaudeBot/1.0")
            check(f"{name} /robots.txt 例外", r if isinstance(r, str) else r[:2], (200, body))

        # 前面有反向代理：只有来自代理地址的 X-Forwarded-For 算数
        for name, port, body in (("nginx 代理后", 8083, "origin-index"), ("caddy 代理后", 8084, "origin-proxied")):
            for src, xff, want in (("10.200.0.2", LISTED[0], (403, MESSAGE)), ("10.200.0.2", UNLISTED[0], (200, body)),
                                   (UNLISTED[0], LISTED[0], (200, body))):
                r = ask(peer, src, port, xff=xff)
                check(f"{name} 来自 {src} 带 {xff}", r if isinstance(r, str) else r[:2], want)

        # 二、装防火墙
        (tmp / "nat.nft").write_text(NAT)
        sh(NFT, "-f", str(tmp / "nat.nft"))
        sh("ip", "addr", "show")
        before = sh(NFT, "list", "ruleset")
        check("装之前名单内能连 22（对照）", helper("probe", LISTED[0], SERVER_IP[4], "22", ns=peer), "ok")
        check("装之前名单内能连映射端口（对照）", helper("probe", LISTED[0], SERVER_IP[4], "9000", ns=peer), "ok")
        sh(NFT, "-f", str(SERVER / "nftables" / "bandu-block.nft"))
        sh(NFT, "-f", str(SERVER / "nftables" / "bandu-block.nft"))  # 重复装不出错

        for src in LISTED:
            v = fam(src)
            for port in ("22", "8080", "443x"):
                if port == "443x":
                    check(f"{src} 连 443 放行", helper("probe", src, SERVER_IP[v], "443", ns=peer), "ok")
                else:
                    check(f"{src} 连 {port} 被拒", helper("probe", src, SERVER_IP[v], port, ns=peer), "refused")
            r = ask(peer, src, 80)
            check(f"{src} 连 80 收到那句话", r if isinstance(r, str) else r[:2], (403, MESSAGE))
            for port in ("8088", "8443", "9000"):
                check(f"{src} 连容器映射端口 {port} 被拒", helper("probe", src, SERVER_IP[v], port, ns=peer), "refused")
            for port in ("80", "443"):
                check(f"{src} 连映射给容器的 {port} 放行", helper("probe", src, PUBLISH_IP[v], port, ns=peer), "ok")
        for src in UNLISTED:
            v = fam(src)
            for port in ("22", "443", "8080", "8088", "8443", "9000"):
                check(f"名单外 {src} 连 {port}", helper("probe", src, SERVER_IP[v], port, ns=peer), "ok")
            r = ask(peer, src, 80)
            check(f"名单外 {src} 连 80", r if isinstance(r, str) else r[:2], (200, "origin-index"))
            r = ask(peer, src, 80, ua=LOCAL_CLIENT)
            check(f"装防火墙后名单外 {src} 带本机标识", r if isinstance(r, str) else r[:2], (200, "origin-index"))
        for src in LISTED:
            r = ask(peer, src, 80, ua=LOCAL_CLIENT)
            check(f"装防火墙后名单内 {src} 带本机标识", r if isinstance(r, str) else r[:2], (403, MESSAGE))

        # 本机和容器主动连名单内地址，能正常收发
        for dst in LISTED:
            for port in ("22", "443", "8080"):
                check(f"本机主动连 {dst}:{port}", helper("probe", "-", dst, port), "ok")
                check(f"容器主动连 {dst}:{port}", helper("probe", "-", dst, port, ns=box), "ok")
            check(f"本机主动向 {dst} 发 UDP", helper("udp", "-", dst, "53"), "ok")
            check(f"容器主动向 {dst} 发 UDP", helper("udp", "-", dst, "53", ns=box), "ok")

        # 只动自己的表
        after = sh(NFT, "list", "ruleset")
        check("装完原有规则还在", before in after, True)
        sh(NFT, "delete", "table", "inet", "bandu_block")
        check("退回后和装之前一样", sh(NFT, "list", "ruleset"), before)
        check("退回后名单内能连 22", helper("probe", LISTED[0], SERVER_IP[4], "22", ns=peer), "ok")

        for p in children:
            p.kill()
        for p in children:
            p.wait()
    print(f"服务器规则：{passed} 项通过，{len(failures)} 项失败")
    if failures:
        print("\n".join(failures[:40]))
        sys.exit(1)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        try:
            main()
        finally:
            for p in children:
                p.kill()
    else:
        cmd, *args = sys.argv[1:]
        {"serve": lambda *a: serve(a), "probe": probe, "udp": udp_probe, "web": web}[cmd](*args)
