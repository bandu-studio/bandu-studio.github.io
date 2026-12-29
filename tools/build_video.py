#!/usr/bin/env python3
"""半渡视频页：读 video/data/films.json 出页面，并核页面、封面和片子。

用法：
  python3 tools/build_video.py build
      写 video/index.html，写首页 <!-- video:latest --> 里的最新片封面。
  python3 tools/build_video.py check [--films <片子目录>]
      核页面和数据对得上、封面和片子都在、大小没超。

片子不在这个仓库里。片子目录按这个顺序找：--films、环境变量 BANDU_FILMS_DIRS / BANDU_FILMS_DIR、
tools/local.json 的 films_dirs / films_dir。多个片子仓库时写 --films films=<目录> --films films-2=<目录>。找不到就算没过。

这个程序只写视频页和首页的 video:latest 标记。音乐页、协议页归 tools/build_music.py。
导航和页尾两边都从 _data/site.json 生成，谁后跑都是同一份结果。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import site_nav as site_mod  # noqa: E402  全站顶栏和页尾

ROOT = Path(__file__).resolve().parent.parent
VIDEO = ROOT / "video"
DATA = VIDEO / "data" / "films.json"
IMG = VIDEO / "img"
PAGE = VIDEO / "index.html"
CSS = VIDEO / "video.css"
SITE_CSS = ROOT / "assets" / "site.css"
HOME = ROOT / "index.html"

DEFAULT_REPO = "films"
REPO_RE = re.compile(r"^[a-z0-9-]+$")
TIERS = ("720p", "1080p")
COVER_MAX = 200_000          # 每张封面
COVER_SIZE = (1280, 720)
TALL_SIZE = (720, 1280)      # 竖版片子的封面和画面
SHARE_SIZE = (1200, 630)
FILE_MAX = 95_000_000        # 单个片子。GitHub 单个文件上限 100 MB
AVG_720_MAX = 4_000_000      # 720p 整个文件的平均码率，比特每秒
DESC = "半渡的视频：在线看，也能下载 1080p。"
HOME_MARK = re.compile(r"<!-- video:latest -->.*?<!-- /video:latest -->", re.S)
# 整页都不写做片用的工具和模型名。屏蔽访问的那段脚本不算。
TOOL_WORDS = re.compile(r"claude|anthropic|codex|openai|chatgpt|gemini|veo|suno|lyria|midjourney|blender|ffmpeg|remotion|comfyui", re.I)
# 半渡札记那一段另外不许出现的字眼
ZHAJI_WORDS = re.compile(r"(?<![A-Za-z])AI(?![A-Za-z])|人工智能|工具|模型|数据来源|数据源")


def load() -> dict:
    return json.loads(DATA.read_text(encoding="utf-8"))


esc = site_mod.esc


def films(data):
    return [f for s in data["sections"] for f in s["films"]]


def asset_hash(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()[:10]


def mmss(sec: float) -> str:
    s = int(sec)
    return f"{s // 60}:{s % 60:02d}"


def mb(n: int) -> str:
    return f"{n / 1e6:.0f} MB"


def file_name(f, tier) -> str:
    return f"{f['id']}-{tier}.mp4"


def film_repo(f) -> str:
    return (f.get("repo") or DEFAULT_REPO).strip()


def films_url(f) -> str:
    return f"/{film_repo(f)}/"


def cover_size(f):
    return TALL_SIZE if f.get("vertical") else COVER_SIZE


def card(f, cls: str) -> str:
    w, h = cover_size(f)
    if f.get("vertical"):
        cls += " tall"
    title = esc(f["title"])
    base_url = films_url(f)
    src = base_url + file_name(f, "720p")
    links = []
    if (f.get("bilibili") or "").strip():
        links.append(f'<a class="pf" href="https://www.bilibili.com/video/{esc(f["bilibili"].strip())}" rel="noopener" data-to="bilibili">B 站</a>')
    if (f.get("douyin") or "").strip():
        links.append(f'<a class="pf" href="https://www.douyin.com/video/{esc(f["douyin"].strip())}" rel="noopener" data-to="douyin">抖音</a>')
    if (f.get("channels") or "").strip():     # 视频号没有固定的网址格式，数据里填完整网址
        links.append(f'<a class="pf" href="{esc(f["channels"].strip())}" rel="noopener" data-to="channels" title="微信里看，电脑上扫码打开">视频号</a>')
    intro = "".join(f"<p>{esc(x)}</p>" for x in f["intro"])
    return f"""
