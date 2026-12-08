"""Look of the app: the Lamat Luxe look (deep purple, magenta and blush, Outfit and Figtree fonts),
with paper bags and boxes in the background. Matches the shop website and staff app."""
from __future__ import annotations

import math
import random
import sys
import tkinter as tk
from pathlib import Path
from tkinter import ttk

# Lamat Luxe colours, taken from the gift-box logo (same as the shop website and staff app)
HEADER = "#4A0A6E"      # deep purple: header, headings
BLUE = "#5A0884"        # lid purple: buttons, table headings (the old name is kept so screens need no change)
BLUE_DARK = "#4A0A6E"
BLUE_LIGHT = "#F3E7F8"  # soft lilac
PINK = "#D6085E"        # magenta: main actions
PINK_DARK = "#B0044C"
PINK_LIGHT = "#FCE4EE"
ORANGE = "#F6A814"      # balloon orange: highlights
WHITE = "#FFFFFF"
INK = "#2A1038"         # text
MUTED = "#6E5A78"
LINE = "#EFDDE3"
BACKDROP = "#FDF5F1"    # warm blush page background
SOFT_EDGE = "#E4CDE0"   # input and card borders
DISABLED = "#C7A9D6"
HEADER_TEXT = "#EBD8F2"
GOLD = "#C9A24A"        # a fine gold line: the classy touch under the header
STRIPE = "#FBF7FC"      # every other row in a table

# pattern colours: soft, so the pattern never fights with text
BAG_COLOURS = ("#EBDDF4", "#F9D9E5", "#F3E8F8", "#FBE3DA")
EDGE_COLOURS = ("#CFB2E0", "#EDAFC6")

MONO = "Menlo" if sys.platform == "darwin" else "Consolas"  # receipts and daily close
FONT = "Figtree"        # body text
HEAD = "Outfit"         # headings, buttons, totals
ASSETS = Path(__file__).resolve().parent / "assets"


_fonts_loaded = False


def load_fonts():
    """Make the bundled Outfit and Figtree fonts available to this app only (nothing is installed)."""
    global _fonts_loaded
    if _fonts_loaded:
        return
    _fonts_loaded = True
    try:
        import ctypes
        if sys.platform == "win32":
            for f in (ASSETS / "fonts").glob("*.ttf"):
                ctypes.windll.gdi32.AddFontResourceExW(str(f), 0x10, 0)  # FR_PRIVATE
        elif sys.platform == "darwin":
            import ctypes.util
            cf = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation"))
            ct = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreText"))
            cf.CFURLCreateFromFileSystemRepresentation.restype = ctypes.c_void_p
            cf.CFURLCreateFromFileSystemRepresentation.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long,
                                                                   ctypes.c_bool]
            ct.CTFontManagerRegisterFontsForURL.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p]
            for f in (ASSETS / "fonts").glob("*.ttf"):
                path = str(f).encode()
                url = cf.CFURLCreateFromFileSystemRepresentation(None, path, len(path), False)
                ct.CTFontManagerRegisterFontsForURL(url, 1, None)  # kCTFontManagerScopeProcess
    except Exception:
        pass  # the app still works with the system font


def set_icon(root: tk.Tk):
    try:
        if sys.platform == "win32" and (ASSETS / "ShopSales.ico").exists():
            root.iconbitmap(default=str(ASSETS / "ShopSales.ico"))
        else:
            root._icon = tk.PhotoImage(file=str(ASSETS / "icon.png"))
            root.iconphoto(True, root._icon)
    except Exception:
        pass


