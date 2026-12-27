// 页内分区导航：亮起当前看到的那一段。宽屏竖栏一直展开；窄屏点开、选中、收起。音乐页和视频页共用。
// 带 data-bottom-last 的：滚到页底时亮最后一个。最后一段太短、顶不到上沿的页面用。
(function () {
  'use strict';
  var nav = document.querySelector('nav.jumpbar');
  if (!nav) return;
  var box = nav.querySelector('details');
  var summary = nav.querySelector('summary');
  var list = nav.querySelector('ul');
  var now = nav.querySelector('.jb-now');
  var pos = nav.querySelector('.jb-pos');
  var links = Array.prototype.slice.call(nav.querySelectorAll('a'));
  var names = links.map(function (a) { return a.firstChild.textContent; });
  var sections = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  var idle = [now.textContent, pos.textContent];
  var bottomLast = nav.hasAttribute('data-bottom-last');
  var wide = window.matchMedia('(min-width: 1100px)');
  var calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  var lit = -1;
  // 点了哪一项就先亮哪一项：页面末尾的短段落顶不到上沿，光看滚动位置会亮错。停稳后再滚开才放手
  var pinned = -1, pinY = null, timer = 0;

  // 只滚导航自己，不动整页
  function reveal(k) {
    if (k < 0 || !box.open) return;
    var a = links[k].getBoundingClientRect(), l = list.getBoundingClientRect();
    if (a.top >= l.top && a.bottom <= l.bottom) return;
    var top = list.scrollTop + a.top - l.top - (l.height - a.height) / 2;
    list.scrollTo({ top: Math.max(0, top), behavior: calm.matches ? 'auto' : 'smooth' });
  }
  function spy() {
    var k = -1;
    sections.forEach(function (s, i) { if (s && s.getBoundingClientRect().top <= 90) k = i; });
    if (bottomLast && window.pageYOffset > 0 &&
        window.innerHeight + window.pageYOffset >= document.documentElement.scrollHeight - 2) k = sections.length - 1;
    if (pinned >= 0) k = pinned;
    if (k === lit) return;
    lit = k;
    links.forEach(function (a, i) {
      a.classList.toggle('is-current', i === k);
      if (i === k) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
    });
    now.textContent = k < 0 ? idle[0] : names[k];
    pos.textContent = k < 0 ? idle[1] : (k + 1) + ' / ' + links.length;
    reveal(k);
  }
  function settle() {
    clearTimeout(timer);
    timer = setTimeout(function () { pinY = window.pageYOffset; }, 200);
  }
  function pin(k) { pinned = k; pinY = null; settle(); spy(); }
  function onScroll() {
    if (pinned >= 0) {
      if (pinY === null) settle();
      else if (Math.abs(window.pageYOffset - pinY) > 40) pinned = -1;
    }
    spy();
  }
  // 地址里带的锚点：是某一段，或在某一段里面
  function pinHash() {
    var id = decodeURIComponent(location.hash.slice(1));
    var target = id && document.getElementById(id);
    if (!target) return;
    sections.forEach(function (s, i) { if (s && s.contains(target)) pin(i); });
  }

  function close() { if (!wide.matches) box.open = false; }
  // 打开时列表不能伸出屏幕，也不能钻到播放条底下。下面地方太小，先把这一行滚到顶上
  function fit() {
    if (wide.matches || !box.open) { list.style.maxHeight = ''; return; }
    var player = document.querySelector('.player');
    var floor = window.innerHeight - (player ? player.offsetHeight : 0) - 8;
    var room = floor - summary.getBoundingClientRect().bottom;
    if (room < Math.min(list.scrollHeight, 280)) {
      window.scrollTo({ top: window.pageYOffset + nav.getBoundingClientRect().top, behavior: 'instant' });
      room = floor - summary.getBoundingClientRect().bottom;
    }
    list.style.maxHeight = Math.max(120, room) + 'px';
  }
  function layout() {
    nav.classList.toggle('is-wide', wide.matches);
    box.open = wide.matches;
    fit();
    if (wide.matches) reveal(lit);
  }

  box.addEventListener('toggle', function () {
    if (!box.open || wide.matches) return;
    fit();
    reveal(lit);
  });
  links.forEach(function (a, i) {
    a.addEventListener('click', function () { close(); pin(i); });
  });
  document.addEventListener('pointerdown', function (e) { if (!nav.contains(e.target)) close(); });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || wide.matches || !box.open) return;
    close();
    summary.focus();
  });
  // 键盘移出导航也收起
  nav.addEventListener('focusout', function (e) { if (e.relatedTarget && !nav.contains(e.relatedTarget)) close(); });

  if (wide.addEventListener) wide.addEventListener('change', layout); else wide.addListener(layout);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', function () { if (box.open) fit(); spy(); });
  window.addEventListener('hashchange', pinHash);
  layout();
  spy();
  pinHash();
})();
