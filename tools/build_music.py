#!/usr/bin/env python3
"""半渡旅人音乐页：导入曲目、出试听版、出页面、列要传的无损文件。

数据怎么走：

  曲目清单正本（在音乐号的数据目录里）
      │  出对外清单 JSON：数据目录自带的出法，见下面 import 的说明
      ▼
  import   → music/data/catalog.json   只留页面要的字段
           → music/img/*.jpg           封面和头像，压成网页尺寸
  previews → music/audio/<合集>/*.m4a  试听版 AAC 128 kbps，在转码机上做
  build    → music/index.html          读 music/data/ 两份 JSON 生成
  release  → 列出要传到 GitHub Release 的无损文件，--stage 把它们改好名放进一个目录

平台链接、要显示哪几张合集、每首的英文文件名，都在 music/data/links.json。
补链接只改那一份，再跑 build。

用法：
  python3 tools/build_music.py import --public-json <对外清单.json>
  python3 tools/build_music.py previews
  python3 tools/build_music.py build
  python3 tools/build_music.py check          # 页面和数据对得上、文件都在、大小没超
  python3 tools/build_music.py release [--stage <目录>]

本机的设置放在 tools/local.json，不进仓库：音乐号发布目录、转码机怎么连、转码机上的
ffmpeg 在哪。字段照 tools/local.example.json 写。环境变量 BANDU_MUSIC_LOCAL 可以另指一份。
--data-root 给了就用它，没给就用 local.json 的 data_root。

<音乐号发布目录> 下面是 <合集>/<歌名>/，每首要有 <歌名>.m4a（ALAC 无损，带封面标签）
和 封面-水粉.jpg。合集封面在 <合集>/album/封面-水粉.jpg。
物料不齐的歌 import 时跳过，齐了再跑一遍就上页。
"""
from __future__ import annotations

import argparse
import html
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MUSIC = ROOT / "music"
DATA = MUSIC / "data"
IMG = MUSIC / "img"
AUDIO = MUSIC / "audio"
LINKS = DATA / "links.json"
CATALOG = DATA / "catalog.json"
PAGE = MUSIC / "index.html"

COVER_NAME = "封面-水粉.jpg"
AVATAR_REL = Path("..") / "bandulvren-video" / "profile" / "现在用" / "头像-毛毡-定稿.jpg"

ALBUM_PX = 720
TRACK_PX = 360
AVATAR_PX = 320
IMG_MAX = 400 * 1024
PREVIEW_MAX = 6 * 1024 * 1024
FILE_MAX = 100 * 1024 * 1024

ARTIST = {
    "name": "半渡旅人",
    "tagline": "走一站，写一首；星光不问赶路人。",
}

LOCAL = Path(os.environ.get("BANDU_MUSIC_LOCAL") or ROOT / "tools" / "local.json")


def local() -> dict:
    """本机设置：不进仓库，字段见 tools/local.example.json。"""
    if not LOCAL.exists():
        die(f"缺本机设置 {LOCAL}：照 tools/local.example.json 写一份")
    return json.loads(LOCAL.read_text(encoding="utf-8"))


def data_root(a) -> Path:
    return Path(a.data_root or local()["data_root"])


def load(p: Path):
    return json.loads(p.read_text(encoding="utf-8"))


def dump(p: Path, obj) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def die(msg: str) -> None:
    print(msg, file=sys.stderr)
    sys.exit(1)


# ---------------------------------------------------------------- import

def resize(src: Path, dst: Path, px: int) -> None:
    """照最长边 px 压成 JPEG。用 macOS 自带的 sips，小图，轻活。"""
    dst.parent.mkdir(parents=True, exist_ok=True)
    for q in (80, 70, 60):
        subprocess.run(
            ["sips", "-s", "format", "jpeg", "-s", "formatOptions", str(q),
             "-Z", str(px), str(src), "--out", str(dst)],
            check=True, stdout=subprocess.DEVNULL,
        )
        if dst.stat().st_size <= IMG_MAX:
            return
    die(f"图压到质量 60 还超过 {IMG_MAX // 1024} KB：{dst}")


