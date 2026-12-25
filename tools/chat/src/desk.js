// 回话页「半渡网站留言」：页面、登录、发送，还有给状态页的一行。
// 二维码用 qrcode-generator（MIT，https://github.com/kazuhikoarase/qrcode-generator），在本机生成，不请求外面的服务。
import qrcode from "qrcode-generator";
import { APP_CSS, APP_JS, PAGE, LOGIN_PAGE } from "./desk-page.js";
import { Reply, body, bump, find, hex, json, letter, mask, newToken, replyText, salted, sameKey, sha256 } from "./lib.js";

const MINUTE = 60_000;
const DAY = 86_400_000;
const LINK_FOR = 30 * MINUTE; // 命令行给的登录链接
const PHONE_LINK_FOR = 5 * MINUTE; // 二维码里的
const DEVICE_FOR = 180 * DAY;
const LOCK_FOR = MINUTE; // 寄信最多等 8 秒。占位超过一分钟，当作那次已经断了
const TRIES_PER_DAY = 20; // 一个来源每天试登录几次
const COOKIE = "__Host-desk";

const HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};
const ASSETS = {
  "/desk": [PAGE, "text/html"],
  "/desk/": [PAGE, "text/html"],
  "/desk/login": [LOGIN_PAGE, "text/html"],
  "/desk/app.js": [APP_JS, "text/javascript"],
  "/desk/app.css": [APP_CSS, "text/css"],
};

const digest = async (s) => hex(await sha256(s));

/** 出一条一次性登录链接用的凭证。库里只存哈希 */
export async function newLogin(env, lasts = LINK_FOR) {
  const token = newToken();
  await env.DB.prepare("INSERT INTO desk_logins (hash, expires_at) VALUES (?1, ?2)")
    .bind(await digest(token), Date.now() + lasts)
    .run();
  return token;
}

export const logoutAll = (env) => env.DB.batch([env.DB.prepare("DELETE FROM desk_devices"), env.DB.prepare("DELETE FROM desk_logins")]);

export const sweep = (env, now) => [
  env.DB.prepare("DELETE FROM desk_logins WHERE expires_at <= ?1").bind(now),
  env.DB.prepare("DELETE FROM desk_devices WHERE expires_at <= ?1").bind(now),
  env.DB.prepare("DELETE FROM desk_locks WHERE at <= ?1").bind(now - LOCK_FOR),
];

export const dropDraft = (env, conversation) =>
  env.DB.prepare("DELETE FROM drafts WHERE conversation_id = ?1 AND status = '等着'").bind(conversation);

/** 接在查客人消息的条件后面：等着的稿子拟到了的那几句，不再列、不再叫。m 是 messages 的别名 */
export const UNDRAFTED =
  "NOT EXISTS (SELECT 1 FROM drafts d WHERE d.conversation_id = m.conversation_id AND d.status = '等着' AND d.upto >= m.seq)";

const locked = async (env, conversation) =>
  Boolean(await env.DB.prepare("SELECT 1 FROM desk_locks WHERE conversation_id = ?1 AND at > ?2").bind(conversation, Date.now() - LOCK_FOR).first());

/** 同一个会话一次只办一件：占到了才做，做完放开 */
async function exclusive(env, conversation, work) {
  const now = Date.now();
  const got = await env.DB.prepare(
    "INSERT INTO desk_locks (conversation_id, at) VALUES (?1, ?2) " +
      "ON CONFLICT (conversation_id) DO UPDATE SET at = ?2 WHERE at <= ?3 RETURNING at",
  )
    .bind(conversation, now, now - LOCK_FOR)
    .first();
  if (!got) throw new Reply(409, "另一处正在办这一条。过几秒看结果。");
  try {
    return await work();
  } finally {
    await env.DB.prepare("DELETE FROM desk_locks WHERE conversation_id = ?1 AND at = ?2").bind(conversation, now).run();
  }
}

export const KINDS = ["价钱", "接不接", "交期", "见面", "寄信", "拿不准"];

