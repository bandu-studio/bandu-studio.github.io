"""全站共用的顶栏导航和页尾：从 _data/site.json 生成，写进各个页面。

页面里用两对标记圈出要替换的地方，标记之间的内容每次整段重写：
  <!-- site:nav -->...<!-- /site:nav -->
  <!-- site:footer -->...<!-- /site:footer -->
加栏目只改 _data/site.json，再跑 python3 tools/build_music.py build。
"""
from __future__ import annotations

import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "_data" / "site.json"
# 用了全站顶栏和页尾的页面：路径、在导航里算哪一项
PAGES = {
    ROOT / "index.html": "/",
    ROOT / "music" / "index.html": "/music/",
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


def footer_html(site: dict, extra: str = "") -> str:
    f = site["footer"]
    lines = [extra] if extra else []
    # 联系方式还没给时不出这一行，不放空框
    if (f.get("contact") or "").strip():
        lines.append(f'<p class="site-contact">{esc(f["contact"])}</p>')
    lines.append(f'<p class="site-copy">{esc(f["copyright"])}</p>')
    return f'<footer class="site-footer">{"".join(lines)}</footer>'


def fill(page: str, site: dict, current: str, footer_extra: str = "") -> str:
    """把页面里两对标记之间的内容换成生成的顶栏和页尾。"""
    for tag, body in (("nav", nav_html(site, current)), ("footer", footer_html(site, footer_extra))):
        pat = re.compile(rf"<!-- site:{tag} -->.*?<!-- /site:{tag} -->", re.S)
        if not pat.search(page):
            raise SystemExit(f"页面里缺 <!-- site:{tag} --> 标记")
        page = pat.sub(lambda _m: f"<!-- site:{tag} -->{body}<!-- /site:{tag} -->", page)
    return page
