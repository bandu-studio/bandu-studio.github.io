#!/usr/bin/env python3
"""半渡旅人音乐页：导入曲目、出试听版、出页面、列要传的无损文件。

数据怎么走：

  曲目清单正本（在音乐号的数据目录里）
      │  出对外清单 JSON：数据目录自带的出法，见下面 import 的说明
      ▼
  import   → music/data/catalog.json   只留页面要的字段
           → music/img/*.jpg           封面和头像，压成网页尺寸
  previews → music/audio/<合集>/*.m4a  试听版 AAC 128 kbps，在转码机上做
  share-image → music/img/share.jpg   分享卡片的预览图，1200×630
  build    → music/index.html          读 music/data/ 两份 JSON 生成
           → index.html、license/       共用的 head、顶栏导航和页尾，照 _data/site.json 重写
  release  → 列出要传到 GitHub Release 的无损文件，--stage 把它们改好名放进一个目录
             --check 核 Release 每个附件的 sha256 和物料一致，--fix 照同名换掉对不上的

平台链接、要显示哪几张合集、每首的英文文件名，都在 music/data/links.json。
补链接只改那一份，再跑 build。

用法：
  python3 tools/build_music.py import --public-json <对外清单.json>
  python3 tools/build_music.py previews
  uv run --with pillow python3 tools/build_music.py share-image
  python3 tools/build_music.py build
  python3 tools/build_music.py check          # 页面和数据对得上、文件都在、大小没超
  python3 tools/build_music.py release [--stage <目录>]
  python3 tools/build_music.py release --check   # 物料重出过就跑，对不上的用 --fix 换

本机的设置放在 tools/local.json，不进仓库：音乐号发布目录、转码机怎么连、转码机上的
ffmpeg 在哪。字段照 tools/local.example.json 写。环境变量 BANDU_MUSIC_LOCAL 可以另指一份。
--data-root 给了就用它，没给就用 local.json 的 data_root。

<音乐号发布目录> 下面是 <合集>/<歌名>/，每首要有 <歌名>.m4a（ALAC 无损，带封面标签）
和 封面-水粉.jpg。合集封面在 <合集>/album/封面-水粉.jpg。
物料不齐的歌 import 时跳过，齐了再跑一遍就上页。
"""
from __future__ import annotations

import argparse
import hashlib
import html
import re
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import site_nav as site_mod  # noqa: E402  全站顶栏和页尾

ROOT = Path(__file__).resolve().parent.parent
MUSIC = ROOT / "music"
DATA = MUSIC / "data"
IMG = MUSIC / "img"
AUDIO = MUSIC / "audio"
LINKS = DATA / "links.json"
CATALOG = DATA / "catalog.json"
COVERS = DATA / "covers.json"      # 翻唱。歌在另一个仓库，由 tools/build_covers.py 管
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

# 改过名的合集和曲目：旧号 → 新号。别人存的旧分享链接（#旧号）打开后由 player.js 照这张表跳到新号。
# 旧号一直留着，旧链接一直能用。改回原名时把方向反过来，表里不能有环，也不能一跳接一跳。
RENAMED = {
    # 2026-12-06 合集一度改名《宋词粤唱》，当天又改回 Inkdrift
    "songci-yuechang": "inkdrift",
    "songci-yuechang-dingfengbo": "inkdrift-dingfengbo",
    "songci-yuechang-dingfengbo-jiugong": "inkdrift-dingfengbo-jiugong",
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

CREDIT_KEYS = ("lyricist", "composer", "arranger", "performer", "lyricist_source", "composer_source")


def lyrics_tag(m4a: Path) -> dict:
    """照唱的歌词从无损文件的标签里取。词曲作者不从标签取，只认曲目清单的 credits。"""
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format_tags", "-of", "json", str(m4a)],
                       capture_output=True, text=True, check=True)
    tags = {k.lower(): v for k, v in json.loads(r.stdout).get("format", {}).get("tags", {}).items()}
    text = (tags.get("lyrics") or "").strip()
    return {"lyrics": text} if text else {}


# 上网站的文字里不能有这些词：它们是给自己看的考据备注，读者不该看到。
NOT_PUBLIC_WORDS = ("未核", "待核")


def not_public(obj, where: str) -> list[str]:
    """找出要上网站的数据里不该公开的东西：「未核」「待核」这类备注，和清单里 internal 下的字段。"""
    bad = []

    def walk(o, path):
        if isinstance(o, dict):
            for k, v in o.items():
                if k == "internal":
                    bad.append(f"{where} {path}.internal：internal 下的字段不上网站")
                    continue
                walk(v, f"{path}.{k}")
        elif isinstance(o, list):
            for i, v in enumerate(o):
                walk(v, f"{path}[{i}]")
        elif isinstance(o, str):
            for w in NOT_PUBLIC_WORDS:
                if w in o:
                    bad.append(f"{where} {path} 有「{w}」：{o[:60]}")

    walk(obj, "")
    return bad


