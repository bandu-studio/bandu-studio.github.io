// 回话页的网页、样式和脚本。跟后端打在一起发出去，不另外托管。
// 客人的话是陌生人写的：脚本里只用 textContent 放字，不拼 HTML，也不把网址变成链接。
// APP_JS 是 String.raw 里的文字，里面不能出现反引号和 ${。

const shell = (inner) => `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="robots" content="noindex, nofollow">
<title>半渡网站留言</title>
<link rel="stylesheet" href="/desk/app.css">
<script src="/desk/app.js" defer></script>
</head>
<body>
<main class="shell">
<h1>半渡网站留言</h1>
${inner}
</main>
</body>
</html>
`;

// 用户名框是给浏览器记密码用的，不显示。method="post"：脚本万一没跑，密码也不会跑到网址里
const USER = `<input type="text" name="username" autocomplete="username" value="半渡" readonly hidden>`;
const box = (id, autocomplete, label) =>
  `<label for="${id}">${label}</label><input type="password" id="${id}" name="${id}" autocomplete="${autocomplete}" autocapitalize="off">`;

export const PAGE = shell(`<p id="note" class="note" role="status"></p>
<form id="gate" method="post" hidden>
  ${USER}
  <input type="password" id="password" name="password" autocomplete="current-password" autocapitalize="off" aria-label="密码">
  <div class="actions"><button type="button" class="quiet reveal">显示</button><button type="submit" class="primary">登录</button></div>
</form>
<form id="set" method="post" hidden>
  ${USER}
  ${box("first", "new-password", "新密码，8 到 200 位")}
  ${box("second", "new-password", "再输一遍")}
  <div class="actions"><button type="button" class="quiet reveal">显示</button><button type="submit" class="primary">存好</button></div>
</form>
<div id="desk" hidden>
  <section id="waiting"><h2><span>等您点头</span><span class="count"></span></h2><div class="cards"></div></section>
  <section id="unseen"><h2><span>春卷还没看的</span><span class="count"></span></h2><div class="cards"></div></section>
  <section id="orphans" hidden><h2><span>没发出去的字</span></h2><div class="cards"></div></section>
  <section id="recent"><h2><span>春卷自己回过的</span><span class="count"></span></h2><div class="list"></div></section>
</div>`);

