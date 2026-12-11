#!/usr/bin/env python3
"""Draws Corkboard's icons: three cards hanging from a red string by their pins, on a cork square
with a dark frame (the kanban and the mind map), then renders the PNG sizes with Inkscape.

    python3 scripts/make-icon.py

The shapes are flat, in a few solid colours, so the icon sits beside the flat icons of a KDE,
Windows or macOS desktop and still reads at 16 px. That size is drawn apart, on whole pixels:
scaled down, the large drawing's dashes and string would melt into a smudge.

- build/icon.svg: the icon, and icon.png (512) and icon-<size>.png from it (16 from
  icon-small.svg, the same picture snapped to whole pixels).
- build/icon-mac.png: the icon at 1024 inside macOS's margin. A Mac icon is a rounded square about
  80% of its canvas, which the Dock does not add itself, so a full-bleed one looks oversized there.
- build/icon-symbolic.svg: the picture in one colour, `currentColor`, for panels, trays and themed
  desktops (installed as `corkboard-symbolic`). Plain filled paths with even-odd holes, no masks:
  Qt's SVG renderer, which KDE draws icons with, knows nothing more.
- The Android companion's launcher icons (mobile/).
"""
import subprocess
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'build'

FRAME = '#33241a'
CORK = '#c9935a'
SHADOW = '#a8743f'
STRING = '#b3261e'
PIN = '#e5484d'
# Each card's colour and the ink of its lines: the app's --blue, --accent and --green.
CARDS = [('#5b8def', '#21479a'), ('#f0c674', '#8a6114'), ('#4cb782', '#17603b')]


def rect(x, y, w, h, r, fill):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"/>'


def large():
    """The icon on a 512 canvas, for 48 px and up."""
    # (x, top, width, height, the lengths of each line's dashes)
    cards = [
        (76, 152, 108, 214, [(64,), (34, 18), (50,)]),
        (204, 176, 112, 262, [(68,), (26, 30), (52,), (36,)]),
        (336, 140, 108, 182, [(30, 22), (64,)]),
    ]
    parts = [
        rect(16, 16, 480, 480, 108, FRAME),
        rect(46, 46, 420, 420, 80, CORK),
    ]
    pins = []
    for (x, top, w, h, rows), (fill, ink) in zip(cards, CARDS):
        # The one shadow: flat, the cork a shade darker, down and to the right.
        parts.append(rect(x + 10, top + 12, w, h, 16, SHADOW))
        parts.append(rect(x, top, w, h, 16, fill))
        for i, dashes in enumerate(rows):
            left = x + 22
            for length in dashes:
                parts.append(rect(left, top + 62 + i * 42, length, 18, 9, ink))
                left += length + 12
        pins.append((x + w / 2, top + 6))
    (ax, ay), (bx, by), (cx, cy) = pins
    string = (
        f'M {ax - 40} {ay - 46} Q {ax - 22} {ay - 10} {ax} {ay} '
        f'Q {(ax + bx) / 2} {max(ay, by) + 34} {bx} {by} '
        f'Q {(bx + cx) / 2} {max(by, cy) + 26} {cx} {cy} '
        f'Q {cx + 26} {cy - 14} {cx + 42} {cy - 52}'
    )
    parts.append(f'<path d="{string}" fill="none" stroke="{STRING}" stroke-width="12" stroke-linecap="round"/>')
    for x, y in pins:
        parts.append(f'<circle cx="{x}" cy="{y}" r="24" fill="{PIN}"/>')
        parts.append(f'<circle cx="{x - 8}" cy="{y - 8}" r="7" fill="#fff" opacity="0.55"/>')
    return svg(512, parts)


def small():
    """The same picture on a 16 px grid, for 16 px: no shadow, a line or two per card."""
    parts = [
        rect(0, 0, 16, 16, 3.5, FRAME),
        rect(1, 1, 14, 14, 2.5, CORK),
        # Outer cards three pixels wide, the middle one four, a pixel apart and from the frame.
        rect(2, 6, 3, 7, 0.5, CARDS[0][0]),
        rect(6, 7, 4, 7, 0.5, CARDS[1][0]),
        rect(11, 5, 3, 6, 0.5, CARDS[2][0]),
        # Their lines, in each card's ink.
        rect(3, 8, 1, 1, 0, CARDS[0][1]),
        rect(3, 10, 1, 1, 0, CARDS[0][1]),
        rect(7, 9, 2, 1, 0, CARDS[1][1]),
        rect(7, 11, 1, 1, 0, CARDS[1][1]),
        rect(12, 7, 1, 1, 0, CARDS[2][1]),
        # The string, then the pins over it, where the symbolic icon has them.
        f'<path d="M3.5 3.5L6 5h4l2.5-2.25" fill="none" stroke="{STRING}" stroke-width="1" '
        'stroke-linecap="round" stroke-linejoin="round"/>',
        f'<circle cx="3.5" cy="3.5" r="1.5" fill="{PIN}"/>',
        f'<circle cx="8" cy="4.5" r="1.5" fill="{PIN}"/>',
        f'<circle cx="12.5" cy="2.75" r="1.25" fill="{PIN}"/>',
    ]
    return svg(16, parts)