def guard_public(obj, where: str) -> None:
    bad = not_public(obj, where)
    if bad:
        die("这些文字不能上网站，先在曲目清单里改掉再导入：\n" + "\n".join(bad))


def listed_credits(t: dict) -> dict:
    """曲目清单的署名，只留页面要出的六项。清单里的备注不上网站。"""
    cr = t.get("credits")
    if not cr or not cr.get("composer"):
        die(f"曲目清单里《{t['title']}》（{t['id']}）没有 credits 或没写曲作者：署名只从 credits 读，先在清单里补上")
    return {k: cr[k] for k in CREDIT_KEYS if cr.get(k)}


def key_label(raw):
    """清单里的调性有时是一句说明。页面只出「D 大调」这类，古谱的「1=C …五声音阶」写成「C 调，五声音阶」，别的不出。"""
    raw = (raw or "").strip()
    if re.fullmatch(r"[A-G][#b♯♭]? ?[大小]调", raw):
        return raw
    m = re.match(r"1=([A-G][#b♯♭]?)", raw)
    if m:
        return f"{m.group(1)} 调" + ("，五声音阶" if "五声音阶" in raw else "")
    return None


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
                "duration_s": t.get("duration_s"),
                "moods": t.get("moods", []),
                "instruments": t.get("instruments", []),
                "key": key_label(t.get("key")),
                "bpm": t.get("bpm"),
                "slot": slot,
                "lossless_bytes": lossless.stat().st_size,
                "credits": listed_credits(t),
                **lyrics_tag(lossless),
                **({"lyrics_original": t["lyrics_original"]} if t.get("lyrics_original") else {}),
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

    out = {
        "说明": "由 tools/build_music.py import 从曲目清单的对外 JSON 生成，只留页面要的字段。不手改。",
        "updated": pub.get("updated") or date.today().isoformat(),
        "albums": out_albums,
    }
    guard_public(out, "catalog.json")
    dump(CATALOG, out)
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
# 简介、标语、歌词是曲目清单、艺人资料、无损文件标签里的原文，照原样上页，
# 页上标 data-lint="skip" 不让写字检查改它。
#
# 页面上几处取舍：
# - 「关于这首」每首都有，统一写配器、调性、速度。长介绍只有三首有，不放，免得有的有、有的没有。
# - 情绪标签：同一张合集里有两首情绪一模一样，标签就分不出歌，全页都不显示。
# - 平台链接只显示已上架的，没上架的不显示。

ICON_SHARE = ('<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" '
              'stroke-linecap="round" stroke-linejoin="round" d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>')
ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 4.5v15l13-7.5z"/></svg>'
ICON_PREV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 5h2v14H6zM20 5v14L9 12z"/></svg>'
ICON_NEXT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16 5h2v14h-2zM4 5v14l11-7z"/></svg>'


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


def live_links(platforms, got: dict) -> str:
    """只出已上架的平台。"""
    out = []
    for p in platforms:
        url = (got.get(p["id"]) or "").strip()
        if url:
            out.append(f'<a class="pf" href="{esc(url)}" rel="noopener">{esc(p["name"])}</a>')
    return "".join(out)


def moods_distinct(cat) -> bool:
    for al in cat["albums"]:
        seen = set()
        for t in al["tracks"]:
            key = tuple(sorted(t.get("moods", [])))
            if not key or key in seen:
                return False
            seen.add(key)
    return True


def status_line(cat, links) -> str:
    all_tracks = [t for al in cat["albums"] for t in al["tracks"]]
    parts = []
    for p in links["platforms"]:
        k = sum(1 for t in all_tracks if (links["tracks"][t["id"]]["links"].get(p["id"]) or "").strip())
        if k:
            parts.append(f"{p['name']} {k} 首")
    if not parts:
        return "各平台陆续上架。"
    return "已上架：" + "、".join(parts) + "，其余平台陆续上架。"


def about_html(t) -> str:
    cr = t["credits"]
    sung = bool(cr.get("lyricist"))
    rows = []
    for label, k in (("词", "lyricist"), ("词出处", "lyricist_source"), ("曲", "composer"),
                     ("曲调出处", "composer_source"), ("编曲", "arranger"),
                     ("演唱" if sung else "演奏", "performer")):
        if cr.get(k):
            rows.append((label, f'<span class="cr" data-cr="{k}" data-lint="skip">{esc(cr[k])}</span>'))
    if t.get("instruments"):
        rows.append(("配器", '<ul class="inst">' + "".join(f"<li>{esc(x)}</li>" for x in t["instruments"]) + "</ul>"))
    if t.get("key"):
        rows.append(("调性", esc(t["key"])))
    if t.get("bpm"):
        rows.append(("速度", esc(f"每分钟 {t['bpm']} 拍")))
    dl = "".join(f"<dt>{esc(k)}</dt><dd>{v}</dd>" for k, v in rows)
    return f'<details class="more"><summary>关于这首</summary><dl>{dl}</dl></details>'