def cmd_import(a) -> None:
    pub = load(Path(a.public_json))
    links = load(LINKS)
    root = data_root(a)
    tracks = {t["id"]: t for t in pub["tracks"]}
    albums = {al["id"]: al for al in pub["albums"]}

    out_albums = []
    added, skipped = [], []
    for aid in links["albums"]:
        if aid not in albums:
            die(f"links.json 里的合集 {aid} 在对外清单里没有")
        al = albums[aid]
        adir = root / aid
        cover = adir / "album" / COVER_NAME
        if not cover.exists():
            die(f"合集封面缺：{cover}")
        resize(cover, IMG / f"album-{aid}.jpg", ALBUM_PX)
        items = []
        ordered = sorted((tracks[t] for t in al["tracks"]), key=lambda t: t.get("album_order") or 99)
        for t in ordered:
            slot = t.get("slot") or t["title"]
            sdir = adir / slot
            lossless = sdir / f"{slot}.m4a"
            tcover = sdir / COVER_NAME
            if not (lossless.exists() and tcover.exists()):
                skipped.append(f"{al['title']}／{t['title']}：缺 {'无损 m4a' if not lossless.exists() else '封面'}")
                continue
            if t["id"] not in links["tracks"]:
                links["tracks"][t["id"]] = {"file": t["id"], "links": {"qishui": "", "qq": "", "bilibili": ""}}
                added.append(t["id"])
            slug = links["tracks"][t["id"]]["file"]
            resize(tcover, IMG / f"{slug}.jpg", TRACK_PX)
            items.append({
                "id": t["id"],
                "title": t["title"],
                "intro": t.get("intro", ""),
                "intro_long": t.get("intro_long", ""),
                "duration_s": t.get("duration_s"),
                "moods": t.get("moods", []),
                "instruments": t.get("instruments", []),
                "slot": slot,
                "lossless_bytes": lossless.stat().st_size,
            })
        out_albums.append({
            "id": aid,
            "title": al["title"],
            "artist": al.get("artist", ARTIST["name"]),
            "intro": al.get("intro", ""),
            "tracks": items,
        })

    avatar = root / AVATAR_REL
    if not avatar.exists():
        die(f"头像缺：{avatar}")
    resize(avatar, IMG / "avatar.jpg", AVATAR_PX)

    dump(CATALOG, {
        "说明": "由 tools/build_music.py import 从曲目清单的对外 JSON 生成，只留页面要的字段。不手改。",
        "updated": pub.get("updated") or date.today().isoformat(),
        "albums": out_albums,
    })
    if added:
        dump(LINKS, links)
        print("links.json 新加了这几首，英文文件名先用了 id，要改就改 file：", ", ".join(added))
    n = sum(len(al["tracks"]) for al in out_albums)
    print(f"导入 {len(out_albums)} 张合集、{n} 首 → {CATALOG.relative_to(ROOT)}")
    for s in skipped:
        print("跳过（物料不齐）：" + s)


# ---------------------------------------------------------------- previews

def lossless_src(root: Path, aid: str, t: dict) -> Path:
    return root / aid / t["slot"] / f"{t['slot']}.m4a"


def preview_path(aid: str, slug: str) -> Path:
    return AUDIO / aid / f"{slug}.m4a"


def cmd_previews(a) -> None:
    cat = load(CATALOG)
    links = load(LINKS)
    root = data_root(a)
    todo = []
    for al in cat["albums"]:
        for t in al["tracks"]:
            src = lossless_src(root, al["id"], t)
            dst = preview_path(al["id"], links["tracks"][t["id"]]["file"])
            if a.force or not dst.exists() or dst.stat().st_mtime < src.stat().st_mtime:
                todo.append((src, dst))
    if not todo:
        print("试听版都是新的，不用重做")
        return
    tc = local()["transcode"]
    run, host, ffmpeg, workdir = tc["run"], tc["copy_host"], tc["ffmpeg"], tc["workdir"]
    with tempfile.TemporaryDirectory() as tmp:
        stage = Path(tmp) / "in"
        stage.mkdir()
        lines = ["set -e", f"cd {workdir}", "mkdir -p out"]
        for i, (src, dst) in enumerate(todo):
            shutil.copy2(src, stage / f"{i}.m4a")
            lines.append(
                f"{ffmpeg} -nostdin -hide_banner -loglevel error -y -i in/{i}.m4a "
                f"-map 0:a:0 -c:a aac -b:a 128k -ar 44100 -map_metadata 0 -movflags +faststart out/{i}.m4a"
            )
        subprocess.run(run + [f"rm -rf {workdir} && mkdir -p {workdir}"], check=True)
        subprocess.run(["rsync", "-a", f"{stage}/", f"{host}:{workdir}/in/"], check=True)
        subprocess.run(run + ["bash -s"], input="\n".join(lines).encode(), check=True)
        back = Path(tmp) / "out"
        subprocess.run(["rsync", "-a", f"{host}:{workdir}/out/", f"{back}/"], check=True)
        subprocess.run(run + [f"rm -rf {workdir}"], check=True)
        for i, (_, dst) in enumerate(todo):
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(back / f"{i}.m4a", dst)
            print(f"试听版 {dst.relative_to(ROOT)}  {dst.stat().st_size / 1e6:.1f} MB")


