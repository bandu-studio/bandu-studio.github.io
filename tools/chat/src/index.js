// 「找我聊」聊天框的后端。日志里只写出错的接口和错误类型，不写邮箱、消息和凭证。
import blocklist from "../../edge/src/blocklist.json";
import { makeMatcher } from "../../edge/src/cidr.js";
import { AGENT_RE, ASNS, LINK, MESSAGE } from "../../edge/src/rules.js";
import { detect } from "./match.js";
import { FALLBACK, FULL, GONE, OOPS, SCRIPTS } from "./replies.js";

const DAY = 86_400_000;
const KEEP = 90 * DAY;
const ONLINE = 45_000; // 45 秒内来取过消息，算还在看。窗口开着每 5 秒取一次，每 15 秒记一次
const QUIET = 15_000; // 同一个会话两次叫醒至少隔这么久
const BITS = { howto: 1, order: 2, company: 4, kids: 8 };
const blocked = makeMatcher(blocklist.merged);

class Reply extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

const hex = (bytes) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const newToken = () => btoa(String.fromCharCode(...random(32))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha256 = (s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
/** 按北京时间分天 */
const today = (now) => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
const origin = (env) => env.ALLOWED_ORIGIN || "https://bandu.studio";
const number = (v, fallback) => (/^\d+$/.test(String(v ?? "")) ? Number(v) : fallback);
const bearer = (request) => /^Bearer (\S+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";

/** 给网页看的邮箱：@ 前面留头两个字（只有一两个字的留一个），后面固定三个星。完整邮箱不回给网页。 */
function mask(email) {
  const at = email.lastIndexOf("@");
  const name = [...email.slice(0, at)];
  return `${name.slice(0, name.length > 2 ? 2 : 1).join("")}***${email.slice(at)}`;
}

async function body(request) {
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

/** 今天的盐。没有就现做一个，顺手删掉以前的。 */
async function salted(env, now) {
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
async function bump(env, now, key, limit) {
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

/** 给客人限量用：到了上限就抛「今天满了」。 */
async function count(env, now, key, limit) {
  if (!(await bump(env, now, key, limit))) throw new Reply(429, FULL);
}

async function session(request, env) {
  const token = bearer(request);
  const row = /^[\w-]{43}$/.test(token) && (await env.DB.prepare("SELECT * FROM conversations WHERE token = ?1").bind(token).first());
  if (!row) throw new Reply(401, GONE);
  return row;
}

/** 占下这次叫醒。没有欠着的、离上次不到 15 秒、客人的话都处理过了，就占不到。 */
async function claim(env, conversation) {
  const now = Date.now();
  return env.DB.prepare(
    "UPDATE conversations SET woke_at = ?2, wake_pending = 0 WHERE id = ?1 AND wake_pending = 1 AND woke_at <= ?3 " +
      "AND EXISTS (SELECT 1 FROM messages WHERE conversation_id = ?1 AND role = 'guest' AND handled = 0) RETURNING id",
  )
    .bind(conversation, now, now - QUIET)
    .first();
}

/**
 * 叫醒我们。每叫一次都要花钱：同一个会话两次至少隔 15 秒，全站每天有上限。
 * 先占位再发，同时进来也只叫一次。wait 为真时，没到 15 秒就等满了补叫。
 * 到了上限或叫失败的，记号留在 wake_pending 上，由定时任务补。
 */
async function wake(env, conversation, wait = false) {
  if (!env.WAKE_URL) return;
  let claimed = await claim(env, conversation);
  if (!claimed && wait) {
    const row = await env.DB.prepare("SELECT woke_at FROM conversations WHERE id = ?1 AND wake_pending = 1").bind(conversation).first();
    if (!row) return;
    // waitUntil 在回应以后最多再跑 30 秒，这里等不超过 15 秒。多等一点，免得计时器早到
    await new Promise((done) => setTimeout(done, Math.min(QUIET, Math.max(0, row.woke_at + QUIET - Date.now())) + 100));
    claimed = await claim(env, conversation);
  }
  if (!claimed) return;
  const keep = () => env.DB.prepare("UPDATE conversations SET wake_pending = 1 WHERE id = ?1").bind(conversation).run();
  // 今天叫够了：留着记号，明天人还没看到就补
  if (!(await bump(env, Date.now(), "wake", number(env.LIMIT_WAKE_PER_DAY, 300)))) return keep();
  try {
    const res = await fetch(env.WAKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ conversation }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return;
    console.log("叫醒失败", res.status);
  } catch (error) {
    console.log("叫醒失败", error?.name);
  }
  await keep();
}

/** 挑当场回的那一句。用带条件的更新占位，两条消息同时进来也只发一次。 */
async function autoReply(env, id, text) {
  const hits = detect(text);
  // 兜底那句说过以后，这次会话就交给人了，不再当场回
  if (hits.length === 1) {
    const bit = BITS[hits[0]];
    const claimed = await env.DB.prepare(
      "UPDATE conversations SET sent_scripts = sent_scripts | ?2 " +
        "WHERE id = ?1 AND said_fallback = 0 AND (sent_scripts & ?2) = 0 RETURNING id",
    )
      .bind(id, bit)
      .first();
    if (claimed) return SCRIPTS[hits[0]];
  }
  const claimed = await env.DB.prepare("UPDATE conversations SET said_fallback = 1 WHERE id = ?1 AND said_fallback = 0 RETURNING id")
    .bind(id)
    .first();
  return claimed ? FALLBACK : null;
}

const insert = (env, id, role, text, now, mail = null) =>
  env.DB.prepare("INSERT INTO messages (conversation_id, role, text, created_at, mail) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING seq").bind(
    id, role, text, now, mail,
  );

const guest = {
  "POST /start": async (request, env) => {
    const { email } = await body(request);
    const address = typeof email === "string" ? email.trim().toLowerCase() : "";
    if (address.length > 254 || !/^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\.]{2,}$/.test(address)) {
      throw new Reply(400, "邮箱看着不对，改一下。");
    }
    if (!env.HASH_KEY || env.HASH_KEY.length < 24) {
      console.error("缺 HASH_KEY（至少 24 位），拒绝新开会话");
      throw new Reply(503, OOPS);
    }
    const now = Date.now();
    const hash = await salted(env, now);
    const source = await hash(request.headers.get("CF-Connecting-IP") ?? "");
    await count(env, now, `source:${source}`, number(env.LIMIT_SOURCE_STARTS_PER_DAY, 20));
    const token = newToken();
    await env.DB.prepare("INSERT INTO conversations (id, token, email, created_at, updated_at, polled_at) VALUES (?1, ?2, ?3, ?4, ?4, ?4)")
      .bind(hex(random(8)), token, address, now)
      .run();
    return { token };
  },

  "POST /send": async (request, env, ctx) => {
    const conversation = await session(request, env);
    const raw = (await body(request)).text;
    const text = typeof raw === "string" ? raw.trim() : "";
    if (!text) throw new Reply(400, "先写点什么。");
    if ([...text].length > 1000) throw new Reply(400, "一次最多 1000 字，分两次发。");
    const now = Date.now();
    const hash = await salted(env, now);
    await count(env, now, `email:${await hash(conversation.email)}`, number(env.LIMIT_EMAIL_PER_DAY, 20));
    await count(env, now, "site", number(env.LIMIT_SITE_PER_DAY, 300));
    await env.DB.batch([
      insert(env, conversation.id, "guest", text, now),
      env.DB.prepare("UPDATE conversations SET updated_at = ?2, wake_pending = 1 WHERE id = ?1").bind(conversation.id, now),
    ]);
    ctx.waitUntil(wake(env, conversation.id, true).catch((error) => console.log("叫醒失败", error?.name)));
    const answer = await autoReply(env, conversation.id, text);
    if (answer) await insert(env, conversation.id, "auto", answer, now).run();
    return { ok: true };
  },

  "GET /poll": async (request, env) => {
    const conversation = await session(request, env);
    const after = number(new URL(request.url).searchParams.get("after"), 0);
    const now = Date.now();
    // 页面五秒来一次，不必每次都写库
    // 小窗关着时也来取（带 closed=1），那不算在看：回话照样寄通知
    const watching = new URL(request.url).searchParams.get("closed") !== "1";
    if (watching && now - conversation.polled_at >= 15_000) {
      await env.DB.prepare("UPDATE conversations SET polled_at = ?2 WHERE id = ?1").bind(conversation.id, now).run();
    }
    const { results } = await env.DB.prepare(
      "SELECT seq, role, text, created_at AS at FROM messages WHERE conversation_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 200",
    )
      .bind(conversation.id, after)
      .all();
    return { email: mask(conversation.email), messages: results };
  },

  "POST /forget": async (request, env) => {
    const conversation = await session(request, env);
    await env.DB.prepare("DELETE FROM conversations WHERE id = ?1").bind(conversation.id).run();
    return { ok: true };
  },
};

/** 寄一封纯文本邮件。返回寄没寄成。 */
async function post(env, conversation, subject, text) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) {
    console.log("邮件没发：没配发信密钥或发件人");
    return false;
  }
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM, to: [conversation.email], subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return true;
    console.log("邮件没发成", res.status);
  } catch (error) {
    console.log("邮件没发成", error?.name);
  }
  return false;
}

/** 每封信末尾的链接和说明 */
const back = (env, conversation) =>
  `点这里看，也能接着聊：\n${origin(env)}/contact/#c=${conversation.token}\n\n这个链接能看到这次聊天，不要转给别人。这个邮箱只发通知，直接回信我收不到。\n`;

/**
 * 客人不在看时寄一封通知，里面不带聊天内容。返回记在消息上的那个词。
 * 上一封通知寄出以后，他还没开着窗口来取过消息，就不再寄。
 * 先在这条消息上占位再寄，两句同时回也只寄一封。
 */
async function notify(env, conversation, seq) {
  const claimed = await env.DB.prepare(
    "UPDATE messages SET mail = '通知了' WHERE seq = ?1 AND NOT EXISTS " +
      "(SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id " +
      "WHERE c.id = ?2 AND m.mail = '通知了' AND m.created_at >= c.polled_at) RETURNING seq",
  )
    .bind(seq, conversation.id)
    .first();
  if (!claimed) return "通知过了";
  const sent = await post(env, conversation, "你问的事有回话了", `你在半渡问的事，有回话了。\n\n${back(env, conversation)}`);
  return sent ? "通知了" : "没发成";
}

async function find(env, id) {
  const row = typeof id === "string" && (await env.DB.prepare("SELECT * FROM conversations WHERE id = ?1").bind(id).first());
  if (!row) throw new Reply(404, "没有这个会话。");
  return row;
}

const admin = {
  // 给定时检查用：只回最新一条没处理的客人消息是第几条、什么时候来的，不带会话号和内容
  "GET /admin/pending": async (_request, env) => {
    const row = await env.DB.prepare(
      "SELECT seq, created_at AS at FROM messages WHERE handled = 0 AND role = 'guest' ORDER BY seq DESC LIMIT 1",
    ).first();
    return { seq: row?.seq ?? 0, at: row?.at ?? 0 };
  },

  "GET /admin/new": async (_request, env) => {
    const { results } = await env.DB.prepare(
      "SELECT seq, conversation_id, text, created_at AS at FROM messages WHERE handled = 0 AND role = 'guest' ORDER BY seq LIMIT 500",
    ).all();
    const groups = new Map();
    for (const { conversation_id: id, ...m } of results) {
      if (!groups.has(id)) groups.set(id, { conversation: id, last: 0, messages: [] });
      const g = groups.get(id);
      g.messages.push(m);
      g.last = m.seq;
    }
    return { conversations: [...groups.values()] };
  },

  "GET /admin/conversation": async (request, env) => {
    const c = await find(env, new URL(request.url).searchParams.get("id"));
    const { results } = await env.DB.prepare(
      "SELECT seq, role, text, created_at AS at, handled, mail FROM messages WHERE conversation_id = ?1 ORDER BY seq",
    )
      .bind(c.id)
      .all();
    // 同一个邮箱以前开过的会话，给我们认人用。没说过话的不算。客人那边看不到这个
    const { results: visits } = await env.DB.prepare(
      "SELECT id AS conversation, updated_at AS last FROM conversations o WHERE email = ?1 AND id != ?2 AND created_at <= ?3 " +
        "AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = o.id) ORDER BY updated_at DESC LIMIT 5",
    )
      .bind(c.email, c.id, c.created_at)
      .all();
    return { conversation: c.id, email: c.email, created_at: c.created_at, visits, messages: results };
  },

  "POST /admin/reply": async (request, env) => {
    const input = await body(request);
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text || [...text].length > 5000) throw new Reply(400, "回话不能是空的，也不能超过 5000 字。");
    const conversation = await find(env, input.conversation);
    // upto：回话的人看到了第几条。之后才来的消息仍算没处理
    const upto = Number.isInteger(input.upto) ? input.upto : Number.MAX_SAFE_INTEGER;
    const now = Date.now();
    const [inserted] = await env.DB.batch([
      insert(env, conversation.id, "us", text, now),
      env.DB.prepare("UPDATE messages SET handled = 1 WHERE conversation_id = ?1 AND role = 'guest' AND seq <= ?2").bind(conversation.id, upto),
      env.DB.prepare("UPDATE conversations SET updated_at = ?2 WHERE id = ?1").bind(conversation.id, now),
    ]);
    const seq = inserted.results[0].seq;
    const status = now - conversation.polled_at > ONLINE ? await notify(env, conversation, seq) : "不用发";
    await env.DB.prepare("UPDATE messages SET mail = ?2 WHERE seq = ?1").bind(seq, status).run();
    return { ok: true, mail: status };
  },

  // 跟进信：内容寄到邮箱。寄成了才存进会话，窗口里也看得到。不改「处理过」的记号
  "POST /admin/mail": async (request, env) => {
    const input = await body(request);
    const subject = typeof input.subject === "string" ? input.subject.trim() : "";
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!subject || /[\r\n]/.test(subject) || [...subject].length > 60) throw new Reply(400, "标题不能是空的，只能一行，不超过 60 字。");
    if (!text || [...text].length > 5000) throw new Reply(400, "正文不能是空的，也不能超过 5000 字。");
    const conversation = await find(env, input.conversation);
    if (!(await post(env, conversation, subject, `${text}\n\n${back(env, conversation)}`))) return { ok: false, mail: "没发成" };
    const now = Date.now();
    await env.DB.batch([
      insert(env, conversation.id, "us", text, now, "跟进信"),
      env.DB.prepare("UPDATE conversations SET updated_at = ?2 WHERE id = ?1").bind(conversation.id, now),
    ]);
    return { ok: true, mail: "跟进信" };
  },

  // 看过了、不用回的。只改记号，不给客人发任何东西
  "POST /admin/done": async (request, env) => {
    const input = await body(request);
    if (!Number.isInteger(input.upto)) throw new Reply(400, "要给看到第几条。");
    const conversation = await find(env, input.conversation);
    const { results } = await env.DB.prepare(
      "UPDATE messages SET handled = 1 WHERE conversation_id = ?1 AND role = 'guest' AND handled = 0 AND seq <= ?2 RETURNING seq",
    )
      .bind(conversation.id, input.upto)
      .all();
    return { ok: true, done: results.length };
  },

  "POST /admin/delete": async (request, env) => {
    const { conversation, email } = await body(request);
    const [column, value] =
      typeof conversation === "string" && conversation ? ["id", conversation]
      : typeof email === "string" && email.trim() ? ["email", email.trim().toLowerCase()]
      : [];
    if (!column) throw new Reply(400, "要给会话号或邮箱。");
    const { results } = await env.DB.prepare(`DELETE FROM conversations WHERE ${column} = ?1 RETURNING id`).bind(value).all();
    return { deleted: results.length };
  },
};