def phrase_lines(text: str) -> str:
    """原词照清单逐字出，只在每个标点后换行，好和唱的一句一句对齐。"""
    return "\n".join(x for x in re.sub(r"([，。？！、；：])\s*", "\\1\n", text).split("\n") if x.strip())


def marked(sung: str, orig: str):
    """唱的歌词里和原词不同的字加底色。只标换掉的字，重唱多出来的句子不算不同。返回 HTML 和换了字的句数。"""
    import difflib
    chars = [c for c in sung]
    keep = [i for i, c in enumerate(chars) if not c.isspace()]
    a = "".join(chars[i] for i in keep)
    b = "".join(c for c in orig if not c.isspace() and not unicodedata.category(c).startswith("P"))
    on = [False] * len(chars)
    for op, i1, i2, _j1, _j2 in difflib.SequenceMatcher(None, a, b, autojunk=False).get_opcodes():
        if op == "replace":
            for k in range(i1, i2):
                on[keep[k]] = True
    out, open_ = [], False
    for c, m in zip(chars, on):
        if m and not open_:
            out.append("<mark>"); open_ = True
        if not m and open_ and not c.isspace():
            out.append("</mark>"); open_ = False
        if c == "\n" and open_:
            out.append("</mark>"); open_ = False
        out.append(esc(c))
    if open_:
        out.append("</mark>")
    lines, cur = 0, False
    for c, m in zip(chars + ["\n"], on + [False]):
        if c == "\n":
            lines += cur; cur = False
        cur = cur or m
    return "".join(out), lines


def original_authors(cr: dict):
    """标题下那行只写原作者：半渡旅人自己写的词曲不算。"""
    pick = lambda k: cr.get(k) if cr.get(k) and cr.get(k) != ARTIST["name"] else None
    return pick("lyricist"), pick("composer")


def track_html(al, t, i, links, show_moods) -> str:
    lk = links["tracks"][t["id"]]
    slug = lk["file"]
    lyricist, composer = original_authors(t["credits"])
    credit = ""
    o = t.get("lyrics_original")
    if o and lyricist:
        line = f"原词 {lyricist}《{o['title']}》。" + (f"曲 {composer}。" if composer else "")
        credit = f'<p class="credit" data-lint="skip">{esc(line)}</p>'
    elif composer:
        bits = ([f"词 {lyricist}"] if lyricist else []) + [f"曲 {composer}"]
        credit = f'<p class="credit" data-lint="skip">原曲 {esc("，".join(bits))}</p>'
    moods = ""
    if show_moods and t.get("moods"):
        moods = '<ul class="moods" aria-label="情绪">' + "".join(f"<li>{esc(m)}</li>" for m in t["moods"]) + "</ul>"
    lyrics = ""
    if t.get("lyrics") and o:
        sung, n = marked(t["lyrics"], o["text"])
        note = f"唱的有 {n} 句换了字，标了底色。" if n else ""
        lyrics = (f'<details class="more"><summary>歌词</summary>'
                  f'<div class="lyr2">'
                  f'<div><h4>唱的</h4><pre class="lyrics" data-lint="skip">{sung}</pre></div>'
                  f'<div><h4>原词</h4><pre class="lyrics" data-lint="skip">{esc(phrase_lines(o["text"]))}</pre></div>'
                  f'</div>' + (f'<p class="lyr-note">{note}</p>' if note else "") + '</details>')
    elif t.get("lyrics"):
        lyrics = (f'<details class="more"><summary>歌词</summary>'
                  f'<pre class="lyrics" data-lint="skip">{esc(t["lyrics"])}</pre></details>')
    return f"""
<li class="track" id="{esc(t['id'])}">
  <img class="tcover" src="img/{esc(slug)}.jpg" alt="《{esc(t['title'])}》封面" width="{TRACK_PX}" height="{TRACK_PX}" loading="lazy">
  <div class="tbody">
    <h3><span class="no">{i:02d}</span>{esc(t['title'])}<span class="dur">{mmss(t.get('duration_s'))}</span></h3>
    {credit}
    <p class="intro" data-lint="skip">{esc(t['intro'])}</p>
    {moods}
    <div class="actions">
      <a class="play" href="audio/{esc(al['id'])}/{esc(slug)}.m4a" data-track="{esc(t['id'])}" aria-pressed="false">{ICON_PLAY}<span>试听</span></a>
      {live_links(links['platforms'], lk.get('links', {}))}
      <button class="share" type="button" data-share="{esc(t['id'])}" aria-label="分享《{esc(t['title'])}》：复制这首的链接">{ICON_SHARE}<span>分享</span></button>
      <a class="dl" href="{esc(release_url(links, slug))}" download>下载无损版 · Mac · {mb(t['lossless_bytes'])}</a>
    </div>
    {lyrics}
    {about_html(t)}
  </div>
</li>"""


