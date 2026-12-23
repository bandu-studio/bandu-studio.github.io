// 从官方来源拉回来的名单：怎么读、怎么校验。
import { parse as parseToml } from "smol-toml";
import { parseCidr } from "./cidr.js";
import { ASNS, PHASED_OUT } from "./rules.js";

const MAX_ENTRIES = 2000;
const MAX_V4_ADDRESSES = 4n * 65536n; // 一个来源的 IPv4 地址总数上限

function fromBots(text) {
  return JSON.parse(text).prefixes.map((p) => p.ipv4Prefix ?? p.ipv6Prefix);
}

function fromSail(text) {
  return parseToml(text).prefix_sets.flatMap((s) => [...(s.ipv4_prefixes ?? []), ...(s.ipv6_prefixes ?? [])]);
}

function fromRipe(text) {
  const j = JSON.parse(text);
  if (j.status !== "ok") throw new Error("RIPEstat 返回的状态不是 ok");
  return j.data.prefixes.map((p) => p.prefix);
}

/** 运行时和生成时都要拉的来源。 */
export const LIVE_SOURCES = {
  bots: { url: "https://claude.com/crawling/bots.json", read: fromBots },
  sail: { url: "https://claude.com/.well-known/sail", read: fromSail },
  ...Object.fromEntries(
    ASNS.map((a) => [`as${a}`, { url: `https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS${a}`, read: fromRipe }]),
  ),
};

/** 名单能用就返回清理过的数组，不能用就抛错。 */
export function validate(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("名单是空的");
  if (list.length > MAX_ENTRIES) throw new Error("名单条数太多");
  let v4 = 0n;
  for (const s of list) {
    const r = parseCidr(s);
    if (!r) throw new Error(`格式不对：${String(s).slice(0, 60)}`);
    if (r.len < (r.v === 4 ? 16 : 32)) throw new Error(`网段大得离谱：${s}`);
    if (r.v === 4) v4 += r.end - r.start + 1n;
  }
  if (v4 > MAX_V4_ADDRESSES) throw new Error("IPv4 地址总数太多");
  return list.filter((s) => !PHASED_OUT.includes(s.replace(/\/32$/, "")));
}

export async function fetchSource(source, fetcher = fetch, timeoutMs = 5000) {
  const res = await fetcher(source.url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${source.url} 返回 ${res.status}`);
  return source.read(await res.text());
}