<article class="film{cls}" id="{esc(f['id'])}" aria-labelledby="h-{esc(f['id'])}">
  <video controls playsinline webkit-playsinline x5-playsinline preload="none" poster="img/{esc(f['id'])}.jpg?v={asset_hash(IMG / (f['id'] + '.jpg'))}" width="{w}" height="{h}" aria-label="《{title}》">
    <source src="{src}" type="video/mp4">
    <a href="{src}">播放《{title}》</a>
  </video>
  <div class="fbody">
    <h3 id="h-{esc(f['id'])}">{title}</h3>
    <p class="sub"><span>{esc(f['subtitle'])}</span><span class="dur">{mmss(f['duration_s'])}</span></p>
    <div class="intro">{intro}</div>
    <div class="actions"><a class="dl" href="{base_url}{file_name(f, '1080p')}" download="{title}.mp4">下载 1080p · {mb(f['bytes']['1080p'])}</a>{''.join(links)}</div>
  </div>
</article>"""


def jump_items(data):
    return [(s["id"], s["title"], len(s["films"])) for s in data["sections"]]


def section(s, lead_film: bool) -> str:
    cards = []
    n = len(s["films"])
    odd = (n - lead_film) % 2 == 1  # 除主打外是单数，两列会空半行
    for i, f in enumerate(s["films"]):
        if lead_film and i == 0:
            cls = " lead"           # 主打，通栏
        elif odd and i == n - 1:
            cls = " wide"           # 落单的最后一条：宽屏左片右字
        else:
            cls = ""
        cards.append(card(f, cls))
    return f"""
<section class="part" id="{esc(s['id'])}" aria-labelledby="h-{esc(s['id'])}">
  <div class="phead">
    <h2 id="h-{esc(s['id'])}">{esc(s['title'])}</h2>
    <p>{esc(s['lead'])}</p>
  </div>
  <div class="grid">{''.join(cards)}
  </div>
</section>"""


def render(data, site) -> str:
    base = site["url"].rstrip("/") + "/video/"
    latest_film = next(x for x in films(data) if x["id"] == data["latest"])
    share_alt = "《" + latest_film["title"] + "》封面"
    page = PAGE_TMPL.format(
        desc=esc(DESC), base=esc(base), share_alt=esc(share_alt),
        v_share=asset_hash(IMG / "share.jpg"),
        v_site=asset_hash(SITE_CSS), v_css=asset_hash(CSS),
        v_jcss=asset_hash(ROOT / "assets" / "jumpbar.css"), v_jjs=asset_hash(ROOT / "assets" / "jumpbar.js"),
        nav=site_mod.jumpbar_html("系列", jump_items(data), "条", bottom_last=True),
        sections="".join(section(s, i == 0) for i, s in enumerate(data["sections"])),
    )
    return site_mod.fill(page, site, "/video/")


def render_home(data) -> str:
    f = next(x for x in films(data) if x["id"] == data["latest"])
    block = (f'<a class="latest" href="video/#{esc(f["id"])}">'
             f'<img src="video/img/{esc(f["id"])}.jpg?v={asset_hash(IMG / (f["id"] + ".jpg"))}" '
             f'alt="《{esc(f["title"])}》封面" width="1280" height="720"></a>')
    page = HOME.read_text(encoding="utf-8")
    if not HOME_MARK.search(page):
        raise SystemExit("首页缺 <!-- video:latest --> 标记")
    return HOME_MARK.sub(lambda _m: f"<!-- video:latest -->{block}<!-- /video:latest -->", page)


PAGE_TMPL = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>半渡 · 视频</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{base}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="半渡">
<meta property="og:title" content="半渡 · 视频">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{base}">
<meta property="og:image" content="{base}img/share.jpg?v={v_share}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{share_alt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="半渡 · 视频">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{base}img/share.jpg?v={v_share}">
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/assets/site.css?v={v_site}">
<link rel="stylesheet" href="/assets/jumpbar.css?v={v_jcss}">
<link rel="stylesheet" href="video.css?v={v_css}">
<!-- site:head --><!-- /site:head -->
<!-- 这一页由 tools/build_video.py 生成，不手改。改片子改 video/data/films.json，改导航改 _data/site.json。 -->
</head>
<body>
<header><!-- site:nav --><!-- /site:nav --></header>
<main class="wrap">
<div class="jumplayout">
<div class="jumpintro"><h1>视频</h1></div>
{nav}
<div class="jumpbody">{sections}
<p class="ask"><a href="/contact/">想做一条这样的片？找我聊。</a></p>
</div>
</div>
</main>
<!-- site:footer --><!-- /site:footer -->
<script>
// 一条开始播，别的停下
document.addEventListener("play", function (e) {{
  var all = document.querySelectorAll("video");
  for (var i = 0; i < all.length; i++) if (all[i] !== e.target) all[i].pause();
}}, true);
</script>
<script src="/assets/jumpbar.js?v={v_jjs}" defer></script>
</body>
</html>
"""