def symbolic():
    """One colour on a 16 px grid: the frame's outline, the cards with their lines cut out."""
    def box(x, y, w, h):
        return f'M{x} {y}h{w}v{h}h-{w}z'

    def rounded(x, y, w, h, r):
        return (f'M{x + r} {y}h{w - 2 * r}a{r} {r} 0 0 1 {r} {r}v{h - 2 * r}a{r} {r} 0 0 1 -{r} {r}'
                f'h-{w - 2 * r}a{r} {r} 0 0 1 -{r} -{r}v-{h - 2 * r}a{r} {r} 0 0 1 {r} -{r}z')

    def dot(cx, cy, r):
        return f'M{cx - r} {cy}a{r} {r} 0 1 0 {2 * r} 0a{r} {r} 0 1 0 -{2 * r} 0z'

    frame = rounded(0, 0, 16, 16, 3.5) + rounded(1, 1, 14, 14, 2.5)
    # Cards three, four and three pixels wide, a pixel apart and from the frame, their lines holes.
    cards = (
        box(2, 6, 3, 7) + box(3, 8, 1, 1) + box(3, 10, 1, 1)
        + box(6, 7, 4, 7) + box(7, 9, 2, 1) + box(7, 11, 1, 1)
        + box(11, 5, 3, 6) + box(12, 7, 1, 1)
    )
    pins = dot(3.5, 3.5, 1.5) + dot(8, 4.5, 1.5) + dot(12.5, 2.75, 1.25)
    string = 'M3.5 3.5L6 5h4l2.5-2.25'
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">\n'
        '  <style id="current-color-scheme">.ColorScheme-Text{color:#232629}</style>\n'
        f'  <path class="ColorScheme-Text" fill="currentColor" fill-rule="evenodd" d="{frame}"/>\n'
        f'  <path class="ColorScheme-Text" fill="currentColor" fill-rule="evenodd" d="{cards}"/>\n'
        f'  <path class="ColorScheme-Text" fill="none" stroke="currentColor" stroke-width="1" '
        f'stroke-linecap="round" stroke-linejoin="round" d="{string}"/>\n'
        f'  <path class="ColorScheme-Text" fill="currentColor" d="{pins}"/>\n'
        '</svg>\n'
    )


def svg(size, parts):
    body = '\n  '.join(parts)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" '
            f'width="{size}" height="{size}">\n  {body}\n</svg>\n')


def render(source, target, size):
    subprocess.run(
        ['inkscape', str(source), '--export-type=png', f'--export-filename={target}',
         f'--export-width={size}', f'--export-height={size}'],
        check=True, capture_output=True,
    )
    print('wrote', target)


OUT.mkdir(exist_ok=True)
icon = large()
(OUT / 'icon.svg').write_text(icon)
(OUT / 'icon-small.svg').write_text(small())
(OUT / 'icon-symbolic.svg').write_text(symbolic())
for size in (512, 256, 128, 64, 48, 32, 16):
    name = 'icon.png' if size == 512 else f'icon-{size}.png'
    render(OUT / ('icon-small.svg' if size == 16 else 'icon.svg'), OUT / name, size)

# macOS: the icon at 824 of 1024, the size of the rounded square in Apple's icon grid.
inner = icon.split('>', 1)[1].rsplit('</svg>', 1)[0]
mac = OUT / 'icon-mac.svg'
mac.write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">'
    f'<svg x="84" y="84" width="856" height="856" viewBox="0 0 512 512">{inner}</svg></svg>'
)
render(mac, OUT / 'icon-mac.png', 1024)
mac.unlink()

# The companion's launcher icons. An adaptive icon's foreground is a 108 dp square the launcher
# masks to its own shape, showing about the middle 72 dp: the icon sits in the middle 66 dp (the part
# no mask cuts) on the frame's colour, which the background colour fills to the edge.
RES = OUT.parent / 'mobile' / 'android' / 'app' / 'src' / 'main' / 'res'
foreground = OUT / 'icon-android-foreground.svg'
foreground.write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="108" height="108">'
    f'<svg x="21" y="21" width="66" height="66" viewBox="0 0 512 512">{inner}</svg></svg>'
)
for density, scale in (('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)):
    folder = RES / f'mipmap-{density}'
    render(OUT / 'icon.svg', folder / 'ic_launcher.png', int(48 * scale))
    render(OUT / 'icon.svg', folder / 'ic_launcher_round.png', int(48 * scale))
    render(foreground, folder / 'ic_launcher_foreground.png', int(108 * scale))
foreground.unlink()
(RES / 'values' / 'ic_launcher_background.xml').write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
    f'    <color name="ic_launcher_background">{FRAME}</color>\n</resources>\n'
)
