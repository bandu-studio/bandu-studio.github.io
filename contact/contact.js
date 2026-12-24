// 「找我聊」页：录屏进了视野才播，账号的复制按钮。没有脚本时录屏停在封面图，账号照样能长按选中。
(function () {
  'use strict';

  // 录屏：静音循环。系统设了「减少动态效果」就只显示封面
  var video = document.querySelector('video[data-inview]');
  if (video && window.IntersectionObserver) {
    var still = window.matchMedia('(prefers-reduced-motion: reduce)');
    var seen = false;
    var sync = function () {
      if (seen && !still.matches) {
        video.muted = true;
        var p = video.play();
        if (p && p.catch) p.catch(function () {});   // 浏览器不让自动播，就停在封面
      } else {
        video.pause();
        if (still.matches && video.currentSrc) video.load();   // 播到一半改了设置，退回封面
      }
    };
    new IntersectionObserver(function (es) {
      seen = es[es.length - 1].isIntersecting;
      sync();
    }, { threshold: .4 }).observe(video);
    if (still.addEventListener) still.addEventListener('change', sync);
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