def apply_style(root: tk.Tk):
    style = ttk.Style(root)
    style.theme_use("clam")  # the only built-in theme that takes custom colours on Windows
    root.configure(bg=BACKDROP)
    # Plain Tk boxes (text areas, lists) follow the Mac's dark mode unless told otherwise,
    # which gave white text on a white box. Give them the Lamat colours everywhere.
    for cls in ("Text", "Listbox", "Entry", "Label", "Frame", "Canvas", "Toplevel"):
        root.option_add(f"*{cls}.background", WHITE)
    for cls in ("Text", "Listbox", "Entry", "Label"):
        root.option_add(f"*{cls}.foreground", INK)
    root.option_add("*Text.insertBackground", INK)
    root.option_add("*Entry.insertBackground", INK)
    root.option_add("*Text.selectBackground", PINK_LIGHT)
    root.option_add("*Text.selectForeground", INK)
    root.option_add("*Listbox.selectBackground", PINK)
    root.option_add("*Listbox.selectForeground", WHITE)
    root.option_add("*TCombobox*Listbox.background", WHITE)
    root.option_add("*TCombobox*Listbox.selectBackground", PINK)
    style.configure(".", background=WHITE, foreground=INK, font=(FONT, 10), bordercolor=LINE,
                    lightcolor=WHITE, darkcolor=LINE, troughcolor=BLUE_LIGHT, focuscolor=PINK)
    style.configure("TFrame", background=WHITE)
    style.configure("TLabel", background=WHITE, foreground=INK)
    style.configure("Muted.TLabel", foreground=MUTED)
    style.configure("TLabelframe", background=WHITE, bordercolor=LINE, relief="solid")
    style.configure("TLabelframe.Label", background=WHITE, foreground=BLUE_DARK, font=(HEAD, 10, "bold"))
    style.configure("TCheckbutton", background=WHITE)
    style.configure("TSeparator", background=LINE)

    style.configure("TButton", background=BLUE, foreground=WHITE, bordercolor=BLUE, lightcolor=BLUE,
                    darkcolor=BLUE_DARK, padding=(10, 5), font=(HEAD, 10, "bold"), relief="flat")
    style.map("TButton", background=[("pressed", BLUE_DARK), ("active", HEADER), ("disabled", DISABLED)],
              foreground=[("disabled", WHITE)])
    style.configure("Pink.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK)
    style.map("Pink.TButton", background=[("pressed", PINK_DARK), ("active", PINK_DARK)])
    style.configure("Pay.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK,
                    padding=(10, 14), font=(HEAD, 12, "bold"))
    style.map("Pay.TButton", background=[("pressed", PINK_DARK), ("active", PINK_DARK)])
    style.configure("Product.TButton", background=WHITE, foreground=BLUE_DARK, bordercolor=SOFT_EDGE,
                    lightcolor=WHITE, darkcolor=SOFT_EDGE, padding=(6, 16), font=(HEAD, 11, "bold"))
    style.map("Product.TButton", background=[("pressed", PINK_LIGHT), ("active", BLUE_LIGHT)],
              bordercolor=[("active", PINK)])
    style.configure("Size.TButton", background=PINK_LIGHT, foreground=HEADER, bordercolor="#F3B9D0",
                    lightcolor=PINK_LIGHT, darkcolor="#F3B9D0", padding=(12, 10), font=(HEAD, 12, "bold"),
                    justify="center")
    style.map("Size.TButton", background=[("pressed", "#F8CFE0"), ("active", "#F8CFE0")],
              bordercolor=[("active", PINK)])
    style.configure("Chip.TButton", background=PINK_LIGHT, foreground=PINK_DARK, bordercolor=LINE,
                    lightcolor=PINK_LIGHT, darkcolor=LINE, padding=(8, 2), font=(FONT, 9, "bold"))
    style.map("Chip.TButton", background=[("active", "#F8CFE0")])
    style.configure("Ghost.TButton", background=WHITE, foreground=BLUE_DARK, bordercolor=LINE,
                    lightcolor=WHITE, darkcolor=LINE)
    style.map("Ghost.TButton", background=[("active", BLUE_LIGHT)])
    # small buttons for tight spots (the cart): no minimum width
    style.configure("Tool.TButton", background=WHITE, foreground=BLUE_DARK, bordercolor=LINE,
                    lightcolor=WHITE, darkcolor=LINE, padding=(6, 4), width=-1)
    style.map("Tool.TButton", background=[("active", BLUE_LIGHT)])

    style.configure("TEntry", fieldbackground=WHITE, bordercolor=SOFT_EDGE, lightcolor=WHITE, padding=4)
    style.map("TEntry", bordercolor=[("focus", PINK)], lightcolor=[("focus", PINK)])
    style.configure("TCombobox", fieldbackground=WHITE, background=BLUE_LIGHT, arrowcolor=BLUE_DARK,
                    bordercolor=SOFT_EDGE, padding=3)
    style.map("TCombobox", fieldbackground=[("readonly", WHITE)], bordercolor=[("focus", PINK)])

    style.configure("TNotebook", background=WHITE, bordercolor=LINE, tabmargins=(6, 6, 6, 0))
    style.configure("TNotebook.Tab", background=WHITE, foreground=MUTED, padding=(16, 8),
                    font=(HEAD, 10, "bold"), bordercolor=WHITE, lightcolor=WHITE)
    style.map("TNotebook.Tab", background=[("selected", HEADER), ("active", BLUE_LIGHT)],
              foreground=[("selected", WHITE), ("active", HEADER)],
              lightcolor=[("selected", HEADER)], bordercolor=[("selected", HEADER)])

    style.configure("Treeview", background=WHITE, fieldbackground=WHITE, foreground=INK, rowheight=30,
                    bordercolor=LINE, lightcolor=WHITE, darkcolor=LINE)
    style.map("Treeview", background=[("selected", PINK_LIGHT)], foreground=[("selected", HEADER)])
    style.configure("Treeview.Heading", background=BLUE_LIGHT, foreground=HEADER, font=(HEAD, 10, "bold"),
                    bordercolor=LINE, lightcolor=BLUE_LIGHT, darkcolor=LINE, relief="flat", padding=(8, 7))
    style.map("Treeview.Heading", background=[("active", "#EADCF2")])
    style.configure("Vertical.TScrollbar", background=BLUE_LIGHT, arrowcolor=BLUE_DARK, bordercolor=LINE)

    style.configure("Header.TFrame", background=HEADER)
    style.configure("Gold.TFrame", background=GOLD)
    style.configure("Header.TLabel", background=HEADER, foreground=WHITE, font=(HEAD, 17, "bold"))
    style.configure("HeaderSmall.TLabel", background=HEADER, foreground=HEADER_TEXT, font=(FONT, 10))
    style.configure("Header.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK)
    style.map("Header.TButton", background=[("active", PINK_DARK)])
    style.configure("Status.TLabel", background=INK, foreground=HEADER_TEXT, padding=(10, 3))
    style.configure("TLabelframe.Label", background=WHITE, foreground=HEADER, font=(HEAD, 11, "bold"))
    try:
        _rounded(root, style)
    except Exception:
        pass  # square corners if Pillow can't draw them


# ---------------------------------------------------------------- rounded buttons and boxes
def _rgba(colour: str, alpha: int = 255) -> tuple:
    h = colour.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) + (alpha,)


def _pill(fill: str, edge: str | None = None, radius: int = 8, edge_w: int = 1, size: int = 40):
    """A rounded rectangle picture that Tk stretches to any button or box size (the corners stay round)."""
    from PIL import Image, ImageDraw
    k = 4  # draw big, shrink: smooth corners
    im = Image.new("RGBA", (size * k, size * k), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, size * k - 1, size * k - 1), radius * k, fill=_rgba(fill),
                        outline=_rgba(edge) if edge else None, width=edge_w * k if edge else 0)
    return im.resize((size, size), Image.LANCZOS)