# ---------------------------------------------------------------- 翻唱那一段
# 翻唱在音乐页上排成一张合集，当页就能试听。只能听：不给下载，不贴歌词，不写平台链接。
# 音频和封面直接引歌的仓库（同域名的 /covers/），文件不搬进这个仓库。
# 一首都没发布时什么都不出。歌的单曲页和列表页由 tools/build_covers.py 出。

COVERS_ALBUM = "翻唱"
COVERS_INTRO = "唱别人写的歌，向原作致意。在这里听，不提供下载。"


def published_covers() -> list[dict]:
    return [c for c in load(COVERS)["covers"] if c.get("published") is True] if COVERS.exists() else []


def covers_list(items) -> str:
    """歌的列表页用：每首一行，整行点到这首自己的页面。"""
    rows = "".join(
        f'<li class="cover-row"><a href="/covers/{esc(c["slug"])}/">'
        f'<img src="/covers/{esc(c["slug"])}/cover.jpg" alt="《{esc(c["title"])}》封面" width="64" height="64" loading="lazy">'
        f'<span class="cover-name">{esc(c["title"])}</span><span class="cover-tag">翻唱</span></a></li>'
        for c in items)
    return f'<ul class="covers-list">{rows}</ul>'


def cover_track_id(c) -> str:
    return f"cover-{c['slug']}"


def cover_track_html(c, i: int) -> str:
    tid, title = esc(cover_track_id(c)), esc(c["title"])
    page = f"/covers/{esc(c['slug'])}/"
    credit = f"原词 {c['lyricist']} · 原曲 {c['composer']} · 原唱 {c['original_singer']}"
    # 没有脚本时「试听」打开这首的单曲页，不直接链音频文件
    return f"""
<li class="track" id="{tid}">
  <img class="tcover" src="{page}cover.jpg" alt="《{title}》封面" width="{TRACK_PX}" height="{TRACK_PX}" loading="lazy">
  <div class="tbody">
    <h3><span class="no">{i:02d}</span>{title}<span class="dur">{mmss(c.get('duration_s'))}</span></h3>
    <p class="credit" data-lint="skip">{esc(credit)}</p>
    <p class="intro" data-lint="skip">{esc(c['intro'])}</p>
    <div class="actions">
      <a class="play" href="{page}" data-track="{tid}" aria-pressed="false">{ICON_PLAY}<span>试听</span></a>
      <button class="share" type="button" data-share="{tid}" data-share-url="{page}" aria-label="分享《{title}》：复制这首的链接">{ICON_SHARE}<span>分享</span></button>
    </div>
  </div>
</li>"""


def covers_section(items) -> str:
    if not items:
        return ""
    first = items[0]
    rows = "".join(cover_track_html(c, i) for i, c in enumerate(items, 1))
    return f"""
<section class="album" id="covers" aria-labelledby="h-covers">
  <div class="ahead">
    <img class="acover" src="/covers/{esc(first['slug'])}/cover.jpg" alt="合集《{COVERS_ALBUM}》封面" width="{ALBUM_PX}" height="{ALBUM_PX}" loading="lazy">
    <div class="ameta">
      <p class="kicker">合集 · {len(items)} 首</p>
      <h2 id="h-covers">{COVERS_ALBUM}</h2>
      <div class="aintro"><p>{COVERS_INTRO}</p></div>
      <p><button class="play-all" type="button" data-album="covers">{ICON_PLAY}播放整张</button></p>
    </div>
  </div>
  <ol class="tracks">{rows}
  </ol>
</section>"""


def cover_player_track(c, site_base: str) -> dict:
    """播放条用的一条。stat 是统计里的名字，和单曲页记的是同一个，以前的数接得上。"""
    d = f"/covers/{c['slug']}/"
    return {
        "id": cover_track_id(c), "title": c["title"], "album": "covers", "albumTitle": COVERS_ALBUM,
        "src": d + "song.m4a", "cover": d + "cover.jpg", "coverAbs": site_base + d + "cover.jpg",
        "coverSizes": "1080x1080", "duration": c.get("duration_s"), "artist": c["performer"],
        "stat": f"play-cover:{c['slug']}",
    }


