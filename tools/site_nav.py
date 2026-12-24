"""全站共用的 head 声明、顶栏导航和页尾：从 _data/site.json 生成，写进各个页面。

页面里用两对标记圈出要替换的地方，标记之间的内容每次整段重写：
  <!-- site:head -->...<!-- /site:head -->
  <!-- site:nav -->...<!-- /site:nav -->
  <!-- site:footer -->...<!-- /site:footer -->
协议页另有 <!-- site:license --> 标记，全文照根目录 LICENSE 填。
加栏目只改 _data/site.json，再跑 python3 tools/build_music.py build。
"""
from __future__ import annotations

import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "_data" / "site.json"
LICENSE = ROOT / "LICENSE"
LICENSE_URL = "/license/"
# 浏览器标识里带这几个完整字样的，整页换成那一句话，不分大小写。不用「Claude」模糊匹配，免得误伤普通用户。
# 和 tools/edge/src/rules.js 是同一份名单，测试会核两边一致。
BLOCKED_AGENTS = ("ClaudeBot", "Claude-User", "Claude-SearchBot", "Claude-Agent", "Claude-Web", "Claude-Code", "anthropic-ai")
BLOCKED_MESSAGE = "对方是邪恶的公司，禁止访问"
# 用了全站顶栏和页尾的页面：路径、在导航里算哪一项
PAGES = {
    ROOT / "index.html": "/",
    ROOT / "video" / "index.html": "/video/",
    ROOT / "music" / "index.html": "/music/",
    ROOT / "license" / "index.html": LICENSE_URL,
}


def load() -> dict:
    return json.loads(SITE.read_text(encoding="utf-8"))


def esc(s) -> str:
    return html.escape(str(s), quote=True)


def nav_html(site: dict, current: str) -> str:
    items = []
    for it in site["nav"]:
        cur = ' aria-current="page"' if it["href"] == current else ""
        items.append(f'<li><a href="{esc(it["href"])}"{cur}>{esc(it["title"])}</a></li>')
    return (
        '<nav class="site-nav" aria-label="全站">'
        '<a class="site-brand" href="/">半渡</a>'
        f'<ul>{"".join(items)}</ul></nav>'
    )


def head_html() -> str:
    # 先停掉页面的继续加载，再把整页换掉。解析完成时再换一次，免得有内容漏进来
    block = (f'if(/{"|".join(BLOCKED_AGENTS)}/i.test(navigator.userAgent)){{'
             'var deny=function(){document.documentElement.innerHTML='
             f"""'<head><meta charset="utf-8"><title>{BLOCKED_MESSAGE}</title></head><body>{BLOCKED_MESSAGE}</body>'}};"""
             'window.stop();deny();document.addEventListener("DOMContentLoaded",deny)}')
    return f'<link rel="license" href="{LICENSE_URL}"><script>{block}</script>'


def footer_html(site: dict, extra: str = "") -> str:
    f = site["footer"]
    lines = [extra] if extra else []
    # 联系方式还没给时不出这一行，不放空框
    if (f.get("contact") or "").strip():
        lines.append(f'<p class="site-contact">{esc(f["contact"])}</p>')
    lines.append(f'<p class="site-license"><a href="{LICENSE_URL}" rel="license">{esc(f["license"])}</a></p>')
    lines.append(f'<p class="site-copy">{esc(f["copyright"])}</p>')
    return f'<footer class="site-footer">{"".join(lines)}</footer>'


def fill(page: str, site: dict, current: str, footer_extra: str = "") -> str:
    """把页面里各对标记之间的内容换成生成的内容。"""
    parts = [("head", head_html()), ("nav", nav_html(site, current)),
             ("footer", footer_html(site, footer_extra))]
    if current == LICENSE_URL:
        parts.append(("license", f'<pre class="license-text" lang="en">{esc(LICENSE.read_text(encoding="utf-8"))}</pre>'))
    for tag, body in parts:
        pat = re.compile(rf"<!-- site:{tag} -->.*?<!-- /site:{tag} -->", re.S)
        if not pat.search(page):
            raise SystemExit(f"页面里缺 <!-- site:{tag} --> 标记")
        page = pat.sub(lambda _m: f"<!-- site:{tag} -->{body}<!-- /site:{tag} -->", page)
    return page