export const APP_CSS = `:root {
  color-scheme: light dark;
  --bg: #F6F5F1; --surface: #FFFFFF; --subtle: #F9F8F4; --muted-bg: #EFECE5;
  --border: #E5E3DC; --border-soft: #EFECE6;
  --ink: #17191E; --ink-2: #4B5260; --muted: #78808F;
  --accent: #1D4E7A; --accent-soft: #EBF3FA; --on-accent: #FFFFFF;
  --ok-ink: #156B41; --ok-bg: #E8F6EE;
  --warn-ink: #8C5305; --warn-bg: #FDF3E1; --warn-border: #F2D7A4;
  --bad-ink: #A32431; --bad-bg: #FCEBEC;
  --neutral-ink: #4F5A6B; --neutral-bg: #EEF1F5;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #121417; --surface: #1A1D22; --subtle: #20242B; --muted-bg: #272C35;
    --border: #2B303A; --border-soft: #232830;
    --ink: #ECEEF2; --ink-2: #B2B8C5; --muted: #848C9B;
    --accent: #7AB4EA; --accent-soft: rgba(122, 180, 234, 0.14); --on-accent: #121417;
    --ok-ink: #74DFA8; --ok-bg: rgba(52, 199, 123, 0.14);
    --warn-ink: #F5C370; --warn-bg: rgba(232, 159, 44, 0.15); --warn-border: rgba(232, 159, 44, 0.30);
    --bad-ink: #F78E98; --bad-bg: rgba(235, 90, 104, 0.15);
    --neutral-ink: #B3BDCC; --neutral-bg: rgba(139, 151, 170, 0.15);
  }
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
html { -webkit-text-size-adjust: 100%; background: var(--bg); }
body { margin: 0; background: var(--bg); color: var(--ink); font-size: 15px; line-height: 1.6;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, sans-serif; }
.shell { max-width: 680px; margin: 0 auto;
  padding: calc(16px + env(safe-area-inset-top, 0px)) calc(14px + env(safe-area-inset-right, 0px)) calc(40px + env(safe-area-inset-bottom, 0px)) calc(14px + env(safe-area-inset-left, 0px)); }
h1 { margin: 0 0 8px; font-size: 22px; font-weight: 650; }
h2 { display: flex; justify-content: space-between; margin: 22px 4px 8px; font-size: 13px; font-weight: 650; color: var(--muted); }
.note { margin: 0 4px 8px; color: var(--ink-2); }
.note:empty { display: none; }
.card, .list { background: var(--surface); border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 1px 2px rgba(23, 25, 30, 0.035); }
.card { padding: 14px; margin-bottom: 12px; }
.empty { margin: 0; padding: 12px 14px; color: var(--muted); }
.head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; margin-bottom: 10px; }
.tag { padding: 0 9px; border-radius: 8px; font-size: 12.5px; font-weight: 650; background: var(--neutral-bg); color: var(--neutral-ink); }
.tag.price { background: var(--bad-bg); color: var(--bad-ink); }
.tag.soon { background: var(--warn-bg); color: var(--warn-ink); }
.tag.letter { background: var(--accent-soft); color: var(--accent); }
.meta { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.thread { display: flex; flex-direction: column; gap: 8px; margin-bottom: 10px; }
.said { display: flex; flex-direction: column; align-items: flex-start; max-width: 85%; }
.said.ours { align-self: flex-end; align-items: flex-end; }
.bubble { padding: 7px 13px; border-radius: 14px 14px 14px 4px; background: var(--muted-bg); white-space: pre-wrap; overflow-wrap: anywhere; }
.ours .bubble { border-radius: 14px 14px 4px 14px; background: var(--accent); color: var(--on-accent); }
.when { font-size: 11.5px; color: var(--muted); }
.more { align-self: center; border: 0; background: none; color: var(--accent); font: inherit; font-size: 13px; cursor: pointer; min-height: 32px; }
.later, .warning { margin: 0 0 8px; padding: 6px 10px; border-radius: 10px; background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-border); font-size: 13px; }
.hint { margin: 0 0 4px; font-size: 13px; color: var(--muted); }
input, textarea { display: block; width: 100%; margin-bottom: 10px; padding: 10px 12px; font: inherit; font-size: 16px; color: var(--ink);
  background: var(--subtle); border: 1px solid var(--border); border-radius: 10px; }
textarea { min-height: 78px; resize: vertical; }
input:read-only, textarea:read-only { color: var(--muted); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.actions { display: flex; gap: 10px; }
button.primary, button.quiet { min-height: 44px; padding: 0 18px; border-radius: 10px; font: inherit; font-weight: 600; cursor: pointer; }
button.primary { flex: 1; border: 1px solid var(--accent); background: var(--accent); color: var(--on-accent); }
button.quiet { border: 1px solid var(--border); background: var(--surface); color: var(--ink); }
button:disabled { cursor: default; border-color: var(--border) !important; background: var(--muted-bg) !important; color: var(--muted) !important; }
.card.leaving { background: var(--muted-bg); }
.card.leaving > :not(.undo) { opacity: 0.45; }
.undo { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.undo span { font-weight: 600; color: var(--ink-2); }
.result { margin: 8px 0 0; font-size: 13px; color: var(--ok-ink); }
.result.failed { color: var(--bad-ink); }
.result:empty { display: none; }
.choices { display: flex; gap: 8px; margin-bottom: 8px; }
.item { padding: 11px 14px; border-top: 1px solid var(--border-soft); }
.item:first-child { border-top: 0; }
.q, .a, .kept { white-space: pre-wrap; overflow-wrap: anywhere; }
.a { margin-top: 2px; font-size: 13px; color: var(--muted); }
.you { margin-right: 6px; padding: 0 7px; border-radius: 6px; font-size: 12px; font-weight: 650; background: var(--ok-bg); color: var(--ok-ink); }
.kept { margin: 0 0 10px; }
label { display: block; margin: 8px 4px 4px; font-size: 13px; color: var(--muted); }
form .actions { margin-top: 4px; }
`;

