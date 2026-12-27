#!/usr/bin/env python3
"""翻唱歌的页面：放歌进来、出页面、检查。

歌和页面在另一个仓库，网址是 bandu.studio/covers/。默认是网站仓库旁边的 bandu-covers，
也可以用 --covers 指定，或写进 tools/local.json 的 covers。本仓库不能建 covers/ 目录。
歌名、介绍和署名在 music/data/covers.json。

上线步骤（在网站仓库根目录跑）：
  1. 网站仓库和歌的仓库都先 git pull。在 covers.json 的 covers 里加这一首：
     {"slug": "<英文名>", "title": "<歌名>", "intro": "<一句介绍>", "lyricist": "<原词>", "composer": "<原曲>",
      "original_singer": "<原唱>", "performer": "半渡旅人", "duration_s": null, "published": false}
  2. python3 tools/build_covers.py add <英文名> --audio <无损或成品文件> --cover <封面图>
  3. 定稿听过、说可以发了，再把这首的 published 改成 true。
  4. python3 tools/build_covers.py build
  5. python3 tools/build_covers.py check && python3 tools/build_music.py check ，两个都过才往下走。
  6. 歌的仓库：git add index.html <英文名> ；提交；git push。没点头的那首不要 add。
  7. 网站仓库：git add music/data/covers.json music/index.html ；提交；git push origin main。
  8. 手机打开 https://bandu.studio/covers/<英文名>/ 点播放听一下。
提交都写成 git -c user.name=NemoAir -c user.email=NemoAir@users.noreply.github.com commit -m "说明"，不加联合署名。

下架：published 改回 false，删掉歌的仓库里这首的目录，再 build、check，两个仓库提交并推。

要装 ffmpeg 和 ffprobe。
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_music as music  # noqa: E402
import site_nav as site_mod  # noqa: E402

ROOT = music.ROOT
esc = music.esc
CSS = ROOT / "assets" / "covers.css"
JS = ROOT / "assets" / "covers.js"

# 两个不许出现的旧叫法。用转义写，公开仓库里不出现原字。
BANNED = ("\u5927\u5934\u9488", "\u6495\u5fc3\u88c2\u80ba")
FIELDS = ("slug", "title", "intro", "lyricist", "composer", "original_singer", "performer", "duration_s", "published")
NEEDED = (("title", "歌名"), ("intro", "一句介绍"), ("lyricist", "原词作者"), ("composer", "原曲作者"),
          ("original_singer", "原唱"), ("performer", "翻唱者"), ("duration_s", "时长"))
INTRO_MAX = 80                 # 一句介绍。超过这么长多半是把歌词贴进来了
ART_PX = 1080
ART_MAX = 400 * 1024
SONG_FILES = ("index.html", "song.m4a", "cover.jpg")
ROOT_FILES = ("index.html", "README.md", ".nojekyll")
# 音频里只许有这些标签。后三个是封装格式自己带的
TAGS_OK = {"title", "artist", "major_brand", "minor_version", "compatible_brands"}


def covers_dir(a) -> Path:
    path = a.covers
    if not path and music.LOCAL.exists():
        path = json.loads(music.LOCAL.read_text(encoding="utf-8")).get("covers")
    d = Path(path) if path else ROOT.parent / "bandu-covers"
    if not d.is_dir():
        music.die(f"找不到歌的仓库 {d}：用 --covers 指一下")
    return d.resolve()


def load_data() -> dict:
    return music.load(music.COVERS)


def data_problems(data) -> list[str]:
    bad = []
    seen = set()
    for c in data["covers"]:
        slug = c.get("slug", "")
        if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", slug):
            bad.append(f"英文名只能用小写字母、数字和短横线：{slug!r}")
        if slug in seen:
            bad.append(f"英文名重复：{slug}")
        seen.add(slug)
        extra = sorted(set(c) - set(FIELDS))
        if extra:
            bad.append(f"{slug} 有多余的字段 {extra}：这里不放歌词和备注")
        if not isinstance(c.get("published"), bool):
            bad.append(f"{slug} 的 published 只能是 true 或 false")
        for k, v in c.items():
            if isinstance(v, str) and ("\n" in v or (k == "intro" and len(v) > INTRO_MAX)):
                bad.append(f"{slug} 的 {k} 太长或分了行：只写一句，不放歌词")
        if c.get("published"):
            for k, label in NEEDED:
                if not str(c.get(k) or "").strip():
                    bad.append(f"{slug} 标了 published，但缺{label}（{k}）")
    text = json.dumps(data, ensure_ascii=False)
    bad += [f"covers.json 里有不许出现的旧叫法「{w}」" for w in BANNED if w in text]
    bad += music.not_public(data, "covers.json")
    return bad


# ---------------------------------------------------------------- add

def ffmpeg(*args) -> None:
    low = ["nice", "-n", "19"] if shutil.which("nice") else []
    subprocess.run(low + ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True)


def probe(p: Path) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries",
                        "format=duration:format_tags:stream=codec_type,codec_name,width,height:stream_tags",
                        "-of", "json", str(p)], capture_output=True, text=True, check=True)
    return json.loads(r.stdout)


def cmd_add(a) -> None:
    d = covers_dir(a)
    data = load_data()
    c = next((c for c in data["covers"] if c["slug"] == a.slug), None)
    if not c:
        music.die(f"covers.json 里没有 {a.slug}，先加上这一条")
    if not c["title"].strip() or not c["performer"].strip():
        music.die(f"{a.slug} 的歌名或翻唱者还空着，先在 covers.json 填上")
    bad = data_problems(data)
    if bad:
        music.die("\n".join(bad))
    with tempfile.TemporaryDirectory() as tmp:
        art, song = Path(tmp) / "cover.jpg", Path(tmp) / "song.m4a"
        for q in (3, 5, 8, 12, 18):
            ffmpeg("-i", a.cover, "-map", "0:v:0", "-frames:v", "1", "-vf", f"scale='min({ART_PX},iw)':-2",
                   "-pix_fmt", "yuvj420p", "-q:v", q, "-map_metadata", "-1", "-fflags", "+bitexact",
                   "-flags:v", "+bitexact", "-update", "1", art)
            if art.stat().st_size <= ART_MAX:
                break
        else:
            music.die(f"封面压到最低质量还超过 {ART_MAX // 1024} KB")
        # 原文件的标签和章节全丢掉，只写歌名和演唱者，再嵌上封面
        ffmpeg("-i", a.audio, "-i", art, "-map", "0:a:0", "-map", "1:v:0", "-c:a", "aac", "-b:a", "192k",
               "-c:v", "copy", "-disposition:v:0", "attached_pic", "-map_metadata", "-1", "-map_chapters", "-1",
               "-metadata", f"title={c['title']}", "-metadata", f"artist={c['performer']}",
               "-fflags", "+bitexact", "-flags:a", "+bitexact", "-movflags", "+faststart", song)
        c["duration_s"] = round(float(probe(song)["format"]["duration"]), 1)
        out = d / a.slug
        out.mkdir(exist_ok=True)
        shutil.copyfile(art, out / "cover.jpg")
        shutil.copyfile(song, out / "song.m4a")
    music.dump(music.COVERS, data)
    print(f"放好了 {a.slug}：{music.mmss(c['duration_s'])}，"
          f"音频 {(out / 'song.m4a').stat().st_size / 1e6:.1f} MB，封面 {(out / 'cover.jpg').stat().st_size // 1024} KB")


# ---------------------------------------------------------------- build

def head(title: str, desc: str, url: str, image: str, image_size=None) -> str:
    size = (f'<meta property="og:image:width" content="{image_size[0]}">\n'
            f'<meta property="og:image:height" content="{image_size[1]}">\n') if image_size else ""
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>{esc(title)}</title>
<meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="半渡">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(desc)}">
<meta property="og:url" content="{esc(url)}">
<meta property="og:image" content="{esc(image)}">
{size}<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{esc(title)}">
<meta name="twitter:description" content="{esc(desc)}">
<meta name="twitter:image" content="{esc(image)}">
<link rel="icon" href="/music/img/avatar.jpg">
<link rel="stylesheet" href="/assets/site.css?v={music.asset_hash(music.SITE_CSS)}">
<link rel="stylesheet" href="/assets/covers.css?v={music.asset_hash(CSS)}">
<!-- site:head --><!-- /site:head -->
<!-- 这一页是程序生成的，不手改。 -->
</head>
<body>
<header><!-- site:nav --><!-- /site:nav --></header>
"""


