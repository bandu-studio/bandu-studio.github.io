#!/usr/bin/env python3
"""半渡「找我聊」页：读 contact/data/contact.json 出页面，并核页面、图和录屏。

用法：
  python3 tools/build_contact.py build    写 contact/index.html
  python3 tools/build_contact.py check    核页面和数据对得上、链接指得到片子、文件没超、没有不许出现的字

这个程序只写 contact/index.html。导航和页尾照样从 _data/site.json 生成。
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_video as video_mod  # noqa: E402  借它的封面、工具名名单和读图
import site_nav as site_mod  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
CONTACT = ROOT / "contact"
DATA = CONTACT / "data" / "contact.json"
PAGE = CONTACT / "index.html"
CSS = CONTACT / "contact.css"
JS = CONTACT / "contact.js"
CHAT_CSS = CONTACT / "chat.css"
CHAT_JS = CONTACT / "chat.js"
MEDIA = CONTACT / "media"
SHARE = CONTACT / "img" / "share.jpg"

VIDEO_MAX = 500_000
# 这一页不许出现：价钱、承接接单一类的字、微信号和二维码。视频号的片子链接除外
BANNED = re.compile(r"承接|接单|价钱|价格|报价|收费|\d\s*(?:万)?元|[¥￥]|微信号|加微信|二维码|wxid|weixin(?!\.qq\.com/sph/[A-Za-z0-9]+\")")

esc = site_mod.esc
asset_hash = video_mod.asset_hash


def load() -> dict:
    return json.loads(DATA.read_text(encoding="utf-8"))


NARROW = "(max-width: 720px)"   # 和 contact.css 里单列的断点一致
BENCH = ("wide", "narrow")       # 录屏出两份：电脑一长条，手机两列三行


def media(name: str, kind: str, ext: str) -> Path:
    return MEDIA / f"{name}-{kind}.{ext}"


def phrases(s: str) -> str:
    """按逗号和句号分成小段，整段不拆开：换行只落在标点后面。"""
    return "".join(f'<span class="ph">{esc(x)}</span>' for x in re.findall(r"[^，。]+[，。]?", s))


def url(p: Path) -> str:
    return f"media/{p.name}?v={asset_hash(p)}"


def card(c) -> str:
    body = f'\n    <h3>{esc(c["title"])}</h3>\n    <p>{esc(c["text"])}</p>\n  '
    if c.get("film"):
        cover = video_mod.IMG / f"{c['film']}.jpg"
        return (f'\n  <a class="case" href="/video/#{esc(c["film"])}">\n'
                f'    <img src="/video/img/{esc(c["film"])}.jpg?v={asset_hash(cover)}" alt="{esc(c["alt"])}" width="1280" height="720">'
                f'{body}</a>')
    name = c["video"]
    size = {k: video_mod.jpeg_size(media(name, k, "jpg")) for k in BENCH}
    (ww, wh), (nw, nh) = size["wide"], size["narrow"]
    # 封面走 <picture>，只下当前宽度那一份。视频地址由 contact.js 进了视野才挂上
    return (f'\n  <div class="case bench">\n'
            f'    <div class="screen">\n'
            f'      <picture>\n'
            f'        <source media="{NARROW}" srcset="{url(media(name, "narrow", "jpg"))}" width="{nw}" height="{nh}">\n'
            f'        <img src="{url(media(name, "wide", "jpg"))}" alt="{esc(c["alt"])}" width="{ww}" height="{wh}">\n'
            f'      </picture>\n'
            f'      <video muted playsinline webkit-playsinline preload="none" aria-hidden="true" '
            f'data-media="{NARROW}" data-wide="{url(media(name, "wide", "mp4"))}" '
            f'data-narrow="{url(media(name, "narrow", "mp4"))}"></video>\n'
            f'    </div>{body}</div>')


def account(a) -> str:
    name = f'<span class="name">{esc(a["name"])}</span>'
    if a.get("number"):
        i = esc(a["id"])
        # 号码本身就是主页链接。复制按钮读链接里的文字，拿到的还是号码
        return (f'<li>{name}<a class="value" id="n-{i}" href="{esc(a["url"])}" rel="noopener" '
                f'data-contact="{i}">{esc(a["number"])}</a>'
                f'<button class="copy" type="button" data-copy="n-{i}" data-id="{i}" '
                f'aria-label="复制{esc(a["name"])}" aria-live="polite" hidden>复制</button></li>')
    if a.get("url"):
        return (f'<li>{name}<a class="value" href="{esc(a["url"])}" rel="noopener" '
                f'data-contact="{esc(a["id"])}">{esc(a["text"])}</a></li>')
    return f'<li>{name}<span class="value">{esc(a["plain"])}</span></li>'


def chat_section(c) -> str:
    """网页聊天框。开关没开时什么都不出。整段先藏着，chat.js 跑起来才露面：没有脚本就当没有。"""
    if not c or not c.get("enabled"):
        return ""
    offline = esc(c["offline"])
    terms = "".join(f"\n        <li>{esc(t)}</li>" for t in c["terms"])
    return f"""<link rel="stylesheet" href="chat.css?v={asset_hash(CHAT_CSS)}">
