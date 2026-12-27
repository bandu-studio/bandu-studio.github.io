// 「找我聊」页：录屏进了视野播一遍，账号的复制按钮，聊天关着时给旧链接的一句话。没有脚本时录屏停在封面图，账号照样能长按选中。
(function () {
  'use strict';

  // 录屏：进了视野播一遍，停在最后一格。整个离开视野再回来才重播。
  // 系统设了「减少动态效果」、或浏览器不让自动播，就一直是封面图（最后一格）
  var video = document.querySelector('.bench video');
  if (video && window.IntersectionObserver) {
    var still = window.matchMedia('(prefers-reduced-motion: reduce)');
    var narrow = window.matchMedia(video.getAttribute('data-media'));
    var shown = false, armed = true;   // shown：露出四成以上；armed：离开过，下次进来要播
    var play = function () {
      if (!shown || !armed || still.matches) return;
      armed = false;
      var src = video.getAttribute(narrow.matches ? 'data-narrow' : 'data-wide');
      if (video.getAttribute('src') !== src) video.src = src;
      else video.currentTime = 0;
      video.muted = true;
      var p = video.play();
      if (p && p.catch) p.catch(function () {});
    };
    var reset = function () {   // 退回封面图
      video.pause();
      video.classList.remove('on');
      armed = true;
    };
    video.addEventListener('playing', function () { video.classList.add('on'); });
    new IntersectionObserver(function (es) {
      var e = es[es.length - 1];
      shown = e.isIntersecting && e.intersectionRatio >= .4;
      if (!e.isIntersecting) reset();
      else play();
    }, { threshold: [0, .4] }).observe(video.parentNode);
    var changed = function () { reset(); play(); };
    if (still.addEventListener) {
      still.addEventListener('change', changed);
      narrow.addEventListener('change', changed);
    }
  }

  // 网页聊天关着时，回信里的旧链接（#c=凭证）还会被点开：告诉他去哪聊，凭证从地址里抹掉。
  // 页面上挂着 chat.js 时不动手，凭证留给它读
  function oldLink() {
    if (location.hash.indexOf('#c=') !== 0) return;
    history.replaceState(null, '', location.pathname + location.search);
    var h1 = document.querySelector('main h1');
    if (!h1 || document.querySelector('.chat-closed')) return;
    var p = document.createElement('p');
    p.className = 'chat-closed';
    p.setAttribute('role', 'status');
    p.textContent = '网页聊天先关了。想聊，去下面四个平台给「半渡旅人」发私信。';
    h1.parentNode.insertBefore(p, h1.nextSibling);
  }
  if (!document.querySelector('script[src*="/assets/chat.js"]')) {
    oldLink();
    window.addEventListener('hashchange', oldLink);
  }

  // 复制账号
  function select(el) {
    var r = document.createRange();
    r.selectNodeContents(el);
    var s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }
  function oldCopy(el) {   // 有些内置浏览器没有 clipboard 接口
    select(el);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    if (ok) window.getSelection().removeAllRanges();
    return ok;
  }
  function say(btn, text) {
    btn.textContent = text;
    clearTimeout(btn.timer);
    btn.timer = setTimeout(function () { btn.textContent = '复制'; }, 2000);
  }
  Array.prototype.forEach.call(document.querySelectorAll('button.copy'), function (btn) {
    var el = document.getElementById(btn.getAttribute('data-copy'));
    function done(ok) {
      if (!ok) { select(el); say(btn, '长按复制'); return; }
      say(btn, '已复制');
      document.dispatchEvent(new CustomEvent('bandu:copied', { detail: { id: btn.getAttribute('data-id') } }));
    }
    btn.hidden = false;
    btn.addEventListener('click', function () {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(el.textContent).then(
          function () { done(true); },
          function () { done(oldCopy(el)); });
      } else done(oldCopy(el));
    });
  });
})();
