// 聊天接口和回话页共用的小工具

export class Reply extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

export const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
export const random = (n) => crypto.getRandomValues(new Uint8Array(n));
export const newToken = () => btoa(String.fromCharCode(...random(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const sha256 = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
/** 按北京时间分天 */
export const today = (now) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
export const number = (v, fallback) => (/^\d+$/.test(String(v ?? "")) ? Number(v) : fallback);

/** 两边先算哈希，长度一致，再用固定耗时的比较。密钥没配或不到 24 位，一律不认 */
export async function sameKey(given, key) {
  if (!key || key.length < 24) return false;
  const [a, b] = await Promise.all([sha256(given), sha256(key)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** 给网页看的邮箱：@ 前面留头两个字（只有一两个字的留一个），后面固定三个星。完整邮箱不回给网页。 */
export function mask(email) {
  const at = email.lastIndexOf("@");
  const name = [...email.slice(0, at)];
  return `${name.slice(0, name.length > 2 ? 2 : 1).join("")}***${email.slice(at)}`;
}

export async function body(request) {
  const chunks = [];
  let size = 0;
  if (request.body) {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > 32_000) throw new Reply(413, "内容太长了。");
      chunks.push(chunk);
    }
  }
  try {
    const value = JSON.parse(await new Blob(chunks).text());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw new Reply(400, "没读懂发来的内容。");
}

/** 网页的文本框只用 \n。存进库的也统一成这样，比对「改没改过」才准 */
const tidy = (v) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim() : "");

export function replyText(value) {
  const text = tidy(value);
  if (!text || [...text].length > 5000) throw new Reply(400, "回话不能是空的，也不能超过 5000 字。");
  return text;
}

export function letter(input) {
  const subject = tidy(input.subject);
  const text = tidy(input.text);
  if (!subject || subject.includes("\n") || [...subject].length > 60) throw new Reply(400, "标题不能是空的，只能一行，不超过 60 字。");
  if (!text || [...text].length > 5000) throw new Reply(400, "正文不能是空的，也不能超过 5000 字。");
  return { subject, text };
}

export async function find(env, id) {
  const row = typeof id === "string" && (await env.DB.prepare("SELECT * FROM conversations WHERE id = ?1").bind(id).first());
  if (!row) throw new Reply(404, "没有这个会话。");
  return row;
}

/** 今天的盐。没有就现做一个，顺手删掉以前的。 */
export async function salted(env, now) {
  const day = today(now);
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO salts (day, salt) VALUES (?1, ?2)").bind(day, hex(random(32))),
    env.DB.prepare("DELETE FROM salts WHERE day < ?1").bind(day),
  ]);
  const { salt } = await env.DB.prepare("SELECT salt FROM salts WHERE day = ?1").bind(day).first();
  // 盐在库里，另一把密钥不在库里：只拿到库的人，穷举不出来源地址
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(`${env.HASH_KEY ?? ""}\n${salt}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return async (s) => hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(s)));
}

/** 计数加一，返回加上没有。到了上限就不加。一条语句做完，并发时不会超。 */
export async function bump(env, now, key, limit) {
  const row =
    limit > 0 &&
    (await env.DB.prepare(
      "INSERT INTO counters (day, key, n) VALUES (?1, ?2, 1) " +
        "ON CONFLICT (day, key) DO UPDATE SET n = n + 1 WHERE n < ?3 RETURNING n",
    )
      .bind(today(now), key, limit)
      .first());
  return Boolean(row);
}