TAIL = """<!-- site:footer --><!-- /site:footer -->
{script}</body>
</html>
"""


def song_page(c, others, art_size, site) -> str:
    url = f"{site['url'].rstrip('/')}/covers/{c['slug']}/"
    title = f"《{c['title']}》翻唱 · {c['performer']}"
    links = '<a href="/music/">去音乐页</a>' + "".join(
        f'<a href="/covers/{esc(o["slug"])}/">再听《{esc(o["title"])}》</a>' for o in others)
    credits = "".join(f"<li>{esc(x)}</li>" for x in (
        f"翻唱：{c['performer']}", f"原词：{c['lyricist']}", f"原曲：{c['composer']}",
        f"原唱：{c['original_singer']}", "词曲版权归原作者"))
    body = f"""<main class="cover-page" data-id="{esc(c['slug'])}" data-title="{esc(c['title'])}" data-artist="{esc(c['performer'])}" data-duration="{c['duration_s']}">
  <img class="art" src="cover.jpg" alt="《{esc(c['title'])}》封面" width="{art_size[0]}" height="{art_size[1]}">
  <h1>{esc(c['title'])}</h1>
  <p><span class="cover-tag">翻唱</span></p>
  <div class="deck">
    <audio src="song.m4a" preload="metadata" controlslist="nodownload"></audio>
    <button class="big-play" type="button" aria-label="播放">{music.ICON_PLAY}</button>
    <div class="prog">
      <span class="cur">0:00</span>
      <input type="range" min="0" max="1000" value="0" step="1" aria-label="播放进度">
      <span class="dur">{music.mmss(c['duration_s'])}</span>
    </div>
    <p class="status" role="status"></p>
  </div>
  <p class="intro">{esc(c['intro'])}</p>
  <ul class="credits">{credits}</ul>
  <p class="more-links">{links}</p>
</main>
"""
    page = head(title, c["intro"], url, url + "cover.jpg", art_size) + body + TAIL.format(
        script=f'<script src="/assets/covers.js?v={music.asset_hash(JS)}" defer></script>\n')
    return site_mod.fill(page, site, "/music/")