# ---------------------------------------------------------------- build
# 简介、标语是曲目清单和艺人资料里的原文，照原样上页，页上标 data-lint="skip" 不让写字检查改它

def esc(s) -> str:
    return html.escape(str(s), quote=True)


def mmss(sec) -> str:
    if not sec:
        return ""
    s = int(round(sec))
    return f"{s // 60}:{s % 60:02d}"


def mb(n: int) -> str:
    return f"{n / 1e6:.0f} MB"


def paras(text: str) -> str:
    ps = [p.strip() for p in text.split("\n\n") if p.strip()]
    return "".join(f"<p>{esc(p)}</p>" for p in ps)


def release_url(links, slug: str) -> str:
    r = links["release"]
    return f"https://github.com/{r['repo']}/releases/download/{r['tag']}/{slug}.m4a"


def link_row(platforms, got: dict) -> str:
    out = []
    for p in platforms:
        if p.get("planned") and not got.get(p["id"]):
            continue
        url = (got.get(p["id"]) or "").strip()
        if url:
            out.append(f'<a class="pf on" href="{esc(url)}" rel="noopener">{esc(p["name"])}</a>')
        else:
            out.append(f'<span class="pf off">{esc(p["name"])}<small>未上架</small></span>')
    return "".join(out)


def render(cat, links) -> str:
    platforms = links["platforms"]
    main_pf = [p for p in platforms if not p.get("planned")]
    planned = [p["name"] for p in platforms if p.get("planned")]
    all_tracks = [(al, t) for al in cat["albums"] for t in al["tracks"]]
    n_tracks = len(all_tracks)
    # 每个平台上架了几首：从 links.json 数出来
    counts = []
    for p in main_pf:
        k = sum(1 for _, t in all_tracks if (links["tracks"][t["id"]]["links"].get(p["id"]) or "").strip())
        counts.append((p["name"], k))
    live = [f"{name} {k} 首" for name, k in counts if k]
    if live:
        status = "已上架：" + "，".join(live) + f"。共 {n_tracks} 首，其余还在上架。"
    else:
        status = f"{n_tracks} 首都还在上架，平台链接上架后补在每首下面。"
    status += " " + "、".join(planned) + " 以后也会上。" if planned else ""

    nav = "".join(
        f'<a href="#{esc(al["id"])}">{esc(al["title"])}<small>{len(al["tracks"])} 首</small></a>'
        for al in cat["albums"]
    )

    sections = []
    for al in cat["albums"]:
        rows = []
        for i, t in enumerate(al["tracks"], 1):
            lk = links["tracks"][t["id"]]
            slug = lk["file"]
            prev = f"audio/{al['id']}/{slug}.m4a"
            longer = ""
            if t.get("intro_long"):
                longer = f'<details class="more"><summary>关于这首</summary><div data-lint="skip">{paras(t["intro_long"])}</div></details>'
            moods = "".join(f"<li>{esc(m)}</li>" for m in t.get("moods", []))
            rows.append(f"""
<li class="track" id="{esc(t['id'])}">
  <img class="tcover" src="img/{esc(slug)}.jpg" alt="《{esc(t['title'])}》封面" width="{TRACK_PX}" height="{TRACK_PX}" loading="lazy">
  <div class="tbody">
    <h3><span class="no">{i:02d}</span>{esc(t['title'])}<span class="dur">{mmss(t.get('duration_s'))}</span></h3>
    <p class="intro" data-lint="skip">{esc(t['intro'])}</p>
    <ul class="moods" aria-label="情绪">{moods}</ul>
    <audio controls preload="none" src="{esc(prev)}">你的浏览器放不了试听，可以去下面的平台听。</audio>
    <div class="pfs" aria-label="在哪听">{link_row(platforms, lk.get('links', {}))}</div>
    <a class="dl" href="{esc(release_url(links, slug))}" download>下载无损版 · Mac · {mb(t['lossless_bytes'])}</a>
    {longer}
  </div>
</li>""")
        al_links = links["albums"].get(al["id"], {}).get("links", {})
        al_pf = "".join(
            f'<a class="pf on" href="{esc(u)}" rel="noopener">{esc(p["name"])}</a>'
            for p in platforms for u in [(al_links.get(p["id"]) or "").strip()] if u
        )
        al_pf_html = f'<div class="pfs">{al_pf}</div>' if al_pf else ""
        sections.append(f"""
<section class="album" id="{esc(al['id'])}" aria-labelledby="h-{esc(al['id'])}">
  <div class="ahead">
    <img class="acover" src="img/album-{esc(al['id'])}.jpg" alt="合集《{esc(al['title'])}》封面" width="{ALBUM_PX}" height="{ALBUM_PX}" loading="lazy">
    <div class="ameta">
      <p class="kicker">合集 · {len(al['tracks'])} 首</p>
      <h2 id="h-{esc(al['id'])}">{esc(al['title'])}</h2>
      <div class="aintro" data-lint="skip">{paras(al['intro'])}</div>
      {al_pf_html}
    </div>
  </div>
  <ol class="tracks">{''.join(rows)}
  </ol>
</section>""")

    return PAGE_TMPL.format(
        name=esc(ARTIST["name"]),
        tagline=esc(ARTIST["tagline"]),
        status=esc(status),
        nav=nav,
        sections="".join(sections),
        updated=esc(cat["updated"]),
        n_albums=len(cat["albums"]),
        n_tracks=n_tracks,
    )