def covers_problems(page: str) -> list[str]:
    """音乐页上的翻唱：每首当页能试听，不许有下载、歌词、平台链接。直接读页面内容核。"""
    items = published_covers()
    if not items:
        return []
    sec = re.search(r'<section class="album" id="covers".*?</section>', page, re.S)
    if not sec:
        return ["音乐页缺翻唱那一段"]
    sec, bad = sec[0], []
    data = re.search(r'<script type="application/json" id="music-data">(.*?)</script>', page, re.S)
    tracks = {t["id"]: t for t in json.loads(data[1])["tracks"]} if data else {}
    for c in items:
        tid = cover_track_id(c)
        row = re.search(rf'<li class="track" id="{re.escape(tid)}">.*?</li>', sec, re.S)
        if not row or not re.search(rf'<a class="play"[^>]*data-track="{re.escape(tid)}"[^>]*>.*?<span>试听</span>', row[0], re.S):
            bad.append(f"音乐页的翻唱《{c['title']}》当页没有「试听」")
        if (tracks.get(tid) or {}).get("src") != f"/covers/{c['slug']}/song.m4a":
            bad.append(f"播放条里缺翻唱《{c['title']}》，或音频地址不对")
    if re.search(r'class="dl"|<a\b[^>]*\sdownload\b|下载无损|href="[^"]*(releases/download|\.(m4a|mp3|wav|flac|aac)\b)', sec, re.I):
        bad.append("音乐页的翻唱那一段出现了下载按钮或下载链接：翻唱只能听")
    if "<pre" in sec or "<summary>歌词" in sec:
        bad.append("音乐页的翻唱那一段贴了歌词")
    if 'class="pf"' in sec:
        bad.append("音乐页的翻唱那一段写了平台链接")
    return bad


def jump_items(cat):
    items = [(al["id"], al["title"], len(al["tracks"])) for al in cat["albums"]]
    n = len(published_covers())
    return items + ([("covers", COVERS_ALBUM, n)] if n else [])


def render(cat, links, site) -> str:
    base = site["url"].rstrip("/") + "/music/"
    show_moods = moods_distinct(cat)
    n_tracks = sum(len(al["tracks"]) for al in cat["albums"])

    covers = published_covers()
    # 最后一张合集可能很短，顶不到上沿，滚到页底时让它亮
    nav = site_mod.jumpbar_html("合集", jump_items(cat), "首", bottom_last=True)
    sections, player_tracks = [], []
    for al in cat["albums"]:
        rows = []
        for i, t in enumerate(al["tracks"], 1):
            rows.append(track_html(al, t, i, links, show_moods))
            slug = links["tracks"][t["id"]]["file"]
            player_tracks.append({
                "id": t["id"], "title": t["title"], "album": al["id"], "albumTitle": al["title"],
                "src": f"audio/{al['id']}/{slug}.m4a", "cover": f"img/{slug}.jpg",
                "coverAbs": f"{base}img/{slug}.jpg", "duration": t.get("duration_s"),
            })
        al_pf = live_links(links["platforms"], links["albums"].get(al["id"], {}).get("links", {}))
        al_pf_html = f'<div class="actions">{al_pf}</div>' if al_pf else ""
        sections.append(f"""
<section class="album" id="{esc(al['id'])}" aria-labelledby="h-{esc(al['id'])}">
  <div class="ahead">
    <img class="acover" src="img/album-{esc(al['id'])}.jpg" alt="合集《{esc(al['title'])}》封面" width="{ALBUM_PX}" height="{ALBUM_PX}" loading="lazy">
    <div class="ameta">
      <p class="kicker">合集 · {len(al['tracks'])} 首</p>
      <h2 id="h-{esc(al['id'])}">{esc(al['title'])}</h2>
      <div class="aintro" data-lint="skip">{paras(al['intro'])}</div>
      <p><button class="play-all" type="button" data-album="{esc(al['id'])}">{ICON_PLAY}播放整张</button></p>
      {al_pf_html}
    </div>
  </div>
  <ol class="tracks">{''.join(rows)}
  </ol>
</section>""")

    player_tracks += [cover_player_track(c, site["url"].rstrip("/")) for c in covers]

    data_json = json.dumps({"artist": ARTIST["name"], "tracks": player_tracks, "renamed": RENAMED}, ensure_ascii=False)
    data_json = data_json.replace("</", "<\\/")
    page = PAGE_TMPL.format(
        name=esc(ARTIST["name"]),
        tagline=esc(ARTIST["tagline"]),
        desc=esc(SHARE_DESC),
        base=esc(base),
        status=esc(status_line(cat, links)),
        nav=nav,
        sections="".join(sections),
        covers=covers_section(covers),
        data_json=data_json,
        icon_prev=ICON_PREV, icon_play=ICON_PLAY, icon_next=ICON_NEXT,
        v_site=asset_hash(SITE_CSS), v_css=asset_hash(MUSIC / "music.css"), v_js=asset_hash(MUSIC / "player.js"),
        v_jcss=asset_hash(ROOT / "assets" / "jumpbar.css"), v_jjs=asset_hash(ROOT / "assets" / "jumpbar.js"),
    )
    # 页脚：原创和翻唱分开数
    count = (f'原创 {len(cat["albums"])} 张合集、{n_tracks} 首，另有翻唱 {len(covers)} 首。' if covers
             else f'{len(cat["albums"])} 张合集，{n_tracks} 首。')
    extra = f'<p>{esc(AI_NOTE)}</p><p>{count}更新于 {esc(cat["updated"])}。</p>'
    return site_mod.fill(page, site, "/music/", extra)