/** 命令行存稿、看稿 */
export const draftRoutes = {
  "POST /admin/draft": async (request, env) => {
    const input = await body(request);
    if (!KINDS.includes(input.kind)) throw new Reply(400, `类别只有这几种：${KINDS.join("、")}。`);
    if (!Number.isInteger(input.upto) || input.upto < 0) throw new Reply(400, "要给看到第几条。");
    const { subject, text } = input.kind === "寄信" ? letter(input) : { subject: null, text: replyText(input.text) };
    const { id } = await find(env, input.conversation);
    if (await locked(env, id)) throw new Reply(409, "回话页正在发这个会话，过几秒再存。");
    const now = Date.now();
    // 看到第几条给大了，以后来的话会被当成拟过稿。最多记到这个会话现在的最后一条
    const { last } = await env.DB.prepare("SELECT COALESCE(MAX(seq), 0) AS last FROM messages WHERE conversation_id = ?1").bind(id).first();
    await env.DB.batch([
      dropDraft(env, id),
      env.DB.prepare(
        "INSERT INTO drafts (conversation_id, upto, kind, subject, text, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
      ).bind(id, Math.min(input.upto, last), input.kind, subject, text, now),
    ]);
    return { ok: true };
  },

  // 不带内容，也不带邮箱
  "GET /admin/drafts": async (_request, env) => {
    const { results } = await env.DB.prepare(
      "SELECT conversation_id AS conversation, kind, status, updated_at AS at FROM drafts ORDER BY updated_at DESC, id DESC LIMIT 200",
    ).all();
    return { drafts: results };
  },
};

/** 等着回的会话：有稿子等着的，和有话没处理的 */
const OPEN =
  "SELECT conversation_id FROM drafts WHERE status = '等着' UNION SELECT conversation_id FROM messages WHERE handled = 0 AND role = 'guest'";

async function list(env) {
  const now = Date.now();
  const [drafts, open, recent] = await env.DB.batch([
    env.DB.prepare("SELECT id, conversation_id, upto, kind, subject, text, created_at FROM drafts WHERE status = '等着'"),
    env.DB.prepare(
      "SELECT m.seq, m.conversation_id, m.role, m.text, m.created_at AS at, m.handled, c.email, r.seq IS NOT NULL AS you " +
        "FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN desk_replies r ON r.seq = m.seq " +
        `WHERE m.conversation_id IN (${OPEN}) ORDER BY m.seq`,
    ),
    env.DB.prepare(
      "SELECT m.seq, m.conversation_id, m.role, m.text, m.created_at AS at, m.mail, r.seq IS NOT NULL AS you " +
        "FROM messages m LEFT JOIN desk_replies r ON r.seq = m.seq " +
        "WHERE m.conversation_id IN (SELECT conversation_id FROM messages WHERE role = 'us' AND created_at > ?1) ORDER BY m.seq",
    ).bind(now - 7 * DAY),
  ]);

  const threads = new Map();
  for (const m of open.results) {
    if (!threads.has(m.conversation_id)) threads.set(m.conversation_id, { email: mask(m.email), messages: [] });
    threads.get(m.conversation_id).messages.push(m);
  }
  const byConversation = new Map(drafts.results.map((d) => [d.conversation_id, d]));
  // 拟稿时会话里可能还没有话（寄信的稿子），邮箱单独查
  for (const d of drafts.results) {
    if (!threads.has(d.conversation_id)) threads.set(d.conversation_id, { email: mask((await find(env, d.conversation_id)).email), messages: [] });
  }

  const waiting = [];
  const unseen = [];
  for (const [conversation, { email, messages }] of threads) {
    const d = byConversation.get(conversation);
    const guests = messages.filter((m) => m.role === "guest");
    const since = (guests.find((m) => !m.handled) ?? guests.at(-1))?.at ?? d.created_at;
    const item = {
      conversation,
      email,
      since,
      messages: messages.slice(-200).map((m) => ({ seq: m.seq, role: m.role, text: m.text, at: m.at, you: Boolean(m.you) })),
    };
    if (d) waiting.push({ ...item, draft: { id: d.id, upto: d.upto, kind: d.kind, subject: d.subject, text: d.text } });
    else unseen.push({ ...item, draft: null });
  }
  const oldest = (a, b) => a.since - b.since;

  // 一问一答：上一次回话以后客人说的，配这一次的回话。当场回的不列
  const asked = new Map();
  const answered = [];
  for (const m of recent.results) {
    if (m.role === "guest") asked.set(m.conversation_id, [...(asked.get(m.conversation_id) ?? []), m.text]);
    if (m.role !== "us") continue;
    if (m.at > now - 7 * DAY) {
      answered.push({ seq: m.seq, q: (asked.get(m.conversation_id) ?? []).join("\n"), a: m.text, at: m.at, you: Boolean(m.you), letter: m.mail === "跟进信" });
    }
    asked.delete(m.conversation_id);
  }
  return { now, waiting: waiting.sort(oldest), unseen: unseen.sort(oldest), recent: answered.reverse().slice(0, 100) };
}

