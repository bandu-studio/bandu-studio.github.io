"""在隔离的网络命名空间里测 traefik 那套规则。不碰本机网络。

由 test/server.test.mjs 这样调起：
  unshare --user --map-root-user --net --mount python3 netns_traefik_test.py
需要官方的 traefik v2.10.7（环境变量 TRAEFIK_BIN）、node（NODE_BIN）和 openssl。
环境变量 REPLY_PYTHON 可以指定用哪个 Python 跑回应程序，默认和本脚本相同。
有 NGINX_BIN 时顺带和 nginx 那份对一遍浏览器标识。末尾加 --bench 只量装前装后的延迟。

两个空间：server 跑 traefik、原网站和回应程序，peer 扮演外网来访者。
"""
import hashlib
import http.client
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
import netns_test as base
from netns_test import AGENTS, LISTED, LOCAL_CLIENT, MESSAGE, SERVER_IP, UNLISTED, check, fam, sh, spawn

HERE = Path(__file__).resolve()
EDGE = HERE.parents[2]
TRAEFIK = os.environ.get("TRAEFIK_BIN", "traefik")
NODE = os.environ.get("NODE_BIN", "node")
NGINX = os.environ.get("NGINX_BIN")
LINK = '<https://bandu.studio/license/>; rel="blocked-by"'
BROWSER = "Mozilla/5.0 Chrome/141"
WEB, SECURE, REDIR, APART, NGINX_PORT = 80, 443, 81, 8000, 8090


# ---------------------------------------------------------------- 来访者（在 peer 空间里常驻）

def connect(q):
    args = dict(timeout=5, source_address=(q["src"], 0))
    ip = SERVER_IP[fam(q["src"])]
    if q["port"] != SECURE:
        return http.client.HTTPConnection(ip, q["port"], **args)
    ctx = ssl._create_unverified_context()
    if q.get("tls12"):
        ctx.maximum_version = ssl.TLSVersion.TLSv1_2

    class Tls(http.client.HTTPSConnection):
        def connect(self):
            http.client.HTTPConnection.connect(self)
            self.sock = ctx.wrap_socket(self.sock, server_hostname=q["host"].split(":")[0].rstrip(".").lower())
            self.cert = hashlib.sha256(self.sock.getpeercert(binary_form=True)).hexdigest()

    return Tls(ip, q["port"], context=ctx, **args)


def fetch(q, conn=None):
    c = conn or connect(q)
    ua = q.get("ua", BROWSER)
    try:
        c.putrequest(q.get("method", "GET"), q.get("path", "/"), skip_host=True, skip_accept_encoding=True)
        c.putheader("Host", q["host"])
        for value in ua if isinstance(ua, list) else [] if ua is None else [ua]:
            c.putheader("User-Agent", value)
        if q.get("xff"):
            c.putheader("X-Forwarded-For", q["xff"])
        body = q.get("body", "").encode()
        if body:
            c.putheader("Content-Length", str(len(body)))
        c.endheaders(body or None)
        r = c.getresponse()
        return {"status": r.status, "body": r.read().decode("utf-8", "replace"), "cert": getattr(c, "cert", None),
                "headers": {k.lower(): v for k, v in r.getheaders()}}
    except OSError as e:
        return {"status": 0, "body": type(e).__name__, "headers": {}}
    finally:
        if not conn:
            c.close()


def background(stop, result):
    """名单外的普通访客不停地访问，记下每一次失败。"""
    while not stop.is_set():
        for host in ("example.com", "other.example.com"):
            for port in (WEB, SECURE, REDIR):
                r = fetch({"src": UNLISTED[0], "host": host, "port": port})
                ok = r["status"] in (301, 302) if port == REDIR else (r["status"], r["body"]) == (200, f"origin {host} /")
                result["count"] += 1
                if not ok:
                    result["bad"].append(f"{host}:{port} {r['status']} {r['body'][:40]}")
        time.sleep(0.02)


