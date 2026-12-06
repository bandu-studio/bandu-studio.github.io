// 音乐页：底部播放条、播放整张、复制这首的链接、合集跳转条亮当前那张。
// 曲目数据由 tools/build_music.py 写在页里的 #music-data。没有脚本时，试听按钮直接打开音频文件。
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('music-data').textContent);
  var tracks = data.tracks;
  var byId = {};
  tracks.forEach(function (t, i) { t.index = i; byId[t.id] = t; });

  var audio = new Audio();
  audio.preload = 'none';
  var queue = [];      // 当前在放的这张合集的曲目
  var pos = -1;        // 在 queue 里放到第几首
  var current = null;

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  var player = $('.player');
  var el = {
    cover: $('.p-cover', player), title: $('.p-title', player), sub: $('.p-sub', player),
    toggle: $('.p-toggle', player), prev: $('.p-prev', player), next: $('.p-next', player),
    seek: $('.p-seek', player), cur: $('.p-cur', player), dur: $('.p-dur', player)
  };
  var ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 4.5v15l13-7.5z"/></svg>';
  var ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';

  function mmss(s) {
    if (!isFinite(s) || s < 0) s = 0;
    s = Math.floor(s);
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }
  function albumTracks(albumId) {
    return tracks.filter(function (t) { return t.album === albumId; });
  }

  function load(list, i, autoplay) {
    queue = list; pos = i; current = list[i];
    audio.src = current.src;
    el.cover.src = current.cover; el.cover.alt = '《' + current.title + '》封面';
    el.title.textContent = current.title;
    el.sub.textContent = data.artist + ' · ' + current.albumTitle;
    el.seek.value = 0; el.cur.textContent = '0:00'; el.dur.textContent = mmss(current.duration);
    if ('mediaSession' in navigator && window.MediaMetadata) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: current.title, artist: data.artist, album: current.albumTitle,
        artwork: [{ src: current.coverAbs, sizes: '360x360', type: 'image/jpeg' }]
      });
    }
    marks();
    if (autoplay) play();
  }
  function play() {
    if (!current) { load(albumTracks(tracks[0].album), 0, false); }
    var p = audio.play();
    if (p && p.catch) p.catch(function () { marks(); });
  }
  function pause() { audio.pause(); }
  function step(d) {
    if (!queue.length) return;
    var n = pos + d;
    if (n < 0) { audio.currentTime = 0; return; }
    if (n >= queue.length) { pause(); audio.currentTime = 0; return; }
    load(queue, n, true);
  }

  // 卡片和按钮上的「在放」状态
  function marks() {
    var playing = !audio.paused && !audio.ended;
    $$('.track').forEach(function (li) {
      var on = current && li.id === current.id;
      li.classList.toggle('is-playing', !!on);
      var b = $('.play', li);
      if (b) {
        var label = on && playing ? '暂停' : '试听';
        b.innerHTML = (on && playing ? ICON_PAUSE : ICON_PLAY) + '<span>' + label + '</span>';
        b.setAttribute('aria-pressed', on && playing ? 'true' : 'false');
      }
    });
    el.toggle.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    el.toggle.setAttribute('aria-label', playing ? '暂停' : '播放');
    el.prev.disabled = !current;
    el.next.disabled = !current || pos >= queue.length - 1;
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }

  audio.addEventListener('play', marks);
  audio.addEventListener('pause', marks);
  audio.addEventListener('ended', function () { step(1); });
  audio.addEventListener('loadedmetadata', function () { el.dur.textContent = mmss(audio.duration); });
  audio.addEventListener('timeupdate', function () {
    if (!audio.duration) return;
    if (!seeking) el.seek.value = Math.round(audio.currentTime / audio.duration * 1000);
    el.cur.textContent = mmss(audio.currentTime);
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState) {
      try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate }); } catch (e) {}
    }
  });
  audio.addEventListener('error', function () {
    if (current) { el.sub.textContent = '这首没加载出来，换一首试试'; }
    marks();
  });

  var seeking = false;
  el.seek.addEventListener('input', function () {
    seeking = true;
    if (audio.duration) el.cur.textContent = mmss(el.seek.value / 1000 * audio.duration);
  });
  el.seek.addEventListener('change', function () {
    seeking = false;
    if (audio.duration) audio.currentTime = el.seek.value / 1000 * audio.duration;
  });
  el.toggle.addEventListener('click', function () { audio.paused ? play() : pause(); });
  el.prev.addEventListener('click', function () { audio.currentTime > 3 ? (audio.currentTime = 0) : step(-1); });
  el.next.addEventListener('click', function () { step(1); });

  // 每首的试听按钮：放这首，放完接着放同一张合集的下一首
  $$('.play[data-track]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      e.preventDefault();
      var t = byId[b.dataset.track];
      if (current === t) { audio.paused ? play() : pause(); return; }
      var list = albumTracks(t.album);
      load(list, list.indexOf(t), true);
    });
  });
  // 播放整张：从这张合集第一首放起
  $$('.play-all[data-album]').forEach(function (b) {
    b.addEventListener('click', function () { load(albumTracks(b.dataset.album), 0, true); });
  });

  // 锁屏和耳机按键
  if ('mediaSession' in navigator) {
    var ms = navigator.mediaSession;
    var set = function (k, fn) { try { ms.setActionHandler(k, fn); } catch (e) {} };
    set('play', play);
    set('pause', pause);
    set('previoustrack', function () { step(-1); });
    set('nexttrack', function () { step(1); });
    set('seekto', function (d) { if (d.seekTime != null) audio.currentTime = d.seekTime; });
    set('seekbackward', function (d) { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 10)); });
    set('seekforward', function (d) { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + (d.seekOffset || 10)); });
  }

  // 分享：复制这首的链接。剪贴板写不进时，弹框显示链接让人长按复制
  var toast = $('.toast');
  var toastTimer;
  function say(msg) {
    toast.textContent = msg; toast.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { toast.classList.remove('show'); }, 3000);
  }
  var box = $('.share-box');
  var boxUrl = $('.share-url', box);
  var lastFocus = null;
  function openBox(url) {
    lastFocus = document.activeElement;
    boxUrl.textContent = url;
    box.hidden = false;
    $('.share-close', box).focus();
    var r = document.createRange(); r.selectNodeContents(boxUrl);
    var sel = window.getSelection(); if (sel) { sel.removeAllRanges(); sel.addRange(r); }
  }
  function closeBox() {
    box.hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  $('.share-close', box).addEventListener('click', closeBox);
  box.addEventListener('click', function (e) { if (e.target === box) closeBox(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !box.hidden) closeBox(); });

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '0'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }
  // 复制在点击的同一步里同步发起：Safari 内核（iPhone 上的各家浏览器都是）只认用户手势里直接调的剪贴板。
  // 结果只出一个：复制成了出提示，其余一律出弹框（接口没有、抛错、被拒、迟迟没回音）。
  function share(url) {
    var settled = false;
    function result(ok) {
      if (settled) return;
      settled = true;
      if (ok) say('链接已复制，粘贴给朋友就能听这首');
      else openBox(url);
    }
    var p = null;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        p = navigator.clipboard.writeText(url);
      }
    } catch (e) { p = null; }
    if (p && typeof p.then === 'function') {
      p.then(function () { result(true); }, function () { result(false); });
      setTimeout(function () { result(false); }, 1500);
      return;
    }
    result(legacyCopy(url));
  }
  $$('button.share[data-share]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var id = btn.getAttribute('data-share');
      var url = location.href.split('#')[0] + '#' + id;
      share(url);
      try { history.replaceState(null, '', '#' + id); } catch (e) {}
    });
  });

  // 打开带这首锚点的链接：滚到这首、闪一下。图和字加载完位置会变，再定位一次
  // 改过名的旧号：照页里的改名表换成新号，地址栏也换成新链接
  // 合集的新链接由浏览器自己滚过去，旧号的合集链接浏览器找不到，也在这里定位
  var oldAlbum = false;
  function current_id() {
    var id = decodeURIComponent(location.hash.slice(1));
    var renamed = data.renamed || {};
    if (id && renamed.hasOwnProperty(id)) {
      id = renamed[id];
      var el = document.getElementById(id);
      oldAlbum = !!(el && el.classList.contains('album'));
      try { history.replaceState(null, '', '#' + id); } catch (e) {}
    }
    return id;
  }
  function land(flash) {
    var id = current_id();
    var li = id && document.getElementById(id);
    if (!li || !(li.classList.contains('track') || (oldAlbum && li.classList.contains('album')))) return;
    // 页面是平滑滚动，落点要一下到位，不然后面再定位会打断它
    var root = document.documentElement, prev = root.style.scrollBehavior;
    root.style.scrollBehavior = 'auto';
    var margin = parseFloat(getComputedStyle(li).scrollMarginTop) || 0;
    window.scrollTo(0, li.getBoundingClientRect().top + window.pageYOffset - margin);
    root.style.scrollBehavior = prev;
    if (flash && li.classList.contains('track')) {
      li.classList.remove('is-flash'); void li.offsetWidth; li.classList.add('is-flash');
    }
  }
  if (location.hash) {
    land(true);
    window.addEventListener('load', function () { land(false); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { land(false); });
  }
  window.addEventListener('hashchange', function () { land(true); });

  // 合集跳转条：亮起当前看到的那张，手机上把它滑进视野
  var chips = $$('nav.albums a');
  var sections = chips.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
  var bar = $('nav.albums ul');
  var lit = -1;
  function spy() {
    var y = 90, k = -1;
    sections.forEach(function (s, i) { if (s && s.getBoundingClientRect().top <= y) k = i; });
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
  marks();
})();
