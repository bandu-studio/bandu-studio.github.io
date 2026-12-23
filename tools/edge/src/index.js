// bandu.studio 前面的拦截程序。命中就返回 403 和那一句话，其他请求原样回源。
// 不改内容、不加脚本、不记录访客 IP。程序自己出错时放行。
import builtin from "./blocklist.json";
import { makeMatcher } from "./cidr.js";
import { AGENT_RE, ASNS, LINK, MESSAGE } from "./rules.js";
import { LIVE_SOURCES, fetchSource, validate } from "./sources.js";

const CACHE_KEY = "https://bandu.studio/.edge/ip-list-v1";
const DAY = 86_400_000;
const RETRY = 3_600_000;

let matcher; // 当前用的名单
let expires = 0; // 到这个时间再去更新
let claimedUntil = 0; // 已经有请求在更新，别重复拉

/** 固定名单加上各个在线来源。某个来源没给出能用的名单，就用内置的那一份。 */
function compile(live) {
  const prefixes = [...builtin.sources.registry.prefixes, ...builtin.sources.docs.prefixes];
  for (const name of Object.keys(LIVE_SOURCES)) {
    let list = builtin.sources[name].prefixes;
    try {
      if (live?.[name]) list = validate(live[name]);
    } catch {
      // 缓存里的坏数据同样不用
    }
    prefixes.push(...list);
  }
  return makeMatcher(prefixes);
}

async function refresh() {
  const cache = caches.default;
  const hit = await cache.match(CACHE_KEY);
  if (hit) {
    const { at, live } = await hit.json();
    matcher = compile(live);
    expires = at + DAY;
    return;
  }
  const names = Object.keys(LIVE_SOURCES);
  const results = await Promise.allSettled(names.map(async (n) => validate(await fetchSource(LIVE_SOURCES[n]))));
  const live = {};
  results.forEach((r, i) => {
    if (r.status === "fulfilled") live[names[i]] = r.value;
  });
  matcher = compile(live);
  // 有的网络编号本来就没有宣告网段，算拉取正常。两份官方名单都拿到才存一天。
  const complete = live.bots && live.sail && live[`as${ASNS[0]}`];
  expires = Date.now() + (complete ? DAY : RETRY);
  if (complete) {
    await cache.put(
      CACHE_KEY,
      new Response(JSON.stringify({ at: Date.now(), live }), {
        headers: { "Content-Type": "application/json", "Cache-Control": "max-age=86400" },
      }),
    );
  }
}

function currentMatcher(ctx) {
  matcher ??= compile();
  const now = Date.now();
  if (now >= expires && now >= claimedUntil) {
    claimedUntil = now + 60_000;
    ctx.waitUntil(refresh().catch(() => {}));
  }
  return matcher;
}

function isBlocked(request, ctx) {
  if (new URL(request.url).pathname === "/robots.txt") return false;
  if (ASNS.includes(request.cf?.asn)) return true;
  if (AGENT_RE.test(request.headers.get("User-Agent") ?? "")) return true;
  const ip = request.headers.get("CF-Connecting-IP");
  return ip !== null && currentMatcher(ctx)(ip);
}

function deny(request) {
  return new Response(request.method === "HEAD" ? null : MESSAGE, {
    status: 403,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Link: LINK },
  });
}

export default {
  async fetch(request, env, ctx) {
    ctx.passThroughOnException();
    try {
      if (isBlocked(request, ctx)) return deny(request);
    } catch (error) {
      console.error("拦截程序出错，放行", error?.message);
    }
    return fetch(request);
  },
};
