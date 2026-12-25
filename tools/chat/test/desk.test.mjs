// 回话页：拟稿、登录、发送、状态那一行、升级旧库。真发请求进 miniflare，不出网。
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { APP_JS } from "../src/desk-page.js";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const BUNDLE = read("../dist/index.js");
const statements = (sql) => sql.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean);
const SCHEMA = statements(read("../schema.sql"));
const UPGRADE = statements(read("../upgrade-desk.sql"));
/** 加回话页以前的表 */
const OLD = SCHEMA.filter((s) => !UPGRADE.includes(s));

const HOME = "https://chat.example.com";
const SITE = "https://bandu.studio";
const KEY = "test-admin-key-0123456789abcdef";
const STATUS = "test-status-key-0123456789abcde";
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)";
const MINUTE = 60_000;

async function start({ vars = {}, schema = SCHEMA, port, onWake } = {}) {
  const seen = { mail: [] };
  const hook = { resend: 200, delay: 0 };
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: BUNDLE,
      compatibilityDate: "2026-12-01",
      cf: false,
      ...(port !== undefined && { host: "127.0.0.1", port }),
      d1Databases: ["DB"],
      bindings: { ADMIN_KEY: KEY, HASH_KEY: "test-hash-key-0123456789abcdefg", STATUS_KEY: STATUS, RESEND_API_KEY: "re_test", MAIL_FROM: "chat@example.com", ...vars },
      async outboundService(request) {
        const { hostname } = new URL(request.url);
        if (hostname === "wake.example.com" && onWake) {
          onWake();
          return new Response("ok");
        }
        if (hostname !== "api.resend.com") return new Response("unexpected", { status: 500 });
        await new Promise((ok) => setTimeout(ok, hook.delay));
        seen.mail.push(await request.json());
        return new Response("{}", { status: hook.resend });
      },
    }),
  );
  const db = await mf.getD1Database("DB");
  for (const sql of schema) await db.prepare(sql).run();

  async function call(method, path, { body, headers = {}, origin = HOME, ip = "198.51.100.7", asn = 4134 } = {}) {
    const all = { "CF-Connecting-IP": ip, "User-Agent": UA, ...headers };
    if (origin) all.Origin = origin;
    const res = await mf.dispatchFetch(`${HOME}${path}`, { method, headers: all, cf: { asn }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  const admin = (method, path, body) => call(method, path, { body, origin: null, headers: { Authorization: `Bearer ${KEY}` } });
  let n = 0;
  /** 开一个会话，说几句话，返回客人凭证和会话号 */
  async function guest(email, ...says) {
    n += 1;
    const from = { origin: SITE, ip: `203.0.113.${n}` };
    const { token } = (await call("POST", "/start", { ...from, body: { email } })).data;
    const say = (text) => call("POST", "/send", { ...from, headers: { Authorization: `Bearer ${token}` }, body: { text } });
    for (const text of says) assert.equal((await say(text)).status, 200);
    const { id } = await db.prepare("SELECT id FROM conversations WHERE token = ?1").bind(token).first();
    const last = async () => (await db.prepare("SELECT MAX(seq) AS n FROM messages WHERE conversation_id = ?1").bind(id).first()).n ?? 0;
    return { token, id, say, last };
  }
  /** 登录一台设备 */
  async function device(ip = "198.51.100.7") {
    const { token } = (await admin("POST", "/admin/login", {})).data;
    const r = await call("POST", "/desk/api/login", { body: { token }, ip });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const headers = { Cookie: r.headers.get("Set-Cookie").split(";")[0] };
    return {
      headers,
      list: async () => (await call("GET", "/desk/api/list", { headers, origin: null })).data,
      send: (body) => call("POST", "/desk/api/send", { headers, body }),
      skip: (body) => call("POST", "/desk/api/skip", { headers, body }),
      phone: () => call("POST", "/desk/api/phone", { headers, body: {} }),
    };
  }
  const draft = async (g, text, extra = {}) => {
    const r = await admin("POST", "/admin/draft", { conversation: g.id, upto: await g.last(), kind: "价钱", text, ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  const all = async (sql) => (await db.prepare(sql).all()).results;
  /** 页面上点发送时带的东西：看到哪条、哪份稿子、框里的字 */
  const click = async (d, g, more = {}) => {
    const page = await d.list();
    const item = [...page.waiting, ...page.unseen].find((i) => i.conversation === g.id);
    return { conversation: g.id, draft: item.draft?.id ?? null, upto: item.messages.at(-1)?.seq ?? 0, text: item.draft?.text, subject: item.draft?.subject ?? "", ...more };
  };
  const ours = (g) => all(`SELECT text, mail FROM messages WHERE conversation_id = '${g.id}' AND role = 'us' ORDER BY seq`);
  const todo = (g) => all(`SELECT text FROM messages WHERE conversation_id = '${g.id}' AND role = 'guest' AND handled = 0 ORDER BY seq`).then((r) => r.map((m) => m.text));
  return { mf, db, call, admin, guest, device, draft, all, click, ours, todo, seen, hook };
}

describe("登录和页面", () => {
  let w;
  before(async () => (w = await start()));
  after(() => w.mf.dispose());

  test("页面带严的安全头；没登录拿不到任何数据", async () => {
    await w.guest("secret@example.com", "悄悄话");
    for (const path of ["/desk", "/desk/", "/desk/login", "/desk/app.js", "/desk/app.css"]) {
      const r = await w.call("GET", path, { origin: null });
      assert.equal(r.status, 200, path);
      const csp = r.headers.get("Content-Security-Policy");
      assert.match(csp, /default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.doesNotMatch(csp, /unsafe/);
      assert.equal(r.headers.get("X-Frame-Options"), "DENY");
      assert.match(r.headers.get("X-Robots-Tag"), /noindex/);
      assert.equal(r.headers.get("Cache-Control"), "no-store");
      assert.equal(r.headers.get("Access-Control-Allow-Origin"), null);
      assert.ok(!/悄悄话|secret/.test(r.data), path);
    }
    const page = (await w.call("GET", "/desk", { origin: null })).data;
    assert.ok(page.includes("<title>半渡网站留言</title>") && page.includes('content="noindex, nofollow"'));
    for (const headers of [{}, { Cookie: `__Host-desk=${"A".repeat(43)}` }, { Cookie: "__Host-desk=abc" }]) {
      for (const [method, path] of [["GET", "/desk/api/list"], ["POST", "/desk/api/send"], ["POST", "/desk/api/skip"], ["POST", "/desk/api/phone"]]) {
        const r = await w.call(method, path, { headers, body: method === "POST" ? {} : undefined });
        assert.deepEqual([r.status, r.data], [401, { error: "这台设备还没登录" }], path);
      }
    }
  });

  test("页面脚本能解析，不拼 HTML", () => {
    new Function(APP_JS);
    assert.doesNotMatch(APP_JS, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });

  test("一次性链接：打开不算用掉，点了才算，只能用一次，库里只存哈希", async () => {
    const { token } = (await w.admin("POST", "/admin/login", {})).data;
    assert.match(token, /^[\w-]{43}$/);
    await w.call("GET", "/desk/login", { origin: null });
    await w.call("GET", "/desk/login", { origin: null });
    const [a, b] = await Promise.all([1, 2].map(() => w.call("POST", "/desk/api/login", { body: { token } })));
    assert.deepEqual([a.status, b.status].sort(), [200, 401], "两处同时点，只有一处登得上");
    const set = (a.status === 200 ? a : b).headers.get("Set-Cookie");
    assert.match(set, /^__Host-desk=[\w-]{43}; Path=\/; Max-Age=15552000; HttpOnly; Secure; SameSite=Strict$/);
    const cookie = set.split(";")[0];
    assert.equal((await w.call("GET", "/desk/api/list", { headers: { Cookie: `other=1; ${cookie}` } })).status, 200);
    const stored = JSON.stringify([await w.all("SELECT * FROM desk_devices"), await w.all("SELECT * FROM desk_logins")]);
    assert.ok(!stored.includes(token) && !stored.includes(cookie.split("=")[1]));
    assert.equal((await w.call("POST", "/desk/api/login", { body: { token } })).status, 401);
  });

  test("链接 30 分钟过期；设备 180 天过期", async () => {
    const { token } = (await w.admin("POST", "/admin/login", {})).data;
    const { expires_at } = (await w.all("SELECT expires_at FROM desk_logins"))[0];
    assert.ok(Math.abs(expires_at - Date.now() - 30 * MINUTE) < MINUTE);
    await w.db.prepare("UPDATE desk_logins SET expires_at = ?1").bind(Date.now() - 1).run();
    assert.equal((await w.call("POST", "/desk/api/login", { body: { token } })).status, 401);
    const d = await w.device();
    await w.db.prepare("UPDATE desk_devices SET expires_at = ?1").bind(Date.now() - 1).run();
    assert.equal((await w.call("GET", "/desk/api/list", { headers: d.headers })).status, 401);
  });

  test("改数据的接口核 Origin", async () => {
    const d = await w.device();
    const { token } = (await w.admin("POST", "/admin/login", {})).data;
    for (const origin of [null, "null", SITE, "https://evil.example.com"]) {
      for (const path of ["/desk/api/login", "/desk/api/send", "/desk/api/skip", "/desk/api/phone"]) {
        assert.equal((await w.call("POST", path, { headers: d.headers, origin, body: { token } })).status, 403, `${path} ${origin}`);
      }
    }
    assert.equal((await w.call("POST", "/desk/api/login", { body: { token } })).status, 200, "上面那些没把链接用掉");
  });

  test("给手机登录：二维码里是一条新的链接，5 分钟有效", async () => {
    const d = await w.device();
    const r = await d.phone();
    assert.equal(r.status, 200);
    assert.match(r.data.url, /^https:\/\/chat\.example\.com\/desk\/login#[\w-]{43}$/);
    assert.ok(r.data.rows.length >= 21 && r.data.rows.every((row) => row.length === r.data.rows.length && /^[01]+$/.test(row)));
    const { expires_at } = (await w.all("SELECT MAX(expires_at) AS expires_at FROM desk_logins"))[0];
    assert.ok(Math.abs(expires_at - Date.now() - 5 * MINUTE) < MINUTE);
    assert.equal((await w.call("POST", "/desk/api/login", { body: { token: r.data.url.split("#")[1] } })).status, 200);
  });

  test("logout-all：设备全退出，没用过的链接也作废", async () => {
    const d = await w.device();
    const { token } = (await w.admin("POST", "/admin/login", {})).data;
    assert.equal((await w.admin("POST", "/admin/logout-all", {})).status, 200);
    assert.equal((await w.call("GET", "/desk/api/list", { headers: d.headers })).status, 401);
    assert.equal((await w.call("POST", "/desk/api/login", { body: { token } })).status, 401);
  });

  test("登录试太多次要限住，按来源算", async () => {
    const from = { ip: "192.0.2.200", body: { token: "A".repeat(43) } };
    for (let i = 0; i < 20; i++) assert.equal((await w.call("POST", "/desk/api/login", from)).status, 401);
    const { token } = (await w.admin("POST", "/admin/login", {})).data;
    assert.equal((await w.call("POST", "/desk/api/login", { ...from, body: { token } })).status, 429);
    assert.equal((await w.call("POST", "/desk/api/login", { ip: "192.0.2.201", body: { token } })).status, 200);
  });

  test("拉黑的那一层，/desk 和 /status 也过", async () => {
    for (const path of ["/desk", "/desk/api/list", `/status/${STATUS}.json`]) {
      const r = await w.call("GET", path, { asn: 399358 });
      assert.deepEqual([r.status, r.data], [403, "对方是邪恶的公司，禁止访问"], path);
    }
  });
});

describe("稿子和发送", () => {
  let w, d, other;
  before(async () => {
    w = await start();
    d = await w.device();
    other = await w.device("198.51.100.8");
  });
  after(() => w.mf.dispose());
  const waiting = (g) => d.list().then((p) => p.waiting.find((i) => i.conversation === g.id));
  const unseen = (g) => d.list().then((p) => p.unseen.find((i) => i.conversation === g.id));
  const statusOf = (g) => w.all(`SELECT status FROM drafts WHERE conversation_id = '${g.id}' ORDER BY id`).then((r) => r.map((x) => x.status));

  test("页面数据：邮箱打码，分得开等点头和还没看", async () => {
    const a = await w.guest("chen.li@qq.com", "多少钱？<img src=x onerror=alert(1)>");
    const b = await w.guest("lily@example.com", "在吗");
    await w.draft(a, "看画面多复杂。");
    const page = await d.list();
    assert.ok(!JSON.stringify(page).includes("chen.li@") && !JSON.stringify(page).includes("lily@"));
    const item = page.waiting.find((i) => i.conversation === a.id);
    assert.deepEqual([item.email, item.draft.kind, item.draft.text], ["ch***@qq.com", "价钱", "看画面多复杂。"]);
    assert.equal(item.messages[0].text, "多少钱？<img src=x onerror=alert(1)>");
    assert.ok(!page.unseen.some((i) => i.conversation === a.id));
    assert.ok(page.unseen.some((i) => i.conversation === b.id && i.draft === null));
  });

  test("一个会话只留一份等着的稿子", async () => {
    const g = await w.guest("a@example.com", "问一下");
    await w.draft(g, "旧的");
    await w.draft(g, "新的", { kind: "交期" });
    assert.deepEqual([(await waiting(g)).draft.text, await statusOf(g)], ["新的", ["等着"]]);
  });

  test("坏稿子不收", async () => {
    const g = await w.guest("a@example.com", "问一下");
    const good = { conversation: g.id, upto: 1, kind: "价钱", text: "好" };
    for (const bad of [{ kind: "别的" }, { upto: "1" }, { upto: -1 }, { text: " " }, { text: "字".repeat(5001) }, { kind: "寄信" }, { kind: "寄信", subject: "a\nb" }, { conversation: "nope" }]) {
      assert.ok([400, 404].includes((await w.admin("POST", "/admin/draft", { ...good, ...bad })).status), JSON.stringify(bad));
    }
    assert.deepEqual(await statusOf(g), []);
  });

  test("原样发记「发了」，改过记「改过再发」，页面上回的标「您回的」", async () => {
    const same = await w.guest("a@example.com", "一");
    const changed = await w.guest("b@example.com", "二");
    await w.draft(same, "第一行\r\n第二行");
    await w.draft(changed, "原稿");
    assert.equal((await d.send(await w.click(d, same))).status, 200);
    assert.equal((await d.send(await w.click(d, changed, { text: "改过的" }))).status, 200);
    assert.deepEqual([await statusOf(same), await statusOf(changed)], [["发了"], ["改过再发"]]);
    assert.deepEqual((await w.ours(changed)).map((m) => m.text), ["改过的"]);
    assert.deepEqual(await w.todo(changed), []);
    const cli = await w.guest("c@example.com", "三");
    await w.admin("POST", "/admin/reply", { conversation: cli.id, text: "春卷回的" });
    const { recent } = await d.list();
    assert.deepEqual(recent.filter((r) => ["改过的", "春卷回的"].includes(r.a)).map((r) => [r.q, r.a, r.you]), [["三", "春卷回的", false], ["二", "改过的", true]]);
    assert.ok(!recent.some((r) => r.a.includes("你好")), "当场回的不列");
  });

  test("超过 7 天的回话不列", async () => {
    const g = await w.guest("old@example.com", "很久以前");
    await w.admin("POST", "/admin/reply", { conversation: g.id, text: "很久以前的回话" });
    await w.db.prepare("UPDATE messages SET created_at = created_at - ?1 WHERE conversation_id = ?2").bind(8 * 1440 * MINUTE, g.id).run();
    assert.ok(!(await d.list()).recent.some((r) => r.a === "很久以前的回话"));
  });

  test("同一份稿子连点两次，只发一次", async () => {
    const g = await w.guest("a@example.com", "问价");
    await w.draft(g, "只该出现一次");
    const body = await w.click(d, g);
    const both = await Promise.all([d.send(body), d.send(body)]);
    assert.ok(both.some((r) => r.status === 200) && both.every((r) => [200, 409].includes(r.status)), JSON.stringify(both.map((r) => r.data)));
    assert.deepEqual((await d.send(body)).data, { ok: true, already: true });
    assert.equal((await w.ours(g)).length, 1);
  });

  test("两台设备同时点，只发一次：有稿子的和没稿子的", async () => {
    const a = await w.guest("a@example.com", "有稿子");
    const b = await w.guest("b@example.com", "没稿子");
    await w.draft(a, "稿");
    const one = await w.click(d, a);
    const two = await w.click(d, b, { text: "手写的" });
    for (const body of [one, two]) {
      const both = await Promise.all([d.send(body), other.send({ ...body, text: `${body.text}。另一台` })]);
      assert.ok(both.some((r) => r.status === 200), JSON.stringify(both.map((r) => r.data)));
    }
    assert.deepEqual([(await w.ours(a)).length, (await w.ours(b)).length], [1, 1]);
    const late = await other.send({ ...two, text: "晚到的另一段字" });
    assert.equal(late.status, 409);
    assert.match(late.data.error, /处理过了/);
  });

  test("寄信慢的时候同时点，只寄一封", async () => {
    const g = await w.guest("slow@example.com", "寄给我");
    await w.draft(g, "正文", { kind: "寄信", subject: "题" });
    const body = await w.click(d, g);
    const count = w.seen.mail.length;
    w.hook.delay = 800;
    const both = await Promise.all([d.send(body), other.send(body)]);
    w.hook.delay = 0;
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(w.seen.mail.length, count + 1);
    assert.deepEqual((await w.ours(g)).map((m) => m.mail), ["跟进信"]);
    assert.deepEqual(await w.todo(g), []);
    assert.deepEqual(await w.all("SELECT * FROM desk_locks"), []);
  });

  test("信没寄成：稿子还等着，什么都不存", async () => {
    const g = await w.guest("fail@example.com", "寄给我");
    await w.draft(g, "正文", { kind: "寄信", subject: "题" });
    const body = await w.click(d, g);
    w.hook.resend = 500;
    const r = await d.send(body);
    w.hook.resend = 200;
    assert.equal(r.status, 502);
    assert.match(r.data.error, /没寄成/);
    assert.deepEqual([await statusOf(g), await w.ours(g), await w.todo(g)], [["等着"], [], ["寄给我"]]);
    assert.equal((await d.send({ ...body, subject: "新题" })).status, 200, "放开了，能再点");
    assert.deepEqual([w.seen.mail.at(-1).subject, await statusOf(g)], ["新题", ["改过再发"]]);
  });

  test("拟稿以后客人又说了话：只把页面上看得到的标成处理过", async () => {
    const g = await w.guest("a@example.com", "第一句");
    await w.draft(g, "回第一句");
    await g.say("第二句");
    const item = await waiting(g);
    assert.equal(item.messages.filter((m) => m.role === "guest" && m.seq > item.draft.upto).length, 1);
    const body = await w.click(d, g);
    await g.say("页面还没取到的第三句");
    assert.equal((await d.send(body)).status, 200);
    assert.deepEqual(await w.todo(g), ["页面还没取到的第三句"]);
    assert.ok(await unseen(g), "后来的那句回到还没看的那一段");
  });

  test("稿子换过了：旧页面发不出去", async () => {
    const g = await w.guest("a@example.com", "问");
    await w.draft(g, "旧稿");
    const body = await w.click(d, g);
    await w.draft(g, "新稿");
    const r = await d.send(body);
    assert.equal(r.status, 409);
    assert.match(r.data.error, /换过/);
    assert.deepEqual([await w.ours(g), (await waiting(g)).draft.text], [[], "新稿"]);
  });

  test("页面开着时春卷拟了稿、或直接回了，旧页面不重复发", async () => {
    const a = await w.guest("a@example.com", "问甲");
    const typed = await w.click(d, a, { text: "手写" });
    await w.draft(a, "刚拟的");
    assert.match((await d.send(typed)).data.error, /刚拟了稿子/);
    const b = await w.guest("b@example.com", "问乙");
    const early = await w.click(d, b, { text: "手写" });
    await w.admin("POST", "/admin/reply", { conversation: b.id, upto: early.upto, text: "春卷先回了" });
    assert.equal((await d.send(early)).status, 409);
    assert.deepEqual([await w.ours(a), (await w.ours(b)).length], [[], 1]);
  });

  test("不回：标成处理过，客人那边一个字不多", async () => {
    const g = await w.guest("a@example.com", "广告");
    await w.draft(g, "稿");
    const body = await w.click(d, g);
    assert.equal((await d.skip(body)).status, 200);
    assert.deepEqual((await other.skip(body)).data, { ok: true, already: true });
    assert.equal((await d.send(body)).status, 409);
    assert.deepEqual([await statusOf(g), await w.ours(g), await w.todo(g)], [["不回"], [], []]);
    const bare = await w.guest("b@example.com", "也是广告");
    assert.equal((await d.skip(await w.click(d, bare))).status, 200);
    assert.deepEqual(await w.todo(bare), []);
  });

  test("直接 reply 或 done，等着的稿子跟着收掉；mail 不动它", async () => {
    const a = await w.guest("a@example.com", "甲");
    const b = await w.guest("b@example.com", "乙");
    const c = await w.guest("c@example.com", "丙");
    for (const g of [a, b, c]) await w.draft(g, "稿");
    await w.admin("POST", "/admin/reply", { conversation: a.id, text: "直接回" });
    await w.admin("POST", "/admin/done", { conversation: b.id, upto: await b.last() });
    await w.admin("POST", "/admin/mail", { conversation: c.id, subject: "题", text: "文" });
    assert.deepEqual([await statusOf(a), await statusOf(b), await statusOf(c)], [[], [], ["等着"]]);
  });

  test("drafts 只列会话号、类别、状态和时间；删会话稿子跟着删", async () => {
    const g = await w.guest("list@example.com", "问");
    await w.draft(g, "稿子内容");
    const { drafts } = (await w.admin("GET", "/admin/drafts")).data;
    assert.deepEqual(Object.keys(drafts[0]).sort(), ["at", "conversation", "kind", "status"]);
    assert.ok(!JSON.stringify(drafts).includes("稿子内容"));
    await w.admin("POST", "/admin/delete", { conversation: g.id });
    assert.deepEqual(await statusOf(g), []);
  });
});

describe("拟过稿的话不再列、不再叫", () => {
  let w, hooks = 0;
  const cron = async () => (await w.mf.getWorker()).scheduled({ cron: "*/10 * * * *" });
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const until = async (check) => {
    for (let i = 0; i < 200; i++) {
      if (await check()) return true;
      await pause(30);
    }
    return false;
  };
  before(async () => (w = await start({ vars: { WAKE_URL: "https://wake.example.com/hook" }, onWake: () => (hooks += 1) })));
  after(() => w.mf.dispose());
  const pending = async () => (await w.admin("GET", "/admin/pending")).data.seq;
  const listed = async (g) => (await w.admin("GET", "/admin/new")).data.conversations.find((c) => c.conversation === g.id)?.messages.map((m) => m.text);
  /** 当作这个会话还欠着一次叫醒，离上次也够久了 */
  const owe = (g) => w.db.prepare("UPDATE conversations SET wake_pending = 1, woke_at = 0 WHERE id = ?1").bind(g.id).run();
  const reset = () => w.db.prepare("UPDATE messages SET handled = 1").run();

  test("new 和 pending：稿子拟到的不列，之后说的照列；稿子收掉前的不受影响", async () => {
    await reset();
    const g = await w.guest("a@example.com", "第一句", "第二句");
    const upto = await g.last();
    assert.deepEqual(await listed(g), ["第一句", "第二句"]);
    await w.draft(g, "稿");
    assert.equal(await listed(g), undefined);
    assert.equal(await pending(), 0);
    await g.say("第三句");
    assert.deepEqual(await listed(g), ["第三句"]);
    assert.ok((await pending()) > upto);
  });

  test("只拟到一半：后面的那句照列", async () => {
    await reset();
    const g = await w.guest("b@example.com", "前一句");
    const upto = await g.last();
    await g.say("后一句");
    await w.draft(g, "稿", { upto });
    assert.deepEqual(await listed(g), ["后一句"]);
  });

  test("看到第几条给大了，也挡不住以后来的话", async () => {
    await reset();
    const g = await w.guest("c@example.com", "问");
    await w.draft(g, "稿", { upto: 999999 });
    assert.equal(await listed(g), undefined);
    await g.say("又问");
    assert.deepEqual(await listed(g), ["又问"]);
  });

  test("叫醒和定时补叫：拟过稿的不叫，之后又说了照叫", async () => {
    await reset();
    const g = await w.guest("d@example.com", "问");
    assert.ok(await until(() => hooks > 0));
    await pause(500);
    await w.db.prepare("UPDATE conversations SET wake_pending = 0").run();
    await w.draft(g, "稿");
    await owe(g);
    const count = hooks;
    await cron();
    await pause(500);
    assert.equal(hooks, count, "拟过稿的不补叫");
    await w.db.prepare("UPDATE conversations SET woke_at = 0 WHERE id = ?1").bind(g.id).run();
    await g.say("稿子以后的话");
    assert.ok(await until(() => hooks === count + 1), "当场叫");
    await pause(300);
    await owe(g);
    await cron();
    assert.ok(await until(() => hooks === count + 2), "定时补叫");
  });
});

describe("给状态页的一行", () => {
  let w;
  before(async () => (w = await start()));
  after(() => w.mf.dispose());
  const get = async (key = STATUS) => w.call("GET", `/status/${key}.json`, { origin: null });
  const age = (g, minutes) => w.db.prepare("UPDATE messages SET created_at = ?1 WHERE conversation_id = ?2 AND role = 'guest'").bind(Date.now() - minutes * MINUTE, g.id).run();

  test("钥匙不对、没配、太短都回 404", async () => {
    for (const key of ["", "x", `${STATUS}x`, STATUS.slice(1)]) assert.equal((await get(key)).status, 404, key);
    for (const STATUS_KEY of ["", "short"]) {
      const bare = await start({ vars: { STATUS_KEY } });
      assert.equal((await bare.call("GET", `/status/${STATUS_KEY || STATUS}.json`)).status, 404);
      await bare.mf.dispose();
    }
  });

  test("ok、warn、bad，只有条数和时间", async () => {
    const read = async () => {
      const r = (await get()).data;
      assert.deepEqual(Object.keys(r.data), ["waiting_count", "oldest_waiting_at"], "data 里只有这两样");
      assert.ok(Number.isInteger(r.data.waiting_count) && r.data.waiting_count >= 0);
      return r;
    };
    const near = (iso, minutes) => {
      assert.match(iso, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+08:00$/);
      assert.ok(Math.abs(Date.parse(iso) - (Date.now() - minutes * MINUTE)) < MINUTE, iso);
    };
    const zero = await read();
    assert.deepEqual(
      [zero.block, zero.state, zero.headline, zero.data, zero.summary, zero.problems, zero.detail_url],
      ["inbox", "ok", "没有等您回的", { waiting_count: 0, oldest_waiting_at: null }, [], [], `${HOME}/desk`],
    );
    near(zero.updated_at, 0);

    const a = await w.guest("secret@example.com", "悄悄话一");
    await age(a, 9);
    assert.deepEqual((await read()).data, { waiting_count: 0, oldest_waiting_at: null }, "没稿子、没满 10 分钟的不算");
    await age(a, 11);
    let now = await read();
    assert.deepEqual([now.state, now.headline, now.data.waiting_count, now.problems], ["warn", "1 条等您回，最久的等了 11 分钟", 1, []]);
    near(now.data.oldest_waiting_at, 11);

    await age(a, 2);
    await w.draft(a, "稿子里的话");
    now = await read();
    assert.deepEqual([now.state, now.headline, now.data.waiting_count], ["warn", "1 条等您回，最久的等了 2 分钟", 1], "有稿子的不看几分钟");
    near(now.data.oldest_waiting_at, 2);

    const b = await w.guest("b@example.com", "悄悄话二", "悄悄话三");
    await age(b, 61);
    now = await read();
    assert.equal(now.state, "bad");
    assert.equal(now.data.waiting_count, 2, "数会话，不数句数");
    near(now.data.oldest_waiting_at, 61);
    assert.equal(now.problems.length, 1);
    const [problem] = now.problems;
    assert.deepEqual(Object.keys(problem), ["title", "detail", "since", "link"]);
    assert.deepEqual([problem.title, problem.detail, problem.link], ["客人的话没人看", "1 条客人的话满 60 分钟，春卷还没看", `${HOME}/desk`]);
    near(problem.since, 61);
    assert.equal(now.headline, "2 条等您回，最久的等了 1 小时。其中 1 条客人的话满 60 分钟，春卷还没看");
    assert.ok(!/悄悄话|稿子里|secret|@|\*\*\*/.test(JSON.stringify(now)));
    assert.ok(!JSON.stringify(now).includes(a.id) && !JSON.stringify(now).includes(b.id));
  });
});

describe("旧库升级", () => {
  test("升级那一份就是 schema.sql 里新加的部分，只建不删", () => {
    assert.ok(UPGRADE.every((s) => SCHEMA.includes(s)));
    assert.ok(UPGRADE.every((s) => /^CREATE (TABLE|UNIQUE INDEX|INDEX) IF NOT EXISTS /.test(s)));
    assert.equal(OLD.length + UPGRADE.length, SCHEMA.length);
  });

  test("旧表里有数据，跑两遍升级，原来的话都在，能拟稿能发", async () => {
    const w = await start({ schema: OLD });
    const g = await w.guest("old@example.com", "升级以前说的话");
    const before = await w.all("SELECT * FROM messages ORDER BY seq");
    for (const sql of [...UPGRADE, ...UPGRADE]) await w.db.prepare(sql).run();
    assert.deepEqual(await w.all("SELECT * FROM messages ORDER BY seq"), before);
    const d = await w.device();
    await w.draft(g, "升级以后回的");
    assert.equal((await d.send(await w.click(d, g))).status, 200);
    await (await w.mf.getWorker()).scheduled({ cron: "*/10 * * * *" });
    await w.mf.dispose();
  });
});

describe("命令行：拟稿和登录，连真后端", () => {
  let w, home, url;
  const SCRIPT = fileURLToPath(new URL("../admin.mjs", import.meta.url));
  const run = (...args) =>
    new Promise((ok) => execFile(process.execPath, [SCRIPT, ...args], { env: { ...process.env, HOME: home } }, (error, stdout, stderr) => ok({ code: error?.code ?? 0, stdout, stderr })));

  before(async () => {
    w = await start({ port: 0 });
    url = `http://127.0.0.1:${(await w.mf.ready).port}`;
    home = mkdtempSync(join(tmpdir(), "bandu-desk-home-"));
    mkdirSync(join(home, ".config", "bandu-chat"), { recursive: true });
    const env = join(home, ".config", "bandu-chat", "env");
    writeFileSync(env, `BANDU_CHAT_URL=${url}\nBANDU_CHAT_KEY=${KEY}\n`);
    chmodSync(env, 0o600);
  });
  after(async () => {
    await w.mf.dispose();
    rmSync(home, { recursive: true, force: true });
  });

  test("draft、drafts、login、logout-all", async () => {
    const g = await w.guest("cli@example.com", "问价");
    const file = join(home, "draft.txt");
    assert.match((await run("drafts")).stdout, /没有稿子/);
    writeFileSync(file, "稿子内容\n");
    assert.match((await run("draft", g.id, "1", "价钱", file)).stdout, /稿子存好了/);
    writeFileSync(file, "信的标题\n\n信的正文\n");
    assert.match((await run("draft", g.id, "1", "寄信", file)).stdout, /稿子存好了/);
    assert.deepEqual(await w.all("SELECT kind, subject, text FROM drafts"), [{ kind: "寄信", subject: "信的标题", text: "信的正文" }]);
    const listed = (await run("drafts")).stdout;
    assert.match(listed, new RegExp(`^会话 ${g.id}  寄信  等着  `));
    assert.ok(!/信的|稿子内容|cli@/.test(listed));
    for (const args of [["draft"], ["draft", g.id, "1", "别的", file], ["draft", g.id, "x", "价钱", file], ["draft", g.id, "1", "价钱", "没有的文件"]]) {
      assert.equal((await run(...args)).code, 1, args.join(" "));
    }
    writeFileSync(file, "只有一行");
    assert.match((await run("draft", g.id, "1", "寄信", file)).stderr, /正文空着/);

    const link = (await run("login")).stdout;
    assert.match(link, new RegExp(`${url}/desk/login#[\\w-]{43}\\n`));
    assert.match((await run("logout-all")).stdout, /都退出了/);
    assert.equal((await w.all("SELECT * FROM desk_logins")).length, 0);
  });
});
