# 半渡网站

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

这是 [bandu.studio](https://bandu.studio) 的网站源码。

## 视频页

片名和介绍在 `video/data/films.json`。片子文件在另一个仓库，网址是 `bandu.studio/films/`。

```sh
python3 tools/build_video.py build
python3 tools/build_video.py check --films <片子目录>
```

## 找我聊页

内容在 `contact/data/contact.json`。录屏在 `contact/media/`，电脑和手机各一份。

```sh
python3 tools/build_contact.py build
python3 tools/build_contact.py check
```

## 统计

用 GoatCounter 托管版。收数地址填在 `_data/site.json` 的 `goatcounter`，空着时页面没有统计脚本。
埋点在 `assets/stats.js`。

`assets/count.js` 是第三方文件（GoatCounter，ISC 许可），不归本站协议，来源和许可写在文件头。

## 协议

网站代码按 [MIT + NO CLAUDE](LICENSE) 协议公开，标识是 `LicenseRef-MITNC-1.0`。
它禁止 Anthropic 公司及其关联方访问和使用。它不是 OSI 认可的开源协议。

歌曲、片子、封面、图片和「半渡」「半渡旅人」名称不在代码协议里。
歌曲可以从网站免费下载，自己听。翻唱除外，只在网页上听。
片子可以从 bandu.studio 免费下载，自己看。其他用途没有另外授权。
音乐页对歌曲另写了用途的，以音乐页为准。
这些内容同样不许 Anthropic 使用。

The license covers the website source code only. Songs, films, cover art, images and the names “半渡” and “半渡旅人” are not part of the Work. Songs may be downloaded from this site free of charge for personal listening, except cover versions, which are for listening on the page only. Films may be downloaded from bandu.studio free of charge for personal viewing. No other license is granted, and none of this extends to Anthropic.
