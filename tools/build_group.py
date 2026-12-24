#!/usr/bin/env python3
"""首页「进群」那一段：换微信群二维码、撤码、出页面、检查。

群码 7 天过期，每周换一次（在网站仓库根目录跑）：
  1. 手机打开群二维码页，截一张图。截图留在仓库外面，里面有群友的头像。
  2. uv run --with zxing-cpp --with pillow --with segno python3 tools/build_group.py set \\
       --screenshot <截图> --until <图上写的那一天，如 2027-01-01>
  3. uv run --with zxing-cpp --with pillow python3 tools/build_group.py check
  4. git add _data/group.json assets/group-qr.png index.html ，提交，推。

撤码（页面换成「群码正在换」那句）：python3 tools/build_group.py clear
只重出首页那一段：python3 tools/build_group.py build
set 和 clear 会顺手重出页面。认码和画码的库用 uv run --with 带，不装进系统。

--until 表示这天之前有效。到了这天北京时间零点，页面上的码自己收起来。
数据在 _data/group.json，干净的码在 assets/group-qr.png。截图不进仓库。
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import build_music as music  # noqa: E402

ROOT = music.ROOT
esc = music.esc
HOME = music.HOME
DATA = ROOT / "_data" / "group.json"
QR = ROOT / "assets" / "group-qr.png"
MARK = re.compile(r"<!-- group:join -->.*?<!-- /group:join -->", re.S)
PREFIX = "https://weixin.qq.com/g/"
NAME = "半渡Studio"
MAX_DAYS = 8          # 群码 7 天有效，离今天超过 8 天多半是日期填错了
WAITING = "群码正在换，先去平台上给「半渡旅人」发私信。"
BEIJING = timezone(timedelta(hours=8))

# 到期当天的北京时间零点收起图。按世界时推算，和手机设的时区无关。
# 页面一直开着、或从后台切回来时再比一次。
SCRIPT = """<script>
(function () {
  var box = document.getElementById("group"), until = box.getAttribute("data-until");
  var end = Date.parse(until + "T00:00:00+08:00"), timer;
  function check() {
    clearTimeout(timer);
    var left = end - Date.now();
    if (left > 0) { timer = setTimeout(check, Math.min(left, 3600000)); return; }
    var live = box.querySelector(".group-live");
    if (live) live.parentNode.removeChild(live);
    box.querySelector(".group-wait").hidden = false;
  }
  check();
  document.addEventListener("visibilitychange", check);
  window.addEventListener("pageshow", check);
})();
</script>"""


def today() -> date:
    return datetime.now(BEIJING).date()


def load() -> dict:
    return music.load(DATA)


def parse_day(s: str) -> date:
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", s or ""):
        music.die(f"日期要写成 2027-01-01 这样：{s!r}")
    try:
        return date.fromisoformat(s)
    except ValueError:
        music.die(f"没有这一天：{s}")


def decode(path: Path) -> list[str]:
    """图里所有二维码的内容。"""
    try:
        import zxingcpp
        from PIL import Image
    except ImportError:
        music.die("缺认码的库：前面加 uv run --with zxing-cpp --with pillow")
    try:
        with Image.open(path) as im:
            rgb = im.convert("RGB")
    except OSError as e:
        music.die(f"打不开图 {path}：{e}")
    return [r.text for r in zxingcpp.read_barcodes(rgb, formats=zxingcpp.BarcodeFormat.QRCode)]


# ---------------------------------------------------------------- 页面

def section(data: dict) -> str:
    """首页那一段。没有码、或出页面时已经过期，就不带图，只出那句话。"""
    until = date.fromisoformat(data["until"]) if data["url"] else None
    live = bool(until and today() < until)
    head = '<h2 id="group-title">进群</h2><p>看片的、想学做片的，都在这里聊。</p>'
    attrs = 'id="group" aria-labelledby="group-title"'
    if not live:
        return f'<section {attrs}>{head}<p class="group-wait">{WAITING}</p></section>'
    return (f'<section {attrs} data-until="{esc(data["until"])}">{head}'
            '<div class="group-live">'
            f'<img class="group-qr" src="assets/group-qr.png?v={music.asset_hash(QR)}" '
            f'alt="微信群「{esc(data["name"])}」二维码" width="260" height="260">'
            '<p>微信扫一扫，或者长按识别。</p>'
            f'<p class="group-until">{until.month} 月 {until.day} 日前有效，每周换。</p>'
            '</div>'
            f'<p class="group-wait" hidden>{WAITING}</p></section>{SCRIPT}')


def render(data: dict) -> str:
    """整个首页：导航、页尾和样式版本号走全站现成的办法，再填进群这一段。"""
    page = music.static_pages(music.site_mod.load())[HOME]
    if not MARK.search(page):
        music.die("首页缺 <!-- group:join --> 标记")
    block = f"<!-- group:join -->{section(data)}<!-- /group:join -->"
    return MARK.sub(lambda _m: block, page)


def build(data: dict) -> None:
    HOME.write_text(render(data), encoding="utf-8")
    print("写了 index.html")


# ---------------------------------------------------------------- 命令

def save(data: dict) -> None:
    data["updated"] = datetime.now(BEIJING).isoformat(timespec="seconds")
    music.dump(DATA, data)


def cmd_set(a) -> None:
    until = parse_day(a.until)
    days = (until - today()).days
    if days <= 0:
        music.die(f"{until} 已经过期（今天是北京时间 {today()}）：去手机上取一张新码")
    if days > MAX_DAYS:
        music.die(f"{until} 离今天有 {days} 天，群码只有 7 天有效：核一下图上写的日期")
    found = decode(Path(a.screenshot))
    if not found:
        music.die("截图里认不出二维码")
    if len(found) > 1:
        music.die(f"截图里认出 {len(found)} 个二维码，只留群码那一个")
    url = found[0]
    if not url.startswith(PREFIX):
        music.die(f"这不是微信群的码，网址要以 {PREFIX} 开头，认出来的是：{url}")
    try:
        import segno
    except ImportError:
        music.die("缺画码的库：前面加 uv run --with segno")
    with tempfile.TemporaryDirectory() as tmp:
        fresh = Path(tmp) / "qr.png"
        segno.make(url, error="m", micro=False).save(str(fresh), scale=12, border=4, dark="#000", light="#fff")
        if decode(fresh) != [url]:
            music.die("新画的码认出来和原网址不一样，什么都没改")
        png = fresh.read_bytes()
    QR.write_bytes(png)
    data = {"name": NAME, "until": until.isoformat(), "url": url}
    save(data)
    print(f"换好了：{until} 之前有效")
    build(data)


def cmd_clear(a) -> None:
    data = {"name": NAME, "until": "", "url": ""}
    save(data)
    QR.unlink(missing_ok=True)
    print("撤掉了群码")
    build(data)


def cmd_build(a) -> None:
    build(load())


def problems(data: dict) -> list[str]:
    bad = []
    if not data["url"]:
        if data["until"]:
            bad.append("没有码，group.json 里却写了有效期")
        if QR.exists():
            bad.append("没有码，assets/group-qr.png 却还在")
    else:
        until = parse_day(data["until"])
        days = (until - today()).days
        if not data["url"].startswith(PREFIX):
            bad.append(f"数据里的网址不是 {PREFIX} 开头")
        if days <= 0:
            bad.append(f"群码已经过期（{until}）：换新码，或跑 clear")
        elif days == 1:
            bad.append(f"群码剩不到 1 天（{until} 零点收起）：换新码")
        elif days > MAX_DAYS:
            bad.append(f"有效期 {until} 离今天有 {days} 天，日期不对")
        if not QR.exists():
            return bad + ["缺 assets/group-qr.png"]
        if decode(QR) != [data["url"]]:
            bad.append("图里的网址和 group.json 对不上，重跑 set")
    if HOME.read_text(encoding="utf-8") != render(data):
        bad.append("index.html 和数据对不上，跑 python3 tools/build_group.py build")
    return bad


def cmd_check(a) -> None:
    bad = problems(load())
    if bad:
        music.die("\n".join(bad))
    print("进群这一段检查通过")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("set", help="从手机截图换码")
    s.add_argument("--screenshot", required=True)
    s.add_argument("--until", required=True, help="图上写的那一天，如 2027-01-01")
    s.set_defaults(run=cmd_set)
    for name, run, text in (("clear", cmd_clear, "撤码"), ("build", cmd_build, "重出首页那一段"),
                            ("check", cmd_check, "核数据、图、页面")):
        sub.add_parser(name, help=text).set_defaults(run=run)
    a = ap.parse_args()
    a.run(a)


if __name__ == "__main__":
    main()
