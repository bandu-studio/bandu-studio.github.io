// 「找我聊」页的聊天框。这一段默认藏着，脚本跑起来才露面。
// 所有消息一律当纯文本放进页面，不当网页代码。
(function () {
  'use strict';
  var box = document.getElementById('chat');
  if (!box || !window.fetch || !window.Promise || !window.AbortController) return;

  var api = box.getAttribute('data-api');
  var KEY = 'bandu-chat';
  var TIMEOUT = 8000;           // 后端这么久没回就算连不上
  var FAST = 5000, SLOW = 30000;
  var WHO = { guest: '你', auto: '春卷', us: '半渡旅人' };

  function $(s) { return box.querySelector(s); }
  var start = $('.chat-start'), room = $('.chat-room'), log = $('.chat-log');
  var send = $('.chat-send'), input = send.querySelector('textarea');
  var offline = $('.chat-offline'), error = $('.chat-error');

  var token = '', previous = '';
  var last = 0, turn = 0;       // turn：换了会话以后，路上的旧回应不再理
  var timer = 0, delay = FAST, quiet = 0, polling = false, again = false;

  function load() { try { return localStorage.getItem(KEY) || ''; } catch (e) { return ''; } }
  function save(t) {
    try { if (t) localStorage.setItem(KEY, t); else localStorage.removeItem(KEY); } catch (e) {}
  }
  function count(name, title) {   // 只记次数，不带内容和邮箱
    try { window.goatcounter.count({ path: name, title: title, event: true }); } catch (e) {}
  }
  function show(el, text) {
    if (text !== undefined) el.textContent = text;
    el.hidden = false;
  }

  // 连不上的时候 status 是 0
  function call(method, path, body, auth) {
    var abort = new AbortController();
    var clock = setTimeout(function () { abort.abort(); }, TIMEOUT);
    var headers = {};
    if (auth) headers.Authorization = 'Bearer ' + auth;
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(api + path, {
      method: method, headers: headers, body: body ? JSON.stringify(body) : undefined,
      signal: abort.signal, cache: 'no-store', credentials: 'omit'
    }).then(function (res) {
      return res.json().then(function (data) { return { status: res.status, data: data }; });
    }).catch(function () {
      return { status: 0, data: {} };
    }).then(function (r) {
      clearTimeout(clock);
      return r;
    });
  }
  function complain(r) {
    if (r.status === 0 || !r.data.error) show(offline);
    else { offline.hidden = true; show(error, r.data.error); }
  }
  function fine() { offline.hidden = true; error.hidden = true; }

  // 删记录要点两下：第一下换字，5 秒没点第二下就变回去
  var forget = $('.chat-forget'), label = forget.textContent, armed = 0;
  function disarm() {
    clearTimeout(armed);
    armed = 0;
    forget.textContent = label;
  }

  function enter(t) {
    disarm();
    turn++;
    token = t;
    last = 0;
    log.textContent = '';
    fine();
    start.hidden = !!t;
    room.hidden = !t;
    clearTimeout(timer);
    delay = FAST;
    quiet = 0;
  }
  function leave(message) {
    save('');
    enter('');
    if (message) show(error, message);
  }

  function add(m) {
    if (m.seq <= last) return;
    last = m.seq;
    var li = document.createElement('li');
    var who = document.createElement('small');
    var text = document.createElement('p');
    if (m.role === 'guest') li.className = 'me';
    who.textContent = WHO[m.role] || '';
    text.textContent = m.text;
    li.appendChild(who);
    li.appendChild(text);
    log.appendChild(li);
  }

  // 页面在前台才取。一分钟没动静就每次多等 5 秒，最多 30 秒
  function poll() {
    clearTimeout(timer);
    if (!token || document.hidden) return;
    if (polling) { again = true; return; }
    polling = true;
    var mine = turn;
    call('GET', '/poll?after=' + last, null, token).then(function (r) {
      polling = false;
      if (mine !== turn) { again = false; poll(); return; }
      if (r.status === 401) {
        // 邮件里的链接过期了，回到浏览器里原来那一次
        if (previous && previous !== token) { var p = previous; previous = ''; save(p); enter(p); poll(); }
        else leave(r.data.error);
        return;
      }
      if (r.status === 200) {
        offline.hidden = true;
        save(token);
        previous = '';
        var before = last;
        r.data.messages.forEach(add);
        if (last > before) {
          log.scrollTop = log.scrollHeight;
          quiet = 0;
          delay = FAST;
        } else if (++quiet > 12) delay = Math.min(SLOW, delay + FAST);
      } else {
        complain(r);
        delay = Math.min(SLOW, delay + FAST);
      }
      if (again) { again = false; poll(); return; }
      clearTimeout(timer);
      timer = setTimeout(poll, delay);
    });
  }
  function hurry() { delay = FAST; quiet = 0; poll(); }

  start.addEventListener('submit', function (e) {
    e.preventDefault();
    var button = start.querySelector('button[type="submit"]');
    var email = start.elements.email.value.trim();
    fine();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { show(error, '邮箱看着不对，改一下。'); return; }
    if (!start.elements.agree.checked) { show(error, '请先勾选同意。'); return; }
    button.disabled = true;
    call('POST', '/start', { email: email, agree: true }).then(function (r) {
      button.disabled = false;
      if (r.status !== 200 || !r.data.token) { complain(r); return; }
      previous = '';
      save(r.data.token);
      enter(r.data.token);
      count('chat-start', '开始聊');
      input.focus();
      poll();
    });
  });

  send.addEventListener('submit', function (e) {
    e.preventDefault();
    var button = send.querySelector('button');
    var text = input.value.trim();
    if (!text || button.disabled) return;
    fine();
    if (Array.from(text).length > 1000) { show(error, '一次最多 1000 字，分两次发。'); return; }
    button.disabled = true;
    var mine = turn;
    call('POST', '/send', { text: text }, token).then(function (r) {
      button.disabled = false;
      if (mine !== turn) return;
      if (r.status === 401) { leave(r.data.error); return; }
      if (r.status !== 200) { complain(r); return; }   // 没发出去，字留在框里
      input.value = '';
      count('chat-send', '发出一句');
      hurry();
    });
  });

  forget.addEventListener('click', function () {
    if (!armed) {
      forget.textContent = forget.getAttribute('data-again');
      armed = setTimeout(disarm, 5000);
      return;
    }
    disarm();
    forget.disabled = true;
    fine();
    call('POST', '/forget', null, token).then(function (r) {
      forget.disabled = false;
      if (r.status === 200 || r.status === 401) { previous = ''; input.value = ''; leave(); }
      else complain(r);
    });
  });

  // 手机键盘弹起来以后，把输入框挪进看得见的地方
  function reveal() {
    if (document.activeElement === input) input.scrollIntoView({ block: 'center' });
  }
  input.addEventListener('focus', function () { setTimeout(reveal, 300); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', reveal);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) clearTimeout(timer);
    else hurry();
  });

  // 邮件里的链接：凭证在 # 后面，读完就从地址栏清掉
  function fromLink() {
    var m = /^#c=([\w-]{43})$/.exec(location.hash);
    if (!m) return false;
    history.replaceState(null, '', location.pathname + location.search);
    previous = load();
    enter(m[1]);
    box.scrollIntoView();
    poll();
    return true;
  }

  box.hidden = false;
  window.addEventListener('hashchange', fromLink);
  if (!fromLink()) {
    enter(load());
    poll();
  }
})();
