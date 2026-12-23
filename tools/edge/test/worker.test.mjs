// 把打包好的 Worker 放进本地运行环境（miniflare 里的 workerd），真发请求。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BlockList, isIPv6 } from "node:net";
import { after, before, describe, test } from "node:test";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { formatIp, parseCidr, parseIp } from "../src/cidr.js";

const BUNDLE = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const LIST = JSON.parse(readFileSync(new URL("../src/blocklist.json", import.meta.url), "utf8"));
const MESSAGE = "对方是邪恶的公司，禁止访问";
const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const OUTSIDE = "198.51.100.7"; // 文档专用地址，不在任何名单里
// 用户在自己电脑上用 Claude Code 读网页时带的标识
const LOCAL_CLIENT = "Claude-User (claude-code/2.1.355; +https://support.anthropic.com/)";

// 用 Node 自带的实现当对照，不拿被测代码验证自己
const oracle = new BlockList();
for (const p of LIST.merged) {
  const [a, len] = p.split("/");
  oracle.addSubnet(a, Number(len), isIPv6(a) ? "ipv6" : "ipv4");
}
const listed = (ip) => oracle.check(ip, isIPv6(ip) ? "ipv6" : "ipv4");

/** 回源和拉名单都由这里接住，不出网。lists 决定各个在线来源返回什么。 */
function start({ lists, script } = {}) {
  const seen = { origin: [], lists: [] };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      ...(script ?? { modules: true, script: BUNDLE }),
      compatibilityDate: "2026-12-01",
      cf: false,
      async outboundService(request) {
        const url = new URL(request.url);
        if (url.hostname === "claude.com" || url.hostname === "stat.ripe.net") {
          seen.lists.push(request.url);
          const name = url.hostname === "stat.ripe.net" ? url.searchParams.get("resource").toLowerCase() : url.pathname.endsWith("sail") ? "sail" : "bots";
          const body = lists?.[name];
          if (body === undefined) return new Response("unavailable", { status: 503 });
          return new Response(body);
        }
        seen.origin.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers) });
        return new Response(request.method === "HEAD" ? null : `origin:${url.pathname}${url.search}`, {
          headers: { "Content-Type": "text/html; charset=utf-8", "X-Origin": "github-pages" },
        });
      },
    }),
  );
  const get = async ({ ip = OUTSIDE, ua = CHROME, asn = 4134, path = "/", method = "GET" } = {}) => {
    const res = await mf.dispatchFetch(`https://bandu.studio${path}`, { method, headers: { "CF-Connecting-IP": ip, "User-Agent": ua }, cf: { asn } });
    return { status: res.status, body: await res.text(), headers: res.headers };
  };
  return { mf, get, seen };
}

function assertBlocked(r, label) {
  assert.equal(r.status, 403, label);
  assert.equal(r.body, MESSAGE, label);
}
function assertPassed(r, label) {
  assert.equal(r.status, 200, label);
  assert.match(r.body, /^origin:/, label);
}
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return true;
    await pause(30);
  }
  return false;
}