<section class="part chat" id="chat" aria-labelledby="h-chat" data-api="{esc(c["api"])}" hidden>
  <h2 id="h-chat">{esc(c["title"])}</h2>
  <p class="chat-lead">{esc(c["lead"])}</p>
  <p class="chat-offline" role="status" hidden>{offline}</p>
  <form class="chat-start" novalidate>
    <input type="email" name="email" placeholder="{esc(c["email_hint"])}" aria-label="邮箱" autocomplete="email" maxlength="254">
    <label class="chat-agree"><input type="checkbox" name="agree"><span>{esc(c["agree"])}</span></label>
    <details>
      <summary>{esc(c["more"])}</summary>
      <ul>{terms}
      </ul>
    </details>
    <button type="submit">{esc(c["start"])}</button>
  </form>
  <div class="chat-room" hidden>
    <ol class="chat-log" aria-live="polite"></ol>
    <form class="chat-send">
      <textarea name="text" rows="3" placeholder="{esc(c["input_hint"])}" aria-label="消息"></textarea>
      <button type="submit">{esc(c["send"])}</button>
    </form>
    <button class="chat-forget" type="button" data-again="{esc(c["forget_again"])}">{esc(c["forget"])}</button>
  </div>
  <p class="chat-error" role="alert" hidden></p>
</section>
<script src="chat.js?v={asset_hash(CHAT_JS)}" defer></script>

"""


def render(data, site) -> str:
    base = site["url"].rstrip("/") + "/contact/"
    page = PAGE_TMPL.format(
        title=esc(data["title"]), desc=esc(data["lead"]), base=esc(base),
        v_share=asset_hash(SHARE), v_site=asset_hash(video_mod.SITE_CSS),
        v_css=asset_hash(CSS), v_js=asset_hash(JS),
        lead=phrases(data["lead"]), cards_title=esc(data["cards_title"]),
        cards="".join(card(c) for c in data["cards"]),
        topics_title=esc(data["topics_title"]),
        topics="".join(f'\n    <div><dt>{esc(t["name"])}</dt><dd>{esc(t["text"])}</dd></div>' for t in data["topics"]),
        find_title=esc(data["find_title"]), find_lead=esc(data["find_lead"]),
        accounts="".join("\n    " + account(a) for a in data["accounts"]),
        tips="".join(f"<p>{phrases(t)}</p>" for t in data["tips"]),
        chat=chat_section(data.get("chat")),
    )
    return site_mod.fill(page, site, "/contact/")


PAGE_TMPL = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>半渡 · {title}</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{base}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="半渡">
<meta property="og:title" content="半渡 · {title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{base}">
<meta property="og:image" content="{base}img/share.jpg?v={v_share}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="《沈阳地铁》封面">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="半渡 · {title}">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{base}img/share.jpg?v={v_share}">
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/site.css?v={v_site}">
<link rel="stylesheet" href="contact.css?v={v_css}">
<!-- site:head --><!-- /site:head -->
<!-- 这一页由 tools/build_contact.py 生成，不手改。改内容改 contact/data/contact.json，改导航改 _data/site.json。 -->
</head>
<body>
<header><!-- site:nav --><!-- /site:nav --></header>
<main class="wrap">
<h1>{title}</h1>
<p class="lead">{lead}</p>

<section class="part" aria-labelledby="h-cases">
  <h2 id="h-cases">{cards_title}</h2>
  <div class="cases">{cards}
  </div>
</section>

<section class="part" aria-labelledby="h-topics">
  <h2 id="h-topics">{topics_title}</h2>
  <dl class="topics">{topics}
  </dl>
</section>

{chat}<section class="part" aria-labelledby="h-find">
  <h2 id="h-find">{find_title}</h2>
  <p class="find-lead">{find_lead}</p>
  <ul class="accounts">{accounts}
  </ul>
  <div class="tips">{tips}</div>
</section>
</main>
<!-- site:footer --><!-- /site:footer -->
<script src="contact.js?v={v_js}" defer></script>
</body>
</html>
"""