/**
 * 页面上点「发送」和「不回」之前共用的核对。upto 是页面上看得到的最后一条。
 * 返回 { already: true } 表示这件事已经办过；否则返回会话和稿子。
 */
async function check(env, input, status) {
  const conversation = await find(env, input.conversation);
  let draft = null;
  if (input.draft !== null) {
    draft = await env.DB.prepare("SELECT * FROM drafts WHERE id = ?1 AND conversation_id = ?2").bind(input.draft, conversation.id).first();
    if (!draft) throw new Reply(409, "这份稿子换过或收掉了。您的字还在，看一下再点。");
    if (draft.status !== "等着") {
      if (status.includes(draft.status)) return { already: true };
      throw new Reply(409, draft.status === "不回" ? "这条已经标了「不回」。" : "这条已经发出去了。");
    }
  } else if (await env.DB.prepare("SELECT 1 FROM drafts WHERE conversation_id = ?1 AND status = '等着'").bind(conversation.id).first()) {
    throw new Reply(409, "春卷刚拟了稿子。您的字还在，看一下再点。");
  }
  return { conversation, draft };
}

const newerReply = async (env, conversation, upto) =>
  env.DB.prepare("SELECT text FROM messages WHERE conversation_id = ?1 AND role = 'us' AND seq > ?2 ORDER BY seq DESC").bind(conversation, upto).first();

const unhandled = async (env, conversation, upto) =>
  env.DB.prepare("SELECT 1 FROM messages WHERE conversation_id = ?1 AND role = 'guest' AND handled = 0 AND seq <= ?2").bind(conversation, upto).first();

const settle = (env, draft, status) =>
  env.DB.prepare("UPDATE drafts SET status = ?2, updated_at = ?3 WHERE id = ?1").bind(draft, status, Date.now());

const handle = (env, conversation, upto) =>
  env.DB.prepare("UPDATE messages SET handled = 1 WHERE conversation_id = ?1 AND role = 'guest' AND seq <= ?2").bind(conversation, upto);

function decision(input) {
  if (!Number.isInteger(input.upto) || !(input.draft === null || Number.isInteger(input.draft)) || typeof input.conversation !== "string") {
    throw new Reply(400, "页面发来的内容不全，刷新再试。");
  }
}