def _rounded(root, style):
    """Rounded buttons (solid purple and magenta, soft lilac, outlined) and rounded text boxes."""
    from PIL import ImageTk
    keep = root.__dict__.setdefault("_rounded_images", [])

    def img(*a, **k):
        p = ImageTk.PhotoImage(_pill(*a, **k), master=root)
        keep.append(p)
        return p

    r = 8
    buttons = {
        # style: (normal, hover, pressed, edge, text colour); the corners show the background behind
        # (white, or the purple header for Header.TButton)
        "TButton": (BLUE_LIGHT, "#EADCF2", "#E0CDEC", None, HEADER),
        "Pink.TButton": (PINK, PINK_DARK, "#96033F", None, WHITE),
        "Pay.TButton": (PINK, PINK_DARK, "#96033F", None, WHITE),
        "Header.TButton": (PINK, PINK_DARK, "#96033F", None, WHITE),
        "Ghost.TButton": (WHITE, BLUE_LIGHT, "#EADCF2", SOFT_EDGE, HEADER),
        "Tool.TButton": (WHITE, BLUE_LIGHT, "#EADCF2", SOFT_EDGE, HEADER),
        "Chip.TButton": (PINK_LIGHT, "#F8CFE0", "#F3B9D0", None, PINK_DARK),
        "Size.TButton": (PINK_LIGHT, "#F8CFE0", "#F3B9D0", "#F3B9D0", HEADER),
    }
    for name, (normal, hover, pressed, edge, fg) in buttons.items():
        el = name.replace(".", "_") + ".rounded"
        style.element_create(el, "image", img(normal, edge, r),
                             ("disabled", img("#EFE6F3", None, r)),
                             ("pressed", img(pressed, edge, r)),
                             ("active", img(hover, edge, r)),
                             border=r, padding=(2, 2), sticky="nsew")
        style.layout(name, [(el, {"sticky": "nsew", "children": [
            ("Button.padding", {"sticky": "nsew", "children": [("Button.label", {"sticky": "nsew"})]})]})])
        style.configure(name, foreground=fg, background=HEADER if name == "Header.TButton" else WHITE)
        style.map(name, foreground=[("disabled", "#A890B5")], background=[], bordercolor=[])
    style.configure("TButton", padding=(10, 4))
    style.configure("Header.TButton", padding=(14, 4))
    style.configure("Tool.TButton", padding=(4, 2))
    # text boxes: rounded, with a magenta edge when you type in them
    style.element_create("Rounded.field", "image", img(WHITE, SOFT_EDGE, 6),
                         ("focus", img(WHITE, PINK, 6, 2)), ("disabled", img("#F6F1F8", LINE, 6)),
                         border=6, padding=(2, 2), sticky="nsew")
    style.layout("TEntry", [("Rounded.field", {"sticky": "nsew", "children": [
        ("Entry.padding", {"sticky": "nsew", "children": [("Entry.textarea", {"sticky": "nsew"})]})]})])
    style.configure("TEntry", padding=(6, 2), background=WHITE)
    style.layout("TCombobox", [("Rounded.field", {"sticky": "nsew", "children": [
        ("Combobox.downarrow", {"side": "right", "sticky": "ns"}),
        ("Combobox.padding", {"sticky": "nsew", "children": [("Combobox.textarea", {"sticky": "nsew"})]})]})])
    style.configure("TCombobox", padding=(6, 2), background=WHITE, arrowsize=14)