SHARE_DESC = "半渡旅人的歌：走一站，写一首。在线试听，找各平台链接，Mac 上下载无损版。"
AI_NOTE = "曲子由 AI 辅助创作。"

PAGE_TMPL = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>半渡旅人 · 音乐</title>
<meta name="description" content="{desc}">
<link rel="canonical" href="{base}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="半渡">
<meta property="og:title" content="半渡旅人 · 音乐">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{base}">
<meta property="og:image" content="{base}img/share.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="半渡旅人的头像和四张合集封面">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="半渡旅人 · 音乐">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{base}img/share.jpg">
<link rel="icon" href="img/avatar.jpg">
<link rel="apple-touch-icon" href="img/avatar.jpg">
<link rel="stylesheet" href="../assets/site.css?v={v_site}">
<link rel="stylesheet" href="/assets/jumpbar.css?v={v_jcss}">
<link rel="stylesheet" href="music.css?v={v_css}">
<!-- site:head --><!-- /site:head -->
<!-- 这一页由 tools/build_music.py 生成，不手改。改链接改 music/data/links.json，改导航改 _data/site.json。 -->
</head>
<body>
<header><!-- site:nav --><!-- /site:nav --></header>
<div class="wrap">
<main>
<div class="jumplayout">
<div class="jumpintro">
<header class="artist">
  <img src="img/avatar.jpg" alt="半渡旅人头像" width="320" height="320">
  <div>
    <h1>{name}</h1>
    <p class="tagline" data-lint="skip">{tagline}</p>
  </div>
</header>
<div class="notes">
  <div class="note">
    <h2>在哪听</h2>
    <p>每首都能在这页试听，也能点「播放整张」连着听。{status}</p>
  </div>
  <div class="note">
    <h2>下载无损版</h2>
    <p>在 Mac 上点「下载无损版」，下到的是带封面和歌名的 Apple 无损文件。双击它，就加进「音乐」App 了。</p>
    <p>iPhone 不能从网页直接导进音乐 App，只有 Mac 能。</p>
  </div>
</div>
</div>
{nav}
<div class="jumpbody">{sections}{covers}
</div>
</div>
</main>
</div>
<!-- site:footer --><!-- /site:footer -->
<div class="player" role="region" aria-label="播放条">
  <div class="player-in">
    <img class="p-cover" src="img/avatar.jpg" alt="" width="48" height="48">
    <div class="p-meta" aria-live="polite">
      <div class="p-title">选一首开始听</div>
      <div class="p-sub">{name}</div>
    </div>
    <div class="p-ctrl">
      <button class="p-prev" type="button" aria-label="上一首" disabled>{icon_prev}</button>
      <button class="p-toggle" type="button" aria-label="播放">{icon_play}</button>
      <button class="p-next" type="button" aria-label="下一首" disabled>{icon_next}</button>
    </div>
    <div class="p-prog">
      <span class="p-cur">0:00</span>
      <input class="p-seek" type="range" min="0" max="1000" value="0" step="1" aria-label="播放进度">
      <span class="p-dur">0:00</span>
    </div>
  </div>
</div>
<div class="toast" role="status" aria-live="polite"></div>
<div class="share-box" role="dialog" aria-modal="true" aria-labelledby="share-box-h" hidden>
  <div class="share-card">
    <h2 id="share-box-h">复制这首的链接</h2>
    <p>这里没法自动复制。长按下面的链接，选「拷贝」，再粘贴给朋友。</p>
    <p class="share-url" tabindex="0"></p>
    <button class="share-close" type="button">关闭</button>
  </div>
