"""Look of the app: the Lamat look (royal blue, pink and white, Outfit and Figtree fonts),
with paper bags and boxes in the background. Matches the shop website and staff app."""
from __future__ import annotations

import math
import random
import sys
import tkinter as tk
from pathlib import Path
from tkinter import ttk

HEADER = "#1D3FC4"      # header and main blue
BLUE = "#2457D6"        # Lamat blue: buttons, table headings
BLUE_DARK = "#1D3FC4"
BLUE_LIGHT = "#EAF0FD"  # soft blue
PINK = "#D23A76"        # pink actions
PINK_DARK = "#B42A62"   # pink hover / pressed
PINK_LIGHT = "#FDEDF4"  # soft pink
WHITE = "#FFFFFF"
INK = "#14286B"         # dark navy text
MUTED = "#5E6787"
LINE = "#E3E8F3"
BACKDROP = "#F6F8FD"    # page background

# pattern colours: soft, so the pattern never fights with text
BAG_COLOURS = ("#D3DEFA", "#F8D2E2", "#E1E8FC", "#FADFEA")
EDGE_COLOURS = ("#AFC2F3", "#EBA6C4")

FONT = "Figtree"        # body text
HEAD = "Outfit"         # headings, buttons, totals
ASSETS = Path(__file__).resolve().parent / "assets"


def load_fonts():
    """Make the bundled Outfit and Figtree fonts available to this app only (nothing is installed)."""
    if sys.platform != "win32":
        return
    try:
        import ctypes
        for f in (ASSETS / "fonts").glob("*.ttf"):
            ctypes.windll.gdi32.AddFontResourceExW(str(f), 0x10, 0)  # FR_PRIVATE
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
    style.map("TButton", background=[("pressed", BLUE_DARK), ("active", HEADER), ("disabled", "#AFC4EE")],
              foreground=[("disabled", WHITE)])
    style.configure("Pink.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK)
    style.map("Pink.TButton", background=[("pressed", PINK_DARK), ("active", PINK_DARK)])
    style.configure("Pay.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK,
                    padding=(10, 14), font=(HEAD, 12, "bold"))
    style.map("Pay.TButton", background=[("pressed", PINK_DARK), ("active", PINK_DARK)])
    style.configure("Product.TButton", background=WHITE, foreground=BLUE_DARK, bordercolor="#C9D5F3",
                    lightcolor=WHITE, darkcolor="#C9D5F3", padding=(6, 16), font=(HEAD, 11, "bold"))
    style.map("Product.TButton", background=[("pressed", PINK_LIGHT), ("active", BLUE_LIGHT)],
              bordercolor=[("active", PINK)])
    style.configure("Ghost.TButton", background=WHITE, foreground=BLUE_DARK, bordercolor=LINE,
                    lightcolor=WHITE, darkcolor=LINE)
    style.map("Ghost.TButton", background=[("active", BLUE_LIGHT)])

    style.configure("TEntry", fieldbackground=WHITE, bordercolor="#C9D5F3", lightcolor=WHITE, padding=4)
    style.map("TEntry", bordercolor=[("focus", PINK)], lightcolor=[("focus", PINK)])
    style.configure("TCombobox", fieldbackground=WHITE, background=BLUE_LIGHT, arrowcolor=BLUE_DARK,
                    bordercolor="#C9D5F3", padding=3)
    style.map("TCombobox", fieldbackground=[("readonly", WHITE)], bordercolor=[("focus", PINK)])

    style.configure("TNotebook", background=WHITE, bordercolor=LINE, tabmargins=(6, 6, 6, 0))
    style.configure("TNotebook.Tab", background=BLUE_LIGHT, foreground=BLUE_DARK, padding=(14, 7),
                    font=(HEAD, 10, "bold"), bordercolor=LINE, lightcolor=BLUE_LIGHT)
    style.map("TNotebook.Tab", background=[("selected", PINK)], foreground=[("selected", WHITE)],
              lightcolor=[("selected", PINK)])

    style.configure("Treeview", background=WHITE, fieldbackground=WHITE, foreground=INK, rowheight=26,
                    bordercolor=LINE)
    style.map("Treeview", background=[("selected", PINK_LIGHT)], foreground=[("selected", INK)])
    style.configure("Treeview.Heading", background=BLUE, foreground=WHITE, font=(HEAD, 10, "bold"),
                    bordercolor=BLUE, lightcolor=BLUE, darkcolor=BLUE_DARK, relief="flat")
    style.map("Treeview.Heading", background=[("active", BLUE_DARK)])
    style.configure("Vertical.TScrollbar", background=BLUE_LIGHT, arrowcolor=BLUE_DARK, bordercolor=LINE)

    style.configure("Header.TFrame", background=HEADER)
    style.configure("Header.TLabel", background=HEADER, foreground=WHITE, font=(HEAD, 17, "bold"))
    style.configure("HeaderSmall.TLabel", background=HEADER, foreground="#DCE6FB", font=(FONT, 10))
    style.configure("Header.TButton", background=PINK, bordercolor=PINK, lightcolor=PINK, darkcolor=PINK_DARK)
    style.map("Header.TButton", background=[("active", PINK_DARK)])
    style.configure("Status.TLabel", background=INK, foreground="#DCE6FB", padding=(10, 3))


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


def logo(parent, size: int = 96) -> tk.Canvas:
    """A pink bag in front of a blue box, for the sign-in screen."""
    c = tk.Canvas(parent, width=size * 1.6, height=size * 1.1, bg=WHITE, highlightthickness=0)
    _box(c, size * 0.55, size * 0.68, size * 0.75, "#C9DAFA", BLUE, math.radians(-6))
    _bag(c, size * 1.05, size * 0.62, size * 0.85, "#F9CFE1", PINK, math.radians(8))
    return c