def check(data, site) -> list[str]:
    bad = []
    films = {f["id"] for f in video_mod.films(video_mod.load())}
    for c in data["cards"]:
        if c.get("film"):
            if c["film"] not in films:
                bad.append(f"卡片「{c['title']}」指的片子视频页上没有：{c['film']}")
            if not (video_mod.IMG / f"{c['film']}.jpg").is_file():
                bad.append(f"缺封面 video/img/{c['film']}.jpg")
            continue
        for kind in BENCH:
            mp4, jpg = media(c["video"], kind, "mp4"), media(c["video"], kind, "jpg")
            if not mp4.is_file():
                bad.append(f"缺录屏 {mp4.relative_to(ROOT)}")
            else:
                if mp4.stat().st_size > VIDEO_MAX:
                    bad.append(f"录屏超过 0.5 MB：{mp4.name} {mp4.stat().st_size} 字节")
                if b"soun" in mp4.read_bytes():
                    bad.append(f"录屏里有声音轨，要静音版：{mp4.name}")
            if not jpg.is_file():
                bad.append(f"缺录屏封面 {jpg.relative_to(ROOT)}")
            elif jpg.stat().st_size > video_mod.COVER_MAX or not video_mod.jpeg_size(jpg):
                bad.append(f"录屏封面太大或读不出尺寸：{jpg.relative_to(ROOT)}")
    if not SHARE.is_file():
        bad.append("缺分享图 contact/img/share.jpg")
    elif video_mod.jpeg_size(SHARE) != video_mod.SHARE_SIZE or SHARE.stat().st_size > video_mod.COVER_MAX:
        bad.append("分享图要是 1200×630，200 KB 以内")
    if any(x.startswith("缺") for x in bad):
        return bad   # 缺文件就出不了页面
    if not PAGE.is_file() or PAGE.read_text(encoding="utf-8") != render(data, site):
        bad.append("contact/index.html 和数据对不上，跑 python3 tools/build_contact.py build")
    if [n["href"] for n in site["nav"]][-1] != "/contact/":
        bad.append("导航最后一项要是「找我聊」")
    if PAGE.is_file():
        page = PAGE.read_text(encoding="utf-8")
        visible = html.unescape(re.sub(
            r"<!-- site:head -->.*?<!-- /site:head -->|<!-- site:footer -->.*?<!-- /site:footer -->|<!--.*?-->",
            "", page, flags=re.S))
        for label, pat in (("不许出现的字", BANNED), ("工具或模型名", video_mod.TOOL_WORDS)):
            m = pat.search(visible)
            if m:
                bad.append(f"找我聊页出现了{label}：{m[0]}")
    for a in data["accounts"]:
        if a.get("number") and not a.get("url", "").startswith("https://"):
            bad.append(f"{a['name']} 缺 https 开头的主页链接")
    chat = data.get("chat") or {}
    if chat.get("enabled") and not chat.get("api", "").startswith("https://"):
        bad.append("聊天框的后端地址要以 https:// 开头")
    return bad + site_mod.stats_problems(site)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=("build", "check"))
    a = ap.parse_args()
    data, site = load(), site_mod.load()
    if a.cmd == "build":
        PAGE.write_text(render(data, site), encoding="utf-8")
        print("写了 contact/index.html")
        return
    bad = check(data, site)
    if bad:
        print("\n".join(bad), file=sys.stderr)
        raise SystemExit(1)
    print("找我聊页检查通过")


if __name__ == "__main__":
    main()