</div>
<script type="application/json" id="music-data">{data_json}</script>
<script src="player.js?v={v_js}" defer></script>
<script src="/assets/jumpbar.js?v={v_jjs}" defer></script>
</body>
</html>
"""


HOME = ROOT / "index.html"
SITE_CSS = ROOT / "assets" / "site.css"


def asset_hash(p: Path) -> str:
    """样式和脚本地址后面带内容哈希：文件一改地址就变，手机不会拿缓存的旧文件配新页面。"""
    return hashlib.sha256(p.read_bytes()).hexdigest()[:10]


def static_pages(site) -> dict[Path, str]:
    """手写的页面（首页、协议页）：只重写标记里的部分和样式地址上的版本号。"""
    out = {}
    for path, current in site_mod.PAGES.items():
        if path == PAGE:
            continue
        page = path.read_text(encoding="utf-8")
        page = re.sub(r'href="(/?assets/site\.css)(\?v=[0-9a-f]+)?"',
                      lambda m: f'href="{m[1]}?v={asset_hash(SITE_CSS)}"', page)
        out[path] = site_mod.fill(page, site, current)
    return out


def build_all():
    cat, links, site = load(CATALOG), load(LINKS), site_mod.load()
    guard_public(cat, "catalog.json")
    guard_public(links, "links.json")
    music = render(cat, links, site)
    for w in NOT_PUBLIC_WORDS:
        if w in music:
            die(f"生成的音乐页里有「{w}」，不写页面：查歌词标签和清单")
    return cat, links, music, static_pages(site)


def cmd_build(a) -> None:
    cat, links, music, pages = build_all()
    PAGE.write_text(music, encoding="utf-8")
    for path, text in pages.items():
        path.write_text(text, encoding="utf-8")
    print("写了 " + "、".join(str(p.relative_to(ROOT)) for p in (PAGE, *pages)))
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
            if not (t.get("credits") or {}).get("composer"):
                bad.append(f"{t['title']} 没有署名：catalog.json 缺 credits，从曲目清单重新导入")
            if t["lossless_bytes"] > FILE_MAX:
                bad.append(f"{t['title']} 无损版超过 100 MB，Release 附件传不上")
            for pid, url in lk.get("links", {}).items():
                if url and not url.startswith("https://"):
                    bad.append(f"{t['title']} 的 {pid} 链接不是 https 开头：{url}")
    for tid, lk in links["tracks"].items():
        for k in ("original", "lyrics_original", "tune", "credits"):
            if k in lk:
                bad.append(f"links.json 里 {tid} 存了 {k}：原词、词曲作者、曲调出处的正本在曲目清单，从对外清单导进 catalog.json")
    live = {al["id"] for al in cat["albums"]} | {t["id"] for al in cat["albums"] for t in al["tracks"]}
    for old, new in RENAMED.items():
        if new in RENAMED:
            bad.append(f"改名表里 {old} → {new}，{new} 又要跳走：表里不能有环，也不能一跳接一跳，直接写最终的号")
        if new not in live:
            bad.append(f"改名表里 {old} → {new}：页面上没有 {new}")
        if old in live or old in links["albums"] or old in links["tracks"]:
            bad.append(f"改名表里的旧号 {old} 还在用：catalog.json 或 links.json 里换成 {new}")
    known = {p["id"] for p in links["platforms"]}
    for tid, lk in links["tracks"].items():
        for pid in lk.get("links", {}):
            if pid not in known:
                bad.append(f"links.json 里 {tid} 用了没登记的平台 {pid}")
    bad += site_mod.stats_problems(site_mod.load())
    for name in site_mod.load().get("keep_files", {}):
        if not (ROOT / name).exists():
            bad.append(f"缺 {name}：_data/site.json 的 keep_files 写了它不能删")
    share = IMG / "share.jpg"
    if not share.exists():
        bad.append("缺分享图 music/img/share.jpg，跑 share-image")
    for p in IMG.glob("*.jpg"):
        if p.stat().st_size > IMG_MAX:
            bad.append(f"图太大：{p.relative_to(ROOT)} {p.stat().st_size // 1024} KB")
    for p in AUDIO.rglob("*.m4a"):
        if p.stat().st_size > PREVIEW_MAX:
            bad.append(f"试听版太大：{p.relative_to(ROOT)} {p.stat().st_size / 1e6:.1f} MB")
    return bad


def cmd_check(a) -> None:
    cat, links, music, pages = build_all()
    bad = check(cat, links)
    bad += site_mod.jumpbar_problems(PAGE.read_text(encoding="utf-8"), jump_items(cat), "首", "album",
                                     '<li class="track"')
    bad += covers_problems(PAGE.read_text(encoding="utf-8"))
    if PAGE.read_text(encoding="utf-8") != music:
        bad.append("music/index.html 和数据对不上，跑 python3 tools/build_music.py build")
    for path, text in pages.items():
        if path.read_text(encoding="utf-8") != text:
            bad.append(f"{path.relative_to(ROOT)} 的共用部分对不上，跑 python3 tools/build_music.py build")
    if bad:
        die("\n".join(bad))
    print("音乐页检查通过")


# ---------------------------------------------------------------- share image

def cmd_share_image(a) -> None:
    """分享卡片的预览图，1200×630：左边下一站合集封面，右边头像、名字、标语和另三张合集封面。
    要 Pillow：uv run --with pillow python3 tools/build_music.py share-image
    字体路径在 tools/local.json 的 font。"""
    from PIL import Image, ImageDraw, ImageFont

    cat = load(CATALOG)
    font_path = local()["font"]
    W, H = 1200, 630
    img = Image.new("RGB", (W, H), (247, 245, 240))
    d = ImageDraw.Draw(img)
    ids = [al["id"] for al in cat["albums"]]
    big = Image.open(IMG / f"album-{ids[0]}.jpg").convert("RGB").resize((510, 510), Image.LANCZOS)
    img.paste(big, (60, 60))
    av = Image.open(IMG / "avatar.jpg").convert("RGB").resize((132, 132), Image.LANCZOS)
    mask = Image.new("L", (132, 132), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, 131, 131), fill=255)
    img.paste(av, (630, 60), mask)
    f_name = ImageFont.truetype(font_path, 68, index=0)
    f_tag = ImageFont.truetype(font_path, 30, index=0)
    f_url = ImageFont.truetype(font_path, 24, index=0)
    d.text((630, 214), ARTIST["name"], font=f_name, fill=(31, 35, 40))
    d.text((630, 310), ARTIST["tagline"], font=f_tag, fill=(86, 91, 97))
    x = 630
    for aid in ids[1:4]:
        c = Image.open(IMG / f"album-{aid}.jpg").convert("RGB").resize((150, 150), Image.LANCZOS)
        img.paste(c, (x, 380))
        x += 170
    d.text((630, 548), "bandu.studio/music", font=f_url, fill=(47, 93, 98))
    out = IMG / "share.jpg"
    img.save(out, "JPEG", quality=85, optimize=True, progressive=True)
    print(f"写了 {out.relative_to(ROOT)}  {out.stat().st_size // 1024} KB")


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
    if a.check or a.fix:
        release_check(r, rows, a.fix)
        return
    if a.stage:
        files = " ".join(shlex.quote(str(Path(a.stage) / n)) for n, _, _ in rows)
        print(f"\n传的命令：gh release create {r['tag']} --repo {r['repo']} --title '半渡旅人 无损版' --notes '半渡旅人的歌，Apple 无损（ALAC），Mac 上双击导入「音乐」App。' {files}")


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def release_check(r: dict, rows, fix: bool) -> None:
    """Release 每个附件的 sha256 要和物料里现在的无损文件一致。物料重出过就会对不上。
    --fix 照同名换掉对不上的和缺的，下载链接不变。要 gh 登录着。"""
    out = subprocess.run(["gh", "release", "view", r["tag"], "--repo", r["repo"], "--json", "assets"],
                         capture_output=True, text=True, check=True).stdout
    online = {x["name"]: (x.get("digest") or "").removeprefix("sha256:") for x in json.loads(out)["assets"]}
    todo = []
    for name, _size, src in rows:
        want = sha256_file(src)
        got = online.get(name)
        if got == want:
            print(f"  一致\t{name}")
        else:
            print(f"  {'缺' if got is None else '对不上'}\t{name}\tRelease {got or '-'}\t物料 {want}")
            todo.append((name, src))
    if not todo:
        print(f"Release 的 {len(rows)} 个附件都和物料一致")
        return
    if not fix:
        die(f"Release 有 {len(todo)} 个附件和物料不一致，跑 release --fix 照同名换掉")
    with tempfile.TemporaryDirectory() as tmp:
        files = []
        for name, src in todo:
            dst = Path(tmp) / name
            shutil.copy2(src, dst)
            files.append(str(dst))
        subprocess.run(["gh", "release", "upload", r["tag"], "--repo", r["repo"], "--clobber", *files], check=True)
    print(f"换了 {len(todo)} 个附件：" + "、".join(n for n, _ in todo))
    release_check(r, rows, False)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("import")
    s.add_argument("--public-json", required=True)
    s.add_argument("--data-root")
    s = sub.add_parser("previews")
    s.add_argument("--data-root")
    s.add_argument("--force", action="store_true")
    sub.add_parser("share-image")
    sub.add_parser("build")
    sub.add_parser("check")
    s = sub.add_parser("release")
    s.add_argument("--data-root")
    s.add_argument("--stage")
    s.add_argument("--check", action="store_true", help="Release 每个附件的 sha256 和物料比，对不上就报错")
    s.add_argument("--fix", action="store_true", help="照同名换掉和物料对不上的附件，再核一遍")
    a = ap.parse_args()
    {"import": cmd_import, "previews": cmd_previews, "build": cmd_build, "share-image": cmd_share_image,
     "check": cmd_check, "release": cmd_release}[a.cmd](a)


if __name__ == "__main__":
    main()
