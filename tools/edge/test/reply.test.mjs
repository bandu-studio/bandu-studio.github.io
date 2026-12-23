// traefik 用的回应程序：实际起起来测。本机的 Python 一定跑，找得到 Python 3.6 就再跑一遍。
// Python 3.6 按这个顺序找：环境变量 PYTHON36_BIN、.tools/py36/python3、PATH 里的 python3.6。
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MESSAGE } from "../src/rules.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = join(root, "server/traefik/bandu-reply.py");

const is36 = (bin) => spawnSync(bin, ["-I", "-c", "import sys; sys.exit(sys.version_info[:2] != (3, 6))"]).status === 0;
const local = join(root, ".tools/py36/python3");
const py36 = process.env.PYTHON36_BIN ?? [existsSync(local) && local, "python3.6"].find((b) => b && is36(b));

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  return port;
}

async function start(python) {
  const port = await freePort();
  const child = spawn(python, ["-I", script, String(port)], { stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  child.stderr.on("data", (d) => (errors += d));
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    const up = await new Promise((done) => {
      const s = net.connect(port, "127.0.0.1", () => {
        s.end();
        done(true);
      });
      s.on("error", () => done(false));
    });
    if (up) return { port, child, errors: () => errors };
    await new Promise((done) => setTimeout(done, 25));
  }
  child.kill();
  throw new Error(`回应程序没起来：${errors}`);
}

function request(port, method, agent) {
  return new Promise((done, fail) => {
    const begin = performance.now();
    const req = http.request({ host: "127.0.0.1", port, method, agent, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => done({ res, body: Buffer.concat(chunks).toString(), socket: req.socket, ms: performance.now() - begin }));
    });
    req.on("timeout", () => req.destroy(new Error("超时")));
    req.on("error", fail);
    req.end();
  });
}

/** 发原样的字节，收到对方关连接为止。用来确认 HEAD 后面真的没有正文。 */
function raw(port, text) {
  return new Promise((done, fail) => {
    const chunks = [];
    const s = net.connect(port, "127.0.0.1", () => s.write(text));
    s.on("data", (d) => chunks.push(d));
    s.on("end", () => done(Buffer.concat(chunks).toString()));
    s.on("error", fail);
  });
}

// 量延迟要用 Python 的客户端。Node 的客户端确认得快，合包等待没关掉也测不出来
const PROBE = `
import http.client, sys, time
c = http.client.HTTPConnection("127.0.0.1", int(sys.argv[1]), timeout=5)
for i in range(100):
    begin = time.perf_counter()
    c.request("GET", "/")
    c.getresponse().read()
    print((time.perf_counter() - begin) * 1000)
`;

const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function exercise(t, python) {
  const { port, child, errors } = await start(python);
  try {
    const check = (r, method) => {
      assert.equal(r.res.statusCode, 403);
      assert.equal(r.res.headers.server, "bandu-reply");
      assert.equal(r.res.headers["content-type"], "text/plain; charset=utf-8");
      assert.equal(r.res.headers["content-length"], String(Buffer.byteLength(MESSAGE)));
      assert.equal(r.body, method === "HEAD" ? "" : MESSAGE);
    };
    for (const method of ["GET", "HEAD"]) check(await request(port, method, false), method);
    const head = await raw(port, "HEAD / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    assert.ok(head.startsWith("HTTP/1.1 403 ") && head.indexOf("\r\n\r\n") === head.length - 4, "HEAD 带了正文");

    // 一条长连接连发
    const one = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const sockets = new Set();
    for (let i = 0; i < 100; i++) {
      const method = i % 2 ? "HEAD" : "GET";
      const r = await request(port, method, one);
      check(r, method);
      sockets.add(r.socket);
    }
    one.destroy();
    assert.equal(sockets.size, 1, "长连接没有复用");

    // 合包等待没关掉的话，每个请求会多约 40 毫秒
    const probe = spawnSync("python3", ["-I", "-c", PROBE, String(port)], { encoding: "utf8", timeout: 20_000 });
    assert.equal(probe.status, 0, probe.stderr);
    const times = probe.stdout.trim().split("\n").map(Number);
    assert.equal(times.length, 100);
    assert.ok(median(times) < 20, `单条长连接中位 ${median(times)} 毫秒`);

    // 50 条连接同时开着，每条发 10 次
    const many = new http.Agent({ keepAlive: true, maxSockets: 50 });
    const all = await Promise.all(
      Array.from({ length: 50 }, async () => {
        const out = [];
        for (let i = 0; i < 10; i++) out.push(await request(port, "GET", many));
        return out;
      }),
    );
    const flat = all.flat();
    flat.forEach((r) => check(r, "GET"));
    const used = new Set(flat.map((r) => r.socket)).size;
    many.destroy();
    assert.equal(used, 50);
    const busy = flat.map((r) => r.ms);
    t.diagnostic(
      `单条长连接 100 次：中位 ${median(times).toFixed(2)} ms，最长 ${Math.max(...times).toFixed(2)} ms。` +
        `50 条连接共 500 次：中位 ${median(busy).toFixed(2)} ms，最长 ${Math.max(...busy).toFixed(2)} ms`,
    );
    assert.equal(errors(), "");
  } finally {
    child.kill();
  }
}

test("回应程序：本机的 Python", (t) => exercise(t, "python3"));

test("回应程序：Python 3.6", async (t) => {
  // 没有 3.6 时也要拦住 3.7 以后才有的写法
  assert.doesNotMatch(
    readFileSync(script, "utf8"),
    /ThreadingHTTPServer|__future__ import annotations|:=|capture_output|\btext=|dataclass|breakpoint\(|fromisoformat|isascii|asyncio\.run|contextvars|nullcontext|=\}/,
  );
  if (!py36) return t.diagnostic("没有 Python 3.6，只查了源码写法，没有实跑");
  assert.ok(is36(py36), `${py36} 不是 Python 3.6`);
  await exercise(t, py36);
});