def bench(q):
    """同一个请求连发 n 次，每个线程一条长连接。返回各次耗时（毫秒）。"""
    def worker(n):
        c, times, statuses = connect(q), [], set()
        for _ in range(n):
            t = time.perf_counter()
            statuses.add(fetch(q, c)["status"])
            times.append((time.perf_counter() - t) * 1000)
        c.close()
        return times, statuses

    with ThreadPoolExecutor(q["threads"]) as pool:
        done = list(pool.map(worker, [q["n"] // q["threads"]] * q["threads"]))
    return {"times": [t for times, _ in done for t in times], "statuses": sorted(set().union(*[s for _, s in done]))}


def client():
    stop, thread, result = threading.Event(), None, {}
    for line in sys.stdin:
        q = json.loads(line)
        if q.get("bg") == "start":
            stop.clear()
            result = {"count": 0, "bad": []}
            thread = threading.Thread(target=background, args=(stop, result), daemon=True)
            thread.start()
            out = {}
        elif q.get("bg") == "stop":
            stop.set()
            thread.join()
            out = result
        elif "n" in q:
            out = bench(q)
        else:
            out = fetch(q)
        print(json.dumps(out), flush=True)


# ---------------------------------------------------------------- server 空间里的配角

class Origin(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True

    def do_GET(self):
        body = f"origin {self.headers['Host']} {self.path}".encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_POST(self):
        self.rfile.read(int(self.headers.get("Content-Length", 0)))
        self.do_GET()

    do_HEAD = do_GET

    def log_message(self, *args):
        pass


ca_hits = []


class FakeCA(BaseHTTPRequestHandler):
    """假的证书签发机构。traefik 只要想申请证书，就会先来这里。"""

    def do_GET(self):
        ca_hits.append(self.path)
        self.send_error(500)

    do_HEAD = do_POST = do_GET

    def log_message(self, *args):
        pass


def listen(handler, port):
    class Server(ThreadingHTTPServer):
        request_queue_size = 128

    s = Server(("127.0.0.1", port), handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()


def certificate(tmp, name):
    sh("openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
       "-keyout", str(tmp / f"{name}.key"), "-out", str(tmp / f"{name}.crt"), "-subj", f"/CN={name}",
       "-addext", f"subjectAltName=DNS:{name}")
    return hashlib.sha256(ssl.PEM_cert_to_DER_cert((tmp / f"{name}.crt").read_text())).hexdigest()


def router(name, entry, rule, extra=()):
    return [f"    {name}:", f"      entryPoints: [{entry}]", f"      rule: {rule}", "      service: origin",
            *[f"      {line}" for line in extra]]


def sites(tmp):
    """测试用的网站路由：普通的、写了 priority 的、规则特别长的混在一起。"""
    out = ["tls:", "  certificates:"]
    for name in ("example.com", "other.example.com"):
        out += [f"    - certFile: {tmp}/{name}.crt", f"      keyFile: {tmp}/{name}.key"]
    out += ["  options:", "    strict:", "      minVersion: VersionTLS13", "http:", "  routers:"]
    long_rule = " || ".join(["PathPrefix(`/`)", *[f"PathPrefix(`/section-{i}`)" for i in range(300)]])
    out += router("long", "web", f"Host(`example.com`) && ({long_rule})")
    out += router("longs", "websecure", f"Host(`example.com`) && ({long_rule})", ["tls: {}"])
    out += router("fixed", "web", "Host(`example.com`) && PathPrefix(`/p1000`)", ["priority: 1000"])
    out += router("other", "web", "Host(`other.example.com`)")
    out += router("others", "websecure", "Host(`other.example.com`)", ["tls:", "  options: strict"])
    out += router("apart", "apart", "Host(`example.com`)")
    for i in range(40):
        out += router(f"plain{i}", "web", f"Host(`site{i}.example.com`)")
    out += ["  services:", "    origin:", "      loadBalancer:", "        servers:",
            "          - url: http://127.0.0.1:9001"]
    return "\n".join(out) + "\n"


class World:
    def __init__(self, tmp):
        self.tmp = tmp
        self.dyn = tmp / "dynamic"
        self.dyn.mkdir()
        self.block = self.dyn / "bandu-block.yml"
        peer, _ = base.topology()
        listen(Origin, 9001)
        listen(FakeCA, 9002)
        self.certs = {name: certificate(tmp, name) for name in ("example.com", "other.example.com")}
        (self.dyn / "sites.yml").write_text(sites(tmp))
        # websecure 入口故意带 certResolver，用来证明拦截路由的 tls: {} 不会沿用它
        (tmp / "traefik.yml").write_text(f"""
global: {{ checkNewVersion: false, sendAnonymousUsage: false }}
log: {{ level: ERROR, filePath: {tmp}/traefik.log }}
entryPoints:
  web: {{ address: ":80" }}
  websecure:
    address: ":443"
    http: {{ tls: {{ certResolver: fake }} }}
  webredir:
    address: ":81"
    http: {{ redirections: {{ entryPoint: {{ to: websecure, scheme: https }} }} }}
  apart: {{ address: ":8000" }}
providers:
  providersThrottleDuration: 100ms
  file: {{ directory: {self.dyn}, watch: true }}
certificatesResolvers:
  fake:
    acme: {{ caServer: "http://127.0.0.1:9002/directory", storage: {tmp}/acme.json, httpChallenge: {{ entryPoint: web }} }}
""")
        self.start_reply()
        self.start_traefik()
        self.peer = subprocess.Popen(["nsenter", "-t", str(peer), "-n", sys.executable, str(HERE), "client"],
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        base.children.append(self.peer)
        self.wait("原网站起来", lambda: self.get(port=SECURE, host="other.example.com")["status"] == 200)

    def start_reply(self):
        self.reply = spawn([os.environ.get("REPLY_PYTHON", sys.executable), "-I", str(EDGE / "server/traefik/bandu-reply.py"), "18403"])
        base.wait_port(18403)

    def start_traefik(self):
        self.traefik = spawn([TRAEFIK, f"--configfile={self.tmp}/traefik.yml"], stderr=subprocess.DEVNULL)
        for port in (WEB, SECURE, REDIR, APART):
            base.wait_port(port)

    def start_nginx(self):
        conf = self.tmp / "nginx.conf"
        t = self.tmp
        conf.write_text(f"""
user root;
daemon off;
master_process off;
pid {t}/nginx.pid;
error_log {t}/nginx.err;
events {{}}
http {{
    access_log off;
    client_body_temp_path {t}/t1; proxy_temp_path {t}/t2; fastcgi_temp_path {t}/t3;
    uwsgi_temp_path {t}/t4; scgi_temp_path {t}/t5;
    include {EDGE}/server/nginx/bandu-block-http.conf;
    server {{
        listen {NGINX_PORT}; listen [::]:{NGINX_PORT};
        include {EDGE}/server/nginx/bandu-block-server.conf;
        location / {{ proxy_pass http://127.0.0.1:9001; }}
    }}
}}
""")
        spawn([NGINX, "-p", str(t), "-e", str(t / "nginx.err"), "-c", str(conf)])
        base.wait_port(NGINX_PORT)

    def ask(self, q):
        self.peer.stdin.write(json.dumps(q) + "\n")
        self.peer.stdin.flush()
        return json.loads(self.peer.stdout.readline())

    def get(self, src=UNLISTED[0], port=WEB, host="example.com", **kw):
        return self.ask({"src": src, "port": port, "host": host, **kw})

    def wait(self, label, ready, seconds=6):
        end = time.time() + seconds
        while not ready():
            if time.time() > end:
                log = (self.tmp / "traefik.log").read_text()[-2000:]
                raise SystemExit(f"等不到：{label}\n{log}")
            time.sleep(0.05)

    def blocking(self, **kw):
        return self.get(LISTED[0], **kw)["status"] == 403

    def generate(self, *extra, domains=()):
        out = self.tmp / "out"
        sh(NODE, str(EDGE / "scripts/build-server.mjs"), "--out", str(out), "--http", "web", "--http", "webredir",
           "--https", "websecure", *[a for d in domains for a in ("--domain", d)], *extra)
        return (out / "bandu-block.yml").read_text()

    def put(self, text):
        """照说明放文件：先写成 traefik 不读的后缀，再改名。"""
        part = self.dyn / ".bandu-block.tmp"
        part.write_text(text)
        part.rename(self.block)

    def tls_state(self):
        """每个来访者对每个域名拿到的证书，以及只会 TLS 1.2 的人能不能连上。"""
        certs = {(src, host): self.get(src, SECURE, host).get("cert") for src in (*LISTED, UNLISTED[0]) for host in self.certs}
        old = [self.get(src, SECURE, "other.example.com", tls12=True)["status"] for src in (LISTED[0], UNLISTED[0])]
        return certs, old


def refused(label, r, body=MESSAGE):
    check(f"{label} 状态和正文", (r["status"], r["body"]), (403, body))
    h = r["headers"]
    check(f"{label} 三个返回头", (h.get("content-type"), h.get("cache-control"), h.get("link")),
          ("text/plain; charset=utf-8", "no-store", LINK))


def normal(label, r, port, host="example.com", path="/"):
    if port == REDIR:
        check(f"{label} 照常跳转", (r["status"] in (301, 302), r["headers"].get("location", "").startswith("https://")), (True, True))
    else:
        check(f"{label} 走原网站", (r["status"], r["body"]), (200, f"origin {host} {path}"))


HOSTS = ("example.com", "other.example.com")


def matrix(w):
    for port, name in ((WEB, "HTTP"), (SECURE, "HTTPS"), (REDIR, "自动跳转入口")):
        for host in HOSTS:
            for src in LISTED:
                refused(f"{name} {host} 名单内 {src}", w.get(src, port, host))
            for src in UNLISTED:
                normal(f"{name} 名单外 {src}", w.get(src, port, host), port, host)
            for who, kw in (("名单内", {"src": LISTED[0]}), ("对方标识", {"ua": "ClaudeBot/1.0"})):
                normal(f"{name} {who} 读 robots.txt", w.get(port=port, host=host, path="/robots.txt", **kw), port, host, "/robots.txt")
        for src in UNLISTED:
            for agent in AGENTS:
                refused(f"{name} {src} 标识 {agent}", w.get(src, port, ua=f"x {agent.lower()}/1"))
        for src in UNLISTED:
            normal(f"{name} 名单外 {src} 带本机标识", w.get(src, port, ua=LOCAL_CLIENT), port)
        for src in LISTED:
            refused(f"{name} 名单内 {src} 带本机标识", w.get(src, port, ua=LOCAL_CLIENT))
        normal(f"{name} 只写 Claude", w.get(port=port, ua="Claude"), port)
        r = w.get(LISTED[0], port, method="HEAD")
        check(f"{name} HEAD 不带正文", (r["status"], r["body"]), (403, ""))
        check(f"{name} HEAD 返回头", r["headers"].get("link"), LINK)
        refused(f"{name} POST", w.get(LISTED[0], port, method="POST", path="/api", body="x=1"))
        for path in ("/a/b?c=1", "/p1000", "/section-7"):
            refused(f"{name} 名单内 {path}", w.get(LISTED[0], port, path=path))
        for host in ("EXAMPLE.com", "example.com.", f"example.com:{port}", "site7.example.com", "uncovered.example.com", "10.200.0.1"):
            refused(f"{name} Host 写成 {host}", w.get(LISTED[0], port, host))
        normal(f"{name} 名单外伪造 X-Forwarded-For 成名单内", w.get(port=port, xff=LISTED[0]), port)
        refused(f"{name} 名单内伪造 X-Forwarded-For 成名单外", w.get(LISTED[0], port, xff=UNLISTED[0]))
    normal("没挂规则的入口，名单内放行", w.get(LISTED[0], APART), APART)


UA_SAMPLES = [*AGENTS, *[a.upper() for a in AGENTS], *[f"Mozilla/5.0 (compatible; {a.lower()}/1.0)" for a in AGENTS],
              None, "", BROWSER, LOCAL_CLIENT, "Claude-User", "Claude-Code", "Claude", "anthropic", "claude code", "Claude_User", "ClaudeBo", "xxClaude-Codeyy",
              "GPTBot/1.1", [BROWSER, "ClaudeBot"], ["ClaudeBot", BROWSER], [BROWSER, "curl/8"]]


def same_as_nginx(w):
    """同一批浏览器标识分别问 nginx 那份和 traefik 这份，拦不拦要一样。"""
    w.start_nginx()
    differ = []
    for ua in UA_SAMPLES:
        a, b = (w.get(port=port, ua=ua)["status"] for port in (NGINX_PORT, WEB))
        if a != b or a not in (200, 403):
            differ.append(f"{ua!r} nginx={a} traefik={b}")
    check(f"{len(UA_SAMPLES)} 个浏览器标识，和 nginx 那份判断一致", differ, [])


def main(w):
    for port in (WEB, SECURE, REDIR):
        normal(f"装之前名单内 {port}（对照）", w.get(LISTED[0], port), port)
    certs_before, tls12_before = w.tls_state()
    own = {(src, host): w.certs[host] for src, host in certs_before}
    check("装之前各域名拿到自己的证书", certs_before, own)
    check("装之前只会 TLS 1.2 的连不上要求 1.3 的域名（对照）", tls12_before, [0, 0])
    w.ask({"bg": "start"})

    # 一、运行中放进文件，默认拦全部域名
    good = w.generate()
    w.put(good)
    w.wait("放进文件后生效", lambda: all(w.blocking(port=p) for p in (WEB, SECURE, REDIR)))
    matrix(w)
    slow = sorted(w.ask({"src": LISTED[0], "host": "example.com", "port": WEB, "n": 40, "threads": 1})["times"])
    check(f"同一条连接上连续被拦，中位耗时 {slow[20]:.1f} ms，应当低于 20 ms", slow[20] < 20, True)
    certs, tls12 = w.tls_state()
    check("装之后各域名仍拿到自己的证书，名单内外都一样", certs, own)
    check("装之后证书要求不变", tls12, tls12_before)
    if NGINX:
        same_as_nginx(w)
    else:
        print("和 nginx 的行为对比没测：缺 NGINX_BIN")

    # 二、可选：只拦列出的域名。只改文件里那一行
    line = "{{- $domains := list }}"
    check("成品里域名只有一处", good.count(line), 1)
    w.put(good.replace(line, '{{- $domains := list "example.com" }}'))
    w.wait("只拦一个域名", lambda: not w.blocking(host="other.example.com"))
    for port in (WEB, SECURE, REDIR):
        refused(f"列出的域名 {port}", w.get(LISTED[0], port))
        for src, ua in ((LISTED[0], BROWSER), (LISTED[3], BROWSER), (UNLISTED[0], "ClaudeBot/1.0")):
            normal(f"没列出的域名 {port} {src}", w.get(src, port, "other.example.com", ua=ua), port, "other.example.com")
    w.put(w.generate(domains=HOSTS))
    w.wait("加一个域名", lambda: w.blocking(host="other.example.com"))
    refused("加进去的域名", w.get(LISTED[3], SECURE, "other.example.com"))
    check("只拦部分域名时，列出的域名原有的 TLS 要求会失效（已知限制）", w.tls_state()[1], [403, 200])
    w.put(good)
    w.wait("换回默认", lambda: w.blocking(host="site3.example.com"))

    # 三、现有路由自己写了更高的 priority
    top = w.dyn / "top.yml"
    top.write_text("http:\n  routers:\n" + "\n".join(router("top", "web", "Host(`example.com`) && PathPrefix(`/top`)",
                                                          ["priority: 5000000000"])) + "\n")
    w.wait("高优先级路由生效", lambda: w.get(LISTED[0], path="/top")["status"] == 200)
    normal("默认 priority 压不过更高的现有路由（对照）", w.get(LISTED[0], path="/top"), WEB, path="/top")
    w.put(w.generate("--priority", "5000000001"))
    w.wait("调高 priority 后", lambda: w.blocking(path="/top"))
    refused("照说明调高 priority", w.get(LISTED[0], path="/top"))
    w.put(w.generate("--priority", "1001"))
    w.wait("priority 太低时", lambda: not w.blocking())
    normal("priority 低于最长规则的长度就拦不到（对照）", w.get(LISTED[0]), WEB)
    w.put(w.generate("--priority", "2147483645"))
    w.wait("低于自动跳转时", lambda: w.get(LISTED[0], REDIR)["status"] not in (403, 0) and w.blocking())
    normal("priority 低于自动跳转就拦不到（对照）", w.get(LISTED[0], REDIR), REDIR)
    top.unlink()
    w.put(good)
    w.wait("换回默认", lambda: w.blocking(port=REDIR))

    # 四、回应程序停了
    w.reply.kill()
    w.reply.wait()
    for port in (WEB, SECURE, REDIR):
        refused(f"回应程序停了，名单内 {port}", w.get(LISTED[0], port), "Bad Gateway")
        refused(f"回应程序停了，对方标识 {port}", w.get(port=port, ua="ClaudeBot/1.0"), "Bad Gateway")
        check(f"回应程序停了，HEAD {port}", w.get(LISTED[0], port, method="HEAD")["status"], 403)
        normal(f"回应程序停了，普通访客 {port}", w.get(port=port), port)
    w.start_reply()
    refused("回应程序恢复", w.get(LISTED[0]))

    # 五、运行中文件写坏：保留上一次的配置
    for label, text in (("语法错", "http: [\n"), ("模板错", "{{ if }}\n"), ("写了一半", good[: good.index("  services:") - 30])):
        w.block.write_text(text)
        time.sleep(0.5)
        normal(f"文件{label}，普通访客", w.get(), WEB)
        normal(f"文件{label}，原有 HTTPS 路由", w.get(port=SECURE, host="other.example.com"), SECURE, "other.example.com")
        if label != "写了一半":
            refused(f"文件{label}，拦截沿用上一次", w.get(LISTED[0]))
        w.put(good)
        w.wait("修好", w.blocking)

    # 六、删掉文件
    w.block.unlink()
    w.wait("删掉文件后恢复", lambda: not any(w.blocking(port=p) for p in (WEB, SECURE, REDIR)))
    for port in (WEB, SECURE, REDIR):
        normal(f"删掉后名单内 {port}", w.get(LISTED[0], port), port)

    # 七、第一次放进去就是坏的
    w.block.write_text("http: [\n")
    time.sleep(0.5)
    normal("一开始就坏，普通访客", w.get(), WEB)
    normal("一开始就坏，名单内放行", w.get(LISTED[0]), WEB)
    w.block.unlink()
    time.sleep(0.3)

    traffic = w.ask({"bg": "stop"})
    check("全程普通访客没有失败请求", traffic["bad"][:5], [])
    check("普通访客确实一直在访问", traffic["count"] > 100, True)

    # 八、全程没有申请证书。最后放一个不写 tls 的对照路由，证明假机构收得到请求
    check("没有向签发机构发过请求", ca_hits, [])
    store = w.tmp / "acme.json"
    check("证书存储里没有证书", '"certificate"' in (store.read_text() if store.exists() else ""), False)
    (w.dyn / "control.yml").write_text(
        "http:\n  routers:\n" + "\n".join(router("control", "websecure", "Host(`control.example.com`)")) + "\n")
    w.wait("对照路由触发申请（对照）", lambda: ca_hits)
    (w.dyn / "control.yml").unlink()

    # 九、带着坏文件重启：整个目录都读不进来，说明里要写
    w.block.write_text("http: [\n")
    w.traefik.kill()
    w.traefik.wait()
    w.start_traefik()
    time.sleep(0.5)
    check("带着坏文件重启，原有网站也没了（已知限制）", w.get()["status"], 404)

    print(f"traefik 规则：{base.passed} 项通过，{len(base.failures)} 项失败，普通访客后台请求 {traffic['count']} 次")


def measure(w):
    """装前装后交替各测几轮，抵消机器负载的波动。"""
    good = w.generate()
    cases = [("名单外访客", {"src": UNLISTED[0], "host": "example.com"}),
             ("名单内访客（装后是 403）", {"src": LISTED[0], "host": "example.com"})]
    samples = {}
    for _ in range(5):
        for state in ("装前", "装后"):
            if state == "装后":
                w.put(good)
                w.wait("装上", w.blocking)
            elif w.block.exists():
                w.block.unlink()
                w.wait("撤掉", lambda: not w.blocking())
            time.sleep(0.3)
            for name, q in cases:
                for threads, port in ((1, WEB), (16, WEB), (1, SECURE)):
                    w.ask({**q, "port": port, "n": 200, "threads": threads})
                    t = time.perf_counter()
                    r = w.ask({**q, "port": port, "n": 2000, "threads": threads})
                    cell = samples.setdefault((name, port, threads), {}).setdefault(state, {"times": [], "rate": [], "status": set()})
                    cell["rate"].append(2000 / (time.perf_counter() - t))
                    cell["times"] += r["times"]
                    cell["status"] |= set(r["statuses"])
    for (name, port, threads), states in samples.items():
        line = [f"{name}，{'HTTPS' if port == SECURE else 'HTTP'}，并发 {threads}"]
        for state, cell in states.items():
            t = sorted(cell["times"])
            line.append(f"{state} 中位 {t[len(t) // 2]:.3f} ms，99% {t[int(len(t) * .99)]:.3f} ms，"
                        f"{sorted(cell['rate'])[2]:.0f} 次/秒，状态 {sorted(cell['status'])}")
        print("\n  ".join(line))


def run(job):
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    with tempfile.TemporaryDirectory() as d:
        try:
            job(World(Path(d)))
        finally:
            for p in base.children:
                p.kill()
            for p in base.children:
                p.wait()
    if base.failures:
        print("\n".join(base.failures[:40]))
        sys.exit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["client"]:
        client()
    else:
        run(measure if sys.argv[1:] == ["--bench"] else main)
