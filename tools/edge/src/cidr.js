// IPv4 和 IPv6 地址、网段的计算。地址一律换成 BigInt。

const BITS = { 4: 32, 6: 128 };

function parseV4(s) {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(p);
  }
  return n;
}

function parseV6(s) {
  if (s.includes(".")) {
    // 末尾带 IPv4 写法，例如 ::ffff:1.2.3.4
    const cut = s.lastIndexOf(":");
    const v4 = parseV4(s.slice(cut + 1));
    if (cut < 0 || v4 === null) return null;
    s = s.slice(0, cut + 1) + (v4 >> 16n).toString(16) + ":" + (v4 & 0xffffn).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  let n = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt("0x" + g);
  }
  return n;
}

/** 解析一个地址。IPv4 映射的 IPv6 地址按 IPv4 算。解析不了返回 null。 */
export function parseIp(s) {
  if (typeof s !== "string") return null;
  if (!s.includes(":")) {
    const n = parseV4(s);
    return n === null ? null : { v: 4, n };
  }
  const n = parseV6(s);
  if (n === null) return null;
  if (n >> 32n === 0xffffn) return { v: 4, n: n & 0xffffffffn };
  return { v: 6, n };
}

/** 解析网段，单个地址算 /32 或 /128。返回 { v, len, start, end }。 */
export function parseCidr(s) {
  if (typeof s !== "string") return null;
  const [addr, len, extra] = s.split("/");
  if (extra !== undefined) return null;
  const v = addr.includes(":") ? 6 : 4;
  const n = v === 4 ? parseV4(addr) : parseV6(addr);
  if (n === null) return null;
  if (len !== undefined && !/^\d{1,3}$/.test(len)) return null;
  const bits = len === undefined ? BITS[v] : Number(len);
  if (bits > BITS[v]) return null;
  const host = (1n << BigInt(BITS[v] - bits)) - 1n;
  const start = n & ~host;
  return { v, len: bits, start, end: start | host };
}

export function formatIp(v, n) {
  if (v === 4) return [24n, 16n, 8n, 0n].map((s) => String((n >> s) & 255n)).join(".");
  const g = [];
  for (let s = 112n; s >= 0n; s -= 16n) g.push(((n >> s) & 0xffffn).toString(16));
  // 把最长的一串 0 写成 ::
  let best = [-1, 1];
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && g[j] === "0") j++;
    if (j - i > best[1]) best = [i, j - i];
    i = j + 1;
  }
  if (best[0] < 0) return g.join(":");
  return g.slice(0, best[0]).join(":") + "::" + g.slice(best[0] + best[1]).join(":");
}

/** 把一批网段并成互不相连的区间，分 IPv4 和 IPv6。 */
export function mergeRanges(prefixes) {
  const out = { 4: [], 6: [] };
  const all = prefixes.map(parseCidr).filter(Boolean);
  for (const v of [4, 6]) {
    const list = all.filter((r) => r.v === v).sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
    for (const r of list) {
      const last = out[v][out[v].length - 1];
      if (last && r.start <= last.end + 1n) {
        if (r.end > last.end) last.end = r.end;
      } else out[v].push({ start: r.start, end: r.end });
    }
  }
  return out;
}

/** 合并后再拆回网段写法，条数最少。 */
export function collapse(prefixes) {
  const ranges = mergeRanges(prefixes);
  const out = [];
  for (const v of [4, 6]) {
    for (let { start, end } of ranges[v]) {
      while (start <= end) {
        let size = 0;
        while (size < BITS[v] && (start & ((1n << BigInt(size + 1)) - 1n)) === 0n && start + (1n << BigInt(size + 1)) - 1n <= end) size++;
        out.push(`${formatIp(v, start)}/${BITS[v] - size}`);
        start += 1n << BigInt(size);
      }
    }
  }
  return out;
}

export function makeMatcher(prefixes) {
  const ranges = mergeRanges(prefixes);
  return (ip) => {
    const a = parseIp(ip);
    if (!a) return false;
    const list = ranges[a.v];
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (a.n < list[mid].start) hi = mid - 1;
      else if (a.n > list[mid].end) lo = mid + 1;
      else return true;
    }
    return false;
  };
}
