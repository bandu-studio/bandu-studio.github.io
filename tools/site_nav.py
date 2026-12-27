"""全站共用的 head 声明、顶栏导航和页尾：从 _data/site.json 生成，写进各个页面。

页面里用两对标记圈出要替换的地方，标记之间的内容每次整段重写：
  <!-- site:head -->...<!-- /site:head -->
  <!-- site:nav -->...<!-- /site:nav -->
  <!-- site:footer -->...<!-- /site:footer -->
协议页另有 <!-- site:license --> 标记，全文照根目录 LICENSE 填。
加栏目只改 _data/site.json，再跑 python3 tools/build_music.py build。
"""
from __future__ import annotations

import hashlib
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
    ROOT / "contact" / "index.html": "/contact/",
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


def jumpbar_html(label: str, items, unit: str, bottom_last: bool = False) -> str:
    """页内分区导航。items 是 (段落 id, 名字, 条数)。样式和脚本在 assets/jumpbar.*。
    宽屏是内容左边的一竖栏，窄屏是吸顶的一行，点开是同一份竖排列表。放在 <div class="jumplayout"> 里用。"""
    lis = "".join(f'<li><a href="#{esc(i)}">{esc(t)}<small>{n} {unit}</small></a></li>' for i, t, n in items)
    extra = " data-bottom-last" if bottom_last else ""
    return (f'<nav class="jumpbar" aria-label="{esc(label)}"{extra}><details>'
            f'<summary><span class="jb-now">{esc(label)}</span><span class="jb-pos">共 {len(items)} 个</span></summary>'
            f'<ul>{lis}</ul></details></nav>')


def jumpbar_problems(page: str, items, unit: str, section_class: str, entry) -> list[str]:
    """直接读页面文件核跳转条：按钮和段落一一对上、顺序一致，条数和段里实际的条目、和数据都一致。
    entry 是段里一条内容开头的那串字，几种写法就给几串。"""
    nav = re.search(r'<nav class="jumpbar"[^>]*>.*?</nav>', page, re.S)
    if not nav:
        return ["页面里没有分区跳转条"]
    chips = re.findall(rf'<a href="#([^"]+)">[^<]*<small>(\d+) {unit}</small></a>', nav[0])
    entries = (entry,) if isinstance(entry, str) else entry
    secs = [(m[1], sum(m[2].count(e) for e in entries)) for m in
            re.finditer(rf'<section class="{section_class}" id="([^"]+)"(.*?)</section>', page, re.S)]
    want = [i for i, _t, _n in items]
    bad = []
    if [c[0] for c in chips] != want or [s[0] for s in secs] != want:
        bad.append(f"跳转按钮和段落对不上：按钮 {[c[0] for c in chips]}，段落 {[s[0] for s in secs]}，数据 {want}")
        return bad
    for (i, _t, n), (_c, shown), (_s, real) in zip(items, chips, secs):
        if not int(shown) == real == n:
            bad.append(f"跳转条的条数不对：{i} 按钮写 {shown}，段里有 {real}，数据是 {n}")
    return bad


def stats_url(site: dict) -> str:
    return (site.get("goatcounter") or "").strip()


def stats_html(site: dict) -> str:
    """统计脚本。收数地址为空时什么都不出，页面不会往外发请求。"""
    url = stats_url(site)
    if not url:
        return ""
    v = {n: hashlib.sha256((ROOT / "assets" / n).read_bytes()).hexdigest()[:10] for n in ("count.js", "stats.js")}
    return (f'<script data-goatcounter="{esc(url)}" async src="/assets/count.js?v={v["count.js"]}"></script>'
            f'<script src="/assets/stats.js?v={v["stats.js"]}" defer></script>')


def stats_problems(site: dict) -> list[str]:
    """收数地址和页面对得上：空着时哪一页都没有统计脚本，填了就每一页都有。"""
    url = stats_url(site)
    bad = []
    # 只认 https。本机测试用的假地址例外
    if url and not re.match(r"(https://[^/]+|http://127\.0\.0\.1:\d+)/count$", url):
        bad.append(f"_data/site.json 的 goatcounter 要写成 https://<代号>.goatcounter.com/count，现在是 {url}")
    for path in PAGES:
        page = path.read_text(encoding="utf-8")
        has = [w for w in ("assets/count.js", "assets/stats.js", "data-goatcounter") if w in page]
        if not url and has:
            bad.append(f"收数地址是空的，{path.relative_to(ROOT)} 里却有统计脚本：{has}")
        if url and (len(has) != 3 or esc(url) not in page):
            bad.append(f"{path.relative_to(ROOT)} 缺统计脚本，或收数地址不对")
    return bad


def head_html(site: dict) -> str:
    # 先停掉页面的继续加载，再把整页换掉。解析完成时再换一次，免得有内容漏进来
    block = (f'if(/{"|".join(BLOCKED_AGENTS)}/i.test(navigator.userAgent)){{'
             'var deny=function(){document.documentElement.innerHTML='
             f"""'<head><meta charset="utf-8"><title>{BLOCKED_MESSAGE}</title></head><body>{BLOCKED_MESSAGE}</body>'}};"""
             'window.stop();deny();document.addEventListener("DOMContentLoaded",deny)}')
    return f'<link rel="license" href="{LICENSE_URL}"><script>{block}</script>{stats_html(site)}'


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
    parts = [("head", head_html(site)), ("nav", nav_html(site, current)),
             ("footer", footer_html(site, footer_extra))]
    if current == LICENSE_URL:
        parts.append(("license", f'<pre class="license-text" lang="en">{esc(LICENSE.read_text(encoding="utf-8"))}</pre>'))
    for tag, body in parts:
        pat = re.compile(rf"<!-- site:{tag} -->.*?<!-- /site:{tag} -->", re.S)
        if not pat.search(page):
            raise SystemExit(f"页面里缺 <!-- site:{tag} --> 标记")
        page = pat.sub(lambda _m: f"<!-- site:{tag} -->{body}<!-- /site:{tag} -->", page)
    return page
