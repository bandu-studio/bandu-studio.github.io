#!/usr/bin/env python3
# 由 scripts/build-server.mjs 生成。名单日期 2026-12-23，共 101 个网段。
"""给 traefik 提供那一句话。只听本机，不记日志。用法：reply.py 端口"""
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

BODY = "对方是邪恶的公司，禁止访问".encode()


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