async function send(request, env, deliver) {
  const input = await body(request);
  decision(input);
  return exclusive(env, input.conversation, async () => {
    const { already, conversation, draft } = await check(env, input, ["发了", "改过再发"]);
    if (already) return { ok: true, already: true };
    const isLetter = draft?.kind === "寄信";
    const { subject, text } = isLetter ? letter(input) : { subject: null, text: replyText(input.text) };
    const newer = await newerReply(env, conversation.id, input.upto);
    if (!draft && !(await unhandled(env, conversation.id, input.upto))) {
      if (newer?.text === text) return { ok: true, already: true };
      throw new Reply(409, "这条已经处理过了。您的字还在。");
    }
    if (newer) throw new Reply(409, "刚有别处回过这个人。您的字还在，看一下再发。");

    const extra = [
      env.DB.prepare(
        "INSERT INTO desk_replies (seq) SELECT MAX(seq) FROM messages WHERE conversation_id = ?1 AND role = 'us'",
      ).bind(conversation.id),
    ];
    if (draft) extra.push(settle(env, draft.id, text === draft.text && subject === draft.subject ? "发了" : "改过再发"));
    if (isLetter) {
      const sent = await deliver.letter(env, conversation, subject, text, [handle(env, conversation.id, input.upto), ...extra]);
      if (!sent) throw new Reply(502, "邮件没寄成，什么都没发出去。您的字还在，过一会儿再点。");
      return { ok: true, mail: "跟进信" };
    }
    return { ok: true, mail: await deliver.reply(env, conversation, text, input.upto, extra) };
  });
}

async function skip(request, env) {
  const input = await body(request);
  decision(input);
  return exclusive(env, input.conversation, async () => {
    const { already, conversation, draft } = await check(env, input, ["不回"]);
    if (already) return { ok: true, already: true };
    if (await newerReply(env, conversation.id, input.upto)) throw new Reply(409, "刚有别处回过这个人，看一下再点。");
    await env.DB.batch([handle(env, conversation.id, input.upto), ...(draft ? [settle(env, draft.id, "不回")] : [])]);
    return { ok: true };
  });
}

const cookie = (request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(request.headers.get("Cookie") ?? "")?.[1];

async function loggedIn(request, env) {
  const token = cookie(request);
  return Boolean(
    token && (await env.DB.prepare("SELECT 1 FROM desk_devices WHERE hash = ?1 AND expires_at > ?2").bind(await digest(token), Date.now()).first()),
  );
}

async function login(request, env) {
  const now = Date.now();
  const hash = await salted(env, now);
  const source = await hash(request.headers.get("CF-Connecting-IP") ?? "");
  if (!(await bump(env, now, `desk:${source}`, TRIES_PER_DAY))) throw new Reply(429, "今天试登录的次数太多了，明天再来。");
  const { token } = await body(request);
  // 删成了才算数：同一条链接两处同时点，只有一处登得上
  const used =
    typeof token === "string" &&
    (await env.DB.prepare("DELETE FROM desk_logins WHERE hash = ?1 AND expires_at > ?2 RETURNING hash").bind(await digest(token), now).first());
  if (!used) throw new Reply(401, "这条链接用过了，或者过期了。换一条新的。");
  const device = newToken();
  await env.DB.prepare("INSERT INTO desk_devices (hash, expires_at) VALUES (?1, ?2)").bind(await digest(device), now + DEVICE_FOR).run();
  return json({ ok: true }, 200, {
    ...HEADERS,
    "Set-Cookie": `${COOKIE}=${device}; Path=/; Max-Age=${DEVICE_FOR / 1000}; HttpOnly; Secure; SameSite=Strict`,
  });
}

async function phone(request, env) {
  const url = `${new URL(request.url).origin}/desk/login#${await newLogin(env, PHONE_LINK_FOR)}`;
  const code = qrcode(0, "M");
  code.addData(url);
  code.make();
  const size = code.getModuleCount();
  const rows = Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => (code.isDark(r, c) ? "1" : "0")).join(""));
  return { url, rows };
}