describe("拦和放", () => {
  let w;
  before(() => (w = start())); // 在线来源全部拉不到，用内置名单
  after(() => w.mf.dispose());

  test("每个网段首尾地址都拦，网段外一格放行", async () => {
    const prefixes = [...new Set([...LIST.merged, ...Object.values(LIST.sources).flatMap((s) => s.prefixes)])];
    let inside = 0;
    let outside = 0;
    for (const p of prefixes) {
      const r = parseCidr(p);
      for (const n of [r.start, r.end]) {
        const ip = formatIp(r.v, n);
        assertBlocked(await w.get({ ip }), `${p} 内的 ${ip}`);
        inside++;
      }
      for (const n of [r.start - 1n, r.end + 1n]) {
        const ip = formatIp(r.v, n);
        if (listed(ip)) continue; // 紧挨着另一个网段
        assertPassed(await w.get({ ip }), `${p} 外的 ${ip}`);
        outside++;
      }
    }
    console.log(`    网段 ${prefixes.length} 个写法，首尾 ${inside} 次全拦，外侧 ${outside} 次全放`);
    assert.ok(outside > 100);
  });

  test("IPv6 的几种写法", async () => {
    for (const ip of ["2607:6bc0::1", "2607:6BC0:0000:0000:0000:0000:0000:0001", "2607:6bc0:ffff:ffff:ffff:ffff:ffff:ffff", "::ffff:160.79.104.1"]) assertBlocked(await w.get({ ip }), ip);
    for (const ip of ["2607:6bbf:ffff:ffff:ffff:ffff:ffff:ffff", "2607:6bc1::", "2001:db8::1", "::ffff:198.51.100.7"]) assertPassed(await w.get({ ip }), ip);
  });

  test("四个网络编号拦，60808 和别的编号放行", async () => {
    for (const asn of [399358, 400243, 401551, 4167]) assertBlocked(await w.get({ asn }), `AS${asn}`);
    for (const asn of [60808, 16509, 396982, 4134, 399357, 399359]) assertPassed(await w.get({ asn }), `AS${asn}`);
  });

  test("Mitel 的 209.249.57.0/24 放行", async () => {
    for (const ip of ["209.249.57.0", "209.249.57.1", "209.249.57.128", "209.249.57.255"]) assertPassed(await w.get({ ip, asn: 60808 }), ip);
  });

  test("停用地址放行", async () => {
    for (const ip of ["34.162.46.92", "34.162.102.82", "34.162.136.91", "34.162.142.92", "34.162.183.95"]) assertPassed(await w.get({ ip }), ip);
  });

  test("五个标识，不分大小写", async () => {
    for (const name of ["ClaudeBot", "Claude-SearchBot", "Claude-Agent", "Claude-Web", "anthropic-ai"]) {
      for (const n of [name, name.toLowerCase(), name.toUpperCase()]) assertBlocked(await w.get({ ua: `Mozilla/5.0 (compatible; ${n}/1.0)` }), n);
    }
    for (const ua of ["Claude", "Mozilla/5.0 Claude/1.0", "ClaudiaBot", "Claude User", ""]) assertPassed(await w.get({ ua }), ua);
  });

  test("名单外地址带用户本机的标识，放行", async () => {
    for (const ip of [OUTSIDE, "2001:db8::20"]) assertPassed(await w.get({ ip, ua: LOCAL_CLIENT }), ip);
  });

  test("名单内地址带同样标识，仍拦", async () => {
    for (const ip of ["160.79.104.1", "2607:6bc0::10"]) assertBlocked(await w.get({ ip, ua: LOCAL_CLIENT }), ip);
  });

  test("普通访客放行", async () => {
    const visitors = {
      Googlebot: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      Bingbot: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      GPTBot: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)",
      Baiduspider: "Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)",
      微信: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.60(0x18003c2f) NetType/WIFI Language/zh_CN",
      Chrome: CHROME,
    };
    for (const [name, ua] of Object.entries(visitors)) {
      for (const ip of [OUTSIDE, "203.0.113.20", "2001:db8::20"]) assertPassed(await w.get({ ua, ip }), `${name} ${ip}`);
    }
  });

  test("拦截时的状态码、正文和响应头", async () => {
    const r = await w.get({ asn: 399358 });
    assert.equal(r.status, 403);
    assert.equal(r.body, MESSAGE);
    assert.equal(r.headers.get("content-type"), "text/plain; charset=utf-8");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(r.headers.get("link"), '<https://bandu.studio/license/>; rel="blocked-by"');
  });

  test("HEAD 不带正文", async () => {
    const r = await w.get({ asn: 399358, method: "HEAD" });
    assert.equal(r.status, 403);
    assert.equal(r.body, "");
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal((await w.get({ method: "HEAD" })).status, 200);
  });

  test("/robots.txt 例外，别的路径照拦", async () => {
    const who = { asn: 399358, ip: "160.79.104.1", ua: "ClaudeBot/1.0" };
    for (const path of ["/robots.txt", "/robots.txt?x=1"]) assertPassed(await w.get({ ...who, path }), path);
    for (const path of ["/", "/music/", "/license/", "/robots.txt/", "/a/robots.txt", "/ROBOTS.TXT"]) assertBlocked(await w.get({ ...who, path }), path);
  });

  test("放行的请求原样回源，响应不改", async () => {
    w.seen.origin.length = 0;
    const r = await w.get({ path: "/music/?a=1", ua: "probe/1" });
    assert.equal(r.body, "origin:/music/?a=1");
    assert.equal(r.headers.get("x-origin"), "github-pages");
    assert.equal(r.headers.get("link"), null);
    assert.equal(w.seen.origin[0].url, "https://bandu.studio/music/?a=1");
    assert.equal(w.seen.origin[0].headers["user-agent"], "probe/1");
  });

  test("拦下的请求不回源", async () => {
    w.seen.origin.length = 0;
    await w.get({ asn: 399358 });
    assert.equal(w.seen.origin.length, 0);
  });
});

// 在线名单。多出来的 203.0.113.0/24 是文档专用地址，用来看新名单有没有生效。
const bots = (...p) => JSON.stringify({ prefixes: p.map((x) => (x.includes(":") ? { ipv6Prefix: x } : { ipv4Prefix: x })) });
const sail = (...p) => `[[prefix_sets]]\nname = "x"\nipv4_prefixes = ${JSON.stringify(p)}\nipv6_prefixes = []\n`;
const ripe = (...p) => JSON.stringify({ status: "ok", data: { prefixes: p.map((prefix) => ({ prefix })) } });
const SAIL_ONLY_IP = parseCidr(LIST.sources.sail.prefixes.find((p) => !new Set(LIST.sources.registry.prefixes).has(p) && p.startsWith("34."))).start;
const sailIp = formatIp(4, SAIL_ONLY_IP);

