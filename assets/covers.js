// 翻唱歌的页面：一个播放按钮、一条进度条、锁屏信息、播放统计。不自动播放。
(function () {
  'use strict';
  var page = document.querySelector('.cover-page');
  var audio = page && page.querySelector('audio');
  if (!audio) return;
  var btn = page.querySelector('.big-play');
  var seek = page.querySelector('input[type="range"]');
  var cur = page.querySelector('.cur');
  var dur = page.querySelector('.dur');
  var status = page.querySelector('.status');
  var ICON_PLAY = btn.innerHTML;
  var ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
  var seeking = false;
  var counted = false;

  function length() { return isFinite(audio.duration) && audio.duration > 0 ? audio.duration : Number(page.dataset.duration); }
  function mmss(s) { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function mark() {
    var playing = !audio.paused && !audio.ended;
    btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    btn.setAttribute('aria-label', playing ? '暂停' : '播放');
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
  }
  // 直接在点击里调 play()：微信和 iPhone 只认用户手势里的调用
  function play() {
    status.textContent = '';
    if (audio.error) audio.load();
    var p = audio.play();
    if (p && p.catch) p.catch(function () { mark(); });
  }
  function toggle() { if (audio.paused) play(); else audio.pause(); }
  function position() {
    if (!seeking) seek.value = Math.round(audio.currentTime / length() * 1000) || 0;
    if (!seeking) cur.textContent = mmss(audio.currentTime);
    if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && isFinite(audio.duration)) {
      try { navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate }); } catch (e) {}
    }
  }

  btn.addEventListener('click', toggle);
  seek.addEventListener('input', function () { seeking = true; cur.textContent = mmss(seek.value / 1000 * length()); });
  seek.addEventListener('change', function () { seeking = false; audio.currentTime = seek.value / 1000 * length(); });
  audio.addEventListener('play', mark);
  audio.addEventListener('pause', mark);
  audio.addEventListener('ended', mark);
  audio.addEventListener('timeupdate', position);
  audio.addEventListener('loadedmetadata', function () { dur.textContent = mmss(audio.duration); });
  audio.addEventListener('error', function () { status.textContent = '没加载出来，点一下再试'; mark(); });
  page.addEventListener('contextmenu', function (e) { if (e.target.closest('.art, .deck')) e.preventDefault(); });
  // 真放出声了才记一次。统计脚本没加载到就什么都不记
  audio.addEventListener('playing', function () {
    if (counted) return;
    try {
      if (!window.goatcounter || !window.goatcounter.count) return;
      window.goatcounter.count({ path: 'play-cover:' + page.dataset.id, title: page.dataset.title, event: true });
      counted = true;
    } catch (e) {}
  });

  if ('mediaSession' in navigator && window.MediaMetadata) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: page.dataset.title, artist: page.dataset.artist, album: '翻唱',
      artwork: [{ src: new URL('cover.jpg', location.href).href, type: 'image/jpeg' }]
    });
    var set = function (k, fn) { try { navigator.mediaSession.setActionHandler(k, fn); } catch (e) {} };
    set('play', play);
    set('pause', function () { audio.pause(); });
    set('seekto', function (d) { if (d.seekTime != null) audio.currentTime = d.seekTime; });
    set('seekbackward', function (d) { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 10)); });
    set('seekforward', function (d) { audio.currentTime = Math.min(length(), audio.currentTime + (d.seekOffset || 10)); });
  }
})();
