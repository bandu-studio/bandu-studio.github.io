// 从官方来源生成 src/blocklist.json。任何一个来源拉不到或校验不过，就不改旧文件。
// 用法：npm run update-list，然后 npm run build-server
import { writeFileSync } from "node:fs";
import { collapse } from "../src/cidr.js";
import { ASNS, PHASED_OUT } from "../src/rules.js";
import { LIVE_SOURCES, fetchSource, validate } from "../src/sources.js";

const DOCS_URL = "https://platform.claude.com/docs/en/api/ip-addresses";
const today = new Date().toISOString().slice(0, 10);

// 登记机构里登记给 Anthropic 的网段。2026-12-23 向 ARIN、RIPE、APNIC 逐条核过。
// 这一份不会自动更新，改动要重新核对登记信息。
const REGISTRY = {
  url: "ARIN / RIPE / APNIC 登记记录",
  date: "2026-12-23",
  prefixes: [
    "160.79.104.0/21", "153.61.0.0/16", "216.73.216.0/22", "2607:6bc0::/32",
    "209.133.123.228/31", "208.185.220.64/31", "64.125.43.20/31",
    "208.185.42.184/29", "12.154.9.0/29", "209.133.75.48/29", "12.12.57.152/29", "72.10.64.120/29",
    "72.10.64.136/29", "209.133.46.176/29", "69.64.194.112/29", "208.185.3.128/29", "208.184.142.136/29",
    "47.19.58.192/28", "80.169.116.240/29", "62.23.128.64/29", "203.80.233.56/30",
    "2001:1890:1e22:9b00::/56", "2001:1890:1d0f:5600::/56",
  ],
};

/** 官方页面里「出」「入」两节的代码块。停用地址那一节不读。 */
async function docsPrefixes() {
  const res = await fetch(`${DOCS_URL}.md`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${DOCS_URL} 返回 ${res.status}`);
  const sections = (await res.text()).split(/^## /m).filter((s) => /^(Outbound|Inbound) IP addresses/.test(s));
  if (sections.length !== 2) throw new Error("官方页面结构变了，核对后再改这个脚本");
  const blocks = sections.flatMap((s) => [...s.matchAll(/```text[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]));
  return [...new Set(blocks.join("\n").split(/\s+/).filter(Boolean))];
}

const sources = {
  registry: REGISTRY,
  docs: { url: DOCS_URL, date: today, prefixes: validate(await docsPrefixes()) },
};
for (const [name, source] of Object.entries(LIVE_SOURCES)) {
  const list = await fetchSource(source, fetch, 60_000);
  // 除了正在用的那个网络编号，其他编号没有宣告网段是正常的
  const mayBeEmpty = name.startsWith("as") && name !== `as${ASNS[0]}` && list.length === 0;
  sources[name] = { url: source.url, date: today, prefixes: mayBeEmpty ? [] : validate(list) };
}
const merged = collapse(Object.values(sources).flatMap((s) => s.prefixes));
if (merged.some((p) => PHASED_OUT.includes(p.split("/")[0]))) throw new Error("合并结果里有停用地址");

const out = { generated: today, asns: ASNS, mergedCount: merged.length, merged, sources };
writeFileSync(new URL("../src/blocklist.json", import.meta.url), JSON.stringify(out, null, 2) + "\n");
console.log(`写了 src/blocklist.json：合并后 ${merged.length} 个网段（IPv6 ${merged.filter((p) => p.includes(":")).length} 个）`);
for (const [n, s] of Object.entries(sources)) console.log(`  ${n}: ${s.prefixes.length}`);