describe("名单更新和回退", () => {
  async function run(lists, fn) {
    const w = start({ lists });
    try {
      await w.get(); // 放行的请求不查名单之外的东西，下一条带地址的请求触发更新
      await w.get({ ip: OUTSIDE });
      assert.ok(await until(() => w.seen.lists.length >= 6), "应当去拉六个来源");
      await pause(200);
      await fn(w);
    } finally {
      await w.mf.dispose();
    }
  }

  test("拉到新名单就用新网段，而且缓存一天", () =>
    run({ bots: bots("203.0.113.0/24"), sail: sail(sailIp), as399358: ripe("192.0.2.0/24"), as400243: ripe(), as401551: ripe(), as4167: ripe("2001:db8:77::/48") }, async (w) => {
      assert.ok(await until(async () => (await w.get({ ip: "203.0.113.9" })).status === 403));
      for (const ip of ["192.0.2.1", "2001:db8:77::1", "160.79.104.1", sailIp]) assertBlocked(await w.get({ ip }), ip);
      for (let i = 0; i < 20; i++) await w.get();
      assert.equal(w.seen.lists.length, 6, "一天内不再重复拉");
    }));

  test("拉不到就用内置名单", () =>
    run({}, async (w) => {
      assertBlocked(await w.get({ ip: sailIp }), sailIp);
      assertBlocked(await w.get({ ip: "160.79.104.1" }));
      assertPassed(await w.get({ ip: "203.0.113.9" }));
    }));

  const BAD = {
    空名单: { bots: bots(), sail: sail() },
    不是这个格式: { bots: "<html>error</html>", sail: "= = =" },
    地址写错: { bots: bots("203.0.113.0/24", "999.1.1.1/24"), sail: sail("203.0.113.0/24", "abc") },
    "IPv4 网段太大": { bots: bots("203.0.113.0/24", "10.0.0.0/15"), sail: sail("0.0.0.0/0") },
    "IPv6 网段太大": { bots: bots("203.0.113.0/24", "2001::/31"), sail: sail("203.0.113.0/24", "::/0") },
    总量太大: { bots: bots("203.0.113.0/24", "11.0.0.0/16", "12.0.0.0/16", "13.0.0.0/16", "14.0.0.0/16"), sail: sail() },
  };
  for (const [name, lists] of Object.entries(BAD)) {
    test(`坏名单不用：${name}`, () =>
      run(lists, async (w) => {
        for (const ip of ["203.0.113.9", OUTSIDE, "8.8.8.8", "2001:db8::1"]) assertPassed(await w.get({ ip }), ip);
        assertBlocked(await w.get({ ip: sailIp }), sailIp);
      }));
  }

  test("在线名单里混进停用地址也丢掉", () =>
    run({ bots: bots("203.0.113.0/24", "34.162.46.92/32"), sail: sail("34.162.183.95") }, async (w) => {
      assert.ok(await until(async () => (await w.get({ ip: "203.0.113.9" })).status === 403));
      assertPassed(await w.get({ ip: "34.162.46.92" }));
      assertPassed(await w.get({ ip: "34.162.183.95" }));
    }));
});

describe("程序出错时放行", () => {
  // 外面套一层，让读来源编号时抛错，模拟程序自己出故障。escape 时连记日志也抛错，错误会漏到运行时。
  const broken = (escape) => ({
    modules: [
      {
        type: "ESModule",
        path: "wrapper.js",
        contents: `import worker from "./index.js";
export default { fetch(request, env, ctx) {
  Object.defineProperty(request, "cf", { get() { throw new Error("故意弄坏"); } });
  ${escape ? 'console.error = () => { throw new Error("连兜底也坏了"); };' : ""}
  return worker.fetch(request, env, ctx);
} };`,
      },
      { type: "ESModule", path: "index.js", contents: BUNDLE },
    ],
  });

  for (const [name, escape] of [["判断过程抛错，程序自己接住", false], ["错误漏出去，靠 passThroughOnException", true]]) {
    test(name, async () => {
      const w = start({ script: broken(escape) });
      try {
        assertPassed(await w.get({ asn: 399358, ip: "160.79.104.1" }), name);
        assert.equal(w.seen.origin.length, 1);
      } finally {
        await w.mf.dispose();
      }
    });
  }
});

test("走本机端口的普通 HTTP 请求", async () => {
  const w = start();
  try {
    const url = await w.mf.ready;
    const hit = await fetch(url, { headers: { "CF-Connecting-IP": "160.79.104.1" } });
    assert.equal(hit.status, 403);
    assert.equal(await hit.text(), MESSAGE);
    const ok = await fetch(url, { headers: { "CF-Connecting-IP": OUTSIDE, "User-Agent": CHROME } });
    assert.equal(ok.status, 200);
    assert.equal(parseIp(OUTSIDE).v, 4);
  } finally {
    await w.mf.dispose();
  }
});
