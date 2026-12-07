"""Product cards for the Sell screen, drawn as pictures with Pillow.

Drawing the whole card as one image gives smooth rounded corners, a soft shadow, a photo that fills
the top of the card edge to edge, and crisp text in the shop's own fonts, which plain buttons can't do.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

from . import theme

SCALE = 2  # draw at double size and shrink: smooth edges and text
RADIUS = 14
SHADOW = 6  # room around the card for its shadow
TEXT_H = 66  # the name and price strip under the photo


def card_height(width: int) -> int:
    """Height of a card (shadow included) for a given width: a 4:3 photo plus the text strip."""
    inner = width - 2 * SHADOW
    return int(inner * 0.72) + TEXT_H + 2 * SHADOW


def _rgb(hex_colour: str) -> tuple:
    h = hex_colour.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


@lru_cache(maxsize=16)
def _font(name: str, size: int) -> ImageFont.FreeTypeFont:
    path = theme.ASSETS / "fonts" / name
    try:
        return ImageFont.truetype(str(path), size)
    except OSError:
        return ImageFont.load_default()


def _fit_lines(draw, text: str, font, width: int, max_lines: int) -> list[str]:
    words, lines, line = text.split(), [], ""
    for w in words:
        trial = f"{line} {w}".strip()
        if draw.textlength(trial, font=font) <= width:
            line = trial
            continue
        if line:
            lines.append(line)
        line = w
        while draw.textlength(line, font=font) > width and len(line) > 1:  # one very long word
            cut = len(line) - 1
            while cut > 1 and draw.textlength(line[:cut] + "…", font=font) > width:
                cut -= 1
            lines.append(line[:cut] + "…")
            line = ""
            break
    if line:
        lines.append(line)
    if len(lines) > max_lines:
        last = lines[max_lines - 1]
        while last and draw.textlength(last + "…", font=font) > width:
            last = last[:-1].rstrip()
        lines = lines[:max_lines - 1] + [last + "…"]
    return lines


def _initials(name: str) -> str:
    words = [w for w in name.replace("(", " ").split() if w[:1].isalnum()]
    return "".join(w[0] for w in words[:2]).upper() or "?"


def render(name: str, price: str, photo: Path | None, width: int, stock: int | None = None,
           low_level: int = 5, hover: bool = False) -> Image.Image:
    """An RGBA picture of one product card, `width` pixels wide (shadow included)."""
    s = SCALE
    W, H = width * s, card_height(width) * s
    pad = SHADOW * s
    cw, ch = W - 2 * pad, H - 2 * pad
    photo_h = ch - TEXT_H * s
    r = RADIUS * s

    out = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    # soft shadow, a little lower than the card
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((pad, pad + 3 * s, pad + cw, pad + ch + 2 * s), r,
                                         fill=_rgb(theme.HEADER) + ((70 if hover else 40),))
    out.alpha_composite(sh.filter(ImageFilter.GaussianBlur(5 * s if hover else 4 * s)))

    card = Image.new("RGBA", (cw, ch), (255, 255, 255, 255))
    # the top: the photo filling it edge to edge, or a soft tile with the product's initials
    top = None
    if photo is not None:
        try:
            with Image.open(photo) as im:
                top = ImageOps.fit(ImageOps.exif_transpose(im).convert("RGB"), (cw, photo_h),
                                   Image.LANCZOS, centering=(0.5, 0.5))
        except Exception:
            top = None
    if top is None:
        top = Image.new("RGB", (cw, photo_h), _rgb(theme.BLUE_LIGHT))
        d = ImageDraw.Draw(top)
        # gentle diagonal wash from lilac to blush
        for y in range(photo_h):
            t = y / max(1, photo_h - 1)
            a, b = _rgb(theme.BLUE_LIGHT), _rgb(theme.PINK_LIGHT)
            d.line([(0, y), (cw, y)], fill=tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3)))
        f = _font("Outfit-Bold.ttf", int(photo_h * 0.36))
        text = _initials(name)
        tw = d.textlength(text, font=f)
        d.text(((cw - tw) / 2, photo_h * 0.26), text, font=f, fill=(204, 170, 222))
    card.paste(top, (0, 0))

    d = ImageDraw.Draw(card)
    # stock pill on the photo
    if stock is not None and stock <= low_level:
        label = "Sold out" if stock <= 0 else f"{stock} left"
        f = _font("Figtree-Bold.ttf", 11 * s)
        tw = d.textlength(label, font=f)
        x1, y0 = cw - 8 * s, 8 * s
        x0 = x1 - tw - 16 * s
        d.rounded_rectangle((x0, y0, x1, y0 + 20 * s), 10 * s,
                            fill=_rgb(theme.PINK) if stock <= 0 else (255, 255, 255))
        d.text((x0 + 8 * s, y0 + 3 * s), label, font=f,
               fill=(255, 255, 255) if stock <= 0 else _rgb(theme.PINK_DARK))
    if stock is not None and stock <= 0:
        veil = Image.new("RGBA", (cw, photo_h), (255, 255, 255, 110))
        card.alpha_composite(veil)
        d = ImageDraw.Draw(card)

    # name and price
    left = 12 * s
    fname = _font("Outfit-Bold.ttf", 13 * s)
    lines = _fit_lines(d, name, fname, cw - 2 * left, 2)
    y = photo_h + 9 * s
    for line in lines:
        d.text((left, y), line, font=fname, fill=_rgb(theme.INK))
        y += 17 * s
    fprice = _font("Outfit-Bold.ttf", 13 * s)
    d.text((left, ch - 23 * s), price, font=fprice, fill=_rgb(theme.PINK_DARK))
    if stock is not None and stock > low_level:
        f = _font("Figtree-Regular.ttf", 11 * s)
        label = f"{stock} in stock"
        d.text((cw - left - d.textlength(label, font=f), ch - 21 * s), label, font=f, fill=_rgb(theme.MUTED))

    # round the corners, then a fine edge (pink when the pointer is on it)
    mask = Image.new("L", (cw, ch), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, cw - 1, ch - 1), r, fill=255)
    card.putalpha(mask)
    out.alpha_composite(card, (pad, pad))
    ImageDraw.Draw(out).rounded_rectangle((pad, pad, pad + cw - 1, pad + ch - 1), r,
                                          outline=_rgb(theme.PINK) if hover else _rgb(theme.LINE),
                                          width=2 * s if hover else s)
    return out.resize((width, card_height(width)), Image.LANCZOS)