async function isAdmin(request, env) {
  if (!env.ADMIN_KEY || env.ADMIN_KEY.length < 24) return false;
  // 两边先算哈希，长度一致，再用固定耗时的比较
  const [a, b] = await Promise.all([sha256(bearer(request)), sha256(env.ADMIN_KEY)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function isBlocked(request) {
  if (ASNS.includes(request.cf?.asn)) return true;
  if (AGENT_RE.test(request.headers.get("User-Agent") ?? "")) return true;
  return blocked(request.headers.get("CF-Connecting-IP") ?? "");
}

export default {
  async fetch(request, env, ctx) {
    if (isBlocked(request)) {
      return new Response(MESSAGE, { status: 403, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Link: LINK } });
    }
    const { pathname } = new URL(request.url);
    const cors = {};
    try {
      if (pathname.startsWith("/admin/")) {
        if (!(await isAdmin(request, env))) return json({ error: "密钥不对。" }, 401);
        const handler = admin[`${request.method} ${pathname}`];
        return handler ? json(await handler(request, env)) : json({ error: "没有这个接口。" }, 404);
      }
      if (request.headers.get("Origin") !== origin(env)) return json({ error: "不能从这里调用。" }, 403);
      cors["Access-Control-Allow-Origin"] = origin(env);
      cors.Vary = "Origin";
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: { ...cors, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" },
        });
      }
      const handler = guest[`${request.method} ${pathname}`];
      return handler ? json(await handler(request, env, ctx), 200, cors) : json({ error: "没有这个接口。" }, 404, cors);
    } catch (error) {
      if (error instanceof Reply) return json({ error: error.message }, error.status, cors);
      console.error("出错", request.method, pathname.slice(0, 40), error?.name);
      return json({ error: OOPS }, 500, cors);
    }
  },

  // 每 10 分钟一次：清掉过期的，补上没叫的。人已经看过的不再叫
  async scheduled(_event, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM conversations WHERE updated_at < ?1").bind(now - KEEP),
      env.DB.prepare("DELETE FROM counters WHERE day < ?1").bind(today(now)),
      env.DB.prepare("DELETE FROM salts WHERE day < ?1").bind(today(now)),
    ]);
    const { results } = await env.DB.prepare(
      "SELECT id FROM conversations c WHERE wake_pending = 1 AND woke_at <= ?1 AND EXISTS " +
        "(SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'guest' AND m.handled = 0) ORDER BY updated_at LIMIT 40",
    )
      .bind(now - QUIET)
      .all();
    for (const { id } of results) await wake(env, id);
  },
};