# ---------------------------------------------------------------- check

def jpeg_size(p: Path):
    """读 JPEG 的宽高，不依赖第三方库。读不出返回 None。"""
    b = p.read_bytes()
    i = 2
    while b[:2] == b"\xff\xd8" and i + 9 < len(b):
        if b[i] != 0xFF:
            return None
        marker = b[i + 1]
        if marker in (0xC0, 0xC1, 0xC2):
            return int.from_bytes(b[i + 7:i + 9], "big"), int.from_bytes(b[i + 5:i + 7], "big")
        i += 2 + int.from_bytes(b[i + 2:i + 4], "big")
    return None


def parse_films_spec(spec: str) -> tuple[str, Path]:
    if "=" in spec:
        repo, path = spec.split("=", 1)
        return repo.strip(), Path(path.strip())
    return DEFAULT_REPO, Path(spec.strip())


def films_dirs(args: list[str] | None) -> dict[str, Path]:
    out: dict[str, Path] = {}
    local = ROOT / "tools" / "local.json"
    if local.exists():
        cfg = json.loads(local.read_text(encoding="utf-8"))
        if cfg.get("films_dir"):
            out[DEFAULT_REPO] = Path(cfg["films_dir"])
        for k, v in (cfg.get("films_dirs") or {}).items():
            if v:
                out[k] = Path(v)
    if os.environ.get("BANDU_FILMS_DIR"):
        out[DEFAULT_REPO] = Path(os.environ["BANDU_FILMS_DIR"])
    if os.environ.get("BANDU_FILMS_DIRS"):
        for item in os.environ["BANDU_FILMS_DIRS"].split(","):
            if item.strip():
                k, p = parse_films_spec(item)
                out[k] = p
    for item in args or []:
        if item.strip():
            k, p = parse_films_spec(item)
            out[k] = p
    return out


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_images(data) -> list[str]:
    bad = []
    want = [(IMG / f"{f['id']}.jpg", cover_size(f)) for f in films(data)] + [(IMG / "share.jpg", SHARE_SIZE)]
    for p, size in want:
        rel = p.relative_to(ROOT)
        if not p.is_file():
            bad.append(f"缺封面 {rel}")
            continue
        if p.stat().st_size > COVER_MAX:
            bad.append(f"封面太大：{rel} {p.stat().st_size // 1000} KB")
        if jpeg_size(p) != size:
            bad.append(f"封面尺寸不对：{rel} {jpeg_size(p)}，要 {size}")
    return bad