/** /desk 下面的全部请求。deliver 是真正发话、寄信的两个函数 */
export async function desk(request, env, deliver) {
  const { pathname, origin } = new URL(request.url);
  const answer = (data, status = 200) => json(data, status, HEADERS);
  try {
    if (request.method === "GET" && Object.hasOwn(ASSETS, pathname)) {
      const [content, type] = ASSETS[pathname];
      return new Response(content, { headers: { ...HEADERS, "Content-Type": `${type}; charset=utf-8` } });
    }
    const route = `${request.method} ${pathname}`;
    if (request.method === "POST" && request.headers.get("Origin") !== origin) return answer({ error: "不能从这里调用。" }, 403);
    if (route === "POST /desk/api/login") return await login(request, env);
    if (!pathname.startsWith("/desk/api/")) return answer({ error: "没有这个页面。" }, 404);
    if (!(await loggedIn(request, env))) return answer({ error: "这台设备还没登录" }, 401);
    if (route === "GET /desk/api/list") return answer(await list(env));
    if (route === "POST /desk/api/send") return answer(await send(request, env, deliver));
    if (route === "POST /desk/api/skip") return answer(await skip(request, env));
    if (route === "POST /desk/api/phone") return answer(await phone(request, env));
    return answer({ error: "没有这个接口。" }, 404);
  } catch (error) {
    if (error instanceof Reply) return answer({ error: error.message }, error.status);
    console.error("出错", request.method, pathname.slice(0, 40), error?.name);
    return answer({ error: "后端出错了。您的字还在，过一会儿再试。" }, 500);
  }
}

/** 带北京时区的 ISO 时间 */
const iso = (ms) => new Date(ms + 8 * 3_600_000).toISOString().replace(/\.\d+Z$/, "+08:00");
const lasted = (ms) => {
  const minutes = Math.floor(ms / MINUTE);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟`;
  return minutes < 1440 ? `${Math.floor(minutes / 60)} 小时` : `${Math.floor(minutes / 1440)} 天`;
};

/** 给状态页的一行。只有条数和时间，没有话、邮箱和会话号 */
export async function status(request, env) {
  const { pathname, origin } = new URL(request.url);
  const key = /^\/status\/([^/]+)\.json$/.exec(pathname)?.[1];
  if (request.method !== "GET" || !key || !(await sameKey(key, env.STATUS_KEY))) return json({ error: "没有这个接口。" }, 404);
  const now = Date.now();
  const [drafts, unseen] = await env.DB.batch([
    env.DB.prepare(
      "SELECT COALESCE((SELECT MIN(created_at) FROM messages m WHERE m.conversation_id = d.conversation_id AND m.role = 'guest' AND m.handled = 0), d.created_at) AS at " +
        "FROM drafts d WHERE d.status = '等着'",
    ),
    env.DB.prepare(
      "SELECT MIN(created_at) AS at FROM messages WHERE handled = 0 AND role = 'guest' " +
        "AND conversation_id NOT IN (SELECT conversation_id FROM drafts WHERE status = '等着') GROUP BY conversation_id",
    ),
  ]);
  // 一个会话算一条：有稿子等着的，加上没稿子、客人的话满 10 分钟还没处理的
  const times = [...drafts.results, ...unseen.results.filter((r) => r.at <= now - 10 * MINUTE)].map((r) => r.at);
  const waiting = times.length;
  const oldest = waiting ? Math.min(...times) : null;
  const late = unseen.results.filter((r) => r.at <= now - 60 * MINUTE).length;
  const mine = waiting ? `${waiting} 条等您回，最久的等了 ${lasted(now - oldest)}` : "";
  const problem = late ? `${late} 条客人的话满 60 分钟，春卷还没看` : "";
  // 满 60 分钟的里面，最早那一句就是上面的 oldest
  const problems = late ? [{ title: "客人的话没人看", detail: problem, since: iso(Math.min(...unseen.results.map((r) => r.at))), link: `${origin}/desk` }] : [];
  return json({
    block: "inbox",
    updated_at: iso(now),
    state: late ? "bad" : waiting ? "warn" : "ok",
    headline: [mine, problem].filter(Boolean).join("。其中 ") || "没有等您回的",
    summary: [],
    problems,
    detail_url: `${origin}/desk`,
    data: { waiting_count: waiting, oldest_waiting_at: oldest === null ? null : iso(oldest) },
  });
}