export const APP_JS = String.raw`"use strict";
(function () {
  var TITLE = "半渡网站留言";
  var SHOWN = 3; // 每条往来默认露最近几句
  var HOLD = 5000; // 点了「不回」，过这么久才发出去，中间能撤回
  var $ = function (s, root) { return (root || document).querySelector(s); };
  var note = $("#note");

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function button(cls, text, click) {
    var node = el("button", cls, text);
    node.type = "button";
    node.addEventListener("click", click);
    return node;
  }

  function api(method, path, body) {
    var options = { method: method, credentials: "same-origin", cache: "no-store" };
    if (body) { options.headers = { "Content-Type": "application/json" }; options.body = JSON.stringify(body); }
    if (window.AbortSignal && AbortSignal.timeout) options.signal = AbortSignal.timeout(25000);
    return fetch("/desk/api/" + path, options).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.ok) return data;
        var error = new Error(data.error || "后端回了 " + res.status);
        error.status = res.status;
        error.password = data.password;
        throw error;
      });
    }, function () { throw new Error("连不上后端。您的字还在，过一会儿再试。"); });
  }

  /* ---------- 没发出去的字存在这台设备上 ---------- */
  var KEY = "desk-edit:";
  var memory = {};
  function saved(id) {
    try { return JSON.parse(localStorage.getItem(KEY + id)) || null; } catch (e) { return memory[id] || null; }
  }
  function keep(id, value) {
    if (value) memory[id] = value; else delete memory[id];
    try {
      if (value) localStorage.setItem(KEY + id, JSON.stringify(value)); else localStorage.removeItem(KEY + id);
    } catch (e) {}
  }
  function allSaved() {
    var ids = Object.keys(memory);
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k.indexOf(KEY) === 0 && ids.indexOf(k.slice(KEY.length)) < 0) ids.push(k.slice(KEY.length));
      }
    } catch (e) {}
    return ids;
  }

  /* ---------- 时间 ---------- */
  var now = Date.now();
  function ago(ms) {
    var minutes = Math.floor((now - ms) / 60000);
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return minutes + " 分钟前";
    if (minutes < 1440) return Math.floor(minutes / 60) + " 小时前";
    return Math.floor(minutes / 1440) + " 天前";
  }
  var zone = { timeZone: "Asia/Shanghai" };
  function clock(ms) {
    var date = new Date(ms);
    var time = date.toLocaleTimeString("zh-CN", { timeZone: zone.timeZone, hour: "2-digit", minute: "2-digit", hour12: false });
    var day = function (d) { return d.toLocaleDateString("zh-CN", { timeZone: zone.timeZone, month: "long", day: "numeric" }); };
    return day(date) === day(new Date(now)) ? time : day(date) + " " + time;
  }

  /* ---------- 卡片。一个会话一张，刷新时只改里面变了的地方，不动正在打字的框 ---------- */
  var cards = new Map();
  var TAGS = { "价钱": "price", "接不接": "soon", "交期": "soon", "见面": "soon", "寄信": "letter", "拿不准": "" };
  var WHO = { auto: "当场回的", us: "春卷回的" };

  function makeCard(id) {
    var c = { id: id, node: el("article", "card"), open: false, held: null, busy: false, done: false, shown: null, item: null };
    c.node.dataset.conversation = id;
    var head = el("div", "head");
    c.tag = el("span", "tag");
    c.meta = el("span", "meta");
    head.append(c.tag, c.meta);
    c.thread = el("div", "thread");
    c.later = el("p", "later");
    c.warning = el("div", "warning");
    c.warningText = el("p", "");
    c.choices = el("div", "choices");
    c.choices.append(
      button("quiet", "看新稿", function () { keep(id, null); fill(c, c.item.draft); paint(c, c.item); }),
      button("quiet", "留着我改的", function () { c.shown = c.item.draft; remember(c); paint(c, c.item); })
    );
    c.warning.append(c.warningText, c.choices);
    c.hint = el("p", "hint");
    c.subject = el("input");
    c.subject.type = "text";
    c.subject.maxLength = 60;
    c.subject.setAttribute("aria-label", "信的标题");
    c.text = el("textarea");
    c.text.maxLength = 5000;
    c.text.setAttribute("aria-label", "回话");
    var typed = function () { grow(c.text); remember(c); };
    c.text.addEventListener("input", typed);
    c.subject.addEventListener("input", typed);
    var actions = c.actions = el("div", "actions");
    c.send = button("primary", "发送", function () { act(c, "send"); });
    c.skip = button("quiet", "不回", function () { act(c, "skip"); });
    actions.append(c.send, c.skip);
    c.undo = el("div", "undo");
    c.undo.hidden = true;
    c.undo.setAttribute("role", "status");
    c.undo.append(el("span", "", "5 秒后标成不回"), button("quiet", "撤回", function () { unhold(c); }));
    c.result = el("p", "result");
    c.result.setAttribute("role", "status");
    c.node.append(head, c.thread, c.later, c.warning, c.hint, c.subject, c.text, actions, c.undo, c.result);
    return c;
  }

  function grow(area) {
    area.style.height = "auto";
    if (area.scrollHeight) area.style.height = area.scrollHeight + 2 + "px";
  }

  /* 把稿子放进框里。draft 为空就是空框 */
  function fill(c, draft) {
    c.shown = draft;
    c.subject.value = draft && draft.subject || "";
    c.text.value = draft ? draft.text : "";
  }

  function remember(c) {
    var original = c.shown ? c.shown.text : "";
    var title = c.shown && c.shown.subject || "";
    if (c.text.value === original && c.subject.value === title) keep(c.id, null);
    else keep(c.id, { text: c.text.value, subject: c.subject.value, draft: c.shown && c.shown.id, email: c.item.email });
  }

  function paintThread(c) {
    var messages = c.item.messages;
    var stamp = JSON.stringify([c.open, messages.map(function (m) { return m.seq; }), messages.map(function (m) { return clock(m.at); })]);
    if (c.stamp === stamp) return;
    c.stamp = stamp;
    c.thread.textContent = "";
    var hidden = messages.length - SHOWN;
    if (hidden > 0) {
      c.thread.append(button("more", c.open ? "收起前面的" : "展开前面 " + hidden + " 句", function () { c.open = !c.open; paintThread(c); }));
    }
    (c.open ? messages : messages.slice(-SHOWN)).forEach(function (m) {
      var said = el("div", m.role === "guest" ? "said theirs" : "said ours");
      var who = m.role === "guest" ? "" : (m.you ? "您回的" : WHO[m.role]) + " · ";
      said.append(el("div", "bubble", m.text), el("div", "when", who + clock(m.at)));
      c.thread.append(said);
    });
  }

  function paint(c, item) {
    c.item = item;
    var draft = item.draft;
    var edit = saved(c.id);
    var focused = document.activeElement === c.text || document.activeElement === c.subject;

    c.tag.hidden = !draft;
    if (draft) { c.tag.textContent = draft.kind; c.tag.className = "tag " + TAGS[draft.kind]; }
    c.meta.textContent = item.email + " · 网站小窗 · " + ago(item.since);
    paintThread(c);

    var later = draft ? item.messages.filter(function (m) { return m.role === "guest" && m.seq > draft.upto; }).length : 0;
    c.later.hidden = !later;
    c.later.textContent = "拟稿以后，客人又说了 " + later + " 句";

    if (c.held || c.busy || c.done) return; /* 等着撤回的卡片，刷新不碰它 */
    var latest = draft && draft.id;
    if (c.shown === null && c.filled === undefined) {
      /* 第一次画：有没发出去的字就放回来 */
      c.filled = true;
      fill(c, draft);
      if (edit) {
        c.text.value = edit.text;
        c.subject.value = edit.subject || "";
        if (edit.draft !== latest) c.shown = { id: edit.draft, text: "", subject: "", kind: draft && draft.kind };
      }
    } else if ((c.shown && c.shown.id) !== latest && !edit && !focused) {
      fill(c, draft);
    } else if ((c.shown && c.shown.id) === latest) {
      c.shown = draft;
    }

    var stale = (c.shown && c.shown.id || null) !== (latest || null);
    c.warning.hidden = !stale;
    c.warningText.textContent = draft ? "春卷换了一份新稿。框里还是原来的字。" : "原来的稿子收掉了。您改的字还在。";
    c.choices.hidden = !draft;

    var isLetter = Boolean(draft && draft.kind === "寄信");
    c.subject.hidden = !isLetter;
    c.hint.textContent = !draft ? "直接写了发：" : isLetter ? "春卷拟的信，发到客人邮箱。点一下就能改：" : "春卷拟的，点一下就能改：";
    grow(c.text);
  }

  function lock(c, on) {
    c.send.disabled = on;
    c.skip.disabled = on;
    c.text.readOnly = on;
    c.subject.readOnly = on;
  }

  function act(c, what) {
    if (c.held || c.busy || c.done) return;
    var messages = c.item.messages;
    var body = {
      conversation: c.id,
      draft: c.item.draft && c.shown ? c.shown.id : null,
      upto: lastSeq(messages)
    };
    if (what === "send") {
      body.text = c.text.value;
      body.subject = c.subject.value;
      if (!body.text.trim()) { say(c, "先写点什么。", true); return; }
      remember(c);
      submit(c, what, body);
    } else hold(c, body);
  }

  /* 「不回」先不发：卡片变灰等 5 秒。发的是点的那一刻看到的东西。页面关了计时器跟着没了，就当没点 */
  function hold(c, body) {
    lock(c, true);
    say(c, "");
    c.node.classList.add("leaving");
    c.actions.hidden = true;
    c.undo.hidden = false;
    c.held = setTimeout(function () { unhold(c); submit(c, "skip", body); }, HOLD);
  }

  function unhold(c) {
    clearTimeout(c.held);
    c.held = null;
    c.node.classList.remove("leaving");
    c.actions.hidden = false;
    c.undo.hidden = true;
    lock(c, false);
  }

  function dropHeld() { cards.forEach(function (c) { if (c.held) unhold(c); }); }

  function submit(c, what, body) {
    c.busy = true;
    lock(c, true);
    say(c, what === "send" ? "正在发…" : "正在记…");
    api("POST", what, body).then(function (data) {
      c.busy = false;
      c.done = true;
      c.upto = body.upto;
      c.node.dataset.done = what;
      keep(c.id, null);
      if (what === "send") c.send.textContent = "发出去了";
      else c.skip.textContent = "不回了";
      say(c, data.already ? "这条之前已经办过，只算一次。" : data.mail === "没发成" ? "话已经在小窗里。通知邮件没寄成。" : "");
      refresh();
    }, function (error) {
      c.busy = false;
      lock(c, false);
      say(c, (what === "send" ? "没发出去。" : "没记上。") + error.message, true);
      if (error.status === 401) loggedOut(error.password); else refresh();
    });
  }

  function say(c, text, failed) {
    c.result.textContent = text;
    c.result.className = failed ? "result failed" : "result";
  }

  var lastSeq = function (messages) { return messages.length ? messages[messages.length - 1].seq : 0; };

  /* 把后端列的两段排到页面上。正在打字的那张卡片这一轮不挪位置，免得光标跳掉 */
  function layout(data) {
    var listed = new Map();
    ["waiting", "unseen"].forEach(function (name) {
      data[name].forEach(function (item) {
        var c = cards.get(item.conversation);
        /* 办完以后客人又说话了，或春卷又拟了稿：换一张新卡 */
        if (c && c.done && (lastSeq(item.messages) > c.upto || item.draft && item.draft.id !== (c.shown && c.shown.id))) { c.node.remove(); c = null; }
        if (!c) { c = makeCard(item.conversation); cards.set(item.conversation, c); }
        if (!c.node.contains(document.activeElement)) c.section = name;
        if (c.gone) { c.gone = false; c.choices.hidden = false; lock(c, false); }
        paint(c, item);
        listed.set(c.id, c);
      });
    });
    /* 办完的、正在发的、还有没发出去的字的，后端不再列了也留着 */
    cards.forEach(function (c) {
      if (listed.has(c.id) || c.held || c.done || c.busy) return;
      if (saved(c.id) || c.node.contains(document.activeElement)) {
        c.gone = true;
        c.warning.hidden = false;
        c.choices.hidden = true;
        c.warningText.textContent = "这条在别处处理过了。您写的字还在。";
        c.send.disabled = true;
        c.skip.disabled = true;
      } else { c.node.remove(); cards.delete(c.id); }
    });
    ["waiting", "unseen"].forEach(function (name) {
      var root = $("#" + name);
      var box = $(".cards", root);
      var order = data[name].map(function (item) { return item.conversation; });
      var here = [];
      cards.forEach(function (c) { if (c.section === name) here.push(c); });
      /* 后端列的照它的顺序，不再列的排在后面 */
      var rank = function (c) { var i = order.indexOf(c.id); return i < 0 ? order.length : i; };
      here.sort(function (a, b) { return rank(a) - rank(b); });
      var cursor = box.firstElementChild;
      here.forEach(function (c) {
        if (c.node === cursor) cursor = cursor.nextElementSibling;
        else box.insertBefore(c.node, cursor);
        grow(c.text);
      });
      var empty = $(".empty", root);
      if (!here.length && !empty) root.append(el("p", "card empty", name === "waiting" ? "没有等您点头的。" : "没有。"));
      if (here.length && empty) empty.remove();
      $(".count", root).textContent = here.filter(function (c) { return !c.done && !c.gone; }).length + " 条";
    });
  }

  /* 刷新以后，存着字但会话已经不在等的：单列出来，字不丢 */
  function orphans() {
    var root = $("#orphans");
    var box = $(".cards", root);
    var ids = allSaved().filter(function (id) { return !cards.has(id) && saved(id); });
    var stamp = ids.join();
    root.hidden = !ids.length;
    if (box.dataset.stamp === stamp) return;
    box.dataset.stamp = stamp;
    box.textContent = "";
    ids.forEach(function (id) {
      var edit = saved(id);
      var card = el("article", "card");
      card.append(
        el("p", "meta", (edit.email || "") + " · 这条在别处处理过了"),
        el("p", "kept", (edit.subject ? edit.subject + "\n" : "") + edit.text),
        button("quiet", "丢掉这段字", function () { keep(id, null); card.remove(); root.hidden = !box.childElementCount; })
      );
      box.append(card);
    });
  }

  function recent(items) {
    var box = $("#recent .list");
    $("#recent .count").textContent = "7 天内 " + items.length + " 条";
    var stamp = JSON.stringify(items.map(function (i) { return [i.seq, clock(i.at)]; }));
    if (box.dataset.stamp === stamp) return;
    box.dataset.stamp = stamp;
    box.textContent = "";
    if (!items.length) box.append(el("p", "empty", "没有。"));
    items.forEach(function (i) {
      var row = el("div", "item");
      var answer = el("div", "a");
      if (i.you) answer.append(el("span", "you", "您回的"));
      answer.append(document.createTextNode("→ " + (i.letter ? "寄信：" : "") + i.a + " · " + clock(i.at)));
      if (i.q) row.append(el("div", "q", i.q));
      row.append(answer);
      box.append(row);
    });
  }

  var timer = null;
  var asked = 0;
  var gate = $("#gate");
  var setForm = $("#set");
  /* 局域网没登录或登录过期。卡片只是藏起来，正在写的字还在 */
  function loggedOut(hasPassword) {
    clearInterval(timer);
    dropHeld();
    $("#desk").hidden = true;
    document.title = TITLE;
    if (!hasPassword) { gate.hidden = true; note.textContent = "还没设密码"; }
    else if (gate.hidden) { gate.hidden = false; note.textContent = ""; }
  }
  function refresh() {
    var turn = ++asked;
    return api("GET", "list").then(function (data) {
      if (turn !== asked) return; /* 晚到的旧结果不盖掉新的 */
      now = data.now;
      note.textContent = "";
      gate.hidden = true;
      $("#desk").hidden = false;
      layout(data);
      orphans();
      recent(data.recent);
      var count = data.waiting.length + data.unseen.length;
      document.title = (count ? "(" + count + ") " : "") + TITLE;
    }, function (error) {
      if (turn !== asked) return;
      if (error.status === 401) loggedOut(error.password);
      else note.textContent = "没取到最新的：" + error.message;
    });
  }
  function start() {
    clearInterval(timer);
    timer = setInterval(refresh, 15000);
    return refresh();
  }

  /* ---------- 登录和设密码 ---------- */
  [gate, setForm].forEach(function (form) {
    var toggle = $(".reveal", form);
    toggle.addEventListener("click", function () {
      var show = toggle.textContent === "显示";
      form.querySelectorAll("input[name]:not([name=username])").forEach(function (input) { input.type = show ? "text" : "password"; });
      toggle.textContent = show ? "藏起来" : "显示";
    });
  });

  function post(form, path, body, done) {
    var submit = $("button[type=submit]", form);
    submit.disabled = true;
    api("POST", path, body).then(function () { submit.disabled = false; done(); }, function (error) {
      submit.disabled = false;
      note.textContent = error.message;
    });
  }

  gate.addEventListener("submit", function (event) {
    event.preventDefault();
    var input = $("#password");
    if (!input.value) { note.textContent = "先输密码。"; return; }
    note.textContent = "";
    post(gate, "login", { password: input.value }, function () {
      gate.hidden = true;
      input.value = "";
      start();
    });
  });

  /* 一读到就把地址栏里的凭证抹掉 */
  var setup = "";
  if (location.hash.indexOf("#set.") === 0) {
    setup = location.hash.slice(5);
    history.replaceState(null, "", location.pathname);
  }
  setForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var first = $("#first").value;
    var length = Array.from(first).length;
    if (length < 8 || length > 200) { note.textContent = "密码要 8 到 200 位。"; return; }
    if (first !== $("#second").value) { note.textContent = "两遍不一样，再输一次。"; return; }
    note.textContent = "";
    post(setForm, "set", { token: setup, password: first }, function () {
      setForm.hidden = true;
      setForm.reset();
      start().then(function () { note.textContent = "密码存好了。"; });
    });
  });
  /* 页面开着时把设密码的链接粘进同一个标签，只有 # 后面变了 */
  window.addEventListener("hashchange", function () { if (location.hash.indexOf("#set.") === 0) location.reload(); });

  /* 离开这一页（包括切到别的网址又退回来），还没发的「不回」作废 */
  window.addEventListener("pagehide", dropHeld);
  document.addEventListener("visibilitychange", function () { if (!document.hidden && !$("#desk").hidden) refresh(); });

  if (setup) setForm.hidden = false;
  else {
    note.textContent = "正在打开…";
    start();
  }
})();
`;
