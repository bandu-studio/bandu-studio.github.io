// 把打包好的后端放进本地运行环境（miniflare 里的 workerd 和本地 D1），真发请求。不出网。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { CLOSED, FALLBACK, FULL, SCRIPTS } from "../src/replies.js";

const BUNDLE = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8")
  .replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const LIST = JSON.parse(readFileSync(new URL("../../edge/src/blocklist.json", import.meta.url), "utf8"));
const SITE = "https://bandu.studio";
const KEY = "test-admin-key-0123456789abcdef";
const HASH_KEY = "test-hash-key-0123456789abcdefg";
const NOTICE = (token) =>
  `你在半渡问的事，有回话了。\n\n点这里看，也能接着聊：\n${SITE}/contact/#c=${token}\n\n这个链接能看到这次聊天，不要转给别人。这个邮箱只发通知，直接回信我收不到。\n`;
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) MicroMessenger/8.0";

async function start(vars = {}, { wake = 200, resend = 200 } = {}) {
  const seen = { wake: [], wokeAt: [], mail: [], logs: [] };
  const hook = { status: wake }; // 测试中途可以改叫醒网址回什么
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: BUNDLE,
      compatibilityDate: "2026-12-01",
      cf: false,
      d1Databases: ["DB"],
      // 下面的测试都是聊天开着测的。关着的另写在「聊天关着」那一组
      bindings: { ADMIN_KEY: KEY, HASH_KEY, CHAT_CLOSED: "0", ...vars },
      handleStructuredLogs({ message }) {
        seen.logs.push(message);
      },
      async outboundService(request) {
        const url = new URL(request.url);
        if (url.hostname === "wake.example.com") {
          seen.wake.push(await request.text());
          seen.wokeAt.push(Date.now());
          if (hook.status === "throw") throw new Error("down");
          return new Response("ok", { status: hook.status });
        }
        if (url.hostname === "api.resend.com") {
          seen.mail.push({ auth: request.headers.get("Authorization"), ...(await request.json()) });
          return new Response("{}", { status: resend });
        }
        return new Response("unexpected", { status: 500 });
      },
    }),
  );
  const db = await mf.getD1Database("DB");
  for (const sql of SCHEMA) await db.prepare(sql).run();

  async function call(method, path, { token, body, raw, origin = SITE, ip = "198.51.100.7", ua = UA, asn = 4134 } = {}) {
    const headers = { "CF-Connecting-IP": ip, "User-Agent": ua };
    if (origin) headers.Origin = origin;
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined || raw !== undefined) headers["Content-Type"] = "application/json";
    const res = await mf.dispatchFetch(`https://chat.example.com${path}`, {
      method, headers, cf: { asn }, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  const admin = (method, path, o = {}) => call(method, path, { origin: null, token: KEY, ...o });
  let n = 0;
  /** 开一个新会话。每次换来源地址，免得撞上每天 5 次 */
  async function open(email = "guest@example.com", o = {}) {
    n += 1;
    const r = await call("POST", "/start", { body: { email }, ip: `203.0.113.${n % 250}`, ...o });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.token;
  }
  const say = (token, text) => call("POST", "/send", { token, body: { text } });
  const poll = async (token, after = 0) => (await call("GET", `/poll?after=${after}`, { token })).data.messages;
  const row = async (sql) => (await db.prepare(sql).first());
  const idOf = async (token) => (await db.prepare("SELECT id FROM conversations WHERE token = ?1").bind(token).first()).id;
  return { mf, db, call, admin, open, say, poll, row, idOf, seen, hook };
}

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(check, tries = 100) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return true;
    await pause(30);
  }
  return false;
}

