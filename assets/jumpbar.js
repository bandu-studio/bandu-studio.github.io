// 页内分区跳转条：亮起当前看到的那一段，手机上把它滑进视野。音乐页和视频页共用。
// 带 data-bottom-last 的条：滚到页底时亮最后一个。最后一段太短、顶不到上沿的页面用。
(function () {
  'use strict';
  var nav = document.querySelector('nav.jumpbar');
  if (!nav) return;
  var chips = Array.prototype.slice.call(nav.querySelectorAll('a'));
  var sections = chips.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  var bar = nav.querySelector('ul');
  var bottomLast = nav.hasAttribute('data-bottom-last');
  var lit = -1;
  function spy() {
    var y = 90, k = -1;
    sections.forEach(function (s, i) { if (s && s.getBoundingClientRect().top <= y) k = i; });
    if (bottomLast && window.pageYOffset > 0 &&
        window.innerHeight + window.pageYOffset >= document.documentElement.scrollHeight - 2) k = sections.length - 1;
    if (k === lit) return;
    lit = k;
    chips.forEach(function (a, i) {
      a.classList.toggle('is-current', i === k);
      if (i === k) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
    });
    if (k >= 0) {
      var c = chips[k];
      var left = c.offsetLeft - (bar.clientWidth - c.offsetWidth) / 2;
      bar.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
    }
  }
  window.addEventListener('scroll', spy, { passive: true });
  window.addEventListener('resize', spy);
  spy();
})();