# ---------------------------------------------------------------- background pattern
def _bag(c: tk.Canvas, x, y, s, fill, edge, angle):
    """A paper shopping bag with a rope handle, about s pixels tall."""
    w, h = s * 0.72, s * 0.78
    pts = [(-w / 2, -h / 2 + s * 0.1), (w / 2, -h / 2 + s * 0.1), (w / 2 + s * 0.04, h / 2),
           (-w / 2 - s * 0.04, h / 2)]
    c.create_polygon(_rot(pts, x, y, angle), fill=fill, outline=edge, width=2, tags="bg")
    # the folded top band
    band = [(-w / 2, -h / 2 + s * 0.1), (w / 2, -h / 2 + s * 0.1), (w / 2 + s * 0.01, -h / 2 + s * 0.2),
            (-w / 2 - s * 0.01, -h / 2 + s * 0.2)]
    c.create_line(_rot(band[2:4], x, y, angle), fill=edge, width=2, tags="bg")
    # handle: half an ellipse above the bag
    hw, hh = w * 0.28, s * 0.22
    arc = [(math.cos(t) * hw, -h / 2 + s * 0.1 - math.sin(t) * hh) for t in
           (i * math.pi / 12 for i in range(13))]
    c.create_line(_rot(arc, x, y, angle), fill=edge, width=3, smooth=True, tags="bg")