describe("给网页用的接口", () => {
  let w;
  before(async () => (w = await start({ LIMIT_SITE_PER_DAY: "1000" })));
  after(() => w.mf.dispose());

  test("start：邮箱不对、内容读不懂都拒", async () => {
    for (const email of ["", "abc", "a@b", "a b@example.com", "a@example.com\nBcc: x@example.com", "<a@example.com>", 5, `${"a".repeat(250)}@example.com`]) {
      assert.equal((await w.call("POST", "/start", { body: { email } })).status, 400, String(email));
    }
    for (const raw of ["", "not json", "[1]", "null"]) assert.equal((await w.call("POST", "/start", { raw })).status, 400, raw);
    assert.equal((await w.call("POST", "/start", { raw: "x".repeat(40_000) })).status, 413);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM conversations")).n, 0);
  });

  test("start：只要邮箱就能开，不再要同意", async () => {
    const other = await start();
    const r = await other.call("POST", "/start", { body: { email: "a@example.com" } });
    assert.equal(r.status, 200);
    assert.match(r.data.token, /^[\w-]{43}$/);
    await other.mf.dispose();
  });

  test("poll：小窗关着时来取不算在看，回话照样寄通知", async () => {
    const other = await start({ RESEND_API_KEY: "re_test", MAIL_FROM: "chat@example.com" });
    const t = await other.open();
    const id = await other.idOf(t);
    const old = Date.now() - 46_000;
    const polled = async () => (await other.row("SELECT polled_at FROM conversations")).polled_at;
    await other.db.prepare("UPDATE conversations SET polled_at = ?1").bind(old).run();
    assert.equal((await other.call("GET", "/poll?after=0&closed=1", { token: t })).status, 200);
    assert.equal(await polled(), old);
    assert.equal((await other.admin("POST", "/admin/reply", { body: { conversation: id, text: "回你" } })).data.mail, "通知了");
    await other.poll(t);
    assert.ok((await polled()) > old, "窗口开着来取才算");
    assert.equal((await other.admin("POST", "/admin/reply", { body: { conversation: id, text: "又回" } })).data.mail, "不用发");
    await other.mf.dispose();
  });

  test("start：凭证随机，长 256 位", async () => {
    const a = await w.open("A@Example.com");
    const b = await w.open();
    assert.match(a, /^[\w-]{43}$/);
    assert.notEqual(a, b);
    assert.equal((await w.row("SELECT email FROM conversations ORDER BY created_at LIMIT 1")).email, "a@example.com");
  });

  test("send 和 poll：好样本", async () => {
    const t = await w.open();
    assert.equal((await w.say(t, "这个怎么做的")).status, 200);
    const got = await w.poll(t);
    assert.deepEqual(got.map((m) => [m.role, m.text]), [["guest", "这个怎么做的"], ["auto", SCRIPTS.howto]]);
    assert.deepEqual(await w.poll(t, got.at(-1).seq), []);
    assert.equal((await w.say(t, "字".repeat(1000))).status, 200);
    assert.equal((await w.say(t, "😀".repeat(1000))).status, 200, "表情按一个字算");
  });

  test("send 和 poll：坏样本", async () => {
    const t = await w.open();
    for (const text of ["", "   ", 5, null, "字".repeat(1001)]) assert.equal((await w.call("POST", "/send", { token: t, body: { text } })).status, 400);
    for (const token of [undefined, "abc", "A".repeat(43)]) {
      assert.equal((await w.call("POST", "/send", { token, body: { text: "嗨" } })).status, 401);
      assert.equal((await w.call("GET", "/poll", { token })).status, 401);
    }
    assert.equal((await w.call("GET", `/poll?token=${t}`)).status, 401, "凭证不从网址里认");
    assert.deepEqual(await w.poll(t), []);
  });

  test("只许 bandu.studio 跨域", async () => {
    const pre = await w.call("OPTIONS", "/send");
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("Access-Control-Allow-Origin"), SITE);
    assert.match(pre.headers.get("Access-Control-Allow-Headers"), /Authorization/);
    for (const origin of [null, "https://evil.example.com", "https://bandu.studio.evil.example.com", "http://bandu.studio"]) {
      const r = await w.call("POST", "/start", { origin, body: { email: "a@example.com" } });
      assert.equal(r.status, 403, String(origin));
      assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
      assert.equal((await w.call("OPTIONS", "/send", { origin })).status, 403);
    }
    assert.equal((await w.admin("GET", "/admin/new")).headers.get("Access-Control-Allow-Origin"), null);
    assert.equal((await w.call("GET", "/nothing")).status, 404);
    assert.equal((await w.call("GET", "/send")).status, 404);
  });

  test("forget：连邮箱一起删，删完凭证作废", async () => {
    const t = await w.open("gone@example.com");
    await w.say(t, "你好");
    assert.equal((await w.call("POST", "/forget", { token: "A".repeat(43) })).status, 401);
    const id = await w.idOf(t);
    assert.equal((await w.call("POST", "/forget", { token: t })).status, 200);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM conversations WHERE email = 'gone@example.com'")).n, 0);
    assert.equal((await w.row(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = '${id}'`)).n, 0);
    assert.equal((await w.call("GET", "/poll", { token: t })).status, 401);
    assert.equal((await w.call("POST", "/forget", { token: t })).status, 401);
  });
});

describe("聊天关着", () => {
  const TOKEN = "a".repeat(43);
  let w;
  before(async () => {
    w = await start({ CHAT_CLOSED: "1", WAKE_URL: "https://wake.example.com/hook" });
    const now = Date.now();
    await w.db.prepare("INSERT INTO conversations (id, token, email, created_at, updated_at, polled_at) VALUES ('old', ?1, 'old@example.com', ?2, ?2, ?2)").bind(TOKEN, now).run();
    await w.db.prepare("INSERT INTO messages (conversation_id, role, text, created_at) VALUES ('old', 'guest', '以前的话', ?1)").bind(now).run();
  });
  after(() => w.mf.dispose());
  const counts = () => w.row(
    "SELECT (SELECT COUNT(*) FROM conversations) c, (SELECT COUNT(*) FROM messages) m, (SELECT COUNT(*) FROM counters) n, (SELECT COUNT(*) FROM salts) s",
  );

  test("start 和 send 都回 503 和那句话，带跨域头；库里不多东西，不叫醒", async () => {
    const before = await counts();
    for (const [path, o] of [
      ["/start", { body: { email: "a@example.com" } }],
      ["/start", { raw: "读不懂" }],
      ["/send", { token: TOKEN, body: { text: "这个怎么做的" } }],
      ["/send", { token: "b".repeat(43), body: { text: "你好" } }],
      ["/send", {}],
    ]) {
      const r = await w.call("POST", path, o);
      assert.equal(r.status, 503, path);
      assert.equal(r.data.error, CLOSED);
      assert.equal(r.headers.get("Access-Control-Allow-Origin"), SITE);
    }
    await pause(200);
    assert.deepEqual(await counts(), before);
    assert.equal(w.seen.wake.length, 0);
    assert.equal((await w.call("OPTIONS", "/send")).status, 204);
    assert.equal((await w.call("POST", "/send", { origin: "https://evil.example.com" })).status, 403);
  });

  test("poll 和管理接口照常", async () => {
    assert.deepEqual((await w.poll(TOKEN)).map((m) => m.text), ["以前的话"]);
    assert.equal((await w.admin("GET", "/admin/new")).data.conversations[0].conversation, "old");
    assert.equal((await w.admin("POST", "/admin/reply", { body: { conversation: "old", text: "回你" } })).status, 200);
    assert.deepEqual((await w.poll(TOKEN)).map((m) => m.text), ["以前的话", "回你"]);
  });
});

describe("当场回的次数", () => {
  let w;
  before(async () => (w = await start()));
  after(() => w.mf.dispose());
  const autos = async (t) => (await w.poll(t)).filter((m) => m.role === "auto").map((m) => m.text);

  test("每份稿子一次会话只发一次，兜底那句也只说一次，说过就不再答", async () => {
    const t = await w.open();
    await w.say(t, "这个怎么做的");
    await w.say(t, "多少钱");
    assert.deepEqual(await autos(t), [SCRIPTS.howto, SCRIPTS.order]);
    await w.say(t, "能教我吗"); // 发过了
    await w.say(t, "在吗");
    await w.say(t, "我们公司想用AI"); // 兜底之后，认得出也不再答
    assert.deepEqual(await autos(t), [SCRIPTS.howto, SCRIPTS.order, FALLBACK]);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM messages WHERE role = 'guest' AND handled = 0")).n, 5, "当场回过的也算没处理");
  });

  test("认出两种回兜底", async () => {
    const t = await w.open();
    await w.say(t, "能教我吗，多少钱");
    assert.deepEqual(await autos(t), [FALLBACK]);
  });

  test("两条同时进来也只发一次", async () => {
    const t = await w.open();
    await Promise.all([w.say(t, "多少钱"), w.say(t, "多少钱")]);
    const a = await autos(t);
    assert.equal(a.filter((x) => x === SCRIPTS.order).length, 1);
    assert.equal(a.filter((x) => x === FALLBACK).length, 1);
  });
});

describe("给我们用的接口", () => {
  let w;
  before(async () => (w = await start({ RESEND_API_KEY: "re_test", MAIL_FROM: "半渡旅人 <chat@example.com>" })));
  after(() => w.mf.dispose());

  test("没密钥、密钥错都拒", async () => {
    for (const [method, path] of [["GET", "/admin/new"], ["GET", "/admin/pending"], ["GET", "/admin/conversation?id=x"], ["POST", "/admin/reply"], ["POST", "/admin/mail"], ["POST", "/admin/done"], ["POST", "/admin/delete"]]) {
      for (const token of [undefined, "wrong", `${KEY}x`, KEY.slice(0, -1)]) {
        assert.equal((await w.call(method, path, { token, origin: null, body: method === "POST" ? {} : undefined })).status, 401, `${path} ${token}`);
      }
    }
  });

  test("new、conversation、reply 好样本；在线不发邮件", async () => {
    const t = await w.open("who@example.com");
    await w.say(t, "想请你看个东西");
    const fresh = (await w.admin("GET", "/admin/new")).data.conversations;
    assert.equal(fresh.length, 1);
    assert.deepEqual(fresh[0].messages.map((m) => m.text), ["想请你看个东西"]);
    const { conversation, last } = fresh[0];

    await w.say(t, "后来又补一句"); // 回话的人还没看到这条
    const r = await w.admin("POST", "/admin/reply", { body: { conversation, upto: last, text: "看到了" } });
    assert.deepEqual(r.data, { ok: true, mail: "不用发" });
    assert.equal(w.seen.mail.length, 0);
    assert.deepEqual((await w.admin("GET", "/admin/new")).data.conversations[0].messages.map((m) => m.text), ["后来又补一句"]);

    const full = (await w.admin("GET", `/admin/conversation?id=${conversation}`)).data;
    assert.equal(full.email, "who@example.com");
    assert.deepEqual(full.messages.map((m) => m.role), ["guest", "auto", "guest", "us"]);
    assert.equal(full.messages.at(-1).mail, "不用发");
    assert.equal((await w.poll(t)).at(-1).text, "看到了");
  });

  test("45 秒没来取过，回话时寄一封纯文本通知，不带聊天内容", async () => {
    const t = await w.open("away@example.com");
    await w.say(t, "这是客人说的话");
    const id = await w.idOf(t);
    await w.db.prepare("UPDATE conversations SET polled_at = ?1 WHERE id = ?2").bind(Date.now() - 46_000, id).run();
    const r = await w.admin("POST", "/admin/reply", { body: { conversation: id, text: "<b>回你了</b>" } });
    assert.equal(r.data.mail, "通知了");
    const m = w.seen.mail.at(-1);
    assert.deepEqual(m.to, ["away@example.com"]);
    assert.equal(m.auth, "Bearer re_test");
    assert.equal(m.from, "半渡旅人 <chat@example.com>");
    assert.equal(m.subject, "你问的事有回话了");
    assert.equal(m.text, NOTICE(t));
    assert.equal(m.html, undefined);
    assert.ok(!JSON.stringify(m).includes("回你了") && !JSON.stringify(m).includes("客人说的话"));
  });

  test("连回三句只寄一封；回来看过又走了，才寄第二封", async () => {
    const t = await w.open("three@example.com");
    await w.say(t, "客人的悄悄话");
    const id = await w.idOf(t);
    const start = w.seen.mail.length;
    const sent = () => w.seen.mail.slice(start);
    /** 当作他已经走了一会儿，之前的事都往前挪五分钟 */
    const leave = async () => {
      await w.db.prepare("UPDATE messages SET created_at = created_at - 300000 WHERE conversation_id = ?1").bind(id).run();
      await w.db.prepare("UPDATE conversations SET polled_at = polled_at - 300000 WHERE id = ?1").bind(id).run();
    };
    const reply = async (text) => (await w.admin("POST", "/admin/reply", { body: { conversation: id, text } })).data.mail;
    await leave();
    assert.deepEqual([await reply("答复甲"), await reply("答复乙"), await reply("答复丙")], ["通知了", "通知过了", "通知过了"]);
    assert.equal(sent().length, 1);
    // 走得再久，没回来过就不寄
    await leave();
    assert.equal(await reply("答复丁"), "通知过了");
    // 小窗关着时来取不算回来过
    await w.call("GET", "/poll?after=0&closed=1", { token: t });
    assert.equal(await reply("答复戊"), "通知过了");
    assert.equal(sent().length, 1);
    await w.poll(t); // 开着窗回来看
    assert.equal(await reply("他正看着"), "不用发");
    await leave();
    assert.deepEqual([await reply("答复己"), await reply("答复庚")], ["通知了", "通知过了"]);
    assert.equal(sent().length, 2);
    assert.ok(sent().every((m) => m.text === NOTICE(t) && !/答复|悄悄话|正看着/.test(JSON.stringify(m))));
    const marks = (await w.db.prepare("SELECT mail FROM messages WHERE conversation_id = ?1 AND role = 'us' ORDER BY seq").bind(id).all()).results;
    assert.deepEqual(marks.map((x) => x.mail), ["通知了", "通知过了", "通知过了", "通知过了", "通知过了", "不用发", "通知了", "通知过了"]);
  });

  test("跟进信：标题正文寄到邮箱，加链接和说明，窗口里也看得到", async () => {
    const t = await w.open("follow@example.com");
    await w.say(t, "想做一条片");
    const conversation = await w.idOf(t);
    await w.db.prepare("UPDATE conversations SET updated_at = 1000 WHERE id = ?1").bind(conversation).run();
    const count = w.seen.mail.length;
    const r = await w.admin("POST", "/admin/mail", { body: { conversation, subject: " 周三给你样片 ", text: "样片周三发你。\n先看节奏。\n" } });
    assert.deepEqual(r.data, { ok: true, mail: "跟进信" });
    assert.equal(w.seen.mail.length, count + 1);
    const m = w.seen.mail.at(-1);
    assert.deepEqual([m.to, m.subject], [["follow@example.com"], "周三给你样片"]);
    assert.equal(m.text, `样片周三发你。\n先看节奏。\n\n${NOTICE(t).split("\n\n").slice(1).join("\n\n")}`);
    const last = (await w.poll(t)).at(-1);
    assert.deepEqual([last.role, last.text], ["us", "样片周三发你。\n先看节奏。"]);
    assert.equal((await w.row(`SELECT mail FROM messages WHERE seq = ${last.seq}`)).mail, "跟进信");
    assert.ok((await w.row(`SELECT updated_at FROM conversations WHERE id = '${conversation}'`)).updated_at > 1000);
    assert.equal((await w.row(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = '${conversation}' AND role = 'guest' AND handled = 0`)).n, 1);
  });

  test("跟进信坏样本：标题、正文、会话不对都不寄", async () => {
    const t = await w.open();
    const conversation = await w.idOf(t);
    const count = w.seen.mail.length;
    const good = { conversation, subject: "标题", text: "正文" };
    for (const bad of [{ subject: "" }, { subject: "  " }, { subject: "字".repeat(61) }, { subject: "a\nb" }, { subject: 3 }, { text: "" }, { text: " \n " }, { text: "字".repeat(5001) }]) {
      assert.equal((await w.admin("POST", "/admin/mail", { body: { ...good, ...bad } })).status, 400, JSON.stringify(bad));
    }
    assert.equal((await w.admin("POST", "/admin/mail", { body: { ...good, conversation: "nope" } })).status, 404);
    assert.equal(w.seen.mail.length, count);
    assert.deepEqual(await w.poll(t), []);
    assert.equal((await w.admin("POST", "/admin/mail", { body: { ...good, subject: "字".repeat(60) } })).data.ok, true);
  });

  test("reply、conversation、delete 坏样本", async () => {
    for (const body of [{}, { conversation: "nope", text: "嗨" }]) assert.ok([400, 404].includes((await w.admin("POST", "/admin/reply", { body })).status));
    const t = await w.open();
    const conversation = await w.idOf(t);
    for (const text of ["", "  ", 3, "字".repeat(5001)]) assert.equal((await w.admin("POST", "/admin/reply", { body: { conversation, text } })).status, 400);
    assert.equal((await w.admin("GET", "/admin/conversation?id=nope")).status, 404);
    assert.equal((await w.admin("GET", "/admin/conversation")).status, 404);
    for (const body of [{}, { email: "  " }, { conversation: 1 }]) assert.equal((await w.admin("POST", "/admin/delete", { body })).status, 400);
    assert.deepEqual((await w.admin("POST", "/admin/delete", { body: { conversation: "nope" } })).data, { deleted: 0 });
    assert.equal((await w.admin("GET", "/admin/nothing")).status, 404);
  });

  test("poll 只给遮过的邮箱，完整邮箱哪个回应里都没有", async () => {
    for (const [email, want] of [
      ["123456@example.com", "12***@example.com"], ["abc@example.com", "ab***@example.com"],
      ["ab@example.com", "a***@example.com"], ["a@example.com", "a***@example.com"], ["Zhang.San@Example.com", "zh***@example.com"],
    ]) {
      const started = await w.call("POST", "/start", { ip: "192.0.2.150", body: { email } });
      const t = started.data.token;
      const replies = [started, await w.say(t, "嗨"), await w.call("GET", "/poll?after=0", { token: t }), await w.call("GET", "/poll?after=0&closed=1", { token: t })];
      assert.equal(replies[2].data.email, want);
      assert.equal(replies[3].data.email, want);
      assert.ok(!JSON.stringify(replies.map((r) => r.data)).toLowerCase().includes(email.toLowerCase()), email);
    }
  });

  test("以前来过：只给我们看，新的在前，最多 5 次，空会话和后来的不列", async () => {
    const email = "again@example.com";
    const open = async (say, at) => {
      const t = await w.open(email);
      if (say) await w.say(t, say);
      const id = await w.idOf(t);
      await w.db.prepare("UPDATE conversations SET created_at = ?2, updated_at = ?2 WHERE id = ?1").bind(id, at).run();
      return { t, id };
    };
    const show = async (id) => (await w.admin("GET", `/admin/conversation?id=${id}`)).data;
    const first = await open("第一次", 1000);
    assert.deepEqual((await show(first.id)).visits, [], "第一次来的没有");
    const ids = [first.id];
    for (let i = 2; i <= 7; i++) ids.push((await open(`第${i}次`, i * 1000)).id);
    const empty = await open(null, 7500);
    const now = await open("这一次", 8000);
    const later = await open("后来的", 9000);
    const { visits } = await show(now.id);
    assert.deepEqual(visits.map((v) => v.conversation), ids.slice(2).reverse());
    assert.deepEqual(visits.map((v) => v.last), [7000, 6000, 5000, 4000, 3000]);
    assert.ok(![empty.id, later.id, now.id].some((id) => visits.some((v) => v.conversation === id)));
    // 客人那边：同一个邮箱新开的会话看不到以前的，也没有任何提示
    const fresh = await w.call("POST", "/start", { ip: "192.0.2.151", body: { email } });
    assert.deepEqual(Object.keys(fresh.data), ["token"]);
    const got = (await w.call("GET", "/poll?after=0", { token: fresh.data.token })).data;
    assert.deepEqual(Object.keys(got).sort(), ["email", "messages"]);
    assert.deepEqual(got.messages, []);
  });

  test("填了邮箱没说话的空会话，不算新消息", async () => {
    await w.db.prepare("UPDATE messages SET handled = 1").run();
    await w.open("silent@example.com");
    assert.deepEqual((await w.admin("GET", "/admin/new")).data.conversations, []);
    assert.deepEqual((await w.admin("GET", "/admin/pending")).data, { seq: 0, at: 0 });
  });

  test("done：标成处理过，不给客人发任何话", async () => {
    const t = await w.open("done@example.com");
    await w.say(t, "前一句");
    const id = await w.idOf(t);
    const [first] = await w.poll(t);
    await w.say(t, "后一句");
    await w.db.prepare("UPDATE conversations SET polled_at = 0, updated_at = 1000 WHERE id = ?1").bind(id).run();
    const before = await w.poll(t);
    await w.db.prepare("UPDATE conversations SET polled_at = 0 WHERE id = ?1").bind(id).run();
    const mails = w.seen.mail.length;
    const todo = async () => (await w.admin("GET", "/admin/new")).data.conversations.find((c) => c.conversation === id)?.messages.map((m) => m.text);

    assert.deepEqual((await w.admin("POST", "/admin/done", { body: { conversation: id, upto: first.seq } })).data, { ok: true, done: 1 });
    assert.deepEqual(await todo(), ["后一句"], "后来的那句还在");
    assert.deepEqual((await w.admin("POST", "/admin/done", { body: { conversation: id, upto: before.at(-1).seq } })).data, { ok: true, done: 1 });
    assert.equal(await todo(), undefined);
    assert.deepEqual(await w.poll(t), before, "客人那边一个字不多");
    assert.equal(w.seen.mail.length, mails, "不发邮件");
    assert.equal((await w.row(`SELECT updated_at FROM conversations WHERE id = '${id}'`)).updated_at, 1000, "不算来往");
  });

  test("done 坏样本", async () => {
    const t = await w.open();
    await w.say(t, "嗨");
    const conversation = await w.idOf(t);
    for (const body of [{}, { conversation }, { conversation, upto: "7" }, { conversation, upto: 1.5 }]) {
      assert.equal((await w.admin("POST", "/admin/done", { body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await w.admin("POST", "/admin/done", { body: { conversation: "nope", upto: 9 } })).status, 404);
    assert.deepEqual((await w.admin("POST", "/admin/done", { body: { conversation, upto: 0 } })).data, { ok: true, done: 0 });
    assert.equal((await w.row(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = '${conversation}' AND role = 'guest' AND handled = 0`)).n, 1);
  });

  test("pending：只回第几条和时间", async () => {
    await w.db.prepare("UPDATE messages SET handled = 1").run();
    assert.deepEqual((await w.admin("GET", "/admin/pending")).data, { seq: 0, at: 0 });
    const t = await w.open();
    await w.say(t, "悄悄话一");
    await w.say(t, "悄悄话二");
    const last = (await w.poll(t)).filter((m) => m.role === "guest").at(-1);
    assert.deepEqual((await w.admin("GET", "/admin/pending")).data, { seq: last.seq, at: last.at });
    await w.admin("POST", "/admin/done", { body: { conversation: await w.idOf(t), upto: last.seq } });
    assert.deepEqual((await w.admin("GET", "/admin/pending")).data, { seq: 0, at: 0 });
  });

  test("delete：照会话号、照邮箱", async () => {
    const a = await w.open("del@example.com");
    await w.open("del@example.com");
    const c = await w.open("keep@example.com");
    await w.say(a, "嗨");
    assert.deepEqual((await w.admin("POST", "/admin/delete", { body: { conversation: await w.idOf(c) } })).data, { deleted: 1 });
    assert.deepEqual((await w.admin("POST", "/admin/delete", { body: { email: " DEL@example.com " } })).data, { deleted: 2 });
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM conversations WHERE email IN ('del@example.com','keep@example.com')")).n, 0);
  });
});

describe("限量", () => {
  const limited = (r) => {
    assert.equal(r.status, 429);
    assert.equal(r.data.error, FULL);
  };

  test("默认数：一个邮箱每天 20 条，一个来源每天开 20 次", async () => {
    const w = await start();
    const t = await w.open("many@example.com");
    const t2 = await w.open("many@example.com"); // 换会话也算同一个邮箱
    for (let i = 0; i < 20; i++) assert.equal((await w.say(i % 2 ? t : t2, `第${i}条`)).status, 200);
    limited(await w.say(t, "第21条"));
    await w.call("POST", "/forget", { token: t });
    limited(await w.say(await w.open("MANY@example.com"), "删了重来也不行"));

    const from = { ip: "192.0.2.9" };
    for (let i = 0; i < 20; i++) assert.equal((await w.call("POST", "/start", { ...from, body: { email: "x@example.com" } })).status, 200);
    limited(await w.call("POST", "/start", { ...from, body: { email: "y@example.com" } }));
    await w.mf.dispose();
  });

  test("数字从环境变量来，全站有上限；存的是加盐哈希", async () => {
    const w = await start({ LIMIT_EMAIL_PER_DAY: "2", LIMIT_SITE_PER_DAY: "3", LIMIT_SOURCE_STARTS_PER_DAY: "1" });
    const from = { ip: "192.0.2.44" };
    await w.open("a@example.com", from);
    limited(await w.call("POST", "/start", { ...from, body: { email: "a@example.com" } }));
    const a = await w.open("a@example.com");
    const b = await w.open("b@example.com");
    for (const [t, ok] of [[a, true], [a, true], [a, false], [b, true], [b, false]]) {
      const r = await w.say(t, "嗨");
      ok ? assert.equal(r.status, 200) : limited(r);
    }
    const stored = JSON.stringify((await w.db.prepare("SELECT * FROM counters").all()).results);
    assert.ok(!stored.includes("192.0.2.44") && !stored.includes("example.com"), stored);
    assert.match(stored, /source:[0-9a-f]{64}/);
    await w.db.prepare("UPDATE salts SET day = '2000-01-01'").run();
    const old = (await w.row("SELECT salt FROM salts")).salt;
    await w.open("c@example.com");
    const salts = (await w.db.prepare("SELECT * FROM salts").all()).results;
    assert.equal(salts.length, 1, "旧盐删掉");
    assert.notEqual(salts[0].salt, old, "换了新盐");
    await w.mf.dispose();
  });
});

describe("清理、叫醒、没配邮件、出错、拉黑、日志", () => {
  test("90 天没有来往的会话定时删掉", async () => {
    const w = await start();
    const old = await w.open("old@example.com");
    const live = await w.open("live@example.com");
    await w.say(old, "嗨");
    const oldId = await w.idOf(old);
    await w.db.prepare("UPDATE conversations SET updated_at = ?1 WHERE token = ?2").bind(Date.now() - 91 * 86_400_000, old).run();
    await w.db.prepare("UPDATE conversations SET updated_at = ?1 WHERE token = ?2").bind(Date.now() - 89 * 86_400_000, live).run();
    await w.db.prepare("INSERT INTO counters VALUES ('2000-01-01', 'site', 1)").run();
    await (await w.mf.getWorker()).scheduled({ cron: "17 19 * * *" });
    assert.deepEqual((await w.db.prepare("SELECT email FROM conversations").all()).results, [{ email: "live@example.com" }]);
    assert.equal((await w.row(`SELECT COUNT(*) AS n FROM messages WHERE conversation_id = '${oldId}'`)).n, 0);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM counters WHERE day = '2000-01-01'")).n, 0);
    await w.mf.dispose();
  });

  test("叫醒只带会话号", async () => {
    const w = await start({ WAKE_URL: "https://wake.example.com/hook" });
    const t = await w.open("secret@example.com");
    await w.say(t, "悄悄话");
    assert.ok(await until(() => w.seen.wake.length === 1));
    assert.deepEqual(JSON.parse(w.seen.wake[0]), { conversation: await w.idOf(t) });
    await w.mf.dispose();
  });

  for (const wake of [500, "throw"]) {
    test(`叫醒失败（${wake}）不影响客人`, async () => {
      const w = await start({ WAKE_URL: "https://wake.example.com/hook" }, { wake });
      const t = await w.open();
      assert.equal((await w.say(t, "多少钱")).status, 200);
      assert.ok(await until(() => w.seen.wake.length === 1));
      assert.equal((await w.poll(t)).length, 2);
      const pending = async () => (await w.row("SELECT wake_pending FROM conversations")).wake_pending === 1;
      assert.ok(await until(pending), "叫失败，记号还在");
      await w.mf.dispose();
    });
  }

  test("没配叫醒网址就跳过；没配邮件记一笔「没发成」", async () => {
    const w = await start();
    const t = await w.open("nomail@example.com");
    await w.say(t, "嗨");
    const id = await w.idOf(t);
    await w.db.prepare("UPDATE conversations SET polled_at = 0").run();
    assert.equal((await w.admin("POST", "/admin/reply", { body: { conversation: id, text: "回你" } })).data.mail, "没发成");
    assert.equal((await w.row("SELECT mail FROM messages WHERE role = 'us'")).mail, "没发成");
    assert.deepEqual((await w.admin("POST", "/admin/mail", { body: { conversation: id, subject: "题", text: "文" } })).data, { ok: false, mail: "没发成" });
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM messages WHERE role = 'us'")).n, 1, "没寄成不存");
    assert.equal(w.seen.mail.length + w.seen.wake.length, 0);
    await w.mf.dispose();
  });

  test("发信接口报错记「没发成」，回话照样上网页", async () => {
    const w = await start({ RESEND_API_KEY: "re_test", MAIL_FROM: "chat@example.com" }, { resend: 500 });
    const t = await w.open();
    await w.db.prepare("UPDATE conversations SET polled_at = 0").run();
    const r = await w.admin("POST", "/admin/reply", { body: { conversation: await w.idOf(t), text: "回你" } });
    assert.equal(r.data.mail, "没发成");
    assert.equal((await w.poll(t))[0].text, "回你");
    // 上一封没寄成，下一句回话还要再试
    await w.db.prepare("UPDATE conversations SET polled_at = 0").run();
    const id = await w.idOf(t);
    assert.equal((await w.admin("POST", "/admin/reply", { body: { conversation: id, text: "再回" } })).data.mail, "没发成");
    assert.equal(w.seen.mail.length, 2);
    // 跟进信没寄成：不存
    assert.deepEqual((await w.admin("POST", "/admin/mail", { body: { conversation: id, subject: "题", text: "不该存下来" } })).data, { ok: false, mail: "没发成" });
    assert.deepEqual((await w.poll(t)).map((m) => m.text), ["回你", "再回"]);
    await w.mf.dispose();
  });

  test("内部出错只给客人说人话，日志里没有邮箱、消息和凭证", async () => {
    const w = await start({ WAKE_URL: "https://wake.example.com/hook", RESEND_API_KEY: "re_test", MAIL_FROM: "chat@example.com" }, { wake: 500, resend: 500 });
    const t = await w.open("quiet@example.com");
    await w.say(t, "不要记下这句话");
    await w.db.prepare("UPDATE conversations SET polled_at = 0").run();
    await w.admin("POST", "/admin/reply", { body: { conversation: await w.idOf(t), text: "这句回话也不记" } });
    await w.db.prepare("DROP TABLE messages").run();
    const r = await w.say(t, "不要记下这句话");
    assert.equal(r.status, 500);
    assert.match(r.data.error, /半渡旅人/);
    assert.doesNotMatch(r.data.error, /SQL|D1|messages|table/i);
    assert.ok(await until(() => w.seen.logs.join("").includes("出错")));
    const logs = w.seen.logs.join("");
    for (const secret of ["quiet@example.com", "不要记下", "这句回话", t]) assert.ok(!logs.includes(secret), secret);
    await w.mf.dispose();
  });

  test("拉黑名单里的地址、网络编号、浏览器标识回 403", async () => {
    const w = await start();
    const first = (cidr) => cidr.split("/")[0];
    const v4 = LIST.merged.find((c) => !c.includes(":"));
    const v6 = LIST.merged.find((c) => c.includes(":"));
    const cases = [{ ip: first(v4) }, { ip: first(v6) }, { asn: LIST.asns[0] }, { ua: "Mozilla/5.0 ClaudeBot/1.0" }];
    for (const o of cases) {
      for (const [method, path] of [["POST", "/start"], ["GET", "/poll"], ["POST", "/send"], ["POST", "/forget"], ["OPTIONS", "/send"], ["GET", "/admin/new"]]) {
        const r = await w.call(method, path, { token: KEY, ...o });
        assert.equal(r.status, 403, `${JSON.stringify(o)} ${path}`);
        assert.equal(r.data, "对方是邪恶的公司，禁止访问");
      }
    }
    await w.mf.dispose();
  });
});

describe("叫醒要省着用", () => {
  const HOOK = { WAKE_URL: "https://wake.example.com/hook" };
  const cron = async (w) => (await w.mf.getWorker()).scheduled({ cron: "*/10 * * * *" });
  /** 当作上次叫醒已经过了这么多秒 */
  const ago = (w, seconds) => w.db.prepare("UPDATE conversations SET woke_at = ?1 WHERE woke_at > 0").bind(Date.now() - seconds * 1000).run();
  const woke = (w) => w.seen.wake.map((b) => JSON.parse(b).conversation);
  const settle = () => pause(300);
  const pendingOf = async (w) => (await w.row("SELECT wake_pending FROM conversations")).wake_pending;

  test("15 秒内连发三句只叫两次，第二次满 15 秒；隔 20 秒再发再叫一次；只带会话号", async () => {
    const w = await start(HOOK);
    const t = await w.open("secret@example.com");
    const started = Date.now();
    for (const text of ["多少钱", "悄悄话二", "悄悄话三"]) assert.equal((await w.say(t, text)).status, 200);
    assert.ok(Date.now() - started < 15_000);
    assert.ok(await until(() => w.seen.wake.length === 1));
    await pause(5000);
    assert.equal(w.seen.wake.length, 1, "没满 15 秒不叫第二次");
    assert.ok(await until(() => w.seen.wake.length === 2, 600), "不等定时任务，自己补");
    const gap = w.seen.wokeAt[1] - w.seen.wokeAt[0];
    assert.ok(gap >= 14_900 && gap < 20_000, String(gap));
    await pause(20_000);
    assert.equal(w.seen.wake.length, 2, "连发三句一共只叫两次");
    const sent = Date.now();
    await w.say(t, "隔了二十秒");
    assert.ok(await until(() => w.seen.wake.length === 3));
    assert.ok(w.seen.wokeAt[2] - sent < 3000, "过了 15 秒的当场叫");
    const id = await w.idOf(t);
    for (const body of w.seen.wake) assert.deepEqual(JSON.parse(body), { conversation: id });
    assert.doesNotMatch(w.seen.wake.join(""), /多少钱|悄悄话|二十秒|secret|example\.com/);
    await w.mf.dispose();
  });

  test("两个会话各算各的", async () => {
    const w = await start(HOOK);
    const a = await w.open();
    const b = await w.open();
    await w.say(a, "一");
    await w.say(b, "二");
    assert.ok(await until(() => w.seen.wake.length === 2));
    assert.deepEqual(woke(w).sort(), [await w.idOf(a), await w.idOf(b)].sort());
    await w.mf.dispose();
  });

  test("叫失败的由定时任务补：隔够 15 秒才补，叫成以后不再补", async () => {
    const w = await start(HOOK, { wake: 500 });
    const t = await w.open();
    await w.say(t, "发完就走了");
    assert.ok(await until(async () => w.seen.wake.length === 1 && (await pendingOf(w)) === 1));
    await cron(w);
    await settle();
    assert.equal(w.seen.wake.length, 1, "没满 15 秒不补");
    await ago(w, 16);
    await cron(w);
    assert.ok(await until(() => w.seen.wake.length === 2));
    assert.ok(await until(async () => (await pendingOf(w)) === 1), "还是失败，记号还在");
    w.hook.status = 200;
    await ago(w, 16);
    await cron(w);
    assert.ok(await until(() => w.seen.wake.length === 3));
    await ago(w, 60);
    await cron(w);
    await settle();
    assert.equal(w.seen.wake.length, 3);
    assert.equal(await pendingOf(w), 0);
    await w.mf.dispose();
  });

  for (const [how, path] of [["标过处理", "/admin/done"], ["回过话", "/admin/reply"]]) {
    test(`${how}的不再补叫`, async () => {
      const w = await start(HOOK);
      const t = await w.open();
      await w.say(t, "一");
      await w.say(t, "二");
      assert.ok(await until(() => w.seen.wake.length === 1));
      await w.admin("POST", path, { body: { conversation: await w.idOf(t), upto: 999, text: "好" } });
      await pause(16_000); // 等着补的那一次到点了也不叫
      await cron(w);
      await settle();
      assert.equal(w.seen.wake.length, 1);
      await w.mf.dispose();
    });
  }

  test("全站每天有上限，数字从环境变量来；到了不叫，消息照收，第二天补", async () => {
    const w = await start({ ...HOOK, LIMIT_WAKE_PER_DAY: "2" });
    const tokens = [await w.open(), await w.open(), await w.open()];
    for (const t of tokens) assert.equal((await w.say(t, "嗨")).status, 200);
    assert.ok(await until(() => w.seen.wake.length === 2));
    await settle();
    await ago(w, 60);
    await cron(w);
    await settle();
    assert.equal(w.seen.wake.length, 2, "到了上限就不叫");
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM messages WHERE role = 'guest'")).n, 3);
    await w.db.prepare("DELETE FROM counters WHERE key = 'wake'").run(); // 当作到了第二天
    await ago(w, 60);
    await cron(w);
    assert.ok(await until(() => w.seen.wake.length === 3));
    assert.equal(woke(w)[2], await w.idOf(tokens[2]));
    await w.mf.dispose();
  });

  test("默认一天 300 次", async () => {
    const w = await start({ ...HOOK, LIMIT_SOURCE_STARTS_PER_DAY: "100" });
    const t = await w.open();
    await w.db.prepare("INSERT INTO counters VALUES (?1, 'wake', 299)").bind(new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)).run();
    await w.say(t, "第三百次");
    assert.ok(await until(() => w.seen.wake.length === 1));
    await w.say(await w.open(), "第三百零一次");
    await settle();
    assert.equal(w.seen.wake.length, 1);
    await w.mf.dispose();
  });

  test("没配叫醒网址：定时任务照跑，不占次数", async () => {
    const w = await start();
    await w.say(await w.open(), "嗨");
    await cron(w);
    assert.equal(w.seen.wake.length, 0);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM counters WHERE key = 'wake'")).n, 0);
    await w.mf.dispose();
  });
});

describe("来源记号要用不进库的密钥", () => {
  const start_ = (w, ip = "192.0.2.77") => w.call("POST", "/start", { ip, body: { email: "a@example.com" } });

  for (const [how, HASH] of [["没配", ""], ["太短", "short"]]) {
    test(`HASH_KEY ${how}：拒绝新开会话，日志写明缺它`, async () => {
      const w = await start({ HASH_KEY: HASH });
      const r = await start_(w);
      assert.equal(r.status, 503);
      assert.match(r.data.error, /半渡旅人/);
      assert.doesNotMatch(r.data.error, /HASH/);
      assert.equal((await w.row("SELECT COUNT(*) AS n FROM conversations")).n, 0);
      assert.ok(await until(() => w.seen.logs.join("").includes("缺 HASH_KEY")));
      await w.mf.dispose();
    });
  }

  test("同一天同一地址，密钥不同记号就不同；库里推不出来", async () => {
    const mark = async (w) => (await w.row("SELECT key FROM counters WHERE key LIKE 'source:%'")).key;
    const a = await start();
    assert.equal((await start_(a)).status, 200);
    const b = await start({ HASH_KEY: "another-hash-key-0123456789abcd" });
    const { day, salt } = await a.row("SELECT * FROM salts");
    await b.db.prepare("INSERT INTO salts VALUES (?1, ?2)").bind(day, salt).run();
    assert.equal((await start_(b)).status, 200);
    assert.notEqual(await mark(a), await mark(b));
    const { createHash, createHmac } = await import("node:crypto");
    const guesses = [
      createHash("sha256").update(`${salt}\n192.0.2.77`).digest("hex"),
      createHmac("sha256", `\n${salt}`).update("192.0.2.77").digest("hex"),
    ];
    for (const g of guesses) assert.notEqual(await mark(a), `source:${g}`);
    assert.equal(await mark(a), `source:${createHmac("sha256", `${HASH_KEY}\n${salt}`).update("192.0.2.77").digest("hex")}`);
    await a.mf.dispose();
    await b.mf.dispose();
  });
});