def index_page(items, site) -> str:
    base = site["url"].rstrip("/")
    inner = music.covers_list(items) if items else "<p>还没有放出来的歌。</p>"
    page = (head("半渡旅人 · 翻唱", "半渡旅人翻唱的歌，在网页上听。", base + "/covers/", base + "/music/img/share.jpg")
            + f'<main class="cover-index">\n<h1>翻唱</h1>\n{inner}\n<p class="more-links"><a href="/music/">去音乐页</a></p>\n</main>\n'
            + TAIL.format(script=""))
    return site_mod.fill(page, site, "/music/")


def pages(data, d: Path) -> dict[Path, str]:
    """只出已发布的歌。封面不在的跳过，由 check 报。"""
    site = site_mod.load()
    live = [c for c in data["covers"] if c["published"]]
    out = {d / "index.html": index_page(live, site)}
    for c in live:
        art = d / c["slug"] / "cover.jpg"
        if art.exists():
            s = probe(art)["streams"][0]
            out[d / c["slug"] / "index.html"] = song_page(c, [o for o in live if o is not c], (s["width"], s["height"]), site)
    return out


def cmd_build(a) -> None:
    d = covers_dir(a)
    data = load_data()
    bad = data_problems(data)
    for c in data["covers"]:
        if c.get("published"):
            bad += [f"缺 {c['slug']}/{n}，先跑 add" for n in ("song.m4a", "cover.jpg") if not (d / c["slug"] / n).exists()]
    if bad:
        music.die("\n".join(bad))
    out = pages(data, d)
    for c in data["covers"]:
        if not c["published"]:
            (d / c["slug"] / "index.html").unlink(missing_ok=True)
    for path, text in out.items():
        path.write_text(text, encoding="utf-8")
        print(f"写了 {path.relative_to(d)}")
    music.cmd_build(a)


# ---------------------------------------------------------------- check

def faststart(p: Path) -> bool:
    """索引块 moov 要排在声音数据 mdat 前面，手机才能边下边放。"""
    with p.open("rb") as f:
        while True:
            h = f.read(8)
            if len(h) < 8:
                return False
            size, kind, used = int.from_bytes(h[:4], "big"), h[4:], 8
            if size == 1:
                size, used = int.from_bytes(f.read(8), "big"), 16
            if kind in (b"moov", b"mdat"):
                return kind == b"moov"
            if size < used:
                return False
            f.seek(size - used, 1)