PAGE_TMPL = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="半渡旅人的歌：在线试听，找各平台链接，Mac 上下载无损版。">
<title>半渡旅人 · 音乐</title>
<link rel="icon" href="img/avatar.jpg">
<!-- 这一页由 tools/build_music.py 生成，不手改。改链接改 music/data/links.json。 -->
<style>
  :root {{
    --bg: #f7f5f0; --card: #fffdf8; --fg: #1f2328; --muted: #565b61;
    --line: #ddd7cb; --accent: #2f5d62; --accent-fg: #ffffff; --chip: #ece7dc;
    --off: #6b6f74;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --bg: #14161a; --card: #1c1f24; --fg: #ece9e2; --muted: #a9adb3;
      --line: #33373e; --accent: #8cc7c0; --accent-fg: #10201f; --chip: #262a30;
      --off: #9a9ea4;
    }}
  }}
  * {{ box-sizing: border-box; }}
  html {{ -webkit-text-size-adjust: 100%; scroll-behavior: smooth; }}
  body {{
    margin: 0; background: var(--bg); color: var(--fg);
    font: 16px/1.75 -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  }}
  a {{ color: var(--accent); }}
  a:focus-visible, summary:focus-visible, audio:focus-visible {{ outline: 2px solid var(--accent); outline-offset: 3px; border-radius: 4px; }}
  .wrap {{ max-width: 960px; margin: 0 auto; padding: 0 16px; }}
  header.artist {{ padding: 56px 0 24px; display: flex; gap: 24px; align-items: center; }}
  header.artist img {{ width: 112px; height: 112px; border-radius: 50%; object-fit: cover; flex: none; border: 1px solid var(--line); }}
  header.artist h1 {{ margin: 0; font-size: 28px; line-height: 1.3; letter-spacing: .08em; }}
  header.artist .tagline {{ margin: 6px 0 0; font-size: 18px; color: var(--muted); }}
  .home {{ display: inline-block; margin-top: 20px; font-size: 14px; color: var(--muted); }}
  .notes {{ display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 8px 0 24px; }}
  .note {{ background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 16px 20px; }}
  .note h2 {{ margin: 0 0 6px; font-size: 16px; }}
  .note p {{ margin: 0 0 6px; font-size: 15px; color: var(--muted); max-width: 38rem; }}
  .note p:last-child {{ margin-bottom: 0; }}
  nav.albums {{ display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 8px; }}
  nav.albums a {{ text-decoration: none; color: var(--fg); background: var(--chip); border-radius: 999px; padding: 6px 14px; font-size: 15px; }}
  nav.albums small {{ color: var(--muted); margin-left: 6px; font-size: 13px; }}
  section.album {{ padding: 48px 0 8px; border-top: 1px solid var(--line); margin-top: 32px; }}
  .ahead {{ display: grid; grid-template-columns: 240px 1fr; gap: 28px; align-items: start; }}
  .acover {{ width: 100%; height: auto; border-radius: 10px; display: block; box-shadow: 0 6px 24px rgba(0,0,0,.12); }}
  .kicker {{ margin: 0; font-size: 14px; color: var(--muted); letter-spacing: .06em; }}
  .ameta h2 {{ margin: 2px 0 12px; font-size: 26px; line-height: 1.3; }}
  .aintro p {{ margin: 0 0 12px; max-width: 38rem; }}
  ol.tracks {{ list-style: none; margin: 32px 0 0; padding: 0; display: grid; gap: 16px; }}
  .track {{ display: grid; grid-template-columns: 120px 1fr; gap: 20px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 16px; }}
  .tcover {{ width: 120px; height: 120px; border-radius: 8px; object-fit: cover; display: block; }}
  .tbody {{ min-width: 0; }}
  .track h3 {{ margin: 0; font-size: 18px; line-height: 1.4; display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }}
  .track .no {{ font-size: 14px; color: var(--muted); font-variant-numeric: tabular-nums; }}
  .track .dur {{ font-size: 14px; color: var(--muted); font-weight: 400; font-variant-numeric: tabular-nums; }}
  .track .intro {{ margin: 6px 0 8px; max-width: 38rem; }}
  ul.moods {{ list-style: none; padding: 0; margin: 0 0 12px; display: flex; flex-wrap: wrap; gap: 6px; }}
  ul.moods li {{ font-size: 13px; background: var(--chip); color: var(--muted); border-radius: 6px; padding: 1px 8px; }}
  audio {{ width: 100%; max-width: 520px; height: 40px; display: block; margin: 0 0 12px; }}
  .pfs {{ display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 12px; }}
  .pf {{ font-size: 14px; border-radius: 8px; padding: 4px 12px; border: 1px solid var(--line); text-decoration: none; }}
  .pf.on {{ color: var(--fg); background: var(--chip); }}
  .pf.off {{ color: var(--off); border-style: dashed; }}
  .pf.off small {{ margin-left: 6px; font-size: 12px; }}
  .dl {{ display: inline-block; font-size: 15px; text-decoration: none; background: var(--accent); color: var(--accent-fg); border-radius: 8px; padding: 6px 14px; }}
  .dl:hover {{ filter: brightness(1.08); }}
  details.more {{ margin-top: 12px; }}
  details.more summary {{ cursor: pointer; color: var(--muted); font-size: 15px; }}
  details.more p {{ margin: 8px 0 0; max-width: 38rem; font-size: 15px; }}
  footer {{ margin: 56px 0 40px; padding-top: 20px; border-top: 1px solid var(--line); font-size: 14px; color: var(--muted); }}
  @media (max-width: 720px) {{
    header.artist {{ padding-top: 36px; gap: 16px; }}
    header.artist img {{ width: 80px; height: 80px; }}
    header.artist .tagline {{ font-size: 16px; }}
    .notes {{ grid-template-columns: 1fr; }}
    .ahead {{ grid-template-columns: 1fr; gap: 16px; }}
    .acover {{ max-width: 280px; }}
    .track {{ display: block; padding: 14px; }}
    .tcover {{ float: left; width: 72px; height: 72px; margin: 4px 14px 6px 0; }}
    .track .intro {{ margin-bottom: 10px; }}
    ul.moods, .track audio {{ clear: both; }}
    .track audio {{ max-width: none; }}
  }}