def _box(c: tk.Canvas, x, y, s, fill, edge, angle):
    """A taped shipping box seen from the front, with a little 3-D top."""
    w, h, d = s * 0.8, s * 0.6, s * 0.22
    front = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    top = [(-w / 2, -h / 2), (-w / 2 + d, -h / 2 - d), (w / 2 + d, -h / 2 - d), (w / 2, -h / 2)]
    side = [(w / 2, -h / 2), (w / 2 + d, -h / 2 - d), (w / 2 + d, h / 2 - d), (w / 2, h / 2)]
    for poly in (side, top, front):
        c.create_polygon(_rot(poly, x, y, angle), fill=fill, outline=edge, width=2, tags="bg")
    tape = [(-s * 0.06, -h / 2), (s * 0.06, -h / 2), (s * 0.06, h * 0.05), (-s * 0.06, h * 0.05)]
    c.create_polygon(_rot(tape, x, y, angle), fill=edge, outline="", tags="bg")
    c.create_line(_rot([(-w / 2 + d / 2 + s * 0.1, -h / 2 - d / 2), (w / 2 + d / 2 - s * 0.1, -h / 2 - d / 2)],
                       x, y, angle), fill=edge, width=2, tags="bg")


def _rot(points, cx, cy, angle):
    ca, sa = math.cos(angle), math.sin(angle)
    out = []
    for px, py in points:
        out += [cx + px * ca - py * sa, cy + px * sa + py * ca]
    return out


def draw_pattern(c: tk.Canvas, width: int, height: int, seed: int = 7):
    """Scatter bags and boxes across the canvas in a loose, even grid."""
    c.delete("bg")
    c.create_rectangle(0, 0, width, height, fill=BACKDROP, outline="", tags="bg")
    rnd = random.Random(seed)
    step = 120
    for row, y in enumerate(range(-20, height + step, step)):
        for col, x in enumerate(range(-20, width + step, step)):
            jx = x + (step / 2 if row % 2 else 0) + rnd.uniform(-18, 18)
            jy = y + rnd.uniform(-14, 14)
            size = rnd.uniform(52, 72)
            angle = math.radians(rnd.uniform(-14, 14))
            fill = rnd.choice(BAG_COLOURS)
            edge = EDGE_COLOURS[0] if fill in BAG_COLOURS[0::2] else EDGE_COLOURS[1]
            (_bag if (row + col) % 2 else _box)(c, jx, jy, size, fill, edge, angle)
    c.tag_lower("bg")


def mark(parent, size: int = 34):
    """The gift-box mark on a white rounded tile, for the purple top bar. None if it can't load."""
    try:
        from PIL import Image, ImageDraw, ImageTk
        scale = 4  # draw big, then shrink, for smooth corners
        big = size * scale
        tile = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        ImageDraw.Draw(tile).rounded_rectangle((0, 0, big - 1, big - 1), radius=big // 4, fill=WHITE)
        with Image.open(ASSETS / "icon.png") as im:
            im = im.convert("RGBA").resize((int(big * 0.82), int(big * 0.82)), Image.LANCZOS)
        tile.alpha_composite(im, ((big - im.width) // 2, (big - im.height) // 2))
        tile = tile.resize((size, size), Image.LANCZOS)
        bg = Image.new("RGBA", tile.size, HEADER)
        bg.alpha_composite(tile)
        photo = ImageTk.PhotoImage(bg.convert("RGB"))
        lbl = tk.Label(parent, image=photo, bd=0, bg=HEADER)
        lbl.image = photo
        return lbl
    except Exception:
        return None


def logo(parent, size: int = 96):
    """The LAMAT Boxes and Decor logo for the sign-in screen (drawn bags and boxes if it can't load)."""
    try:
        from PIL import Image, ImageTk
        with Image.open(ASSETS / "lamat-logo.png") as im:
            im = im.convert("RGBA")
            im.thumbnail((int(size * 3.2), int(size * 2.4)))
            card = Image.new("RGBA", im.size, WHITE)
            card.alpha_composite(im)
            im = card.convert("RGB")
            photo = ImageTk.PhotoImage(im)
        lbl = tk.Label(parent, image=photo, bd=0, bg=WHITE)
        lbl.image = photo
        return lbl
    except Exception:
        pass
    c = tk.Canvas(parent, width=size * 1.6, height=size * 1.1, bg=WHITE, highlightthickness=0)
    _box(c, size * 0.55, size * 0.68, size * 0.75, "#E6D2F1", BLUE, math.radians(-6))
    _bag(c, size * 1.05, size * 0.62, size * 0.85, "#F9CFE1", PINK, math.radians(8))
    return c
