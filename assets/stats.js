// 站内事件统计。只有 _data/site.json 填了收数地址，页头才会引这个文件和 count.js。
// 统计脚本没加载到或者坏了，就什么都不记，播放和下载照常。
(function () {
  'use strict';
  var played = {};   // 每次打开页面，每条片、每首歌的播放只记第一次

  function send(name, title) {
    try {
      if (!window.goatcounter || !window.goatcounter.count) return false;
      window.goatcounter.count({ path: name, title: title, event: true });
      return true;
    } catch (e) { return false; }
  }
  function once(name, title) {
    if (!played[name] && send(name, title)) played[name] = true;
  }
  function filmTitle(film) {
    var h = film.querySelector('h3');
    return h ? h.textContent : film.id;
  }

  // 视频页：媒体事件不冒泡，在捕获阶段听
  document.addEventListener('playing', function (e) {
    var film = e.target.closest && e.target.closest('article.film');
    if (film) once('play-video:' + film.id, filmTitle(film));
  }, true);

  // 音乐页：播放器不在页面结构里，由 player.js 发事件过来
  document.addEventListener('bandu:playing', function (e) {
    once('play-music:' + e.detail.id, e.detail.title);
  });

  // 找我聊页：复制账号成功后由 contact.js 发事件过来
  var accounts = { douyin: '抖音号', xiaohongshu: '小红书号' };
  var platforms = { douyin: '抖音', xiaohongshu: '小红书', bilibili: ' B 站', channels: '视频号' };
  document.addEventListener('bandu:copied', function (e) {
    if (accounts[e.detail.id]) send('copy-' + e.detail.id, '复制' + accounts[e.detail.id]);
  });

  function musicTitle(id) {
    try {
      var list = JSON.parse(document.getElementById('music-data').textContent).tracks;
      for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].title;
    } catch (e) {}
    return id;
  }

  function clicked(e) {
    if (e.type === 'auxclick' && e.button !== 1) return;   // 中键算打开，右键不算
    var a = e.target.closest && e.target.closest('a');
    if (!a) return;
    var to = a.getAttribute('data-contact');   // 找我聊页的主页链接
    if (platforms[to]) { send('to-' + to + ':contact', '找我聊页点' + platforms[to]); return; }
    var film = a.closest('article.film');
    if (film) {
      if (a.classList.contains('dl')) send('download-video:' + film.id, filmTitle(film));
      else if (a.getAttribute('data-to')) send('to-' + a.getAttribute('data-to') + ':' + film.id, filmTitle(film));
      return;
    }
    var track = a.classList.contains('dl') && a.closest('li.track');
    if (track) send('download-music:' + track.id, musicTitle(track.id));
  }
  document.addEventListener('click', clicked);
  document.addEventListener('auxclick', clicked);
})();