</style>
</head>
<body>
<div class="wrap">
<header class="artist">
  <img src="img/avatar.jpg" alt="半渡旅人头像" width="320" height="320">
  <div>
    <h1>{name}</h1>
    <p class="tagline" data-lint="skip">{tagline}</p>
  </div>
</header>
<main>
<div class="notes">
  <div class="note">
    <h2>在哪听</h2>
    <p>每首都能在这页直接试听。{status}</p>
  </div>
  <div class="note">
    <h2>下载无损版</h2>
    <p>在 Mac 上点「下载无损版」，下到的是带封面和歌名的 Apple 无损文件。双击它，就加进「音乐」App 了。</p>
    <p>iPhone 不能从网页直接导进音乐 App，只有 Mac 能。</p>
  </div>
</div>
<nav class="albums" aria-label="合集">{nav}</nav>
{sections}
</main>
<footer>
  <p>{n_albums} 张合集，{n_tracks} 首。更新于 {updated}。<a href="/">回到半渡</a></p>
</footer>
</div>
<script>
  // 一次只放一首：点开一首，别的停下
  document.addEventListener('play', function (e) {{
    document.querySelectorAll('audio').forEach(function (a) {{ if (a !== e.target) a.pause(); }});
  }}, true);
</script>
</body>
</html>
"""


def cmd_build(a) -> None:
    cat, links = load(CATALOG), load(LINKS)
    PAGE.write_text(render(cat, links), encoding="utf-8")
    print(f"写了 {PAGE.relative_to(ROOT)}")
    problems = check(cat, links)
    if problems:
        die("\n".join(problems))


def check(cat, links) -> list[str]:
    bad = []
    for al in cat["albums"]:
        if al["id"] not in links["albums"]:
            bad.append(f"合集 {al['id']} 不在 links.json 的 albums 里")
        p = IMG / f"album-{al['id']}.jpg"
        if not p.exists():
            bad.append(f"缺合集封面 {p.relative_to(ROOT)}")
        for t in al["tracks"]:
            lk = links["tracks"].get(t["id"])
            if not lk:
                bad.append(f"{t['title']} 不在 links.json 的 tracks 里")
                continue
            for p in (IMG / f"{lk['file']}.jpg", preview_path(al["id"], lk["file"])):
                if not p.exists():
                    bad.append(f"缺 {p.relative_to(ROOT)}")
            if t["lossless_bytes"] > FILE_MAX:
                bad.append(f"{t['title']} 无损版超过 100 MB，Release 附件传不上")
            for pid, url in lk.get("links", {}).items():
                if url and not url.startswith("https://"):
                    bad.append(f"{t['title']} 的 {pid} 链接不是 https 开头：{url}")
    known = {p["id"] for p in links["platforms"]}
    for tid, lk in links["tracks"].items():
        for pid in lk.get("links", {}):
            if pid not in known:
                bad.append(f"links.json 里 {tid} 用了没登记的平台 {pid}")
    for p in IMG.glob("*.jpg"):
        if p.stat().st_size > IMG_MAX:
            bad.append(f"图太大：{p.relative_to(ROOT)} {p.stat().st_size // 1024} KB")
    for p in AUDIO.rglob("*.m4a"):
        if p.stat().st_size > PREVIEW_MAX:
            bad.append(f"试听版太大：{p.relative_to(ROOT)} {p.stat().st_size / 1e6:.1f} MB")
    return bad


def cmd_check(a) -> None:
    cat, links = load(CATALOG), load(LINKS)
    bad = check(cat, links)
    if PAGE.read_text(encoding="utf-8") != render(cat, links):
        bad.append("music/index.html 和数据对不上，跑 python3 tools/build_music.py build")
    if bad:
        die("\n".join(bad))
    print("音乐页检查通过")


# ---------------------------------------------------------------- release

def cmd_release(a) -> None:
    cat, links = load(CATALOG), load(LINKS)
    root = data_root(a)
    total = 0
    rows = []
    for al in cat["albums"]:
        for t in al["tracks"]:
            src = lossless_src(root, al["id"], t)
            name = f"{links['tracks'][t['id']]['file']}.m4a"
            size = src.stat().st_size
            total += size
            rows.append((name, size, src))
            if a.stage:
                d = Path(a.stage)
                d.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, d / name)
    r = links["release"]
    print(f"Release {r['tag']}，仓库 {r['repo']}，{len(rows)} 个附件，共 {total / 1e6:.1f} MB")
    for name, size, src in rows:
        print(f"  {name}\t{size / 1e6:.1f} MB\t← {src}")
    if a.stage:
        files = " ".join(shlex.quote(str(Path(a.stage) / n)) for n, _, _ in rows)
        print(f"\n传的命令：gh release create {r['tag']} --repo {r['repo']} --title '半渡旅人 无损版' --notes '半渡旅人的歌，Apple 无损（ALAC），Mac 上双击导入「音乐」App。' {files}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("import")
    s.add_argument("--public-json", required=True)
    s.add_argument("--data-root")
    s = sub.add_parser("previews")
    s.add_argument("--data-root")
    s.add_argument("--force", action="store_true")
    sub.add_parser("build")
    sub.add_parser("check")
    s = sub.add_parser("release")
    s.add_argument("--data-root")
    s.add_argument("--stage")
    a = ap.parse_args()
    {"import": cmd_import, "previews": cmd_previews, "build": cmd_build,
     "check": cmd_check, "release": cmd_release}[a.cmd](a)


if __name__ == "__main__":
    main()
