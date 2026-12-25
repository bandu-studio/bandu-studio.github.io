// 网页聊天小窗：右下角一个圆钮，点开是独立的窗口。一页要挂它，加一行就够：
//   <script src="/assets/chat.js?v=版本" data-api="https://后端网址" defer></script>
// 样式和头像跟脚本放在同一个目录。页面上带 data-chat-open 的按钮也能打开它。
// 所有消息一律当纯文本放进页面，不当网页代码。
(function () {
  'use strict';
  var tag = document.currentScript;
  if (!tag || !window.fetch || !window.Promise || !window.AbortController || !window.matchMedia) return;

  var api = tag.getAttribute('data-api');
  var parts = /^(.*\/)chat\.js(\?.*)?$/.exec(tag.src);
  if (!api || !parts) return;
  var dir = parts[1], version = parts[2] || '';

  var KEY = 'bandu-chat', SEEN = 'bandu-chat-seen';
  var EMAIL = 'bandu-chat-email';        // 上次填的邮箱，只存在访客自己的浏览器里
  var LOST = 'bandu-chat-lost';          // 会话在后端没有了，下次填邮箱时先填好上次那个
  var TIMEOUT = 8000;                    // 后端这么久没回就算连不上
  var OPEN = 5000, CLOSED = 30000;       // 多久取一次：窗口开着，窗口关着
  var GAP = 5 * 60000;                   // 两条隔这么久以上才标时间
  var HELLO = '你好，我是春卷，一个 AI。';
  var GO = '想聊什么直接说，常见的事我当场答，别的旅人看过再回你。';
  var SUB = '常见的事当场答';
  var OFFLINE = '现在连不上，先去平台上给「半渡旅人」发私信。';
  var WHO = { guest: '我', auto: '春卷', us: '半渡旅人' };

  var narrow = window.matchMedia('(max-width: 599.98px)');
  var mouse = window.matchMedia('(hover: hover) and (pointer: fine)');

  var token = '', previous = '';
  var last = 0, turn = 0;                // turn：换了会话以后，路上的旧回应不再理
  var timer = 0, delay = OPEN, polling = false, again = false;
  var shown = false, asking = false, sending = false, lastAt = 0;
  var masked = '';                       // 后端给的遮过的邮箱
  var back = null;                       // 点了「换一个」，还能退回去的那一次
  var waiting = [];                      // 已经显示、后端还没确认的几条
  var tail = null;                       // 后端给的最后一条：谁说的、哪一行
  var opener = null, scrollTop = 0, composing = false;

  function load(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
  function store(k, v) {
    try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch (e) {}
  }
  function count(name, title) {          // 只记次数，不带内容和邮箱
    try { window.goatcounter.count({ path: name, title: title, event: true }); } catch (e) {}
  }

  function el(name, cls, text) {
    var n = document.createElement(name);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function attrs(n, map) {
    for (var k in map) n.setAttribute(k, map[k]);
    return n;
  }
  function icon(path) {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = attrs(document.createElementNS(ns, 'svg'), {
      viewBox: '0 0 24 24', width: '24', height: '24', fill: 'none', stroke: 'currentColor',
      'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false'
    });
    svg.appendChild(attrs(document.createElementNS(ns, 'path'), { d: path }));
    return svg;
  }
  function button(cls, label, path) {
    var b = attrs(el('button', cls), { type: 'button', 'aria-label': label });
    if (path) b.appendChild(icon(path));
    return b;
  }
  function avatar(cls) {
    return attrs(el('img', cls), { src: dir + 'chat-avatar.jpg' + version, alt: '', width: '160', height: '160' });
  }

  // ── 搭出圆钮和窗口 ──
  var launcher = button('bchat-launcher', '打开聊天', 'M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.6-.7L3 21l1.8-4.6A8.4 8.4 0 1 1 21 11.5z');
  var dot = el('span', 'bchat-dot');
  dot.hidden = true;
  launcher.appendChild(dot);
  attrs(launcher, { 'aria-expanded': 'false', 'aria-haspopup': 'dialog' });

  var panel = attrs(el('div', 'bchat-panel'), { role: 'dialog', 'aria-labelledby': 'bchat-name', tabindex: '-1' });
  panel.hidden = true;
  var head = el('div', 'bchat-head');
  var title = el('div', 'bchat-title');
  title.appendChild(attrs(el('strong', '', '春卷'), { id: 'bchat-name' }));
  var sub = el('div', 'bchat-sub');
  var subText = el('span', '', SUB);
  var change = el('button', 'bchat-change', '换一个');
  change.type = 'button';
  change.hidden = true;
  sub.appendChild(subText);
  sub.appendChild(change);
  title.appendChild(sub);
  var close = button('bchat-close', '关闭', 'M6 6l12 12M18 6L6 18');
  head.appendChild(avatar('bchat-face'));
  head.appendChild(title);
  head.appendChild(close);

  var banner = attrs(el('p', 'bchat-banner'), { role: 'alert' });
  banner.hidden = true;
  var body = el('div', 'bchat-body');
  var log = attrs(el('div', 'bchat-log'), { role: 'log', 'aria-live': 'polite' });
  body.appendChild(log);

  var compose = attrs(el('form', 'bchat-compose'), { novalidate: '' });
  var input = attrs(el('textarea'), { rows: '1', placeholder: '说说你想做什么', 'aria-label': '消息' });
  var send = button('bchat-send', '发送', 'M22 2L11 13M22 2l-7 20-4-9-9-4z');
  send.type = 'submit';
  compose.appendChild(input);
  compose.appendChild(send);

  // 填邮箱是单独的一张卡片，和打字框分开
  var gate = el('div', 'bchat-gate');
  gate.hidden = true;
  var mail = attrs(el('form', 'bchat-mail'), { novalidate: '', 'aria-labelledby': 'bchat-ask' });
  var email = attrs(el('input'), { id: 'bchat-email', type: 'email', placeholder: 'name@example.com', autocomplete: 'email', maxlength: '254' });
  var bad = attrs(el('p', 'bchat-bad'), { id: 'bchat-bad', role: 'alert' });
  bad.hidden = true;
  var mailSend = el('button', 'bchat-mail-send', '开始聊');
  mailSend.type = 'submit';
  var undo = el('button', 'bchat-undo');
  undo.type = 'button';
  undo.hidden = true;
  mail.appendChild(attrs(el('h2', '', '先留个邮箱'), { id: 'bchat-ask' }));
  mail.appendChild(el('p', 'bchat-why', '后面有结果，好通知你。聊天的内容不会发到邮箱。'));
  mail.appendChild(attrs(el('label', '', '邮箱'), { 'for': 'bchat-email' }));
  mail.appendChild(email);
  mail.appendChild(bad);
  mail.appendChild(mailSend);
  mail.appendChild(undo);
  gate.appendChild(mail);
  body.appendChild(gate);

  var note = attrs(el('p', 'bchat-note'), { role: 'alert' });
  note.hidden = true;

  var foot = el('div', 'bchat-foot');
  foot.appendChild(note);
  foot.appendChild(compose);
  panel.appendChild(head);
  panel.appendChild(banner);
  panel.appendChild(body);
  panel.appendChild(foot);

  // ── 消息 ──
  function bottom() { body.scrollTop = body.scrollHeight; }
  function atBottom() { return body.scrollHeight - body.scrollTop - body.clientHeight < 40; }
  // 提示条一出一收，消息区的高矮跟着变：本来贴着底的，变完还贴着底
  function keepBottom(change) {
    var stick = atBottom();
    change();
    if (stick) bottom();
  }

  function stamp(at) {
    var d = new Date(at), now = new Date();
    var time = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    if (d.toDateString() === now.toDateString()) return time;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + time;
  }

  function bubble(role, text) {
    var row = el('div', 'bchat-row bchat-' + role);
    if (role === 'auto') row.appendChild(avatar('bchat-mini'));
    var col = el('div', 'bchat-col');
    // 名字：人回的看得见，别的只给读屏软件听
    col.appendChild(el('small', role === 'us' ? '' : 'bchat-sr', WHO[role] || ''));
    col.appendChild(el('p', '', text));
    row.appendChild(col);
    return row;
  }

  // 「已送到」只标一处：最后一条是客人的、后端给回来了。还有在发的或没发出去的就不标
  var receipt = el('div', 'bchat-sent', '已送到');
  function mark() {
    if (receipt.parentNode) receipt.parentNode.removeChild(receipt);
    if (!waiting.length && tail && tail.role === 'guest') tail.row.firstChild.appendChild(receipt);
  }

  // 后端给的消息按序号排在前面，没确认的几条留在最后
  function place(node) {
    log.insertBefore(node, waiting.length ? waiting[0].row : null);
  }

  function add(m) {
    if (m.seq <= last) return false;
    last = m.seq;
    if (m.role === 'guest') {
      for (var i = 0; i < waiting.length; i++) {
        if (waiting[i].text === m.text) { drop(waiting[i]); break; }
      }
    }
    if (m.at - lastAt > GAP) place(el('div', 'bchat-time', stamp(m.at)));
    lastAt = m.at;
    tail = { role: m.role, row: bubble(m.role, m.text) };
    place(tail.row);
    mark();
    return true;
  }

  function hold(text) {
    var item = { text: text, row: bubble('guest', text), state: null, busy: false };
    item.row.className += ' bchat-pending';
    waiting.push(item);
    log.appendChild(item.row);
    mark();
    bottom();
    return item;
  }
  function drop(item) {
    var i = waiting.indexOf(item);
    if (i < 0) return;
    waiting.splice(i, 1);
    log.removeChild(item.row);
    mark();
  }
  function failed(item) {
    if (item.state) return;
    item.state = el('div', 'bchat-failed', '没发出去');
    var retry = el('button', '', '再发一次');
    retry.type = 'button';
    retry.addEventListener('click', function () { deliver(item); });
    item.state.appendChild(retry);
    item.row.firstChild.appendChild(item.state);
    bottom();
  }

  function greet(text) {
    log.textContent = '';
    log.appendChild(bubble('auto', text));
    waiting = [];
    tail = null;
    lastAt = 0;
  }

  // 窗头那行小字：认出来了就写是谁，没有就写原来那句
  function who(address) {
    masked = address;
    subText.textContent = address ? '正在用 ' + address + ' 聊' : SUB;
    change.hidden = !address;
  }

  // ── 提示 ──
  function fine() {
    banner.hidden = true;
    note.hidden = true;
    bad.hidden = true;
    email.removeAttribute('aria-invalid');
    email.removeAttribute('aria-describedby');
  }
  function say(node, text) {
    node.textContent = text;
    node.hidden = false;
  }
  function wrong(text) {                 // 邮箱填错：提示紧挨着邮箱框
    say(bad, text);
    attrs(email, { 'aria-invalid': 'true', 'aria-describedby': 'bchat-bad' });
    bottom();
    email.focus();
  }
  function complain(r) {
    keepBottom(function () { say(banner, r.status === 0 || !r.data.error ? OFFLINE : r.data.error); });
  }

  // ── 和后端说话。连不上的时候 status 是 0 ──
  function call(method, path, data, auth) {
    var abort = new AbortController();
    var clock = setTimeout(function () { abort.abort(); }, TIMEOUT);
    var headers = {};
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (data) headers['Content-Type'] = 'application/json';
    return fetch(api + path, {
      method: method, headers: headers, body: data ? JSON.stringify(data) : undefined,
      signal: abort.signal, cache: 'no-store', credentials: 'omit'
    }).then(function (res) {
      return res.json().then(function (json) { return { status: res.status, data: json }; });
    }).catch(function () {
      return { status: 0, data: {} };
    }).then(function (r) {
      clearTimeout(clock);
      return r;
    });
  }

  function markSeen() {
    if (token && shown && !document.hidden) {
      store(SEEN, token + ' ' + last);
      setDot(false);
    }
  }
  function setDot(on) {
    dot.hidden = !on;
    launcher.setAttribute('aria-label', on ? '打开聊天，有新回话' : '打开聊天');
  }
  function seenSeq() {
    var s = load(SEEN).split(' ');
    return s[0] === token ? Number(s[1]) || 0 : 0;
  }

  // 页面在前台才取。窗口关着时告诉后端，免得被当成还在看，有回话就不通知了
  function poll() {
    clearTimeout(timer);
    if (!token || document.hidden) return;
    if (polling) { again = true; return; }
    polling = true;
    var mine = turn;
    call('GET', '/poll?after=' + last + (shown ? '' : '&closed=1'), null, token).then(function (r) {
      polling = false;
      if (mine !== turn) { again = false; poll(); return; }
      if (r.status === 401) {
        // 邮件里的链接过期了，回到浏览器里原来那一次
        if (previous && previous !== token) {
          var p = previous;
          previous = '';
          store(KEY, p);
          enter(p);
          poll();
        } else expired(r.data.error);
        return;
      }
      if (r.status === 200) {
        keepBottom(function () { banner.hidden = true; });
        if (r.data.email) who(r.data.email);
        store(KEY, token);
        previous = '';
        var stick = atBottom();
        var seen = seenSeq(), fresh = false, unread = false;
        r.data.messages.forEach(function (m) {
          if (add(m)) {
            fresh = true;
            if (m.role !== 'guest' && m.seq > seen) unread = true;
          }
        });
        if (fresh && stick) bottom();
        if (shown) markSeen();
        else if (unread) setDot(true);
        delay = shown ? OPEN : CLOSED;
      } else {
        complain(r);
        delay = Math.min(CLOSED, delay * 2);
      }
      if (again) { again = false; poll(); return; }
      clearTimeout(timer);
      timer = setTimeout(poll, delay);
    });
  }
  function hurry() { delay = shown ? OPEN : CLOSED; poll(); }

  // ── 会话 ──
  function ask(on) {
    asking = on;
    gate.hidden = !on;
    foot.hidden = on;                    // 没填邮箱时，窗口底下那一条整个不出现
    if (on) body.classList.add('bchat-asking');
    else body.classList.remove('bchat-asking');
    undo.hidden = !(on && back);
    if (back) undo.textContent = '接着用 ' + back.masked;
  }

  function enter(t) {
    turn++;
    token = t;
    last = 0;
    greet(t ? GO : HELLO);
    fine();
    who('');
    ask(!t);
    setDot(false);
    clearTimeout(timer);
  }

  // 后端那边的记录没有了：忘掉凭证，回到填邮箱那一步。没发出去的字留在打字框里
  function expired(message) {
    var held = waiting.map(function (w) { return w.text; });
    if (input.value) held.push(input.value);
    store(KEY, '');
    store(SEEN, '');
    store(LOST, '1');
    enter('');
    input.value = held.join('\n');
    email.value = load(EMAIL);
    if (message) say(banner, message);
    if (shown) email.focus();
  }

  change.addEventListener('click', function () {
    var keep = { token: token, masked: masked, draft: input.value };
    store(KEY, '');                      // 在这个浏览器里忘掉。后端的记录不动
    store(SEEN, '');
    back = keep;
    enter('');
    input.value = '';
    email.value = '';
    email.focus();
  });
  undo.addEventListener('click', function () {
    var old = back;
    if (!old) return;
    back = null;
    store(KEY, old.token);
    enter(old.token);
    who(old.masked);
    input.value = old.draft;
    grow();
    input.focus();
    hurry();
  });

  function deliver(item) {
    if (sending || item.busy || !token) return;
    sending = item.busy = true;
    send.disabled = true;
    if (item.state) {
      item.state.parentNode.removeChild(item.state);
      item.state = null;
    }
    fine();
    var mine = turn;
    call('POST', '/send', { text: item.text }, token).then(function (r) {
      sending = item.busy = false;
      send.disabled = false;
      if (mine !== turn) return;
      if (r.status === 401) { expired(r.data.error); return; }
      if (r.status !== 200) {
        complain(r);
        if (waiting.indexOf(item) >= 0) failed(item);
        return;
      }
      count('chat-send', '发出一句');
      hurry();
    });
  }

  function grow() {
    input.style.height = 'auto';
    var style = window.getComputedStyle(input);
    var line = parseFloat(style.lineHeight) || 24;
    var pad = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    var border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    var full = input.scrollHeight, max = line * 4 + pad;
    input.style.height = Math.min(full, max) + border + 'px';
    input.style.overflowY = full > max + 1 ? 'auto' : 'hidden';
  }

  compose.addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || sending) return;
    fine();
    if (Array.from(text).length > 1000) { say(note, '一次最多 1000 字，分两次发。'); return; }
    if (!token) return;
    input.value = '';
    grow();
    deliver(hold(text));
    input.focus();
  });

  mail.addEventListener('submit', function (e) {
    e.preventDefault();
    var address = email.value.trim();
    if (mailSend.disabled) return;
    fine();
    if (!/^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\.]{2,}$/.test(address)) {
      wrong('邮箱看着不对，改一下。');
      return;
    }
    mailSend.disabled = undo.disabled = true;
    var mine = turn;
    call('POST', '/start', { email: address }).then(function (r) {
      mailSend.disabled = undo.disabled = false;
      if (mine !== turn) return;
      if (r.status !== 200 || !r.data.token) {
        if (r.status === 400 && r.data.error) wrong(r.data.error);
        else complain(r);
        return;
      }
      previous = '';
      back = null;
      token = r.data.token;
      turn++;
      store(KEY, token);
      store(EMAIL, address);
      store(LOST, '');
      email.value = '';
      count('chat-start', '开始聊');
      log.appendChild(bubble('auto', GO));
      ask(false);
      bottom();
      grow();
      if (shown) input.focus();
      hurry();
    });
  });

  input.addEventListener('input', grow);
  input.addEventListener('compositionstart', function () { composing = true; });
  input.addEventListener('compositionend', function () { composing = false; });
  input.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.keyCode !== 13) return;
    // 输入法选字时的回车不算。手机上回车就是换行
    if (e.shiftKey || composing || e.isComposing || e.keyCode === 229 || !mouse.matches) return;
    e.preventDefault();
    send.click();
  });

  // ── 开关窗口 ──
  // 手机上铺满整屏。键盘弹起来时跟着看得见的那一块走
  function fit() {
    var v = window.visualViewport;
    if (shown && narrow.matches && v) {
      panel.style.height = v.height + 'px';
      panel.style.top = v.offsetTop + 'px';
    } else {
      panel.style.height = '';
      panel.style.top = '';
    }
    if (shown) bottom();
  }
  function lock(on) {
    var b = document.body;
    var locked = b.className.indexOf('bchat-lock') >= 0;
    if (on && !locked) {
      scrollTop = window.pageYOffset;
      b.style.top = -scrollTop + 'px';
      b.className += ' bchat-lock';
    } else if (!on && locked) {
      b.className = b.className.replace(/ ?bchat-lock/, '');
      b.style.top = '';
      window.scrollTo(0, scrollTop);
    }
  }
  function layout() {
    lock(shown && narrow.matches);
    panel.setAttribute('aria-modal', narrow.matches ? 'true' : 'false');
    fit();
  }

  function open(from) {
    if (shown) { (asking ? email : input).focus(); return; }
    opener = from || launcher;
    shown = true;
    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute('aria-expanded', 'true');
    layout();
    grow();
    bottom();
    markSeen();
    (asking ? email : input).focus();
    hurry();
  }
  function shut() {
    if (!shown) return;
    shown = false;
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute('aria-expanded', 'false');
    layout();
    var back = opener && opener.offsetParent !== null ? opener : launcher;
    try { back.focus({ preventScroll: true }); } catch (e) { back.focus(); }
    hurry();
  }

  launcher.addEventListener('click', function () { open(launcher); });
  close.addEventListener('click', shut);
  document.addEventListener('keydown', function (e) {
    if (!shown || (e.key !== 'Escape' && e.key !== 'Esc')) return;
    if (composing || e.isComposing || e.keyCode === 229) return;   // 这一下是给输入法的
    shut();
  });
  if (narrow.addListener) narrow.addListener(layout);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fit);
    window.visualViewport.addEventListener('scroll', fit);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) clearTimeout(timer);
    else { markSeen(); hurry(); }
  });

  // 邮件里的链接：凭证在 # 后面，读完就从地址栏清掉
  function fromLink() {
    var m = /^#c=([\w-]{43})$/.exec(location.hash);
    if (!m) return false;
    history.replaceState(null, '', location.pathname + location.search);
    previous = load(KEY);
    back = null;
    enter(m[1]);
    if (shown) hurry();
    else open();
    return true;
  }

  // 样式到了才露面，免得页面上冒出一堆没样子的东西
  function start() {
    document.body.appendChild(launcher);
    document.body.appendChild(panel);
    Array.prototype.forEach.call(document.querySelectorAll('[data-chat-open]'), function (b) {
      b.hidden = false;
      b.addEventListener('click', function () { open(b); });
    });
    window.addEventListener('hashchange', fromLink);
    enter(load(KEY));
    if (!token && load(LOST)) email.value = load(EMAIL);
    if (!fromLink()) poll();
  }
  var css = attrs(document.createElement('link'), { rel: 'stylesheet', href: dir + 'chat.css' + version });
  css.onload = start;
  document.head.appendChild(css);
})();
