// 把打包好的后端放进本地运行环境（miniflare 里的 workerd 和本地 D1），真发请求。不出网。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { FALLBACK, FULL, SCRIPTS } from "../src/replies.js";

const BUNDLE = readFileSync(new URL("../dist/index.js", import.meta.url), "utf8");
const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8")
  .replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const LIST = JSON.parse(readFileSync(new URL("../../edge/src/blocklist.json", import.meta.url), "utf8"));
const SITE = "https://bandu.studio";
const KEY = "test-admin-key-0123456789abcdef";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) MicroMessenger/8.0";

async function start(vars = {}, { wake = 200, resend = 200 } = {}) {
  const seen = { wake: [], mail: [], logs: [] };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: BUNDLE,
      compatibilityDate: "2026-12-01",
      cf: false,
      d1Databases: ["DB"],
      bindings: { ADMIN_KEY: KEY, ...vars },
      handleStructuredLogs({ message }) {
        seen.logs.push(message);
      },
      async outboundService(request) {
        const url = new URL(request.url);
        if (url.hostname === "wake.example.com") {
          seen.wake.push(await request.text());
          if (wake === "throw") throw new Error("down");
          return new Response("ok", { status: wake });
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
    const r = await call("POST", "/start", { body: { email, agree: true }, ip: `203.0.113.${n % 250}`, ...o });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.token;
  }
  const say = (token, text) => call("POST", "/send", { token, body: { text } });
  const poll = async (token, after = 0) => (await call("GET", `/poll?after=${after}`, { token })).data.messages;
  const row = async (sql) => (await db.prepare(sql).first());
  const idOf = async (token) => (await db.prepare("SELECT id FROM conversations WHERE token = ?1").bind(token).first()).id;
  return { mf, db, call, admin, open, say, poll, row, idOf, seen };
}

const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    if (check()) return true;
    await pause(30);
  }
  return false;
}

describe("给网页用的接口", () => {
  let w;
  before(async () => (w = await start({ LIMIT_SITE_PER_DAY: "1000" })));
  after(() => w.mf.dispose());

  test("start：没勾同意、邮箱不对、内容读不懂都拒", async () => {
    for (const body of [{ email: "a@example.com" }, { email: "a@example.com", agree: "true" }, { email: "a@example.com", agree: false }]) {
      const r = await w.call("POST", "/start", { body });
      assert.equal(r.status, 400);
      assert.match(r.data.error, /同意/);
    }
    for (const email of ["", "abc", "a@b", "a b@example.com", "a@example.com\nBcc: x@example.com", "<a@example.com>", 5, `${"a".repeat(250)}@example.com`]) {
      assert.equal((await w.call("POST", "/start", { body: { email, agree: true } })).status, 400, String(email));
    }
    for (const raw of ["", "not json", "[1]", "null"]) assert.equal((await w.call("POST", "/start", { raw })).status, 400, raw);
    assert.equal((await w.call("POST", "/start", { raw: "x".repeat(40_000) })).status, 413);
    assert.equal((await w.row("SELECT COUNT(*) AS n FROM conversations")).n, 0);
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
      const r = await w.call("POST", "/start", { origin, body: { email: "a@example.com", agree: true } });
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
    for (const [method, path] of [["GET", "/admin/new"], ["GET", "/admin/conversation?id=x"], ["POST", "/admin/reply"], ["POST", "/admin/delete"]]) {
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

  test("两分钟没来取过，回话时发纯文本邮件，带回页面的链接", async () => {
    const t = await w.open("away@example.com");
    await w.say(t, "你好");
    const id = await w.idOf(t);
    await w.db.prepare("UPDATE conversations SET polled_at = ?1 WHERE id = ?2").bind(Date.now() - 121_000, id).run();
    const r = await w.admin("POST", "/admin/reply", { body: { conversation: id, text: "<b>回你了</b>" } });
    assert.equal(r.data.mail, "发了");
    const m = w.seen.mail.at(-1);
    assert.deepEqual(m.to, ["away@example.com"]);
    assert.equal(m.auth, "Bearer re_test");
    assert.equal(m.from, "半渡旅人 <chat@example.com>");
    assert.match(m.subject, /半渡旅人/);
    assert.ok(m.text.includes("「半渡旅人」回你的") && m.text.includes("<b>回你了</b>"));
    assert.ok(m.text.includes(`${SITE}/contact/#c=${t}`));
    assert.equal(m.html, undefined);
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

  test("默认数：一个邮箱每天 20 条，一个来源每天开 5 次", async () => {
    const w = await start();
    const t = await w.open("many@example.com");
    const t2 = await w.open("many@example.com"); // 换会话也算同一个邮箱
    for (let i = 0; i < 20; i++) assert.equal((await w.say(i % 2 ? t : t2, `第${i}条`)).status, 200);
    limited(await w.say(t, "第21条"));
    await w.call("POST", "/forget", { token: t });
    limited(await w.say(await w.open("MANY@example.com"), "删了重来也不行"));

    const from = { ip: "192.0.2.9" };
    for (let i = 0; i < 5; i++) assert.equal((await w.call("POST", "/start", { ...from, body: { email: "x@example.com", agree: true } })).status, 200);
    limited(await w.call("POST", "/start", { ...from, body: { email: "y@example.com", agree: true } }));
    await w.mf.dispose();
  });

  test("数字从环境变量来，全站有上限；存的是加盐哈希", async () => {
    const w = await start({ LIMIT_EMAIL_PER_DAY: "2", LIMIT_SITE_PER_DAY: "3", LIMIT_SOURCE_STARTS_PER_DAY: "1" });
    const from = { ip: "192.0.2.44" };
    await w.open("a@example.com", from);
    limited(await w.call("POST", "/start", { ...from, body: { email: "a@example.com", agree: true } }));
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
      await w.mf.dispose();
    });
  }

  test("没配叫醒网址就跳过；没配邮件记一笔「没发」", async () => {
    const w = await start();
    const t = await w.open("nomail@example.com");
    await w.say(t, "嗨");
    const id = await w.idOf(t);
    await w.db.prepare("UPDATE conversations SET polled_at = 0").run();
    assert.equal((await w.admin("POST", "/admin/reply", { body: { conversation: id, text: "回你" } })).data.mail, "没发");
    assert.equal((await w.row("SELECT mail FROM messages WHERE role = 'us'")).mail, "没发");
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