def media_problems(c, out: Path) -> list[str]:
    slug, song, art = c["slug"], out / "song.m4a", out / "cover.jpg"
    missing = [f"缺 {slug}/{p.name}" for p in (song, art) if not p.exists()]
    if missing:
        return missing
    bad = []
    info = probe(song)
    tags = {k.lower(): v for k, v in info["format"].get("tags", {}).items()}
    if [s["codec_name"] for s in info["streams"] if s["codec_type"] == "audio"] != ["aac"]:
        bad.append(f"{slug}/song.m4a 不是单条 AAC 音轨")
    if not faststart(song):
        bad.append(f"{slug}/song.m4a 开头没带 faststart，重跑 add")
    if set(tags) - TAGS_OK:
        bad.append(f"{slug}/song.m4a 有多余的标签 {sorted(set(tags) - TAGS_OK)}，重跑 add")
    if (tags.get("title"), tags.get("artist")) != (c["title"], c["performer"]):
        bad.append(f"{slug}/song.m4a 的歌名或演唱者和 covers.json 不一致，重跑 add")
    if abs(float(info["format"]["duration"]) - float(c["duration_s"] or 0)) > 1:
        bad.append(f"{slug} 的时长和音频对不上，重跑 add")
    if art.stat().st_size > ART_MAX or probe(art)["streams"][0]["width"] > ART_PX:
        bad.append(f"{slug}/cover.jpg 超过 {ART_PX} 宽或 {ART_MAX // 1024} KB")
    return bad


def check(data, d: Path) -> list[str]:
    bad = data_problems(data)
    if (ROOT / "covers").exists():
        bad.append("网站仓库里有 covers/ 目录，会和歌的仓库撞网址，删掉")
    for n in ROOT_FILES:
        if not (d / n).exists():
            bad.append(f"歌的仓库缺 {n}")
    allowed = set(ROOT_FILES) | {f"{c['slug']}/{n}" for c in data["covers"] for n in SONG_FILES}
    for p in sorted(d.rglob("*")):
        rel = p.relative_to(d).as_posix()
        if p.is_dir() or rel.startswith(".git/"):
            continue
        if rel not in allowed:
            bad.append(f"歌的仓库里有不该有的文件：{rel}")
        if p.suffix in (".html", ".md"):
            text = p.read_text(encoding="utf-8")
            bad += [f"{rel} 里有不许出现的旧叫法「{w}」" for w in BANNED if w in text]
            if re.search(r"<a\b[^>]*\sdownload\b|href=[\"'][^\"']*\.(m4a|mp3|wav|flac|aac)\b", text, re.I):
                bad.append(f"{rel} 里有下载链接")
            if "<pre" in text:
                bad.append(f"{rel} 里有大段原样文字：页面不放歌词")
    # 没发布的歌不能进提交，进了推上去就能被打开
    if (d / ".git").exists():
        tracked = subprocess.run(["git", "-C", str(d), "ls-files"], capture_output=True, text=True, check=True).stdout.split()
        for c in data["covers"]:
            if not c.get("published") and any(t.startswith(c["slug"] + "/") for t in tracked):
                bad.append(f"{c['slug']} 没发布，但文件已经进了歌的仓库：git rm 掉")
    for c in data["covers"]:
        if c.get("published"):
            bad += media_problems(c, d / c["slug"])
        elif (d / c["slug"] / "index.html").exists():
            bad.append(f"{c['slug']} 没发布，却还有页面，跑 build")
    for path, text in pages(data, d).items():
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            bad.append(f"{path.relative_to(d)} 和数据对不上，跑 build")
    page = music.PAGE.read_text(encoding="utf-8")
    section = re.search(r'<section class="album" id="covers".*?</section>', page, re.S)
    if (section[0] if section else "") != music.covers_section(music.published_covers()).lstrip("\n"):
        bad.append("music/index.html 的翻唱那一段和数据对不上，跑 build")
    bad += music.covers_problems(page)
    return bad


def cmd_check(a) -> None:
    d = covers_dir(a)
    bad = check(load_data(), d)
    if bad:
        music.die("\n".join(bad))
    n = len(music.published_covers())
    print(f"翻唱检查通过，已发布 {n} 首")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("add")
    s.add_argument("slug")
    s.add_argument("--audio", required=True)
    s.add_argument("--cover", required=True)
    sub.add_parser("build")
    sub.add_parser("check")
    for p in sub.choices.values():
        p.add_argument("--covers", help="歌的仓库目录")
    a = ap.parse_args()
    {"add": cmd_add, "build": cmd_build, "check": cmd_check}[a.cmd](a)


if __name__ == "__main__":
    main()