def check_films(data, dirs: dict[str, Path]) -> list[str]:
    by_repo: dict[str, list[dict]] = {}
    for f in films(data):
        by_repo.setdefault(film_repo(f), []).append(f)
    bad = []
    for repo, items in by_repo.items():
        if not REPO_RE.fullmatch(repo):
            bad.append(f"片子仓库名不合法：{repo}")
            continue
        d = dirs.get(repo)
        if d is None or not d.is_dir():
            bad.append(f"找不到片子目录（{repo}）：用 --films {repo}=<目录>、BANDU_FILMS_DIRS 或 tools/local.json 的 films_dirs 指一下")
            continue
        mp = d / "manifest.json"
        if not mp.is_file():
            bad.append(f"片子目录（{repo}）里缺 manifest.json")
            continue
        manifest = {x["file"]: x for x in json.loads(mp.read_text(encoding="utf-8"))["files"]}
        for f in items:
            for tier in TIERS:
                name = file_name(f, tier)
                p = d / name
                if not p.is_file():
                    bad.append(f"缺片子（{repo}）{name}")
                    continue
                size = p.stat().st_size
                if size >= FILE_MAX:
                    bad.append(f"片子超过大小限制：{name} {size / 1e6:.1f} MB")
                if tier == "720p" and size * 8 / f["duration_s"] > AVG_720_MAX:
                    bad.append(f"720p 码率超限：{name} 平均 {size * 8 / f['duration_s'] / 1e6:.2f} Mbps")
                m_size = manifest.get(name, {})
                if m_size and (m_size["height"] > m_size["width"]) != bool(f.get("vertical")):
                    bad.append(f"横竖和 films.json 对不上：{name}，竖版要写 \"vertical\": true")
                if size != f["bytes"][tier]:
                    bad.append(f"films.json 和片子对不上：{name} 实际 {size} 字节，写的是 {f['bytes'][tier]}")
                m = manifest.get(name)
                if not m:
                    bad.append(f"manifest.json（{repo}）里没有 {name}")
                    continue
                if m["bytes"] != size or m["sha256"] != sha256_file(p):
                    bad.append(f"manifest.json（{repo}）和片子对不上：{name}")
                if abs(m["duration_s"] - f["duration_s"]) >= 0.1:
                    bad.append(f"时长对不上：{name} manifest 写 {m['duration_s']}，films.json 写 {f['duration_s']}")
    return bad


def check_words(data, page: str) -> list[str]:
    bad = []
    visible = re.sub(r"<!-- site:head -->.*?<!-- /site:head -->|<!-- site:footer -->.*?<!-- /site:footer -->", "", page, flags=re.S)
    m = TOOL_WORDS.search(visible)
    if m:
        bad.append(f"视频页出现了工具或模型名：{m[0]}")
    for s in data["sections"]:
        if s["id"] == "zhaji":
            m = ZHAJI_WORDS.search(json.dumps(s, ensure_ascii=False))
            if m:
                bad.append(f"半渡札记那一段出现了「{m[0]}」")
    return bad


def check(data, site, d) -> list[str]:
    bad = check_images(data)
    if any(x.startswith("缺封面") for x in bad):
        return bad + check_films(data, d)   # 缺封面就出不了页面，页面那几项先不核
    page = render(data, site)
    if not PAGE.is_file() or PAGE.read_text(encoding="utf-8") != page:
        bad.append("video/index.html 和数据对不上，跑 python3 tools/build_video.py build")
    if HOME.read_text(encoding="utf-8") != render_home(data):
        bad.append("首页的最新片封面和数据对不上，跑 python3 tools/build_video.py build")
    if [n["href"] for n in site["nav"]][:3] != ["/", "/video/", "/music/"]:
        bad.append("导航顺序要是首页、视频、音乐")
    ids = [f["id"] for f in films(data)]
    if len(ids) != len(set(ids)):
        bad.append("films.json 里有重复的片子")
    if PAGE.is_file():
        bad += site_mod.jumpbar_problems(PAGE.read_text(encoding="utf-8"), jump_items(data), "条", "part", '<article class="film')
    bad += site_mod.stats_problems(site)
    if any(f["id"] == data["latest"] and f.get("vertical") for f in films(data)):
        bad.append("首页的最新片位置只放横版，latest 换一条")
    for f in films(data):
        try:
            ok = date.fromisoformat(f.get("published", "")).isoformat() == f["published"]
        except ValueError:
            ok = False
        if not ok:
            bad.append(f"{f['title']} 缺 published，或不是 YYYY-MM-DD")
        if f.get("channels") and not f["channels"].startswith("https://"):
            bad.append(f"{f['title']} 的视频号链接不是 https 开头：{f['channels']}")
    return bad + check_words(data, page) + check_films(data, d)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("build")
    c = sub.add_parser("check")
    c.add_argument("--films", action="append", help="片子目录（多仓库用 <仓库名>=<路径>，可多次传入）")
    a = ap.parse_args()
    data, site = load(), site_mod.load()
    if a.cmd == "build":
        page, home = render(data, site), render_home(data)
        PAGE.write_text(page, encoding="utf-8")
        HOME.write_text(home, encoding="utf-8")
        print("写了 video/index.html、index.html")
        return
    bad = check(data, site, films_dirs(a.films))
    if bad:
        print("\n".join(bad), file=sys.stderr)
        raise SystemExit(1)
    print("视频页检查通过")


if __name__ == "__main__":
    main()
