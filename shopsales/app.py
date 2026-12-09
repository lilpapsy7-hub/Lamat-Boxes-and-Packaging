"""Shop Sales: the window app (Tkinter)."""
from __future__ import annotations

import threading
import time
import tkinter as tk
from datetime import date, datetime, timedelta
from decimal import Decimal
from tkinter import filedialog, messagebox, simpledialog, ttk

from .db import (BACKUP_KEEP_DAYS, BOOKING_STATUSES, CURRENCY, DELIVERY_MODES, MY_SALES_PERIODS, NEW_PIN_MIN, PAYMENT_METHODS, CartLine, NeedsOnlineSignIn,
                 Product, ShopDB, ShopError, Staff, cart_totals, delivery_line, money, parse_discount, parse_money,
                 period_range)
from . import biometrics
from . import receipt as receipts
from . import sync as online
from .sync import fetch_photo, photo_cache_path, prepare_photo, sync_now, upload_photo
from . import COPYRIGHT, __version__, cards, theme, updater
from .theme import BLUE_DARK, MUTED, PINK_DARK, WHITE

SYNC_EVERY_MS = 60_000
UPDATE_CHECK_EVERY_MS = 2 * 60 * 60 * 1000  # PCs that stay open all day still hear about new versions

BIG = (theme.HEAD, 15, "bold")
TITLE = (theme.HEAD, 22, "bold")


def _dialog_buttons(self):
    """OK and Cancel in the Lamat style for every small dialog (simpledialog's are plain grey)."""
    box = ttk.Frame(self, padding=(12, 4, 12, 12))
    ttk.Button(box, text="Cancel", style="Ghost.TButton", command=self.cancel).pack(side="right")
    ttk.Button(box, text="OK", style="Pink.TButton", command=self.ok, default="active").pack(side="right", padx=(0, 8))
    self.bind("<Return>", self.ok)
    self.bind("<Escape>", self.cancel)
    box.pack(fill="x")


simpledialog.Dialog.buttonbox = _dialog_buttons


def parse_day(text: str) -> date:
    try:
        return datetime.strptime(text.strip(), "%Y-%m-%d").date()
    except ValueError:
        raise ShopError("Dates must look like 2026-12-06.")


IDLE_SIGN_OUT_SECONDS = 5 * 60  # sign out after this long with no typing, clicks or mouse movement
IDLE_CHECK_MS = 5000


class ShopApp(tk.Tk):
    def __init__(self, db: ShopDB):
        super().__init__()
        self.db = db
        self.user: Staff | None = None
        self.title(f"Shop Sales {__version__}")
        self.geometry("1080x720")
        self.minsize(900, 660)
        theme.load_fonts()
        theme.set_icon(self)
        theme.apply_style(self)
        self.option_add("*Toplevel.background", WHITE)
        self.option_add("*Frame.background", WHITE)
        self.report_callback_exception = self._on_error
        self.status = tk.StringVar(value=db.get_local("last_sync") or "")
        ttk.Label(self, textvariable=self.status, style="Status.TLabel").pack(side="bottom", fill="x")
        # the patterned backdrop; every screen sits on it in a white panel
        self.backdrop = tk.Canvas(self, highlightthickness=0, bg=theme.BACKDROP)
        self.backdrop.pack(fill="both", expand=True)
        self.container = ttk.Frame(self.backdrop)
        self._panel = self.backdrop.create_window(0, 0, window=self.container, anchor="nw")
        self.card_mode = True
        self._drawn_size = (0, 0)
        self.backdrop.bind("<Configure>", lambda _e: self._layout())
        self._sync_thread: threading.Thread | None = None
        self._sync_result = None
        self._photos: dict = {}  # (url, size) -> PhotoImage; Tk needs us to keep them alive
        self._fetching: set = set()
        self.show_start()
        self.after(1500, self._auto_sync)
        # sign out by itself after a few minutes with nobody using the PC
        self._last_used = time.monotonic()
        for seq in ("<KeyPress>", "<ButtonPress>", "<Motion>", "<MouseWheel>"):
            self.bind_all(seq, self._note_use, add="+")
        self.after(IDLE_CHECK_MS, self._idle_check)
        self.after(10_000, self._daily_backup)
        if updater.running_as_exe():
            updater.cleanup_old()
            self.after(4000, self._update_timer)

    def _daily_backup(self):
        """A copy of the shop's data once a day (kept 14 days), so a broken or lost file isn't the end of the sales."""
        try:
            self.db.backup_daily()
        except Exception:  # a full disk or a locked folder must never stop the till
            pass
        self.after(60 * 60 * 1000, self._daily_backup)  # checks hourly, copies once a day

    # ---------- background work ----------
    def in_background(self, work, done, failed=None):
        """Run work() on another thread, then done(result) or failed(ShopError) back on the window."""
        box = {}

        def run():
            try:
                box["ok"] = work()
            except ShopError as e:
                box["err"] = e
            except Exception as e:  # keep the till running whatever happens
                box["err"] = ShopError(f"Something went wrong: {e}")

        t = threading.Thread(target=run, daemon=True)
        t.start()

        def wait():
            if t.is_alive():
                self.after(200, wait)
            elif "err" in box:
                (failed or (lambda e: messagebox.showerror("Shop Sales", str(e), parent=self)))(box["err"])
            else:
                done(box.get("ok"))

        self.after(200, wait)

    # ---------- product photos ----------
    def photo(self, url: str, size: int, when_ready=None):
        """A square-fitted thumbnail of a product photo, or None. If the photo isn't on this PC
        yet it is downloaded in the background and when_ready() is called once it arrives."""
        if not url:
            return None
        key = (url, size)
        if key in self._photos:
            return self._photos[key]
        path = photo_cache_path(self.db.path, url)
        if path.exists():
            try:
                from PIL import Image, ImageTk
                with Image.open(path) as im:
                    im = im.convert("RGB")
                    im.thumbnail((size, size))
                    self._photos[key] = ImageTk.PhotoImage(im)
                return self._photos[key]
            except Exception:
                return None
        if url not in self._fetching:
            self._fetching.add(url)
            db_path = self.db.path

            def done(got):
                self._fetching.discard(url)
                if got and when_ready:
                    when_ready()

            self.in_background(lambda: fetch_photo(db_path, url), done, lambda _e: self._fetching.discard(url))
        return None

    # ---------- updates ----------
    pending_update: dict | None = None
    _offered: str = ""

    def _update_timer(self):
        self.check_for_update()
        self.after(UPDATE_CHECK_EVERY_MS, self._update_timer)

    def _show_update_button(self):
        """Tell whatever screen is showing that an update is waiting (every user sees it)."""
        for child in self.container.winfo_children():
            if hasattr(child, "show_update"):
                child.show_update()

    def check_for_update(self, quiet: bool = True):
        result = {}

        def work():
            try:
                result["update"] = updater.check(raise_errors=not quiet)
            except updater.CheckFailed as e:
                result["error"] = str(e)

        t = threading.Thread(target=work, daemon=True)
        t.start()

        def wait():
            if t.is_alive():
                self.after(300, wait)
                return
            upd = result.get("update")
            if upd:
                self.pending_update = upd
                self._show_update_button()
                self.status.set(f"Shop Sales {upd['version']} is ready. Click Update in the top bar.")
                # pop up by itself once per version; after that the button stays in the top bar
                if not quiet or self._offered != upd["version"]:
                    self._offered = upd["version"]
                    self.offer_update(upd)
            elif not quiet and result.get("error"):
                messagebox.showwarning("Updates", result["error"], parent=self)
            elif not quiet:
                messagebox.showinfo("Updates", f"You have the newest version ({__version__}).", parent=self)

        wait()

    def offer_update(self, upd: dict):
        notes = upd["notes"][:800]
        if not messagebox.askyesno(
                "New version", f"Shop Sales {upd['version']} is ready (you have {__version__}).\n\n{notes}\n\n"
                               "Update now? The app closes for a few seconds and opens again. "
                               "Your sales are kept.", parent=self):
            return
        blocker = updater.update_blocker()
        if blocker:
            messagebox.showwarning("Update", blocker, parent=self)
            return
        self.status.set("Downloading the new version…")
        box = {}

        def work():
            try:
                box["path"] = updater.download(upd["url"], upd.get("size", 0))
            except Exception as e:
                box["error"] = str(e)

        t = threading.Thread(target=work, daemon=True)
        t.start()

        def wait():
            if t.is_alive():
                self.after(300, wait)
            elif "error" in box:
                self.status.set("Update failed")
                messagebox.showerror("Update", f"The update couldn't download: {box['error']}", parent=self)
            else:
                self.db.close()
                updater.install_and_restart(box["path"])

        wait()

    # ---------- the owner's online sign-in ----------
    def online_sign_in(self, uid: str, pin: str, done, failed):
        """Check a PIN with the online shop in the background. done(result) gets the server's answer."""
        key = self.db.get_local("device_key")
        if not key:
            return failed(ShopError("Online sharing isn't set up on this PC yet. Open Settings, then Set up sharing."))
        self.in_background(lambda: online.server_sign_in(key, uid, pin), done, failed)

    def end_owner_session(self):
        token, key = online.owner_session(self.db), self.db.get_local("device_key")
        self.db.set_local("owner_session", "")
        if token and key:
            threading.Thread(target=lambda: online._rpc("sign_out", {"p_key": key, "p_session": token}, timeout=10),
                             daemon=True).start()

    def owner_rpc(self, name: str, done, failed=None, **extra):
        """Run an owner-only online function in the background (join codes, devices, change history)."""
        key, session = self.db.get_local("device_key"), online.owner_session(self.db)
        if not key:
            raise ShopError("Online sharing isn't set up on this PC. Open Settings, then Set up sharing.")
        if not session:
            raise ShopError("This needs the owner signed in with internet on. Sign out, then sign in again.")
        self.in_background(lambda: online._rpc(name, {"p_key": key, "p_session": session, **extra}), done, failed)

    # ---------- syncing in the background ----------
    def sync_enabled(self) -> bool:
        return bool(self.db.get_local("sync_folder") or self.db.get_local("sync_code") or self.db.get_local("device_key"))

    def request_sync(self, on_done=None):
        """Start a sync in the background unless one is already running."""
        if not self.sync_enabled() or (self._sync_thread and self._sync_thread.is_alive()):
            return False
        self.status.set("Syncing…")

        def work():
            try:
                self._sync_result = (True, sync_now(self.db.path))
            except ShopError as e:
                self._sync_result = (False, str(e))
            except Exception as e:  # never let a sync problem stop selling
                self._sync_result = (False, f"Sync problem: {e}")

        self._sync_thread = threading.Thread(target=work, daemon=True)
        self._sync_thread.start()
        self.after(300, self._check_sync, on_done)
        return True

    def _check_sync(self, on_done):
        if self._sync_thread and self._sync_thread.is_alive():
            self.after(300, self._check_sync, on_done)
            return
        ok, msg = self._sync_result or (False, "")
        self.status.set(msg if ok else f"Not synced: {msg}")
        for child in self.container.winfo_children():
            if hasattr(child, "on_synced"):
                child.on_synced()
        if on_done:
            on_done(ok, msg)

    def _auto_sync(self):
        self.request_sync()
        self.after(SYNC_EVERY_MS, self._auto_sync)

    def _on_error(self, exc_type, exc, tb):
        if isinstance(exc, ShopError):
            messagebox.showerror("Check this", str(exc), parent=self)
        else:
            messagebox.showerror("Something went wrong", f"{exc_type.__name__}: {exc}", parent=self)

    def clear(self):
        for child in self.container.winfo_children():
            child.destroy()

    def _layout(self):
        c = self.backdrop
        w, h = c.winfo_width(), c.winfo_height()
        if w < 10 or h < 10:
            return
        if (w, h) != self._drawn_size:
            theme.draw_pattern(c, w, h)
            self._drawn_size = (w, h)
        if self.card_mode:  # start screens: a centred card with the pattern all around
            cw, ch = min(640, w - 60), h - 50
            c.coords(self._panel, (w - cw) // 2, 25)
        else:  # working screens: nearly full size, the pattern framing them
            cw, ch = w - 56, h - 48
            c.coords(self._panel, 28, 24)
        c.itemconfigure(self._panel, width=cw, height=ch)
        c.tag_raise(self._panel)

    # ---------- signing out when nobody is using it ----------
    def _note_use(self, _event=None):
        self._last_used = time.monotonic()

    def _idle_check(self):
        try:
            if self.user is not None and time.monotonic() - self._last_used >= IDLE_SIGN_OUT_SECONDS:
                self.sign_out_idle()
        finally:
            self.after(IDLE_CHECK_MS, self._idle_check)

    def sign_out_idle(self):
        """Close any open windows and go back to the sign-in page."""
        def windows(widget):
            for child in widget.winfo_children():
                if isinstance(child, tk.Toplevel):
                    yield child
                else:
                    yield from windows(child)

        for w in list(windows(self)):
                try:
                    w.grab_release()
                    w.destroy()
                except tk.TclError:
                    pass
        self.show_start()
        self.status.set(f"Signed out after {IDLE_SIGN_OUT_SECONDS // 60} minutes without use.")

    def show_start(self):
        self.user = None
        self.end_owner_session()
        self.card_mode = True
        self._layout()
        self.clear()
        if self.db.has_owner():
            SignInScreen(self.container, self).pack(fill="both", expand=True)
        else:
            FirstRunScreen(self.container, self).pack(fill="both", expand=True)
        self._show_update_button()

    def signed_in(self, user: Staff):
        self.user = user
        self.card_mode = False
        self._layout()
        self.clear()
        self.screen = MainScreen(self.container, self)
        self.screen.pack(fill="both", expand=True)
        self._show_update_button()


# ---------------------------------------------------------------- start screens
class FirstRunScreen(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=(40, 24))
        self.app = app
        ttk.Label(self, text="Welcome to Shop Sales", font=TITLE, foreground=BLUE_DARK).pack(pady=(10, 8))
        ttk.Label(self, text="Set up the owner account. You'll add staff and products next.").pack(pady=(0, 20))
        form = ttk.Frame(self)
        form.pack()
        self.shop = ttk.Entry(form, width=30)
        self.name = ttk.Entry(form, width=30)
        self.pin = ttk.Entry(form, width=30, show="•")
        self.pin2 = ttk.Entry(form, width=30, show="•")
        rows = [("Shop name", self.shop), ("Your name", self.name),
                (f"PIN ({NEW_PIN_MIN} to 8 digits)", self.pin), ("PIN again", self.pin2)]
        for i, (label, entry) in enumerate(rows):
            ttk.Label(form, text=label).grid(row=i, column=0, sticky="w", pady=6, padx=(0, 12))
            entry.grid(row=i, column=1, pady=6)
        self.shop.insert(0, app.db.get_setting("shop_name"))
        ttk.Button(self, text="Create owner and start", style="Pink.TButton", command=self.create).pack(pady=14, ipadx=20)
        ttk.Separator(self).pack(fill="x", pady=6)
        ttk.Label(self, text="Already using Shop Sales on another PC?", font=BIG, foreground=PINK_DARK).pack(pady=(4, 4))
        ttk.Label(self, text="Connect this PC to your shop instead, and your staff, products and sales "
                             "will be copied here.", wraplength=520, justify="center").pack()
        ttk.Button(self, text="Join my existing shop…", command=lambda: SyncDialog(self, app, joining=True)
                   ).pack(pady=10)
        self.name.focus_set()

    def on_synced(self):
        if self.app.db.has_owner():
            self.app.show_start()

    def create(self):
        if self.pin.get() != self.pin2.get():
            raise ShopError("The two PINs don't match.")
        if self.shop.get().strip():
            self.app.db.set_setting("shop_name", self.shop.get().strip())
        user = self.app.db.add_staff(self.name.get(), self.pin.get(), "owner")
        self.app.signed_in(user)


class SignInScreen(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=40)
        self.app = app
        theme.logo(self).pack(pady=(40, 0))
        # The logo already spells out the shop's name, so it isn't written again under it.
        ttk.Label(self, text="Welcome back", font=TITLE, foreground=BLUE_DARK).pack(pady=(14, 4))
        ttk.Label(self, text="Sign in to start selling").pack(pady=(0, 20))
        form = ttk.Frame(self)
        form.pack()
        names = [s.name for s in app.db.list_staff(include_inactive=False)]
        ttk.Label(form, text="Name").grid(row=0, column=0, sticky="w", pady=6, padx=(0, 12))
        self.name = ttk.Combobox(form, values=names, state="readonly", width=28)
        self.name.grid(row=0, column=1, pady=6)
        ttk.Label(form, text="PIN").grid(row=1, column=0, sticky="w", pady=6, padx=(0, 12))
        self.pin = ttk.Entry(form, width=30, show="•")
        self.pin.grid(row=1, column=1, pady=6)
        self.pin.bind("<Return>", lambda _e: self.sign_in())
        ttk.Button(self, text="Sign in", style="Pink.TButton", command=self.sign_in).pack(pady=(20, 6), ipadx=30)
        # fingerprint / face: only for names the owner switched it on for on this PC
        self.finger_slot = ttk.Frame(self, height=1)
        self.finger_slot.pack(pady=(0, 10))
        self.finger_btn = ttk.Button(self.finger_slot, text=f"Sign in with {biometrics.kind()}",
                                     style="Ghost.TButton", command=self.sign_in_finger)
        self.finger_ready = False
        self.name.bind("<<ComboboxSelected>>", lambda _e: self._show_finger(), add="+")
        if app.db.fingerprint_uids():
            app.in_background(biometrics.available, self._finger_checked, lambda _e: None)
        self.update_btn = None
        ttk.Label(self, text=COPYRIGHT, foreground=MUTED, font=(theme.FONT, 8)).pack(side="bottom", pady=(0, 6))
        ttk.Button(self, text=f"Version {__version__} · Check for updates", style="Ghost.TButton",
                   command=lambda: app.check_for_update(quiet=False)).pack(side="bottom")
        if len(names) == 1:
            self.name.set(names[0])
            self.pin.focus_set()
        else:
            self.name.focus_set()

    def _finger_checked(self, ok):
        self.finger_ready = bool(ok)
        self._show_finger()

    def _show_finger(self):
        try:
            show = self.finger_ready and self.app.db.fingerprint_staff(self.name.get()) is not None
            if show:
                self.finger_btn.pack(ipadx=10)
            else:
                self.finger_btn.pack_forget()
        except tk.TclError:  # the screen was closed meanwhile
            pass

    def sign_in_finger(self):
        app, name = self.app, self.name.get()
        user = app.db.fingerprint_staff(name)
        if user is None:
            raise ShopError("Fingerprint sign-in isn't on for this name. Use your PIN.")

        def done(ok):
            if not ok:
                return  # cancelled: the PIN is still there to use
            if app.user is None and self.winfo_exists():
                app.signed_in(user)
                if user.is_owner and app.db.get_local("device_key"):
                    app.status.set("Signed in by fingerprint. Owner changes (prices, staff, setups) reach the "
                                   "other PCs and the website after you sign in once with your PIN.")

        app.in_background(lambda: biometrics.verify(f"Sign in to Shop Sales as {name}"), done,
                          lambda e: messagebox.showerror("Sign in", str(e), parent=self))

    def show_update(self):
        if self.app.pending_update and self.update_btn is None:
            self.update_btn = ttk.Button(self, text=f"Update to {self.app.pending_update['version']}",
                                         style="Pink.TButton",
                                         command=lambda: self.app.offer_update(self.app.pending_update))
            self.update_btn.pack(pady=(0, 6))

    def on_synced(self):
        self.name["values"] = [s.name for s in self.app.db.list_staff(include_inactive=False)]

    def sign_in(self):
        name, pin = self.name.get(), self.pin.get().strip()
        self.pin.delete(0, tk.END)
        app = self.app
        try:
            user = app.db.sign_in(name, pin)
        except NeedsOnlineSignIn as need:
            # this PC joined online and never had this person's PIN: only the online shop can check it
            uid = need.uid

            def ok(out):
                online.save_owner_session(app.db, out["token"])
                self._signed_in(app.db.staff_by_uid(uid), pin)

            return app.online_sign_in(uid, pin, ok,
                                      lambda e: messagebox.showerror("Sign in", str(e), parent=self))
        if user.is_owner and app.db.get_local("device_key"):
            # the owner also signs in online, so owner changes are accepted by the online shop
            uid = app.db.staff_uid(user.id)

            def ok(out):
                online.save_owner_session(app.db, out["token"])
                app.request_sync()

            def failed(e):
                app.status.set(f"Owner changes will be sent once you sign in with internet on ({e})")

            app.online_sign_in(uid, pin, ok, failed)
        self._signed_in(user, pin)

    def _signed_in(self, user, pin):
        self.app.signed_in(user)
        if len(pin) < NEW_PIN_MIN:
            who = ("Change it in Settings, Staff: select your name, then Reset PIN." if user.is_owner
                   else "Ask the owner to give you a new one.")
            messagebox.showinfo("Make your PIN longer",
                                f"Your PIN is only {len(pin)} digits, which is easy to guess. Please use "
                                f"{NEW_PIN_MIN} to 8 digits. {who}", parent=self.app)


# ---------------------------------------------------------------- main
class MainScreen(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master)
        self.app = app
        top = ttk.Frame(self, padding=(14, 10), style="Header.TFrame")
        top.pack(fill="x")
        ttk.Frame(self, height=2, style="Gold.TFrame").pack(fill="x")  # fine gold line under the header
        mark = theme.mark(top, 34)
        if mark is not None:
            mark.pack(side="left", padx=(0, 10))
        ttk.Label(top, text=app.db.get_setting("shop_name"), style="Header.TLabel").pack(side="left")
        ttk.Button(top, text="Sign out", style="Header.TButton", command=app.show_start).pack(side="right")
        role = "Owner" if app.user.is_owner else "Staff"
        ttk.Label(top, text=f"{app.user.name} ({role})", style="HeaderSmall.TLabel").pack(side="right", padx=12)
        self.top = top
        self.update_btn = None
        self.low_btn = ttk.Button(top, style="Header.TButton", command=lambda: LowStockDialog(self, app))
        self.low_count = 0

        tabs = ttk.Notebook(self)
        tabs.pack(fill="both", expand=True, padx=8, pady=(6, 8))
        self.sell = SellTab(tabs, app)
        self.mine = MySalesTab(tabs, app)
        tabs.add(self.sell, text="  Sell  ")
        tabs.add(self.mine, text="  My sales  ")
        self.orders = OrdersTab(tabs, app, self)
        tabs.add(self.orders, text="  Website orders  ")
        self.bookings = BookingsTab(tabs, app, self)
        tabs.add(self.bookings, text="  Bookings  ")
        self.customers = CustomersTab(tabs, app)
        tabs.add(self.customers, text="  Customers who owe  ")
        if app.user.is_owner:
            self.setups = SetupsTab(tabs, app)
            tabs.insert(tabs.index(self.bookings) + 1, self.setups, text="  Setups  ")
            self.products = ProductsTab(tabs, app)
            self.reports = ReportsTab(tabs, app)
            tabs.add(self.products, text="  Products  ")
            tabs.add(self.reports, text="  Reports  ")
            tabs.add(SettingsTab(tabs, app), text="  Settings  ")
        tabs.bind("<<NotebookTabChanged>>", lambda _e: self._refresh(tabs))
        align_headings(self)
        self.tabs = tabs
        self.seen_new = app.db.new_web_orders()
        self.update_orders_title()
        self.update_low_stock()
        self.after(800, self.announce_orders)

    def update_low_stock(self, sold: list | None = None):
        """The 'Low stock' button in the header, and a pop-up when a sale just took something low."""
        low = self.app.db.low_stock()
        self.low_count = len(low)
        if low:
            out = sum(1 for p in low if p.stock <= 0)
            self.low_btn.config(text=f"⚠ Low stock: {len(low)}" + (f" ({out} sold out)" if out else ""))
            if not self.low_btn.winfo_ismapped():
                self.low_btn.pack(side="right", padx=(0, 8))
        elif self.low_btn.winfo_ismapped():
            self.low_btn.pack_forget()
        if sold:
            just = [p for p in low if p.id in sold]
            if just:
                StockPopup(self.app, just, lambda: LowStockDialog(self, self.app))

    def show_update(self):
        if self.app.pending_update and self.update_btn is None:
            self.update_btn = ttk.Button(self.top, text=f"Update to {self.app.pending_update['version']}",
                                         style="Header.TButton",
                                         command=lambda: self.app.offer_update(self.app.pending_update))
            self.update_btn.pack(side="right", padx=(0, 8))

    def update_orders_title(self):
        if not hasattr(self, "seen_new"):
            return  # still building the screen
        n = self.app.db.new_web_orders()
        self.tabs.tab(self.orders, text=f"  Website orders ({n})  " if n else "  Website orders  ")
        nb = self.app.db.new_bookings()
        self.tabs.tab(self.bookings, text=f"  Bookings ({nb})  " if nb else "  Bookings  ")
        if n > self.seen_new:
            self.app.status.set(f"New website order! {n} waiting in the Website orders tab.")
        self.seen_new = n
        self.announce_orders()
        self.announce_bookings()

    def announce_orders(self):
        """Pop up each new website order once, on every PC, whoever is signed in."""
        import json as _json
        db = self.app.db
        new = [o for o in db.list_web_orders() if o.get("status") == "new"]
        raw = db.get_local("announced_orders")
        if not raw:  # first time on this version: don't pop up orders that were already waiting
            db.set_local("announced_orders", _json.dumps([o["uid"] for o in new]))
            return
        seen = set(_json.loads(raw))
        fresh = [o for o in reversed(new) if o["uid"] not in seen]  # oldest first
        if not fresh:
            return
        db.set_local("announced_orders", _json.dumps(([o["uid"] for o in new] + list(seen))[:300]))
        OrderPopup.show(self.app, fresh, self.open_order)

    def announce_bookings(self):
        """A card in the corner for each new website booking, once on each PC."""
        import json as _json
        db = self.app.db
        new = [b for b in db.list_bookings() if b.get("status") == "new"]
        raw = db.get_local("announced_bookings")
        if not raw:
            db.set_local("announced_bookings", _json.dumps([b["uid"] for b in new]))
            return
        seen = set(_json.loads(raw))
        fresh = [b for b in new if b["uid"] not in seen]
        if fresh:
            db.set_local("announced_bookings", _json.dumps(([b["uid"] for b in new] + list(seen))[:300]))
            BookingPopup(self.app, fresh, self.open_booking)

    def open_booking(self, uid: str):
        self.tabs.select(self.bookings)
        self.bookings.show_all.set(True)
        self.bookings.refresh()
        if self.bookings.table.exists(uid):
            self.bookings.table.selection_set(uid)
            self.bookings.table.see(uid)

    def open_order(self, uid: str):
        self.tabs.select(self.orders)
        self.orders.show_all.set(False)
        self.orders.refresh()
        if self.orders.table.exists(uid):
            self.orders.table.selection_set(uid)
            self.orders.table.see(uid)

    def show_sell(self):
        self.tabs.select(self.sell)

    def on_synced(self):
        self.update_orders_title()
        self.update_low_stock()
        widget = self.nametowidget(self.tabs.select())
        if not isinstance(widget, SettingsTab) and hasattr(widget, "refresh"):
            widget.refresh()
        if isinstance(widget, SettingsTab):
            widget.show_sync_status()

    def _refresh(self, tabs):
        widget = self.nametowidget(tabs.select())
        if hasattr(widget, "refresh"):
            widget.refresh()


def align_headings(widget):
    """Line every table heading up with its column (names on the left, money on the right)."""
    for child in widget.winfo_children():
        if isinstance(child, ttk.Treeview):
            for c in child["columns"]:
                child.heading(c, anchor=child.column(c, "anchor"))
        align_headings(child)


def _chip(parent, text, bg, fg):
    tk.Label(parent, text=text, bg=bg, fg=fg, font=(theme.FONT, 9, "bold"), padx=8, pady=2).pack(side="left", padx=(0, 6))


def order_card(parent, order: dict, wrap: int, max_items: int = 0) -> tk.Frame:
    """A website order as a Lamat card: customer, pickup or delivery, payment, items and total.
    Every colour is set by hand, so a Mac in dark mode can't turn the text white on white."""
    c, dl = order.get("customer", {}), order.get("delivery") or None
    body = tk.Frame(parent, bg=WHITE, padx=16, pady=12)
    tk.Label(body, text=c.get("name", "A customer"), bg=WHITE, fg=theme.INK, font=(theme.HEAD, 14, "bold"),
             wraplength=wrap, justify="left").pack(anchor="w")
    if c.get("phone"):
        tk.Label(body, text=c["phone"], bg=WHITE, fg=MUTED, font=(theme.FONT, 10)).pack(anchor="w")
    chips = tk.Frame(body, bg=WHITE)
    chips.pack(anchor="w", pady=(8, 6))
    if dl:
        _chip(chips, "Delivery" + (f" · {dl['area']}" if dl.get("area") else ""), theme.PINK_LIGHT, PINK_DARK)
    else:
        _chip(chips, "Pickup at the shop", theme.BLUE_LIGHT, theme.HEADER)
    if order.get("paid"):
        _chip(chips, f"Paid online · {order.get('payment') or ''}".rstrip(" ·"), "#E3F4E8", "#1E7A3C")
    else:
        _chip(chips, "Pay on delivery" if dl else "Pay at the shop", "#FFF1D6", "#8A5A00")
    if dl and dl.get("address"):
        tk.Label(body, text=dl["address"], bg=WHITE, fg=theme.INK, font=(theme.FONT, 10), wraplength=wrap,
                 justify="left").pack(anchor="w", pady=(0, 4))
    if dl and dl.get("mode") == "rider":
        tk.Label(body, text="Delivery fee not included: agree it by phone, then click + Delivery on Sell.",
                 bg=WHITE, fg=MUTED, font=(theme.FONT, 9), wraplength=wrap, justify="left").pack(anchor="w", pady=(0, 4))
    items = order.get("items", [])
    shown = items[:max_items] if max_items else items
    box = tk.Frame(body, bg=theme.BACKDROP, padx=10, pady=8)
    box.pack(fill="x", pady=(4, 0))
    box.columnconfigure(0, weight=1)
    for r, i in enumerate(shown):
        tk.Label(box, text=f"{i.get('quantity', 1)} × {i.get('name', '')}", bg=theme.BACKDROP, fg=theme.INK,
                 font=(theme.FONT, 10), wraplength=wrap - 110, justify="left").grid(row=r, column=0, sticky="w", pady=1)
        tk.Label(box, text=money(Decimal(str(i.get("line_total", "0")))), bg=theme.BACKDROP, fg=theme.INK,
                 font=(theme.FONT, 10)).grid(row=r, column=1, sticky="ne", padx=(8, 0), pady=1)
    if len(items) > len(shown):
        tk.Label(box, text=f"and {len(items) - len(shown)} more…", bg=theme.BACKDROP, fg=MUTED,
                 font=(theme.FONT, 9)).grid(row=len(shown), column=0, sticky="w")
    tot = tk.Frame(body, bg=WHITE)
    tot.pack(fill="x", pady=(8, 0))
    tk.Label(tot, text="Total", bg=WHITE, fg=PINK_DARK, font=(theme.HEAD, 13, "bold")).pack(side="left")
    tk.Label(tot, text=money(Decimal(str(order.get("total", "0")))), bg=WHITE, fg=PINK_DARK,
             font=(theme.HEAD, 15, "bold")).pack(side="right")
    if c.get("note"):
        tk.Label(body, text=f"“{c['note']}”", bg=WHITE, fg=MUTED, font=(theme.FONT, 9, "italic"),
                 wraplength=wrap, justify="left").pack(anchor="w", pady=(6, 0))
    return body


# ---------------------------------------------------------------- new order popup
class OrderPopup(tk.Toplevel):
    """A Lamat Luxe card in the corner of the screen when a website order arrives. It stays on top
    of other programs, plays the Windows notification sound and flashes the taskbar button."""
    queue: list = []
    current: "OrderPopup | None" = None
    WIDTH = 380

    @classmethod
    def show(cls, app, orders: list, on_open):
        cls.queue += [(app, o, on_open) for o in orders]
        if cls.current is None:
            cls._next()
        elif cls.current.winfo_exists():
            cls.current.more.config(text=f"+{len(cls.queue)} more")

    @classmethod
    def _next(cls):
        cls.current = None
        while cls.queue:
            app, order, on_open = cls.queue.pop(0)
            if order.get("status", "new") == "new":
                cls.current = cls(app, order, on_open, waiting=len(cls.queue))
                return

    def __init__(self, app, order: dict, on_open, waiting: int = 0):
        super().__init__(app)
        self.app, self.order, self.on_open = app, order, on_open
        self.title("New website order")
        self.configure(bg=theme.HEADER, padx=2, pady=2)  # a purple frame around the card
        self.resizable(False, False)
        self.attributes("-topmost", True)
        theme.set_icon(self)
        self.protocol("WM_DELETE_WINDOW", self.later)
        c, dl = order.get("customer", {}), order.get("delivery") or None

        head = tk.Frame(self, bg=theme.HEADER, padx=16, pady=12)
        head.pack(fill="x")
        tk.Label(head, text="🎁", bg=theme.HEADER, fg=WHITE, font=(theme.FONT, 20)).pack(side="left")
        words = tk.Frame(head, bg=theme.HEADER)
        words.pack(side="left", padx=10)
        tk.Label(words, text="New website order", bg=theme.HEADER, fg=WHITE, font=(theme.HEAD, 15, "bold")).pack(anchor="w")
        tk.Label(words, text=f"{order.get('reference', '')} · {_short_time(order.get('created_at', ''))}",
                 bg=theme.HEADER, fg=theme.HEADER_TEXT, font=(theme.FONT, 9)).pack(anchor="w")

        order_card(self, order, self.WIDTH - 40, max_items=5).pack(fill="both")

        btns = tk.Frame(self, bg=WHITE, padx=16, pady=12)
        btns.pack(fill="x")
        ttk.Button(btns, text="Open order", style="Pink.TButton", command=self.open).pack(side="right")
        ttk.Button(btns, text="Later", style="Ghost.TButton", command=self.later).pack(side="right", padx=8)
        self.more = tk.Label(btns, text=f"+{waiting} more" if waiting else "", bg=WHITE, fg=MUTED, font=(theme.FONT, 9))
        self.more.pack(side="left")
        self.bind("<Escape>", lambda _e: self.later())
        self.bind("<Return>", lambda _e: self.open())

        # bottom-right corner, above the taskbar
        self.update_idletasks()
        w, h = max(self.WIDTH, self.winfo_reqwidth()), self.winfo_reqheight()
        x, y = self.winfo_screenwidth() - w - 24, self.winfo_screenheight() - h - 72
        self.geometry(f"{w}x{h}+{max(0, x)}+{max(0, y)}")
        self.lift()
        self.after(50, self.alert)

    def alert(self):
        """Sound and taskbar flash on Windows; a plain bell elsewhere."""
        try:
            import sys
            if sys.platform == "win32":
                import ctypes
                import winsound
                winsound.MessageBeep(0x40)  # the Windows notification sound

                class FLASHWINFO(ctypes.Structure):
                    _fields_ = [("cbSize", ctypes.c_uint), ("hwnd", ctypes.c_void_p), ("dwFlags", ctypes.c_uint),
                                ("uCount", ctypes.c_uint), ("dwTimeout", ctypes.c_uint)]
                for win in (self.app, self):
                    hwnd = int(win.wm_frame(), 16)
                    info = FLASHWINFO(ctypes.sizeof(FLASHWINFO), hwnd, 0x3 | 0xC, 0, 0)  # flash until looked at
                    ctypes.windll.user32.FlashWindowEx(ctypes.byref(info))
            else:
                self.bell()
        except Exception:
            pass

    def open(self):
        app, uid, on_open = self.app, self.order["uid"], self.on_open
        self.destroy()
        app.deiconify()
        app.lift()
        app.focus_force()
        try:
            on_open(uid)
        except tk.TclError:
            pass  # the screen changed (signed out) since the order arrived
        app.after(400, OrderPopup._next)

    def later(self):
        self._close()

    def _close(self):
        self.destroy()
        OrderPopup._next()


# ---------------------------------------------------------------- sell
class SellTab(ttk.Frame):
    COLUMNS = 3  # at least; wider screens get more
    TILE = 180  # aim for product buttons about this wide
    CART_W = 350

    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        self.cart: list[CartLine] = []
        # the products get the room; the cart keeps a fixed, compact width
        self.columnconfigure(0, weight=1)
        self.columnconfigure(1, weight=0, minsize=self.CART_W)
        self.rowconfigure(0, weight=1)

        # left: product picker
        left = ttk.Frame(self)
        left.grid(row=0, column=0, sticky="nsew", padx=(0, 8))
        bar = ttk.Frame(left)
        bar.pack(fill="x", pady=(0, 6))
        ttk.Label(bar, text="Search").pack(side="left")
        self.search = tk.StringVar()
        self.search.trace_add("write", lambda *_: self.draw_products())
        entry = ttk.Entry(bar, textvariable=self.search)
        entry.pack(side="left", fill="x", expand=True, padx=6)
        ttk.Label(bar, text="Category").pack(side="left")
        self.category = ttk.Combobox(bar, state="readonly", width=14)
        self.category.pack(side="left", padx=(6, 0))
        self.category.bind("<<ComboboxSelected>>", lambda _e: self.draw_products())
        ttk.Button(bar, text="+ Delivery", style="Ghost.TButton", command=self.add_delivery).pack(side="left", padx=(8, 0))

        # product buttons sit straight on a canvas, so the bags-and-boxes pattern shows between them
        self.pcanvas = canvas = tk.Canvas(left, highlightthickness=1, highlightbackground=theme.LINE,
                                          bg=theme.BACKDROP)
        scroll = ttk.Scrollbar(left, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=scroll.set)
        canvas.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        canvas.bind_all("<MouseWheel>", lambda e: canvas.yview_scroll(int(-e.delta / 120), "units"))
        canvas.bind("<Configure>", lambda _e: self._resized())
        self.products: list[Product] = []
        self._cards: dict = {}  # drawn product cards, by what they show

        # right: cart
        self.ringing: str | None = None  # the website order being paid for, if any
        self.discount = ""  # as typed: '10%' or '20'
        right = ttk.LabelFrame(self, text="Cart", padding=8, width=self.CART_W)
        right.grid(row=0, column=1, sticky="nsew")
        right.grid_propagate(False)  # stay compact: the products get the rest of the screen
        right.columnconfigure(0, weight=1)
        right.rowconfigure(0, weight=1)
        self.table = ttk.Treeview(right, columns=("name", "qty", "total"), show="headings", height=8)
        for col, text, width, anchor in (("name", "Item", 170, "w"), ("qty", "Qty", 36, "center"),
                                         ("total", "Total", 86, "e")):
            self.table.heading(col, text=text)
            self.table.column(col, width=width, anchor=anchor)
        self.table.grid(row=0, column=0, sticky="nsew")
        btns = ttk.Frame(right)
        btns.grid(row=1, column=0, sticky="ew", pady=6)
        ttk.Button(btns, text="+1", width=4, command=lambda: self.change_qty(1)).pack(side="left")
        ttk.Button(btns, text="−1", width=4, command=lambda: self.change_qty(-1)).pack(side="left", padx=4)
        ttk.Label(btns, text="Qty").pack(side="left", padx=(8, 2))
        self.qty_entry = ttk.Entry(btns, width=6, justify="center")
        self.qty_entry.pack(side="left")
        self.qty_entry.bind("<Return>", lambda _e: self.set_qty())
        ttk.Button(btns, text="Set", width=4, command=self.set_qty).pack(side="left", padx=(2, 8))
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_selected_qty())
        self.table.bind("<Double-1>", lambda _e: (self.qty_entry.focus_set(),
                                                   self.qty_entry.select_range(0, tk.END)))

        deals = ttk.Frame(right)
        deals.grid(row=2, column=0, sticky="ew", pady=(0, 6))
        for i, (text, cmd) in enumerate((("Price", self.change_price), ("Discount", self.ask_discount),
                                         ("Remove", self.remove_line), ("Clear", self.clear_cart))):
            deals.columnconfigure(i, weight=1, uniform="deals")
            ttk.Button(deals, text=text, style="Tool.TButton", command=cmd).grid(row=0, column=i, sticky="ew",
                                                                                padx=(0 if i == 0 else 4, 0))

        sums = ttk.Frame(right)
        sums.grid(row=3, column=0, sticky="ew")
        sums.columnconfigure(1, weight=1)
        self.sub_lbl, self.tax_lbl, self.total_lbl = ttk.Label(sums), ttk.Label(sums), ttk.Label(sums, font=BIG, foreground=PINK_DARK)
        self.tax_name = ttk.Label(sums)
        self.disc_name, self.disc_lbl = ttk.Label(sums, foreground=PINK_DARK), ttk.Label(sums, foreground=PINK_DARK)
        ttk.Label(sums, text="Subtotal").grid(row=0, column=0, sticky="w")
        self.sub_lbl.grid(row=0, column=1, sticky="e")
        self.disc_name.grid(row=1, column=0, sticky="w")
        self.disc_lbl.grid(row=1, column=1, sticky="e")
        self.tax_name.grid(row=2, column=0, sticky="w")
        self.tax_lbl.grid(row=2, column=1, sticky="e")
        ttk.Label(sums, text="Total", font=BIG, foreground=PINK_DARK).grid(row=3, column=0, sticky="w", pady=(4, 0))
        self.total_lbl.grid(row=3, column=1, sticky="e", pady=(4, 0))

        ttk.Label(right, text="Customer paid by", foreground=MUTED).grid(row=4, column=0, sticky="w", pady=(10, 0))
        pay = ttk.Frame(right)
        pay.grid(row=5, column=0, sticky="ew", pady=(2, 0))
        for i, method in enumerate(PAYMENT_METHODS):
            pay.columnconfigure(i, weight=1)
            ttk.Button(pay, text=method, style="Pay.TButton",
                       command=lambda m=method: self.charge(m)).grid(row=0, column=i, sticky="ew", padx=2)
        ttk.Button(pay, text="Will pay later (owes)", style="Ghost.TButton",
                   command=self.charge_on_credit).grid(row=1, column=0, columnspan=len(PAYMENT_METHODS),
                                                       sticky="ew", padx=2, pady=(6, 0))
        self.refresh()
        entry.focus_set()

    def refresh(self):
        cats = self.app.db.categories()
        self.category["values"] = ["All"] + cats
        if self.category.get() not in self.category["values"]:
            self.category.set("All")
        self.draw_products()
        self.draw_cart()

    def draw_products(self):
        cat = self.category.get()
        self.products = self.app.db.list_products(search=self.search.get(),
                                                  category="" if cat in ("", "All") else cat)
        self.empty_msg = "" if self.products else (
            "No products yet. The owner can add them in the Products tab."
            if not self.search.get() else "No products match.")
        for p in self.products:
            if p.image:
                self.app.photo(p.image, 1, when_ready=self._photo_arrived)  # starts the download if needed
        self.layout_products()

    def _photo_arrived(self):
        # several photos can arrive together: redraw once
        if not getattr(self, "_redraw_pending", False):
            self._redraw_pending = True

            def redraw():
                self._redraw_pending = False
                if self.winfo_exists():
                    self.draw_products()

            self.after(300, redraw)

    def _resized(self):
        # a window being dragged bigger sends many sizes: draw once it settles
        if getattr(self, "_resize_job", None):
            self.after_cancel(self._resize_job)
        self._resize_job = self.after(120, self.layout_products)

    def _card(self, p: Product, width: int, hover: bool = False):
        from PIL import ImageTk
        photo = photo_cache_path(self.app.db.path, p.image) if p.image else None
        if photo is not None and not photo.exists():
            photo = None
        price = f"from {money(p.price)}" if p.sizes else money(p.price)
        level = self.app.db.low_stock_level
        key = (p.name, price, str(photo), p.stock if p.stock is None or p.stock <= level else "ok" + str(p.stock),
               level, width, hover)
        img = self._cards.get(key)
        if img is None:
            img = ImageTk.PhotoImage(cards.render(p.name, price, photo, width, p.stock, level, hover))
            if len(self._cards) > 600:
                self._cards.clear()
            self._cards[key] = img
        return img

    def layout_products(self):
        self._resize_job = None
        c = self.pcanvas
        w = max(c.winfo_width(), 200)
        gap = 6  # the cards carry their own shadow margin
        cols = max(self.COLUMNS, int((w - gap) // (self.TILE + gap)))
        bw = int((w - gap * (cols + 1)) / cols)
        bh = cards.card_height(bw)
        products = getattr(self, "products", [])
        rows = (len(products) + cols - 1) // cols
        height = max(c.winfo_height(), int(gap + rows * (bh + gap)))
        c.delete("all")
        theme.draw_pattern(c, w, height, seed=11)
        if self.empty_msg:
            c.create_rectangle(20, 20, w - 20, 70, fill=WHITE, outline=theme.LINE)
            c.create_text(w / 2, 45, text=self.empty_msg, fill=theme.INK, font=(theme.FONT, 10))
        for i, p in enumerate(products):
            r, col = divmod(i, cols)
            tag = f"card{i}"
            c.create_image(gap + col * (bw + gap), gap + r * (bh + gap), image=self._card(p, bw), anchor="nw",
                           tags=(tag, "card"))
            c.tag_bind(tag, "<Button-1>", lambda _e, p=p: self.add(p))
            c.tag_bind(tag, "<Enter>", lambda _e, p=p, t=tag: (c.itemconfigure(t, image=self._card(p, bw, True)),
                                                               c.configure(cursor="hand2")))
            c.tag_bind(tag, "<Leave>", lambda _e, p=p, t=tag: (c.itemconfigure(t, image=self._card(p, bw)),
                                                               c.configure(cursor="")))
        c.configure(scrollregion=(0, 0, w, height))

    def add(self, product: Product):
        if product.stock is not None:
            in_cart = sum(l.quantity for l in self.cart if l.product_id == product.id)
            if product.stock - in_cart <= 0 and not messagebox.askyesno(
                    "Sold out?", f"The stock count says there are no {product.name} left.\n\n"
                    "Sell one anyway? (If you have some, the owner can fix the count in Products.)", parent=self):
                return
        size = None
        if product.sizes:
            size = SizeDialog(self, product).choice
            if size is None:
                return
        new = product.line(size)
        for line in self.cart:
            if line.product_id == product.id and line.name == new.name:
                line.quantity += 1
                break
        else:
            self.cart.append(new)
        self.draw_cart(select=new.name)

    def _selected_index(self):
        sel = self.table.selection()
        return self.table.index(sel[0]) if sel else None

    def change_qty(self, delta):
        i = self._selected_index()
        if i is None:
            return
        line = self.cart[i]
        line.quantity += delta
        if line.quantity <= 0:
            del self.cart[i]
        self.draw_cart(select=line.name)

    def show_selected_qty(self):
        i = self._selected_index()
        self.qty_entry.delete(0, tk.END)
        if i is not None and i < len(self.cart):
            self.qty_entry.insert(0, str(self.cart[i].quantity))

    def set_qty(self):
        i = self._selected_index()
        if i is None:
            raise ShopError("Select an item in the cart first.")
        text = self.qty_entry.get().strip()
        if not text.isdigit():
            raise ShopError("Quantity must be a whole number, like 3. Use 0 to remove the item.")
        line = self.cart[i]
        line.quantity = int(text)
        if line.quantity == 0:
            del self.cart[i]
        self.draw_cart(select=line.name)

    def remove_line(self):
        i = self._selected_index()
        if i is not None:
            del self.cart[i]
            self.draw_cart()

    def clear_cart(self):
        if self.cart and messagebox.askyesno("Clear cart", "Remove everything from the cart?", parent=self):
            self.cart.clear()
            self.ringing = None
            self.discount = ""
            self.draw_cart()

    def _may_change_prices(self):
        if not self.app.user.is_owner and not self.app.db.staff_discounts:
            raise ShopError("Only the owner can give discounts or change prices. "
                            "The owner can allow it in Settings.")

    def change_price(self):
        self._may_change_prices()
        i = self._selected_index()
        if i is None:
            raise ShopError("Select an item in the cart first, then click Price.")
        line = self.cart[i]
        if line.is_delivery:
            raise ShopError("To change the delivery fee, click + Delivery again.")
        usual = line.list_price if line.list_price is not None else line.price
        text = simpledialog.askstring(
            "Change price", f"New price for one {line.name} ({CURRENCY})\nUsual price: {money(usual)}",
            initialvalue=str(line.price), parent=self)
        if text is None:
            return
        line.change_price(text)
        self.draw_cart(select=line.name)

    def ask_discount(self):
        self._may_change_prices()
        if not any(not l.is_delivery for l in self.cart):
            raise ShopError("Add items to the cart first.")
        text = simpledialog.askstring(
            "Discount", "Discount off the whole cart: type 10% for ten percent, or 20 for GHS 20 off.\n"
                        "Leave it empty to remove the discount.", initialvalue=self.discount, parent=self)
        if text is None:
            return
        parse_discount(text, self.cart)  # shows a clear message if it's wrong
        self.discount = text.strip()
        self.draw_cart()

    def load_web_order(self, uid: str):
        if self.cart and not self.ringing and not messagebox.askyesno(
                "Cart not empty", "The cart has items in it. Replace them with this website order?", parent=self):
            return False
        self.cart = self.app.db.cart_for_web_order(uid)
        self.ringing = uid
        self.draw_cart()
        return True

    def discount_amount(self) -> Decimal:
        try:
            return parse_discount(self.discount, self.cart)
        except ShopError:  # the cart got smaller than the discount: drop it
            self.discount = ""
            return Decimal("0.00")

    def totals(self):
        return cart_totals(self.cart, self.app.db.tax_rate, self.discount_amount())

    def add_delivery(self):
        """Add the delivery fee agreed with the customer (replaces any delivery fee already in the cart)."""
        order = self.app.db.get_web_order(self.ringing) if self.ringing else {}
        dialog = DeliveryFeeDialog(self, self.app.db.delivery_options(), order.get("delivery") or None)
        if dialog.result is None:
            return
        self.cart = [l for l in self.cart if not l.is_delivery] + [dialog.result]
        self.draw_cart(select=dialog.result.name)

    def draw_cart(self, select=None):
        frame = self.table.master
        if self.ringing:
            o = self.app.db.get_web_order(self.ringing)
            frame.config(text=f"Cart: website order {o.get('reference', '')} for {o.get('customer', {}).get('name', '')}")
        else:
            frame.config(text="Cart")
        self.table.delete(*self.table.get_children())
        if not self.cart:
            self.discount = ""
        for line in self.cart:
            name = line.name + ("  (new price)" if line.list_price is not None else "")
            iid = self.table.insert("", tk.END, values=(name, line.quantity, money(line.line_total)))
            if select is not None and select in (line.product_id, line.name):
                self.table.selection_set(iid)
                self.table.see(iid)
        sub, tax, total = self.totals()
        off = self.discount_amount()
        label = f"Discount ({self.discount})" if self.discount.endswith("%") else "Discount"
        self.disc_name.config(text=label if off else "")
        self.disc_lbl.config(text=f"−{money(off)}" if off else "")
        self.sub_lbl.config(text=money(sub))
        self.tax_name.config(text=f"Tax ({self.app.db.tax_rate}%)")
        self.tax_lbl.config(text=money(tax))
        self.total_lbl.config(text=money(total))

    def charge(self, method: str):
        if not self.cart:
            raise ShopError("The cart is empty. Tap a product to add it.")
        _, _, total = self.totals()
        dialog = PaymentDialog(self, method, total)
        if dialog.result is None:
            return
        cash_given, reference = dialog.result
        if self.ringing:
            o = self.app.db.get_web_order(self.ringing)
            dl = o.get("delivery") or {}
            where = f"Delivered to {dl.get('area') + ': ' if dl.get('area') else ''}{dl.get('address', '')}" if dl else ""
            reference = " · ".join(x for x in (f"Web order {o.get('reference', '')}", where, reference) if x)[:400]
        sale_id = self.app.db.record_sale(self.app.user, self.cart, method, cash_given, reference,
                                          web_order_uid=self.ringing, discount=self.discount)
        self._done(sale_id)

    def charge_on_credit(self):
        if not self.cart:
            raise ShopError("The cart is empty. Tap a product to add it.")
        _, _, total = self.totals()
        order = self.app.db.get_web_order(self.ringing) if self.ringing else {}
        dialog = CreditDialog(self, self.app.db, total, order.get("customer") or {})
        if dialog.result is None:
            return
        name, phone, paid, method = dialog.result
        reference = f"Web order {order.get('reference', '')}" if order else ""
        sale_id = self.app.db.record_sale(self.app.user, self.cart, method, None, reference,
                                          web_order_uid=self.ringing, discount=self.discount,
                                          customer=name, phone=phone, paid_now=paid)
        self._done(sale_id)

    def _done(self, sale_id):
        sold = {l.product_id for l in self.cart if l.product_id}
        self.cart.clear()
        self.ringing = None
        self.discount = ""
        self.draw_cart()
        self.draw_products()
        self.app.request_sync()
        main = self.app.screen if isinstance(getattr(self.app, "screen", None), MainScreen) else None
        ReceiptDialog(self, self.app.db, self.app.db.get_sale(sale_id), after_sale=True)
        if main is not None:
            main.update_low_stock(sold)


class DeliveryFeeDialog(simpledialog.Dialog):
    """Ask for the delivery fee. Offers the owner's area fees when there are some."""
    def __init__(self, master, options: dict, order_delivery: dict | None):
        self.options, self.order_delivery = options, order_delivery
        super().__init__(master, title="Delivery fee")

    def body(self, frame):
        ttk.Label(frame, text="Delivery fee", font=BIG).grid(row=0, column=0, columnspan=2, sticky="w", pady=(0, 6))
        r = 1
        dl = self.order_delivery
        if dl:
            ttk.Label(frame, text=f"{dl.get('area') + ': ' if dl.get('area') else ''}{dl.get('address', '')}",
                      wraplength=320, foreground=MUTED, justify="left").grid(row=r, column=0, columnspan=2, sticky="w")
            r += 1
        self.areas = {a["name"]: a["fee"] for a in self.options.get("areas", [])}
        self.area = ttk.Combobox(frame, values=list(self.areas), width=24)
        ttk.Label(frame, text="Area (optional)").grid(row=r, column=0, sticky="w", pady=(8, 0))
        self.area.grid(row=r, column=1, sticky="w", padx=6, pady=(8, 0))
        self.area.bind("<<ComboboxSelected>>", lambda _e: self.fill_fee())
        r += 1
        ttk.Label(frame, text=f"Fee agreed ({CURRENCY})").grid(row=r, column=0, sticky="w", pady=(6, 0))
        self.fee = ttk.Entry(frame, width=12)
        self.fee.grid(row=r, column=1, sticky="w", padx=6, pady=(6, 0))
        if dl and dl.get("area"):
            self.area.set(dl["area"])
        if dl and dl.get("fee") and dl.get("fee") not in ("0", "0.00"):
            self.fee.insert(0, dl["fee"])
        elif self.options.get("mode") == "flat":
            self.fee.insert(0, self.options.get("flat_fee", ""))
        else:
            self.fill_fee()
        ttk.Label(frame, text="Not taxed. Replaces any delivery fee already in the cart.", foreground=MUTED).grid(
            row=r + 1, column=0, columnspan=2, sticky="w", pady=(8, 0))
        return self.fee

    def fill_fee(self):
        fee = self.areas.get(self.area.get())
        if fee:
            self.fee.delete(0, tk.END)
            self.fee.insert(0, fee)

    def validate(self):
        try:
            self.line = delivery_line(self.fee.get(), self.area.get())
        except ShopError as e:
            messagebox.showerror("Check this", str(e), parent=self)
            return False
        return True

    def apply(self):
        self.result = self.line


class DeliveryOptionsDialog(simpledialog.Dialog):
    """The owner's website delivery options (shared with the phone app and the website)."""
    def __init__(self, master, db: ShopDB):
        self.db = db
        super().__init__(master, title="Website delivery")

    def body(self, frame):
        d = self.db.delivery_options()
        self.mode = tk.StringVar(value=d["mode"])
        for i, (k, text) in enumerate(DELIVERY_MODES.items()):
            ttk.Radiobutton(frame, text=text, value=k, variable=self.mode, command=self.show).grid(
                row=i, column=0, columnspan=2, sticky="w", pady=1)
        n = len(DELIVERY_MODES)
        self.flat_box = ttk.Frame(frame)
        ttk.Label(self.flat_box, text=f"Delivery fee ({CURRENCY})").pack(side="left")
        self.flat = ttk.Entry(self.flat_box, width=10)
        self.flat.pack(side="left", padx=6)
        if d.get("flat_fee") not in (None, "", "0", "0.00"):
            self.flat.insert(0, d["flat_fee"])
        self.flat_box.grid(row=n, column=0, columnspan=2, sticky="w", pady=(8, 0))
        self.areas_box = ttk.Frame(frame)
        ttk.Label(self.areas_box, text='Areas and fees, one per line, like "Osu 20"').pack(anchor="w")
        self.areas = tk.Text(self.areas_box, width=34, height=7, font=(theme.FONT, 10), relief="solid", bd=1)
        self.areas.pack(fill="x")
        self.areas.insert("1.0", "\n".join(f"{a['name']} {a['fee']}" for a in d.get("areas", [])))
        self.areas_box.grid(row=n + 1, column=0, columnspan=2, sticky="w", pady=(8, 0))
        ttk.Label(frame, text="The website shows this within a minute of syncing.", foreground=MUTED).grid(
            row=n + 2, column=0, columnspan=2, sticky="w", pady=(8, 0))
        self.show()

    def show(self):
        (self.flat_box.grid if self.mode.get() == "flat" else self.flat_box.grid_remove)()
        (self.areas_box.grid if self.mode.get() == "areas" else self.areas_box.grid_remove)()

    def validate(self):
        try:
            self.db.set_delivery_options(self.mode.get(), self.flat.get(), self.areas.get("1.0", tk.END))
        except ShopError as e:
            messagebox.showerror("Check this", str(e), parent=self)
            return False
        return True


def delivery_summary(d: dict) -> str:
    if d["mode"] == "areas":
        return ", ".join(f"{a['name']} {money(Decimal(a['fee']))}" for a in d["areas"]) or "A fee for each area"
    if d["mode"] == "flat":
        return f"{DELIVERY_MODES['flat']}: {money(Decimal(d.get('flat_fee') or '0'))}"
    return DELIVERY_MODES[d["mode"]]


class SizeDialog(simpledialog.Dialog):
    """Ask which size of a product to add to the cart."""
    def __init__(self, master, product: Product):
        self.product, self.choice = product, None
        super().__init__(master, title=product.name)

    def body(self, frame):
        ttk.Label(frame, text=f"Which size of {self.product.name}?", font=BIG).pack(anchor="w", pady=(0, 8))
        first = None
        cols = ttk.Frame(frame)
        cols.pack(fill="x")
        per_row = 3 if len(self.product.sizes) > 4 else 2
        for i, (name, price) in enumerate(self.product.sizes):
            b = ttk.Button(cols, text=f"{name}\n{money(price)}", style="Size.TButton",
                           command=lambda n=name: self.pick(n))
            b.grid(row=i // per_row, column=i % per_row, sticky="ew", padx=4, pady=4, ipadx=10, ipady=6)
            first = first or b
        for c in range(per_row):
            cols.columnconfigure(c, weight=1, minsize=150)
        return first

    def pick(self, name):
        self.choice = name
        self.withdraw()
        self.update_idletasks()
        self.cancel()

    def buttonbox(self):
        box = ttk.Frame(self)
        ttk.Button(box, text="Cancel", style="Ghost.TButton", command=self.cancel).pack(pady=(0, 10))
        self.bind("<Escape>", self.cancel)
        box.pack()


class PaymentDialog(simpledialog.Dialog):
    def __init__(self, master, method: str, total: Decimal):
        self.method, self.total = method, total
        super().__init__(master, title=f"Paid by {method}")

    def body(self, frame):
        ttk.Label(frame, text=f"Total to pay: {money(self.total)}", font=BIG).grid(
            row=0, column=0, columnspan=2, pady=(0, 10))
        self.entry = ttk.Entry(frame, width=20)
        self.change = ttk.Label(frame, font=BIG)
        if self.method == "Cash":
            ttk.Label(frame, text=f"Cash given ({CURRENCY})").grid(row=1, column=0, sticky="w")
            self.entry.grid(row=1, column=1, padx=6)
            ttk.Label(frame, text="Change").grid(row=2, column=0, sticky="w", pady=(8, 0))
            self.change.grid(row=2, column=1, sticky="e", pady=(8, 0))
            self.entry.bind("<KeyRelease>", lambda _e: self.update_change())
            ttk.Label(frame, text="Leave blank if they gave the exact amount.").grid(
                row=3, column=0, columnspan=2, sticky="w", pady=(8, 0))
        elif self.method == "MoMo":
            ttk.Label(frame, text="MoMo reference (optional)").grid(row=1, column=0, sticky="w")
            self.entry.grid(row=1, column=1, padx=6)
        else:
            ttk.Label(frame, text="Card reference (optional)").grid(row=1, column=0, sticky="w")
            self.entry.grid(row=1, column=1, padx=6)
        return self.entry

    def update_change(self):
        try:
            given = Decimal(self.entry.get().replace(",", ""))
            diff = given - self.total
            self.change.config(text=money(diff) if diff >= 0 else "Not enough")
        except Exception:
            self.change.config(text="")

    def validate(self):
        if self.method == "Cash" and self.entry.get().strip():
            try:
                given = Decimal(self.entry.get().replace(",", ""))
            except Exception:
                messagebox.showerror("Check this", "Cash given must be a number.", parent=self)
                return False
            if given < self.total:
                messagebox.showerror("Check this", f"Cash given is less than {money(self.total)}.", parent=self)
                return False
        return True

    def apply(self):
        text = self.entry.get().strip()
        self.result = (text or None, "") if self.method == "Cash" else (None, text)


class ReceiptDialog(tk.Toplevel):
    """The receipt on screen, with a Print button. After a sale it prints by itself when the owner
    switched that on for this PC."""
    def __init__(self, master, db: ShopDB, data: dict | None = None, after_sale: bool = False,
                 lines: list | None = None, title: str = ""):
        super().__init__(master)
        self.db = db
        paper = db.get_local("receipt_paper", receipts.DEFAULT_PAPER)
        width = receipts.width_for(paper)
        shop, footer = db.get_setting("shop_name"), db.get_setting("receipt_footer")
        if lines is None:
            sale = data["sale"]
            lines = receipts.sale_receipt(data, shop, footer, width)
            title = title or f"Receipt for sale {sale['id']}"
        self.lines = lines
        self.title(title or "Receipt")
        self.transient(master)
        self.configure(bg=theme.BACKDROP)
        paper_box = tk.Frame(self, bg=WHITE, highlightthickness=1, highlightbackground=theme.LINE, padx=14, pady=12)
        paper_box.pack(padx=16, pady=(16, 8))
        text = tk.Text(paper_box, width=max(width, 32), height=min(30, len(lines) + 1), font=(theme.MONO, 11),
                       bg=WHITE, fg=theme.INK, relief="flat", highlightthickness=0)
        text.insert("1.0", "\n".join(lines))
        text.config(state="disabled")
        text.pack()
        if data is not None:
            sale = data["sale"]
            owed = Decimal(str(sale.get("owed") or "0"))
            if owed:
                ttk.Label(self, text=f"{sale['customer']} owes {money(owed)}", font=BIG, foreground=PINK_DARK,
                          background=theme.BACKDROP).pack()
            elif sale["payment"] == "Cash" and sale["change_given"] and after_sale:
                ttk.Label(self, text=f"Give change: {money(Decimal(sale['change_given']))}", font=BIG,
                          background=theme.BACKDROP).pack()
        self.note = ttk.Label(self, text="", foreground=MUTED, background=theme.BACKDROP)
        self.note.pack()
        btns = tk.Frame(self, bg=theme.BACKDROP)
        btns.pack(pady=(4, 14))
        ttk.Button(btns, text="Print receipt", style="Ghost.TButton", command=self.print).pack(side="left", padx=4)
        ttk.Button(btns, text="Next customer" if after_sale else "Close", style="Pink.TButton",
                   command=self.destroy).pack(side="left", padx=4)
        self.bind("<Return>", lambda _e: self.destroy())
        self.bind("<Escape>", lambda _e: self.destroy())
        theme.set_icon(self)
        self.grab_set()
        self.focus_set()
        if after_sale and db.get_local("auto_print") == "1":
            self.after(200, self.print)

    def print(self):
        try:
            receipts.print_lines(self.lines)
            self.note.config(text="Sent to the printer.")
        except ShopError as e:
            messagebox.showerror("Couldn't print", str(e), parent=self)


def payment_split(rep: dict) -> str:
    """The daily-close box: money taken by each method (sales and debts paid back), then credit."""
    lines = [f"{m:<10}{money(v):>14}" for m, v in rep["by_payment"].items()]
    extra = [(label, rep.get(key)) for label, key in (("Repaid *", "repaid"), ("Owed", "on_credit"),
                                                       ("Discounts", "discounts")) if rep.get(key)]
    if extra:
        lines.append("-" * 24)
        lines += [f"{label:<10}{money(v):>14}" for label, v in extra]
    if rep.get("repaid"):
        lines.append("* debts paid back, already\n  in the money taken above")
    return "\n".join(lines)


class CreditDialog(simpledialog.Dialog):
    """Selling on credit: who the customer is, what they pay now (maybe nothing) and how."""
    def __init__(self, master, db: ShopDB, total: Decimal, known: dict):
        self.db, self.total, self.known = db, total, known
        super().__init__(master, title="Customer will pay later")

    def body(self, frame):
        ttk.Label(frame, text=f"Total: {money(self.total)}", font=BIG).grid(row=0, column=0, columnspan=2,
                                                                            sticky="w", pady=(0, 10))
        self.people = {p["customer"]: p for p in self.db.debtors(include_paid=True)}
        ttk.Label(frame, text="Customer's name").grid(row=1, column=0, sticky="w")
        self.name = ttk.Combobox(frame, width=26, values=sorted(self.people, key=str.lower))
        self.name.grid(row=1, column=1, sticky="w", padx=6, pady=3)
        self.name.bind("<<ComboboxSelected>>", lambda _e: self.fill_phone())
        ttk.Label(frame, text="Phone (optional)").grid(row=2, column=0, sticky="w")
        self.phone = ttk.Entry(frame, width=18)
        self.phone.grid(row=2, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text=f"Paying now ({CURRENCY})").grid(row=3, column=0, sticky="w")
        self.paid = ttk.Entry(frame, width=12)
        self.paid.grid(row=3, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="Paying now by").grid(row=4, column=0, sticky="w")
        self.method = ttk.Combobox(frame, values=list(PAYMENT_METHODS), state="readonly", width=10)
        self.method.set(PAYMENT_METHODS[0])
        self.method.grid(row=4, column=1, sticky="w", padx=6, pady=3)
        self.owes = ttk.Label(frame, font=BIG, foreground=PINK_DARK)
        self.owes.grid(row=5, column=0, columnspan=2, sticky="w", pady=(10, 0))
        self.before = ttk.Label(frame, foreground=MUTED)
        self.before.grid(row=6, column=0, columnspan=2, sticky="w")
        for w in (self.paid, self.name, self.phone):
            w.bind("<KeyRelease>", lambda _e: self.update_owes())
        if self.known.get("name"):
            self.name.set(self.known["name"])
            self.phone.insert(0, self.known.get("phone", ""))
        self.update_owes()
        return self.name

    def fill_phone(self):
        p = self.people.get(self.name.get())
        if p and not self.phone.get().strip():
            self.phone.insert(0, p["phone"])
        self.update_owes()

    def _paid(self) -> Decimal:
        text = self.paid.get().strip()
        return parse_money(text, "Paying now") if text else Decimal("0.00")

    def update_owes(self):
        try:
            self.owes.config(text=f"Will owe {money(self.total - self._paid())}")
        except ShopError:
            self.owes.config(text="")
        from .db import customer_key
        key = customer_key(self.name.get(), self.phone.get())
        p = next((p for p in self.people.values() if p["key"] == key and p["balance"] > 0), None)
        self.before.config(text=f"Already owes {money(p['balance'])} from before." if p else "")

    def validate(self):
        try:
            if not self.name.get().strip():
                raise ShopError("Type the customer's name, so you know who owes.")
            if self._paid() >= self.total:
                raise ShopError("They are paying it all, so nothing is owed. Use Paid by Cash, MoMo or Card.")
        except ShopError as e:
            messagebox.showerror("Check this", str(e), parent=self)
            return False
        return True

    def apply(self):
        self.result = (self.name.get().strip(), self.phone.get().strip(), self.paid.get().strip(), self.method.get())


class DebtPaymentDialog(simpledialog.Dialog):
    def __init__(self, master, person: dict):
        self.person = person
        super().__init__(master, title=f"Payment from {person['customer']}")

    def body(self, frame):
        ttk.Label(frame, text=f"{self.person['customer']} owes {money(self.person['balance'])}", font=BIG).grid(
            row=0, column=0, columnspan=2, sticky="w", pady=(0, 10))
        ttk.Label(frame, text=f"Amount paid ({CURRENCY})").grid(row=1, column=0, sticky="w")
        self.amount = ttk.Entry(frame, width=12)
        self.amount.insert(0, str(self.person["balance"]))
        self.amount.grid(row=1, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="Paid by").grid(row=2, column=0, sticky="w")
        self.method = ttk.Combobox(frame, values=list(PAYMENT_METHODS), state="readonly", width=10)
        self.method.set(PAYMENT_METHODS[0])
        self.method.grid(row=2, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="Note (optional)").grid(row=3, column=0, sticky="w")
        self.note = ttk.Entry(frame, width=28)
        self.note.grid(row=3, column=1, sticky="w", padx=6, pady=3)
        self.amount.select_range(0, tk.END)
        return self.amount

    def validate(self):
        try:
            value = parse_money(self.amount.get(), "The amount paid")
            if value <= 0 or value > self.person["balance"]:
                raise ShopError(f"Type an amount up to {money(self.person['balance'])}.")
        except ShopError as e:
            messagebox.showerror("Check this", str(e), parent=self)
            return False
        return True

    def apply(self):
        self.result = (self.amount.get().strip(), self.method.get(), self.note.get().strip())


# ---------------------------------------------------------------- decor and picnic bookings
def _day_label(iso: str) -> str:
    try:
        return date.fromisoformat(str(iso)).strftime("%a %d %b %Y")
    except ValueError:
        return str(iso)


def _fee(t: dict) -> str:
    price = money(Decimal(str(t.get("price") or "0")))
    return ("from " if t.get("from") else "") + price


def booking_card(parent, b: dict, wrap: int, db: ShopDB) -> tk.Frame:
    """A booking as a Lamat card. Colours set by hand (Mac dark mode)."""
    c = b.get("customer", {}) or {}
    body = tk.Frame(parent, bg=WHITE, padx=16, pady=12)
    when = _day_label(b.get("date", "")) + (f" at {b['time']}" if b.get("time") else "")
    tk.Label(body, text=when, bg=WHITE, fg=theme.INK, font=(theme.HEAD, 13, "bold"), wraplength=wrap,
             justify="left").pack(anchor="w")
    chips = tk.Frame(body, bg=WHITE)
    chips.pack(anchor="w", pady=(6, 6))
    status = b.get("status", "new")
    colours = {"new": (theme.PINK, WHITE), "confirmed": (theme.BLUE_LIGHT, theme.HEADER),
               "completed": ("#E3F4E8", "#1E7A3C"), "cancelled": ("#EEE8EE", MUTED)}
    _chip(chips, BOOKING_STATUSES.get(status, status), *colours.get(status, colours["new"]))
    if b.get("group"):
        _chip(chips, b["group"], theme.PINK_LIGHT, PINK_DARK)
    src = {"website": "From the website", "phone": "Taken on a phone", "pc": "Taken in the shop"}.get(b.get("source"))
    if src:
        _chip(chips, src, theme.BACKDROP, MUTED)

    def line(label, value, link=None):
        if not value:
            return
        row = tk.Frame(body, bg=WHITE)
        row.pack(fill="x", pady=1)
        tk.Label(row, text=label, bg=WHITE, fg=MUTED, font=(theme.FONT, 9), width=9, anchor="w").pack(side="left")
        lbl = tk.Label(row, text=value, bg=WHITE, fg=theme.BLUE if link else theme.INK, font=(theme.FONT, 10),
                       wraplength=wrap - 80, justify="left", cursor="hand2" if link else "")
        lbl.pack(side="left", anchor="w")
        if link:
            import webbrowser
            lbl.bind("<Button-1>", lambda _e: webbrowser.open(link))

    line("Customer", c.get("name", ""))
    line("Phone", c.get("phone", ""))
    line("Where", b.get("location", ""))
    line("Landmark", b.get("landmark", ""))
    if str(b.get("map", "")).startswith("https://"):
        line("Map", "Open in Google Maps", b["map"])
    line("Guests", str(b.get("guests") or ""))
    box = tk.Frame(body, bg=theme.BACKDROP, padx=10, pady=8)
    box.pack(fill="x", pady=(8, 0))
    box.columnconfigure(0, weight=1)
    price = Decimal(str(b.get("price") or "0"))
    deposit = Decimal(str(b.get("deposit") or "0"))
    paid = db.booking_paid(b)
    rows = [("Price" + (" (from)" if b.get("from") else ""), money(price)), ("Booking fee", money(deposit))]
    if b.get("deposit_paid"):
        rows.append((f"Fee paid ({b.get('deposit_method', '')})", money(Decimal(str(b.get("deposit_amount") or deposit)))))
    if b.get("balance_sale_uid"):
        rows.append((f"Balance paid ({b.get('balance_method', '')})".replace(" ()", ""),
                     money(Decimal(str(b.get("balance_amount") or "0")))))
    for r, (k, v) in enumerate(rows):
        tk.Label(box, text=k, bg=theme.BACKDROP, fg=theme.INK, font=(theme.FONT, 10)).grid(row=r, column=0, sticky="w")
        tk.Label(box, text=v, bg=theme.BACKDROP, fg=theme.INK, font=(theme.FONT, 10)).grid(row=r, column=1, sticky="e")
    tot = tk.Frame(body, bg=WHITE)
    tot.pack(fill="x", pady=(8, 0))
    left = max(Decimal("0.00"), price - paid)
    done = bool(b.get("balance_sale_uid"))
    tk.Label(tot, text="Paid in full" if done else "Still to pay", bg=WHITE, fg=PINK_DARK,
             font=(theme.HEAD, 12, "bold")).pack(side="left")
    tk.Label(tot, text=money(paid) if done else money(left), bg=WHITE, fg=PINK_DARK,
             font=(theme.HEAD, 14, "bold")).pack(side="right")
    if c.get("note"):
        tk.Label(body, text=f"“{c['note']}”", bg=WHITE, fg=MUTED, font=(theme.FONT, 9, "italic"),
                 wraplength=wrap, justify="left").pack(anchor="w", pady=(6, 0))
    if b.get("handled_by"):
        tk.Label(body, text=f"Last updated by {b['handled_by']} · {str(b.get('handled_at', '')).replace('T', ' ')[:16]}",
                 bg=WHITE, fg=MUTED, font=(theme.FONT, 8)).pack(anchor="w", pady=(6, 0))
    return body


class BookingsTab(ttk.Frame):
    """Decor and picnic bookings: from the website, the phone app or taken here."""
    def __init__(self, master, app: ShopApp, main: "MainScreen"):
        super().__init__(master, padding=8)
        self.app, self.main = app, main
        line = ttk.Frame(self)
        line.pack(fill="x", pady=(0, 6))
        self.headline = ttk.Label(line, font=BIG, foreground=BLUE_DARK)
        self.headline.pack(side="left")
        ttk.Button(line, text="+ New booking", style="Pink.TButton", command=self.new_booking).pack(side="right")
        if app.user.is_owner:
            ttk.Button(line, text="Setups and prices…", style="Ghost.TButton",
                       command=lambda: main.tabs.select(main.setups)).pack(side="right", padx=6)
        self.show_all = tk.BooleanVar(value=False)
        ttk.Checkbutton(line, text="Show past, done and cancelled", variable=self.show_all,
                        command=self.refresh).pack(side="right", padx=12)

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True)
        body.columnconfigure(0, weight=1)
        body.rowconfigure(0, weight=1)
        self.table = ttk.Treeview(body, columns=("day", "time", "setup", "customer", "phone", "paid", "status"),
                                  show="headings")
        for c, t, w, a in (("day", "Day", 110, "w"), ("time", "Time", 56, "w"), ("setup", "Setup", 190, "w"),
                           ("customer", "Customer", 120, "w"), ("phone", "Phone", 100, "w"),
                           ("paid", "Paid", 130, "e"), ("status", "Status", 80, "w")):
            self.table.heading(c, text=t, anchor=a)
            self.table.column(c, width=w, minwidth=50, anchor=a, stretch=True)
        self.table.grid(row=0, column=0, sticky="nsew")
        self.table.tag_configure("new", background=theme.PINK_LIGHT)
        self.table.tag_configure("off", foreground=MUTED)
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_detail())
        side = ttk.LabelFrame(body, text="Booking", padding=10)
        side.grid(row=0, column=1, sticky="nsew", padx=(8, 0))
        self.W = 300
        self.btns = ttk.Frame(side)
        self.btns.pack(side="bottom", fill="x", pady=(8, 0))
        self.detail = tk.Frame(side, bg=WHITE, width=self.W)
        self.detail.pack(fill="both", expand=True)
        self.refresh()

    def refresh(self):
        db = self.app.db
        upcoming = db.list_bookings(upcoming_only=True)
        shown = db.list_bookings() if self.show_all.get() else upcoming
        n = len(upcoming)
        self.headline.config(text=f"{n} upcoming booking{'' if n == 1 else 's'}" if n else "No upcoming bookings")
        keep = self.table.selection()
        self.table.delete(*self.table.get_children())
        for b in shown:
            c = b.get("customer", {}) or {}
            paid = db.booking_paid(b)
            status = b.get("status", "new")
            paid_txt = "Paid in full" if b.get("balance_sale_uid") else \
                f"{money(paid)} paid" if paid else "Nothing yet"
            try:
                day = date.fromisoformat(str(b.get("date"))).strftime("%a %d %b")
            except ValueError:
                day = str(b.get("date", ""))
            tags = ("new",) if status == "new" else ("off",) if status in ("completed", "cancelled") else ()
            self.table.insert("", tk.END, iid=b["uid"], tags=tags, values=(
                day, b.get("time", ""), b.get("setup", ""), c.get("name", ""), c.get("phone", ""), paid_txt,
                BOOKING_STATUSES.get(status, status)))
        for iid in keep:
            if self.table.exists(iid):
                self.table.selection_set(iid)
        self.show_detail()
        self.main.update_orders_title()

    def selected(self):
        sel = self.table.selection()
        return self.app.db.get_booking(sel[0]) if sel else None

    def show_detail(self):
        for w in list(self.btns.winfo_children()) + list(self.detail.winfo_children()):
            w.destroy()
        b = self.selected()
        if b is None:
            tk.Label(self.detail, text="Click a booking to see the details, take the booking fee or the balance.",
                     bg=WHITE, fg=MUTED, font=(theme.FONT, 10), wraplength=self.W - 20, justify="left").pack(
                anchor="w", padx=16, pady=16)
            return
        head = tk.Frame(self.detail, bg=theme.HEADER, padx=16, pady=10)
        head.pack(fill="x")
        tk.Label(head, text=b.get("setup", "Booking"), bg=theme.HEADER, fg=WHITE, font=(theme.HEAD, 12, "bold"),
                 wraplength=self.W - 30, justify="left").pack(anchor="w")
        tk.Label(head, text=f"{b.get('reference', '')} · booked {_short_time(b.get('created_at', ''))}",
                 bg=theme.HEADER, fg=theme.HEADER_TEXT, font=(theme.FONT, 9)).pack(anchor="w")
        booking_card(self.detail, b, self.W - 40, self.app.db).pack(fill="x")
        status = b.get("status", "new")
        if status == "cancelled":
            return
        if not b.get("deposit_paid") and not b.get("balance_sale_uid") and Decimal(str(b.get("deposit") or "0")) > 0:
            ttk.Button(self.btns, text=f"Take booking fee ({money(Decimal(str(b.get('deposit'))))})", style="Pink.TButton",
                       command=lambda: self.pay(b, "deposit")).pack(fill="x")
        elif not b.get("balance_sale_uid"):
            ttk.Button(self.btns, text="Take the balance", style="Pink.TButton",
                       command=lambda: self.pay(b, "balance")).pack(fill="x")
        row = ttk.Frame(self.btns)
        row.pack(fill="x", pady=(6, 0))
        if status == "new":
            ttk.Button(row, text="Confirm", style="Tool.TButton",
                       command=lambda: self.set_status(b, "confirmed")).pack(side="left", fill="x", expand=True)
        if status != "completed":
            ttk.Button(row, text="Mark done", style="Tool.TButton",
                       command=lambda: self.set_status(b, "completed")).pack(side="left", fill="x", expand=True, padx=4)
            ttk.Button(row, text="Cancel booking", style="Tool.TButton",
                       command=lambda: self.set_status(b, "cancelled")).pack(side="left", fill="x", expand=True)

    def set_status(self, b, status):
        if status == "cancelled":
            paid = self.app.db.booking_paid(b)
            msg = "Cancel this booking?"
            if paid:
                msg += f"\n\nThe customer has paid {money(paid)}. Refund them as you agreed; the payment stays in the sales."
            if not messagebox.askyesno("Cancel booking", msg, parent=self):
                return
        if status == "completed" and not b.get("balance_sale_uid") and not messagebox.askyesno(
                "Mark done", "The balance hasn't been taken in the app yet. Mark this booking done anyway?", parent=self):
            return
        self.app.db.set_booking_status(b["uid"], status, self.app.user)
        self.app.request_sync()
        self.refresh()

    def pay(self, b, part):
        price, paid = Decimal(str(b.get("price") or "0")), self.app.db.booking_paid(b)
        suggest = Decimal(str(b.get("deposit") or "0")) if part == "deposit" else max(Decimal("0.00"), price - paid)
        dialog = BookingPayDialog(self, b, part, suggest)
        if dialog.result is None:
            return
        amount, method, given, ref = dialog.result
        sale_id = self.app.db.pay_booking(b["uid"], self.app.user, part, amount, method, given, ref)
        self.app.request_sync()
        self.refresh()
        ReceiptDialog(self, self.app.db, self.app.db.get_sale(sale_id), after_sale=True)

    def new_booking(self):
        if not self.app.db.setups(include_hidden=False):
            raise ShopError("There are no setups yet. The owner can add them with 'Setups and prices'.")
        dialog = NewBookingDialog(self, self.app.db)
        if dialog.result is None:
            return
        b = self.app.db.add_booking(self.app.user, **dialog.result)
        self.app.request_sync()
        self.show_all.set(False)
        self.refresh()
        if self.table.exists(b["uid"]):
            self.table.selection_set(b["uid"])
            self.table.see(b["uid"])
        if Decimal(str(b.get("deposit") or "0")) > 0 and messagebox.askyesno(
                "Booking saved", f"Booking {b['reference']} saved.\n\nTake the booking fee of "
                f"{money(Decimal(str(b['deposit'])))} now?", parent=self):
            self.pay(self.app.db.get_booking(b["uid"]), "deposit")


class BookingPayDialog(simpledialog.Dialog):
    def __init__(self, master, b: dict, part: str, suggest: Decimal):
        self.b, self.part, self.suggest = b, part, suggest
        super().__init__(master, title="Booking fee" if part == "deposit" else "Balance")

    def body(self, frame):
        what = "Booking fee" if self.part == "deposit" else "Balance"
        ttk.Label(frame, text=f"{what} for {self.b.get('setup', '')}", font=BIG).grid(
            row=0, column=0, columnspan=2, sticky="w", pady=(0, 2))
        ttk.Label(frame, text=f"{self.b.get('customer', {}).get('name', '')} · {_day_label(self.b.get('date', ''))}",
                  foreground=MUTED).grid(row=1, column=0, columnspan=2, sticky="w", pady=(0, 10))
        ttk.Label(frame, text=f"Amount ({CURRENCY})").grid(row=2, column=0, sticky="w")
        self.amount = ttk.Entry(frame, width=12)
        self.amount.insert(0, str(self.suggest))
        self.amount.grid(row=2, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="Paid by").grid(row=3, column=0, sticky="w")
        self.method = ttk.Combobox(frame, values=list(PAYMENT_METHODS), state="readonly", width=10)
        self.method.set("MoMo")
        self.method.grid(row=3, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="Cash given (if cash)").grid(row=4, column=0, sticky="w")
        self.given = ttk.Entry(frame, width=12)
        self.given.grid(row=4, column=1, sticky="w", padx=6, pady=3)
        ttk.Label(frame, text="MoMo or card reference").grid(row=5, column=0, sticky="w")
        self.ref = ttk.Entry(frame, width=20)
        self.ref.grid(row=5, column=1, sticky="w", padx=6, pady=3)
        if self.part == "balance" and self.b.get("from"):
            ttk.Label(frame, text="The price was a 'from' price: type the final amount agreed.",
                      foreground=PINK_DARK).grid(row=6, column=0, columnspan=2, sticky="w", pady=(6, 0))
        self.amount.select_range(0, tk.END)
        return self.amount

    def validate(self):
        try:
            value = parse_money(self.amount.get(), "The amount")
            if value <= 0:
                raise ShopError("Type the amount they are paying.")
            if self.method.get() == "Cash" and self.given.get().strip() and \
                    parse_money(self.given.get(), "Cash given") < value:
                raise ShopError("Cash given is less than the amount.")
        except ShopError as e:
            messagebox.showerror("Check this", str(e), parent=self)
            return False
        return True

    def apply(self):
        method = self.method.get()
        self.result = (self.amount.get().strip(), method, self.given.get().strip() or None if method == "Cash" else None,
                       self.ref.get().strip() if method != "Cash" else "")


class NewBookingDialog(simpledialog.Dialog):
    DAYS = 120

    def __init__(self, master, db: ShopDB):
        self.db = db
        super().__init__(master, title="New booking")

    def body(self, frame):
        self.types = {t["name"]: t for t in self.db.setups(include_hidden=False)}
        r = 0

        def label(text):
            nonlocal r
            ttk.Label(frame, text=text).grid(row=r, column=0, sticky="w", pady=3)
            r += 1
            return r - 1

        row = label("Setup")
        self.setup = ttk.Combobox(frame, values=list(self.types), state="readonly", width=34)
        self.setup.grid(row=row, column=1, sticky="w", padx=6)
        self.setup.bind("<<ComboboxSelected>>", lambda _e: self.show_setup())
        self.info = ttk.Label(frame, foreground=PINK_DARK)
        self.info.grid(row=r, column=1, sticky="w", padx=6)
        r += 1
        row = label("Day")
        today = date.today()
        self.days = [(today + timedelta(days=i)) for i in range(self.DAYS)]
        names = [("Today · " if i == 0 else "Tomorrow · " if i == 1 else "") + d.strftime("%a %d %b %Y")
                 for i, d in enumerate(self.days)]
        self.day = ttk.Combobox(frame, values=names, state="readonly", width=24, height=14)
        self.day.grid(row=row, column=1, sticky="w", padx=6)
        row = label("Time")
        self.time = ttk.Entry(frame, width=8)
        self.time.grid(row=row, column=1, sticky="w", padx=6)
        ttk.Label(frame, text="like 14:30", foreground=MUTED).grid(row=row, column=1, sticky="w", padx=(110, 0))
        self.fields = {}
        for key, text, w in (("name", "Customer's name", 28), ("phone", "Phone", 18), ("location", "Where", 34),
                             ("guests", "Guests", 6), ("note", "Note", 34), ("price", f"Agreed price ({CURRENCY})", 10)):
            row = label(text)
            e = ttk.Entry(frame, width=w)
            e.grid(row=row, column=1, sticky="w", padx=6)
            self.fields[key] = e
        ttk.Label(frame, text="Leave the price empty to use the setup's price.", foreground=MUTED).grid(
            row=r, column=1, sticky="w", padx=6)
        if self.types:
            self.setup.current(0)
            self.show_setup()
        return self.setup

    def show_setup(self):
        t = self.types.get(self.setup.get())
        if t:
            self.info.config(text=f"{_fee(t)} · booking fee {money(Decimal(str(t.get('deposit') or '0')))}")

    def validate(self):
        if self.day.current() < 0:
            messagebox.showerror("Check this", "Pick the day of the booking.", parent=self)
            return False
        return True

    def apply(self):
        f = {k: e.get().strip() for k, e in self.fields.items()}
        self.result = dict(setup=self.setup.get(), day=self.days[self.day.current()].isoformat(), time=self.time.get(),
                           **f)


class SetupsTab(ttk.Frame):
    """Owner only: the decor and picnic setups, like the Products screen. Shared with the website's booking
    page and the phone app: name, type, price ('from' prices too), booking fee, what's included and a photo."""
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        self.index: int | None = None
        form = ttk.LabelFrame(self, text="Add or edit a setup", padding=8)
        form.pack(fill="x")
        self.name, self.price, self.fee = ttk.Entry(form, width=34), ttk.Entry(form, width=10), ttk.Entry(form, width=10)
        self.group = ttk.Combobox(form, values=["Decor", "Picnic"], width=10)
        self.desc = ttk.Entry(form, width=80)
        self.from_price, self.hidden = tk.BooleanVar(), tk.BooleanVar()
        ttk.Label(form, text="Name").grid(row=0, column=0, sticky="w")
        self.name.grid(row=0, column=1, columnspan=3, sticky="w", padx=6, pady=3)
        ttk.Label(form, text="Type").grid(row=0, column=4, sticky="e", padx=(10, 0))
        self.group.grid(row=0, column=5, sticky="w", padx=6)
        ttk.Checkbutton(form, text="Hidden from the website", variable=self.hidden).grid(row=0, column=6, sticky="w",
                                                                                     padx=10)
        ttk.Label(form, text=f"Price ({CURRENCY})").grid(row=1, column=0, sticky="w")
        self.price.grid(row=1, column=1, sticky="w", padx=6, pady=3)
        ttk.Checkbutton(form, text="Show as a 'from' price", variable=self.from_price).grid(row=1, column=2,
                                                                                         sticky="w")
        ttk.Label(form, text=f"Booking fee ({CURRENCY})").grid(row=1, column=3, sticky="e", padx=(10, 0))
        self.fee.grid(row=1, column=4, sticky="w", padx=6)
        ttk.Label(form, text="Paid to secure the date", foreground=MUTED).grid(row=1, column=5, columnspan=2,
                                                                                sticky="w")
        ttk.Label(form, text="What's included").grid(row=2, column=0, sticky="w")
        self.desc.grid(row=2, column=1, columnspan=6, sticky="we", padx=6, pady=3)
        for w in (self.name, self.price, self.fee, self.desc):
            w.bind("<Return>", lambda _e: self.save())
        buttons = ttk.Frame(form)
        buttons.grid(row=3, column=0, columnspan=8, sticky="e", pady=(8, 0))
        ttk.Button(buttons, text="Cancel", style="Ghost.TButton", command=self.clear).pack(side="right", padx=(4, 0))
        self.delete_btn = ttk.Button(buttons, text="Delete selected setup", style="Ghost.TButton", command=self.remove)
        self.delete_btn.pack(side="right", padx=(0, 16))
        self.save_btn = ttk.Button(buttons, text="Add setup", style="Pink.TButton", command=self.save)
        self.save_btn.pack(side="right", before=self.delete_btn)
        form.columnconfigure(7, weight=1)

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True, pady=8)
        self.table = ttk.Treeview(body, columns=("name", "group", "price", "fee", "photo", "hidden"), show="headings")
        for c, t, w, a in (("name", "Setup", 260, "w"), ("group", "Type", 80, "w"), ("price", "Price", 120, "e"),
                           ("fee", "Booking fee", 100, "e"), ("photo", "Photo", 60, "w"), ("hidden", "Hidden", 60, "w")):
            self.table.heading(c, text=t, anchor=a)
            self.table.column(c, width=w, anchor=a)
        self.table.pack(side="left", fill="both", expand=True)
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_photo())
        self.table.bind("<Double-1>", lambda _e: self.load())

        side = ttk.LabelFrame(body, text="Setup photo", padding=8)
        side.pack(side="right", fill="y", padx=(8, 0))
        self.PHOTO = 210
        self.photo_box = tk.Canvas(side, width=self.PHOTO, height=int(self.PHOTO * 0.75), bg=theme.BLUE_LIGHT,
                                   highlightthickness=0)
        self.photo_box.pack()
        self.photo_name = ttk.Label(side, text="", font=(theme.HEAD, 11, "bold"), wraplength=self.PHOTO)
        self.photo_name.pack(anchor="w", pady=(6, 2))
        self.choose_btn = ttk.Button(side, text="Choose photo…", style="Pink.TButton", command=self.choose_photo)
        self.choose_btn.pack(fill="x", pady=(4, 2))
        self.remove_photo_btn = ttk.Button(side, text="Remove photo", style="Ghost.TButton", command=self.remove_photo)
        self.remove_photo_btn.pack(fill="x")
        ttk.Label(side, text="Photos show on your website's booking page and in the phone app. Needs Online sharing.",
                  wraplength=self.PHOTO, foreground=MUTED, justify="left").pack(anchor="w", pady=(8, 0))
        ttk.Label(self, text="Click a setup to see or change its photo. Double-click to change its name, price or "
                             "booking fee. Hide setups you're not offering for now.", foreground=MUTED).pack(anchor="w")
        self.busy = False
        self.refresh()
        self.clear()

    def refresh(self, keep: int | None = None):
        if keep is None:
            sel = self.table.selection()
            keep = int(sel[0]) if sel else None
        self.setups = self.app.db.setups()
        self.table.delete(*self.table.get_children())
        for i, t in enumerate(self.setups):
            self.table.insert("", tk.END, iid=str(i), values=(
                t["name"], t.get("group", ""), _fee(t), money(Decimal(str(t.get("deposit") or "0"))),
                "Yes" if t.get("photo_url") else "", "Yes" if t.get("hidden") else ""))
        if keep is not None and keep < len(self.setups):
            self.table.selection_set(str(keep))
            self.table.see(str(keep))
        self.show_photo()

    def selected(self) -> int | None:
        sel = self.table.selection()
        return int(sel[0]) if sel else None

    def show_photo(self, message: str = ""):
        c, w, h = self.photo_box, self.PHOTO, int(self.PHOTO * 0.75)
        c.delete("all")
        i = self.selected()
        t = self.setups[i] if i is not None and i < len(self.setups) else None
        self.photo_name.config(text=t["name"] if t else "")
        on = "!disabled" if t and not self.busy else "disabled"
        for b in (self.choose_btn, self.delete_btn):
            b.state([on])
        self.remove_photo_btn.state([on if t and t.get("photo_url") else "disabled"])
        if t:
            self.choose_btn.config(text="Change photo…" if t.get("photo_url") else "Choose photo…")
        url = t.get("photo_url", "") if t else ""
        path = photo_cache_path(self.app.db.path, url) if url else None
        if path is not None and path.exists() and not message:
            try:
                from PIL import Image, ImageOps, ImageTk
                with Image.open(path) as im:
                    self._img = ImageTk.PhotoImage(ImageOps.fit(im.convert("RGB"), (w, h)))
                c.create_image(0, 0, image=self._img, anchor="nw")
                return
            except Exception:
                pass
        elif url and not message:
            self.app.photo(url, 1, when_ready=lambda: self.winfo_exists() and self.show_photo())
        text = message or ("Pick a setup on the left" if t is None else "Loading photo…" if url else "No photo yet")
        c.create_text(w / 2, h / 2, text=text, fill=MUTED, font=(theme.FONT, 10), width=w - 30, justify="center")

    def choose_photo(self):
        i = self.selected()
        if i is None or self.busy:
            return
        t = self.setups[i]
        path = filedialog.askopenfilename(parent=self, title=f"Photo for {t['name']}",
                                          filetypes=[("Pictures", "*.jpg *.jpeg *.png *.webp *.bmp *.gif"),
                                                     ("All files", "*.*")])
        if not path:
            return
        key, db_path, session = self.app.db.get_local("device_key"), self.app.db.path, online.owner_session(self.app.db)

        def work():
            url, store_path = online.upload_setup_photo(key, session, path)
            cache = photo_cache_path(db_path, url)
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(prepare_photo(path))
            return url, store_path

        def done(got):
            self.busy = False
            old = self.app.db.set_setup_photo(i, *got)
            self.app.request_sync()
            if old:
                self.app.in_background(lambda: online.delete_setup_photo(key, session, old), lambda _r: None)
            self.refresh(keep=i)

        def failed(e):
            self.busy = False
            self.show_photo()
            messagebox.showerror("Photo not saved", str(e), parent=self)

        self.busy = True
        self.show_photo("Saving photo…")
        self.app.in_background(work, done, failed)

    def remove_photo(self):
        i = self.selected()
        if i is None or self.busy or not messagebox.askyesno(
                "Remove photo", f"Remove the photo of {self.setups[i]['name']}?", parent=self):
            return
        old = self.app.db.set_setup_photo(i, "", "")
        self._tidy(old)
        self.refresh(keep=i)

    def _tidy(self, old_path: str):
        self.app.request_sync()
        if old_path:
            key, session = self.app.db.get_local("device_key"), online.owner_session(self.app.db)
            self.app.in_background(lambda: online.delete_setup_photo(key, session, old_path), lambda _r: None)

    def clear(self):
        self.index = None
        for e in (self.name, self.price, self.fee, self.desc):
            e.delete(0, tk.END)
        self.group.set("Decor")
        self.from_price.set(False)
        self.hidden.set(False)
        self.save_btn.config(text="Add setup")
        self.name.focus_set()

    def load(self):
        i = self.selected()
        if i is None:
            return
        self.clear()
        self.index = i
        t = self.setups[i]
        for e, v in ((self.name, t["name"]), (self.price, t.get("price", "")), (self.fee, t.get("deposit", "")),
                     (self.desc, t.get("desc", ""))):
            e.insert(0, str(v or ""))
        self.group.set(t.get("group", "Decor"))
        self.from_price.set(bool(t.get("from")))
        self.hidden.set(bool(t.get("hidden")))
        self.save_btn.config(text="Save changes")

    def save(self):
        self.app.db.save_setup(self.index, self.name.get(), self.group.get(), self.price.get(),
                               self.from_price.get(), self.fee.get(), self.desc.get(), self.hidden.get())
        self.app.request_sync()
        keep = self.index if self.index is not None else len(self.app.db.setups()) - 1
        self.clear()
        self.refresh(keep=keep)

    def remove(self):
        i = self.selected()
        if i is None:
            return
        name = self.setups[i]["name"]
        if messagebox.askyesno("Delete setup", f"Delete {name}? Bookings already made keep it.\n\n"
                                               "To stop showing it for a while, tick 'Hidden from the website' "
                                               "instead.", parent=self):
            self._tidy(self.app.db.remove_setup(i))
            self.clear()
            self.refresh()


class BookingPopup(tk.Toplevel):
    """A card in the corner when a booking arrives from the website."""
    WIDTH = 360

    def __init__(self, app, bookings: list, on_open):
        super().__init__(app)
        self.title("New booking")
        self.configure(bg=theme.HEADER, padx=2, pady=2)
        self.resizable(False, False)
        self.attributes("-topmost", True)
        theme.set_icon(self)
        head = tk.Frame(self, bg=theme.HEADER, padx=16, pady=10)
        head.pack(fill="x")
        tk.Label(head, text="🎈", bg=theme.HEADER, fg=WHITE, font=(theme.FONT, 18)).pack(side="left")
        tk.Label(head, text="New booking" if len(bookings) == 1 else f"{len(bookings)} new bookings", bg=theme.HEADER,
                 fg=WHITE, font=(theme.HEAD, 14, "bold")).pack(side="left", padx=10)
        body = tk.Frame(self, bg=WHITE, padx=16, pady=10)
        body.pack(fill="x")
        for b in bookings[:4]:
            c = b.get("customer", {}) or {}
            tk.Label(body, text=b.get("setup", ""), bg=WHITE, fg=theme.INK, font=(theme.HEAD, 11, "bold"),
                     wraplength=self.WIDTH - 40, justify="left").pack(anchor="w")
            tk.Label(body, text=f"{_day_label(b.get('date', ''))} {b.get('time', '')} · {c.get('name', '')}",
                     bg=WHITE, fg=MUTED, font=(theme.FONT, 9)).pack(anchor="w", pady=(0, 6))
        btns = tk.Frame(self, bg=WHITE, padx=16, pady=10)
        btns.pack(fill="x")
        ttk.Button(btns, text="Open booking", style="Pink.TButton",
                   command=lambda: (self.destroy(), on_open(bookings[0]["uid"]))).pack(side="right")
        ttk.Button(btns, text="Later", style="Ghost.TButton", command=self.destroy).pack(side="right", padx=8)
        self.update_idletasks()
        w, h = max(self.WIDTH, self.winfo_reqwidth()), self.winfo_reqheight()
        x, y = self.winfo_screenwidth() - w - 24, self.winfo_screenheight() - h - 72
        self.geometry(f"{w}x{h}+{max(0, x)}+{max(0, y)}")
        try:
            self.bell()
        except tk.TclError:
            pass


class CustomersTab(ttk.Frame):
    """Customers who bought on credit: what each still owes, and taking their payments."""
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        line = ttk.Frame(self)
        line.pack(fill="x", pady=(0, 6))
        self.headline = ttk.Label(line, font=BIG, foreground=BLUE_DARK)
        self.headline.pack(side="left")
        self.show_all = tk.BooleanVar(value=False)
        ttk.Checkbutton(line, text="Show customers who have paid it all", variable=self.show_all,
                        command=self.refresh).pack(side="right")

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True)
        self.table = ttk.Treeview(body, columns=("name", "phone", "owed", "repaid", "balance", "last"),
                                  show="headings")
        for c, t, w, a in (("name", "Customer", 170, "w"), ("phone", "Phone", 110, "w"),
                           ("owed", "Bought on credit", 120, "e"), ("repaid", "Paid back", 110, "e"),
                           ("balance", "Still owes", 110, "e"), ("last", "Last", 110, "w")):
            self.table.heading(c, text=t)
            self.table.column(c, width=w, anchor=a)
        self.table.tag_configure("owes", foreground=PINK_DARK)
        self.table.pack(side="left", fill="both", expand=True)
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_history())
        self.table.bind("<Double-1>", lambda _e: self.take_payment())

        side = ttk.LabelFrame(body, text="Customer", padding=8)
        side.pack(side="right", fill="y", padx=(8, 0))
        self.who = ttk.Label(side, text="Pick a customer", font=(theme.HEAD, 12, "bold"), wraplength=300)
        self.who.pack(anchor="w")
        self.pay_btn = ttk.Button(side, text="Record a payment…", style="Pink.TButton", command=self.take_payment)
        self.pay_btn.pack(fill="x", pady=(8, 6))
        self.history = tk.Listbox(side, width=46, height=14, font=(theme.FONT, 9), activestyle="none",
                                  highlightthickness=1, highlightbackground=theme.LINE, relief="flat",
                                  bg=WHITE, fg=theme.INK)
        self.history.pack(fill="both", expand=True)
        self.history.bind("<Double-1>", lambda _e: self.open_sale())
        ttk.Label(side, text="Double-click a sale to see its receipt.", foreground=MUTED).pack(anchor="w", pady=(4, 0))
        ttk.Label(self, text="Sell on credit with the 'Customer will pay later' button on Sell. "
                             "When they pay, pick them here and record the payment.", foreground=MUTED).pack(
            anchor="w", pady=(6, 0))
        self.rows: dict[str, dict] = {}
        self.hist: list[dict] = []
        self.refresh()

    def refresh(self):
        sel = self.table.selection()
        keep = sel[0] if sel else None
        people = self.app.db.debtors(include_paid=self.show_all.get())
        self.rows = {p["key"]: p for p in people}
        self.table.delete(*self.table.get_children())
        for p in people:
            self.table.insert("", tk.END, iid=p["key"], tags=("owes",) if p["balance"] > 0 else (),
                              values=(p["customer"], p["phone"], money(p["owed"]), money(p["repaid"]),
                                      money(p["balance"]), _short_time(p["last"])))
        total = sum((p["balance"] for p in people), Decimal("0.00"))
        n = sum(1 for p in people if p["balance"] > 0)
        self.headline.config(text=f"{n} customer{' owes' if n == 1 else 's owe'} {money(total)}" if n else
                             "Nobody owes the shop anything")
        if keep in self.rows:
            self.table.selection_set(keep)
        self.show_history()

    def selected(self) -> dict | None:
        sel = self.table.selection()
        return self.rows.get(sel[0]) if sel else None

    def show_history(self):
        p = self.selected()
        self.history.delete(0, tk.END)
        self.hist = []
        if p is None:
            self.who.config(text="Pick a customer")
            self.pay_btn.state(["disabled"])
            return
        self.who.config(text=f"{p['customer']}{' · ' + p['phone'] if p['phone'] else ''}\nStill owes {money(p['balance'])}")
        self.pay_btn.state(["!disabled" if p["balance"] > 0 else "disabled"])
        self.hist = self.app.db.customer_history(p["key"])
        for h in self.hist:
            self.history.insert(tk.END, f"{_short_time(h['when'])}   {h['what']}")
            if h["kind"] == "payment":
                self.history.itemconfig(tk.END, fg=theme.BLUE)

    def open_sale(self):
        sel = self.history.curselection()
        if sel and self.hist[sel[0]]["sale_id"]:
            ReceiptDialog(self, self.app.db, self.app.db.get_sale(self.hist[sel[0]]["sale_id"]))

    def take_payment(self):
        p = self.selected()
        if p is None:
            raise ShopError("Pick a customer in the list first.")
        if p["balance"] <= 0:
            raise ShopError(f"{p['customer']} doesn't owe anything.")
        dialog = DebtPaymentDialog(self, p)
        if dialog.result is None:
            return
        amount, method, note = dialog.result
        done = self.app.db.record_debt_payment(self.app.user, p["key"], amount, method, note)
        self.app.request_sync()
        self.refresh()
        db = self.app.db
        lines = receipts.payment_receipt(done, db.get_setting("shop_name"), db.get_setting("receipt_footer"),
                                         receipts.width_for(db.get_local("receipt_paper", receipts.DEFAULT_PAPER)))
        ReceiptDialog(self, db, lines=lines, title=f"Payment from {done['customer']}")


class StockPopup(tk.Toplevel):
    """A card in the corner after a sale takes something down to the low-stock level."""
    WIDTH = 340

    def __init__(self, app, products: list, on_open):
        super().__init__(app)
        self.title("Low stock")
        self.configure(bg=theme.HEADER, padx=2, pady=2)
        self.resizable(False, False)
        self.attributes("-topmost", True)
        theme.set_icon(self)
        head = tk.Frame(self, bg=theme.HEADER, padx=16, pady=10)
        head.pack(fill="x")
        tk.Label(head, text="📦", bg=theme.HEADER, fg=WHITE, font=(theme.FONT, 18)).pack(side="left")
        tk.Label(head, text="Running low", bg=theme.HEADER, fg=WHITE, font=(theme.HEAD, 14, "bold")).pack(
            side="left", padx=10)
        body = tk.Frame(self, bg=WHITE, padx=16, pady=10)
        body.pack(fill="x")
        for p in products[:6]:
            row = tk.Frame(body, bg=WHITE)
            row.pack(fill="x", pady=2)
            tk.Label(row, text=p.name, bg=WHITE, fg=theme.INK, font=(theme.FONT, 10)).pack(side="left")
            tk.Label(row, text="Sold out" if p.stock <= 0 else f"{p.stock} left",
                     bg=theme.PINK if p.stock <= 0 else theme.PINK_LIGHT, fg=WHITE if p.stock <= 0 else theme.PINK_DARK,
                     font=(theme.FONT, 9, "bold"), padx=8, pady=2).pack(side="right")
        btns = tk.Frame(self, bg=WHITE, padx=16, pady=10)
        btns.pack(fill="x")
        ttk.Button(btns, text="See stock", style="Pink.TButton",
                   command=lambda: (self.destroy(), on_open())).pack(side="right")
        ttk.Button(btns, text="OK", style="Ghost.TButton", command=self.destroy).pack(side="right", padx=8)
        self.bind("<Escape>", lambda _e: self.destroy())
        self.update_idletasks()
        w, h = max(self.WIDTH, self.winfo_reqwidth()), self.winfo_reqheight()
        x, y = self.winfo_screenwidth() - w - 24, self.winfo_screenheight() - h - 72
        self.geometry(f"{w}x{h}+{max(0, x)}+{max(0, y)}")
        self.after(12000, lambda: self.winfo_exists() and self.destroy())


class LowStockDialog(tk.Toplevel):
    """Everything at or below the low-stock level. The owner can add stock that arrived."""
    def __init__(self, master, app: ShopApp):
        super().__init__(master)
        self.app = app
        self.title("Low stock")
        self.transient(master)
        theme.set_icon(self)
        frame = ttk.Frame(self, padding=14)
        frame.pack(fill="both", expand=True)
        ttk.Label(frame, text=f"At or below {app.db.low_stock_level} left", font=BIG, foreground=BLUE_DARK).pack(anchor="w")
        self.table = ttk.Treeview(frame, columns=("name", "left"), show="headings", height=10)
        self.table.heading("name", text="Product")
        self.table.heading("left", text="Left")
        self.table.column("name", width=260)
        self.table.column("left", width=90, anchor="e")
        self.table.tag_configure("out", foreground=PINK_DARK)
        self.table.pack(fill="both", expand=True, pady=8)
        btns = ttk.Frame(frame)
        btns.pack(fill="x")
        if app.user.is_owner:
            ttk.Button(btns, text="Stock arrived…", style="Pink.TButton", command=self.arrived).pack(side="left")
        else:
            ttk.Label(btns, text="Tell the owner, so they can order more.", foreground=MUTED).pack(side="left")
        ttk.Button(btns, text="Close", style="Ghost.TButton", command=self.destroy).pack(side="right")
        self.bind("<Escape>", lambda _e: self.destroy())
        self.fill()
        self.grab_set()

    def fill(self):
        self.table.delete(*self.table.get_children())
        for p in self.app.db.low_stock():
            self.table.insert("", tk.END, iid=str(p.id), tags=("out",) if p.stock <= 0 else (),
                              values=(p.name, "Sold out" if p.stock <= 0 else p.stock))

    def arrived(self):
        sel = self.table.selection()
        if not sel:
            raise ShopError("Pick a product in the list first.")
        if stock_arrived(self, self.app, int(sel[0])):
            self.fill()


def stock_arrived(parent, app: ShopApp, product_id: int) -> bool:
    p = app.db.get_product(product_id)
    text = simpledialog.askstring("Stock arrived", f"How many {p.name} arrived?\n"
                                  f"There are {p.stock or 0} now.", parent=parent)
    if text is None:
        return False
    new = app.db.add_stock(product_id, text)
    app.request_sync()
    if isinstance(getattr(app, "screen", None), MainScreen):
        app.screen.update_low_stock()
    messagebox.showinfo("Stock updated", f"{p.name}: {new} in stock now.", parent=parent)
    return True


# ---------------------------------------------------------------- website orders
def _short_time(stamp: str) -> str:
    try:
        return datetime.fromisoformat(str(stamp)[:19]).strftime("%d %b %H:%M")
    except ValueError:
        return str(stamp)[:16]


class OrdersTab(ttk.Frame):
    """Orders customers placed on the shop website. Pay-at-collection orders are rung up through
    the Sell tab; orders paid online are already a sale and only need handing over."""

    def __init__(self, master, app: ShopApp, main: "MainScreen"):
        super().__init__(master, padding=8)
        self.app, self.main = app, main
        top = ttk.Frame(self)
        top.pack(fill="x")
        self.headline = ttk.Label(top, font=BIG, foreground=BLUE_DARK)
        self.headline.pack(side="left")
        ttk.Button(top, text="Check for new orders", style="Ghost.TButton",
                   command=lambda: app.request_sync()).pack(side="right")
        self.show_all = tk.BooleanVar(value=False)
        ttk.Checkbutton(top, text="Show finished orders", variable=self.show_all,
                        command=self.refresh).pack(side="right", padx=10)

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True, pady=(8, 0))
        body.columnconfigure(0, weight=1)
        body.columnconfigure(1, weight=0)
        body.rowconfigure(0, weight=1)
        self.table = ttk.Treeview(body, columns=("time", "ref", "customer", "phone", "total", "pay", "status"),
                                  show="headings")
        for c, t, w, a in (("time", "Placed", 94, "w"), ("ref", "Order", 128, "w"), ("customer", "Customer", 90, "w"),
                           ("phone", "Phone", 102, "w"), ("total", "Total", 90, "e"), ("pay", "Payment", 106, "w"),
                           ("status", "Status", 66, "w")):
            self.table.heading(c, text=t, anchor=a)
            self.table.column(c, width=w, minwidth=w if c != "customer" else 90, anchor=a, stretch=True)
        self.table.grid(row=0, column=0, sticky="nsew")
        self.table.tag_configure("new", background=theme.PINK_LIGHT)
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_detail())

        side = ttk.LabelFrame(body, text="Order details", padding=10)
        side.grid(row=0, column=1, sticky="nsew", padx=(8, 0))
        self.DETAIL_W = 280
        self.btns = ttk.Frame(side)
        self.btns.pack(side="bottom", fill="x", pady=(8, 0))
        self.detail = tk.Frame(side, bg=WHITE, width=self.DETAIL_W)
        self.detail.pack(fill="both", expand=True)
        self.refresh()

    def refresh(self):
        orders = self.app.db.list_web_orders()
        new = [o for o in orders if o.get("status") == "new"]
        self.headline.config(text=f"{len(new)} new website order{'s' if len(new) != 1 else ''}" if new
                             else "No new website orders")
        shown = orders if self.show_all.get() else new
        keep = self.table.selection()
        self.table.delete(*self.table.get_children())
        for o in shown[:300]:
            c = o.get("customer", {})
            status = o.get("status", "")
            label = {"new": "New", "collected": "Delivered" if o.get("delivery") else "Collected",
                     "cancelled": "Cancelled"}.get(status, status)  # who handled it is in the details
            self.table.insert("", tk.END, iid=o["uid"], tags=("new",) if status == "new" else (), values=(
                _short_time(o.get("created_at", "")), o.get("reference", ""), c.get("name", ""),
                c.get("phone", ""), money(Decimal(o.get("total", "0"))),
                f"Paid ({o.get('payment', '')})" if o.get("paid") else
                ("Pay on delivery" if o.get("delivery") else "Pay at shop"), label))
        for iid in keep:
            if self.table.exists(iid):
                self.table.selection_set(iid)
        self.show_detail()
        self.main.update_orders_title()

    def show_detail(self):
        for b in self.btns.winfo_children():
            b.destroy()
        sel = self.table.selection()
        for w in self.detail.winfo_children():
            w.destroy()
        if not sel:
            tk.Label(self.detail, text="Click an order to see what the customer wants.", bg=WHITE, fg=MUTED,
                     font=(theme.FONT, 10), wraplength=self.DETAIL_W - 20, justify="left").pack(anchor="w", padx=16, pady=16)
            return
        o = self.app.db.get_web_order(sel[0])
        dl = o.get("delivery")
        head = tk.Frame(self.detail, bg=theme.HEADER, padx=16, pady=10)
        head.pack(fill="x")
        tk.Label(head, text=f"Order {o.get('reference', '')}", bg=theme.HEADER, fg=WHITE,
                 font=(theme.HEAD, 12, "bold")).pack(anchor="w")
        tk.Label(head, text=f"Placed {_short_time(o.get('created_at', ''))}", bg=theme.HEADER, fg=theme.HEADER_TEXT,
                 font=(theme.FONT, 9)).pack(anchor="w")
        order_card(self.detail, o, self.DETAIL_W - 40).pack(fill="x")
        if o.get("status") != "new":
            done = {"collected": "Delivered" if dl else "Collected", "cancelled": "Cancelled"}.get(o.get("status"), "")
            tk.Label(self.detail, text=f"{done} by {o.get('handled_by', '')} · "
                                       f"{str(o.get('handled_at', '')).replace('T', ' ')[:16]}",
                     bg=WHITE, fg=MUTED, font=(theme.FONT, 9)).pack(anchor="w", padx=16)
        if o.get("status") != "new":
            return
        if o.get("paid"):
            ttk.Button(self.btns, text="Delivered to customer" if dl else "Handed over to customer", style="Pink.TButton",
                       command=lambda: self.finish(o, "collected")).pack(fill="x")
        else:
            ttk.Button(self.btns, text="Delivered: take payment" if dl else "Collected: take payment", style="Pink.TButton",
                       command=lambda: self.ring(o)).pack(fill="x")
            ttk.Button(self.btns, text="Cancel order", style="Ghost.TButton",
                       command=lambda: self.finish(o, "cancelled")).pack(fill="x", pady=(6, 0))

    def ring(self, o):
        if self.main.sell.load_web_order(o["uid"]):
            self.main.show_sell()
            self.app.status.set(f"Order for {o.get('customer', {}).get('name', 'the customer')} is in the cart. "
                                "Click how they paid.")

    def finish(self, o, status):
        if status == "cancelled" and not messagebox.askyesno(
                "Cancel order", "Cancel this website order? The customer has not paid.", parent=self):
            return
        self.app.db.finish_web_order(o["uid"], status, self.app.user)
        self.app.request_sync()
        self.refresh()


# ---------------------------------------------------------------- my sales
class SalesTable(ttk.Treeview):
    def __init__(self, master, show_staff=True):
        cols = ("id", "time", "staff", "payment", "total", "status") if show_staff else \
               ("id", "time", "payment", "total", "status")
        super().__init__(master, columns=cols, show="headings")
        heads = {"id": ("Sale no.", 70), "time": ("Time", 150), "staff": ("Staff", 120),
                 "payment": ("Paid by", 90), "total": ("Total", 120), "status": ("Status", 160)}
        for c in cols:
            self.heading(c, text=heads[c][0])
            self.column(c, width=heads[c][1], anchor="e" if c == "total" else "w")
        self.show_staff = show_staff

    def fill(self, sales):
        self.delete(*self.get_children())
        for s in sales:
            owed = Decimal(s.get("owed") or "0")
            status = f"Undone: {s['void_reason']}" if s["voided"] else \
                f"{s['customer']} owed {money(owed)}" if owed else ""
            if Decimal(s.get("discount") or "0") and not s["voided"]:
                status = (status + " · " if status else "") + f"{money(Decimal(s['discount']))} off"
            vals = [s["id"], s["created_at"].replace("T", " "), s["payment"] if not owed else "Credit",
                    money(Decimal(s["total"])), status]
            if self.show_staff:
                vals.insert(2, s["staff_name"])
            self.insert("", tk.END, iid=str(s["id"]), values=vals)


class MySalesTab(ttk.Frame):
    """The signed-in person's own sales: today, yesterday, this week or this month."""
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        self.period = "Today"
        bar = ttk.Frame(self)
        bar.pack(fill="x")
        self.buttons = {}
        for name in MY_SALES_PERIODS:
            b = ttk.Button(bar, text=name, command=lambda n=name: self.show(n))
            b.pack(side="left", padx=(0, 6))
            self.buttons[name] = b

        line = ttk.Frame(self)
        line.pack(fill="x", pady=(10, 4))
        self.summary = ttk.Label(line, font=BIG, foreground=BLUE_DARK)
        self.summary.pack(side="left")
        boxes = ttk.Frame(self)
        boxes.pack(fill="x")
        boxes.columnconfigure(0, weight=1)
        boxes.columnconfigure(1, weight=2)
        pay = ttk.LabelFrame(boxes, text="By payment method", padding=8)
        pay.grid(row=0, column=0, sticky="nsew", padx=(0, 3))
        self.split = ttk.Label(pay, justify="left", font=(theme.MONO, 11))
        self.split.pack(anchor="w")
        bestf = ttk.LabelFrame(boxes, text="What I sold most", padding=8)
        bestf.grid(row=0, column=1, sticky="nsew", padx=(3, 0))
        self.best = ttk.Treeview(bestf, columns=("name", "qty", "value"), show="headings", height=5)
        for c, t, w in (("name", "Product", 180), ("qty", "Qty", 50), ("value", "Sales", 110)):
            self.best.heading(c, text=t)
            self.best.column(c, width=w, anchor="w" if c == "name" else "e")
        self.best.pack(fill="both", expand=True)

        ttk.Label(self, text="My sales (double-click a sale to see its receipt)").pack(anchor="w", pady=(10, 2))
        self.table = SalesTable(self, show_staff=False)
        self.table.pack(fill="both", expand=True)
        self.table.bind("<Double-1>", self.open_receipt)
        self.refresh()

    def show(self, period: str):
        self.period = period
        self.refresh()

    def refresh(self):
        for name, b in self.buttons.items():
            b.configure(style="Pink.TButton" if name == self.period else "Ghost.TButton")
        start, end = period_range(self.period, date.today())
        rep = self.app.db.report(start, end, self.app.user.id)
        n = rep["count"]
        self.summary.config(text=f"{self.period}: {money(rep['total'])} from {n} sale{'' if n == 1 else 's'}")
        self.split.config(text=payment_split(rep))
        self.best.delete(*self.best.get_children())
        for name, qty, value in rep["best_sellers"][:10]:
            self.best.insert("", tk.END, values=(name, qty, money(value)))
        self.table.fill(self.app.db.list_sales(start, end, self.app.user.id))

    def open_receipt(self, _e=None):
        sel = self.table.selection()
        if sel:
            ReceiptDialog(self, self.app.db, self.app.db.get_sale(int(sel[0])))


# ---------------------------------------------------------------- products
class ProductsTab(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        self.editing: int | None = None
        form = ttk.LabelFrame(self, text="Add or edit a product", padding=8)
        form.pack(fill="x")
        self.name, self.price, self.cat = ttk.Entry(form, width=26), ttk.Entry(form, width=10), ttk.Combobox(form, width=16)
        self.hidden = tk.BooleanVar()
        for i, (label, w) in enumerate((("Name", self.name), (f"Price ({CURRENCY})", self.price), ("Category", self.cat))):
            ttk.Label(form, text=label).grid(row=0, column=i * 2, sticky="w", padx=(0 if i == 0 else 10, 4))
            w.grid(row=0, column=i * 2 + 1, sticky="w")
        ttk.Checkbutton(form, text="Hidden from Sell", variable=self.hidden).grid(row=0, column=6, padx=10, sticky="w")
        ttk.Label(form, text="In stock").grid(row=1, column=0, sticky="w", pady=(10, 0))
        stock_row = ttk.Frame(form)
        stock_row.grid(row=1, column=1, columnspan=6, sticky="w", pady=(10, 0))
        self.stock = ttk.Entry(stock_row, width=8)
        self.stock.pack(side="left")
        self.stock.bind("<Return>", lambda _e: self.save())
        ttk.Label(stock_row, text="How many are on the shelf now. Leave blank if you don't count this product. "
                                  "Sales take it down by themselves.", foreground=MUTED).pack(side="left", padx=10)
        self.stock_was = ""
        for w in (self.name, self.price, self.cat):
            w.bind("<Return>", lambda _e: self.save())

        # sizes: each with its own price
        ttk.Label(form, text="Sizes").grid(row=2, column=0, sticky="w", pady=(10, 0))
        size_row = ttk.Frame(form)
        size_row.grid(row=2, column=1, columnspan=6, sticky="w", pady=(10, 0))
        self.size_name, self.size_price = ttk.Entry(size_row, width=14), ttk.Entry(size_row, width=9)
        ttk.Label(size_row, text="Size").pack(side="left")
        self.size_name.pack(side="left", padx=(4, 8))
        ttk.Label(size_row, text=f"Price ({CURRENCY})").pack(side="left")
        self.size_price.pack(side="left", padx=4)
        ttk.Button(size_row, text="+ Add size", command=self.add_size).pack(side="left", padx=(4, 0))
        for w in (self.size_name, self.size_price):
            w.bind("<Return>", lambda _e: self.add_size())
        ttk.Label(size_row, text="Optional, e.g. Small, Medium, Large or A4, A3.", foreground=MUTED).pack(
            side="left", padx=10)
        self.chips = ttk.Frame(form)
        self.chips.grid(row=3, column=1, columnspan=6, sticky="w", pady=(6, 0))
        self.sizes: list[tuple[str, str]] = []
        self.draw_chips()

        buttons = ttk.Frame(form)
        buttons.grid(row=4, column=0, columnspan=8, sticky="e", pady=(8, 0))
        ttk.Button(buttons, text="Cancel", style="Ghost.TButton", command=self.reset).pack(side="right", padx=(4, 0))
        self.save_btn = ttk.Button(buttons, text="Add product", style="Pink.TButton", command=self.save)
        self.save_btn.pack(side="right")
        form.columnconfigure(7, weight=1)

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True, pady=8)
        self.table = ttk.Treeview(body, columns=("name", "price", "stock", "sizes", "cat", "photo", "hidden"),
                                  show="headings")
        for c, t, wd in (("name", "Product", 190), ("price", "Price", 95), ("stock", "In stock", 70),
                         ("sizes", "Sizes", 140), ("cat", "Category", 100), ("photo", "Photo", 50),
                         ("hidden", "Hidden", 55)):
            self.table.heading(c, text=t)
            self.table.column(c, width=wd, anchor="e" if c in ("price", "stock") else "w")
        self.table.tag_configure("low", foreground=PINK_DARK)
        self.table.pack(side="left", fill="both", expand=True)
        self.table.bind("<Double-1>", self.edit_selected)
        self.table.bind("<<TreeviewSelect>>", lambda _e: self.show_photo())

        side = ttk.LabelFrame(body, text="Product photo", padding=8)
        side.pack(side="right", fill="y", padx=(8, 0))
        self.PHOTO = 190
        self.photo_box = tk.Canvas(side, width=self.PHOTO, height=self.PHOTO, bg=theme.BLUE_LIGHT,
                                   highlightthickness=1, highlightbackground=theme.LINE)
        self.photo_box.pack()
        self.photo_name = ttk.Label(side, text="", font=(theme.HEAD, 11, "bold"), wraplength=self.PHOTO)
        self.photo_name.pack(anchor="w", pady=(6, 2))
        self.choose_btn = ttk.Button(side, text="Choose photo…", style="Pink.TButton", command=self.choose_photo)
        self.choose_btn.pack(fill="x", pady=(4, 2))
        self.remove_btn = ttk.Button(side, text="Remove photo", style="Ghost.TButton", command=self.remove_photo)
        self.remove_btn.pack(fill="x")
        self.arrived_btn = ttk.Button(side, text="Stock arrived…", style="Ghost.TButton", command=self.stock_arrived)
        self.arrived_btn.pack(fill="x", pady=(10, 0))
        ttk.Label(side, text="Shows on Sell, the phone app and your website. Needs Online sharing.", wraplength=self.PHOTO, foreground=MUTED,
                  justify="left").pack(anchor="w", pady=(8, 0))
        ttk.Label(self, text="Click a product to see or change its photo. Double-click to change its name or price. "
                             "Hide products you no longer sell; old sales keep their names and prices.").pack(anchor="w")
        self.busy = False
        self.refresh()

    # ---------- photos ----------
    def selected_product(self) -> Product | None:
        sel = self.table.selection()
        return self.products.get(int(sel[0])) if sel else None

    def show_photo(self, message: str = ""):
        c, n = self.photo_box, self.PHOTO
        c.delete("all")
        p = self.selected_product()
        self.photo_name.config(text=p.name if p else "")
        state = "!disabled" if p and not self.busy else "disabled"
        self.choose_btn.state([state])
        self.arrived_btn.state(["!disabled" if p else "disabled"])
        self.remove_btn.state([state if p and p.image else "disabled"])
        if p is not None:
            self.choose_btn.config(text="Change photo…" if p.image else "Choose photo…")
        img = self.app.photo(p.image, n, when_ready=lambda: self.winfo_exists() and self.show_photo()) if p else None
        if img is not None:
            c.create_image(n / 2, n / 2, image=img)
            return
        text = message or ("Pick a product on the left" if p is None else
                           "Loading photo…" if p.image else "No photo yet")
        c.create_text(n / 2, n / 2, text=text, fill=theme.MUTED, font=(theme.FONT, 10), width=n - 30,
                      justify="center")

    def choose_photo(self):
        p = self.selected_product()
        if p is None or self.busy:
            return
        path = filedialog.askopenfilename(
            parent=self, title=f"Photo for {p.name}",
            filetypes=[("Pictures", "*.jpg *.jpeg *.png *.webp *.bmp *.gif"), ("All files", "*.*")])
        if not path:
            return
        key, uid, db_path = self.app.db.get_local("device_key"), self.app.db.product_uid(p.id), self.app.db.path
        session = online.owner_session(self.app.db)
        if not key:
            raise ShopError("Switch on Online sharing in Settings first. Photos are stored online "
                            "so every PC, phone and the website can show them.")
        if not session:
            raise ShopError("Saving a photo needs the owner signed in with internet on. Sign out, then sign in again.")

        def work():
            url = upload_photo(key, session, uid, path)
            # keep our own copy so it shows straight away, even before a download
            cache = photo_cache_path(db_path, url)
            cache.parent.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(prepare_photo(path))
            return url

        def done(url):
            self.busy = False
            self.app.db.set_product_image(p.id, url)
            self.refresh(keep=p.id)
            self.app.request_sync()

        def failed(e):
            self.busy = False
            self.show_photo()
            messagebox.showerror("Photo not saved", str(e), parent=self)

        self.busy = True
        self.show_photo("Saving photo…")
        self.app.in_background(work, done, failed)

    def stock_arrived(self):
        p = self.selected_product()
        if p is not None and stock_arrived(self, self.app, p.id):
            self.refresh(keep=p.id)

    def remove_photo(self):
        p = self.selected_product()
        if p is None or not p.image or self.busy:
            return
        if not messagebox.askyesno("Remove photo", f"Remove the photo of {p.name}?", parent=self):
            return
        self.app.db.set_product_image(p.id, "")
        self.refresh(keep=p.id)
        self.app.request_sync()

    def refresh(self, keep: int | None = None):
        if keep is None:
            sel = self.table.selection()
            keep = int(sel[0]) if sel else None
        self.table.delete(*self.table.get_children())
        self.products = {p.id: p for p in self.app.db.list_products(include_hidden=True)}
        level = self.app.db.low_stock_level
        for p in self.products.values():
            stock = "" if p.stock is None else "Sold out" if p.stock <= 0 else str(p.stock)
            self.table.insert("", tk.END, iid=str(p.id),
                              tags=("low",) if p.stock is not None and p.stock <= level else (),
                              values=(p.name, ("from " if p.sizes else "") + money(p.price), stock,
                                      ", ".join(n for n, _ in p.sizes), p.category, "Yes" if p.image else "",
                                      "Yes" if p.hidden else ""))
        self.cat["values"] = sorted({p.category for p in self.products.values() if p.category})
        if keep in self.products:
            self.table.selection_set(str(keep))
            self.table.see(str(keep))
        self.show_photo()

    # ---------- sizes ----------
    def add_size(self):
        from .db import clean_sizes
        name, price = self.size_name.get().strip(), self.size_price.get().strip()
        if not name and not price:
            return
        if not price and self.price.get().strip():
            price = self.price.get().strip()  # same as the main price unless told otherwise
        clean_sizes(self.sizes + [(name, price)])  # shows a clear message if something is wrong
        self.sizes.append((name, price))
        self.size_name.delete(0, tk.END)
        self.size_price.delete(0, tk.END)
        self.size_name.focus_set()
        self.draw_chips()

    def remove_size(self, i):
        del self.sizes[i]
        self.draw_chips()

    def draw_chips(self):
        for w in self.chips.winfo_children():
            w.destroy()
        if not self.sizes:
            ttk.Label(self.chips, text="No sizes: the product sells at its price.", foreground=MUTED).pack(side="left")
            return
        for i, (name, price) in enumerate(self.sizes):
            ttk.Button(self.chips, text=f"{name}  {money(Decimal(str(price).replace(',', '')))}   ✕",
                       style="Chip.TButton", command=lambda i=i: self.remove_size(i)).pack(side="left", padx=(0, 6))
        ttk.Label(self.chips, text="Click a size to remove it. Leave the main price blank to use the lowest.",
                  foreground=MUTED).pack(side="left", padx=6)

    def reset(self):
        self.editing = None
        self.sizes = []
        self.draw_chips()
        for w in (self.name, self.price, self.size_name, self.size_price, self.stock):
            w.delete(0, tk.END)
        self.stock_was = ""
        self.cat.set("")
        self.hidden.set(False)
        self.save_btn.config(text="Add product")
        self.name.focus_set()

    def edit_selected(self, _e=None):
        sel = self.table.selection()
        if not sel:
            return
        p = self.products[int(sel[0])]
        self.reset()
        self.editing = p.id
        self.name.insert(0, p.name)
        self.price.insert(0, str(p.price))
        self.cat.set(p.category)
        self.hidden.set(p.hidden)
        self.stock_was = "" if p.stock is None else str(p.stock)
        self.stock.insert(0, self.stock_was)
        self.sizes = [(n, str(pr)) for n, pr in p.sizes]
        self.draw_chips()
        self.save_btn.config(text="Save changes")

    def save(self):
        if self.size_name.get().strip():
            self.add_size()  # a size typed but not added yet
        stock = self.stock.get().strip()
        if stock and not stock.isdigit():
            raise ShopError("In stock must be a whole number, like 24. Leave it blank if you don't count it.")
        if self.editing is None:
            pid = self.app.db.add_product(self.name.get(), self.price.get(), self.cat.get(), self.sizes).id
        else:
            pid = self.editing
            self.app.db.update_product(self.editing, self.name.get(), self.price.get(),
                                       self.cat.get(), self.hidden.get(), self.sizes)
        if stock != self.stock_was:
            self.app.db.set_stock(pid, stock)
        self.reset()
        self.refresh()
        self.app.request_sync()
        if isinstance(getattr(self.app, "screen", None), MainScreen):
            self.app.screen.update_low_stock()


# ---------------------------------------------------------------- reports
class ReportsTab(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        bar = ttk.Frame(self)
        bar.pack(fill="x")
        ttk.Label(bar, text="From").pack(side="left")
        self.start = ttk.Entry(bar, width=12)
        self.start.pack(side="left", padx=4)
        ttk.Label(bar, text="To").pack(side="left")
        self.end = ttk.Entry(bar, width=12)
        self.end.pack(side="left", padx=4)
        ttk.Button(bar, text="Show", command=self.refresh).pack(side="left", padx=4)
        ttk.Button(bar, text="Today", command=lambda: self.set_range(0)).pack(side="left")
        ttk.Button(bar, text="Last 7 days", command=lambda: self.set_range(6)).pack(side="left", padx=4)
        ttk.Button(bar, text="Last 30 days", command=lambda: self.set_range(29)).pack(side="left")

        line = ttk.Frame(self)
        line.pack(fill="x", pady=(10, 4))
        self.headline = ttk.Label(line, font=BIG, foreground=BLUE_DARK)
        self.headline.pack(side="left")
        ttk.Button(line, text="Download CSV", style="Pink.TButton", command=self.export).pack(side="right")
        ttk.Button(line, text="Undo selected sale", style="Ghost.TButton", command=self.void).pack(side="right", padx=6)
        boxes = ttk.Frame(self)
        boxes.pack(fill="x")
        for i in range(3):
            boxes.columnconfigure(i, weight=1)
        self.pay_box = self._box(boxes, "Daily close: by payment method", 0)
        self.staff_box = self._box(boxes, "By staff member", 1)
        self.best = ttk.Treeview(self._frame(boxes, "Best sellers", 2), columns=("name", "qty", "value"),
                                 show="headings", height=6)
        for c, t, w in (("name", "Product", 140), ("qty", "Qty", 50), ("value", "Sales", 100)):
            self.best.heading(c, text=t)
            self.best.column(c, width=w, anchor="w" if c == "name" else "e")
        self.best.pack(fill="both", expand=True)
        ttk.Label(self, text="All sales (double-click for the receipt)").pack(anchor="w", pady=(10, 2))
        self.table = SalesTable(self)
        self.table.pack(fill="both", expand=True)
        self.table.bind("<Double-1>", self.open_receipt)
        self.set_range(0)

    def _frame(self, parent, title, col):
        f = ttk.LabelFrame(parent, text=title, padding=8)
        f.grid(row=0, column=col, sticky="nsew", padx=3)
        return f

    def _box(self, parent, title, col):
        lbl = ttk.Label(self._frame(parent, title, col), justify="left", font=(theme.MONO, 11))
        lbl.pack(anchor="w")
        return lbl

    def set_range(self, days_back):
        today = date.today()
        for w, d in ((self.start, today - timedelta(days=days_back)), (self.end, today)):
            w.delete(0, tk.END)
            w.insert(0, d.isoformat())
        self.refresh()

    def dates(self):
        start, end = parse_day(self.start.get()), parse_day(self.end.get())
        if end < start:
            raise ShopError("The To date is before the From date.")
        return start, end

    def refresh(self):
        start, end = self.dates()
        rep = self.app.db.report(start, end)
        self.headline.config(text=f"{rep['count']} sales, {money(rep['total'])} (tax {money(rep['tax'])})")
        self.pay_box.config(text=payment_split(rep))
        self.staff_box.config(text="\n".join(f"{n[:12]:<12}{money(v):>16}" for n, v in rep["by_staff"].items())
                              or "No sales")
        self.best.delete(*self.best.get_children())
        for name, qty, value in rep["best_sellers"][:20]:
            self.best.insert("", tk.END, values=(name, qty, money(value)))
        self.table.fill(self.app.db.list_sales(start, end))

    def open_receipt(self, _e=None):
        sel = self.table.selection()
        if sel:
            ReceiptDialog(self, self.app.db, self.app.db.get_sale(int(sel[0])))

    def void(self):
        sel = self.table.selection()
        if not sel:
            raise ShopError("Select a sale in the list first.")
        reason = simpledialog.askstring("Undo sale", f"Why undo sale {sel[0]}?", parent=self)
        if reason is None:
            return
        self.app.db.void_sale(int(sel[0]), self.app.user, reason)
        self.refresh()

    def export(self):
        start, end = self.dates()
        path = filedialog.asksaveasfilename(
            parent=self, defaultextension=".csv", filetypes=[("CSV file", "*.csv")],
            initialfile=f"sales_{start.isoformat()}_to_{end.isoformat()}.csv")
        if path:
            n = self.app.db.export_csv(start, end, path)
            messagebox.showinfo("Saved", f"Saved {n} item rows to\n{path}", parent=self)


# ---------------------------------------------------------------- settings
class SettingsTab(ttk.Frame):
    def __init__(self, master, app: ShopApp):
        super().__init__(master, padding=8)
        self.app = app
        shop = ttk.LabelFrame(self, text="Shop", padding=8)
        shop.pack(fill="x")
        ttk.Label(shop, text="Shop name").grid(row=0, column=0, sticky="w")
        self.shop_name = ttk.Entry(shop, width=30)
        self.shop_name.grid(row=0, column=1, padx=6, pady=3)
        ttk.Label(shop, text="Tax rate (%)").grid(row=1, column=0, sticky="w")
        self.tax = ttk.Entry(shop, width=8)
        self.tax.grid(row=1, column=1, sticky="w", padx=6, pady=3)
        ttk.Button(shop, text="Save", command=self.save_shop).grid(row=1, column=1, sticky="e", padx=6, pady=3)
        ttk.Label(shop, text=f"Version {__version__} · {COPYRIGHT}\nSales are saved on this PC in:\n{app.db.path}\n"
                             f"A copy is made every day in the Backups folder (last {BACKUP_KEEP_DAYS} days).", foreground=MUTED).grid(
            row=0, column=2, rowspan=2, padx=20, sticky="w")
        ttk.Button(shop, text="Check for updates", style="Pink.TButton",
                   command=lambda: app.check_for_update(quiet=False)).grid(row=0, column=3, sticky="e")
        ttk.Button(shop, text="Open backups folder", command=self.open_backups).grid(row=1, column=3, sticky="e", pady=(4, 0))
        shop.columnconfigure(3, weight=1)

        row2 = ttk.Frame(self)
        row2.pack(fill="x", pady=(8, 0))
        row2.columnconfigure(0, weight=1, uniform="r2")
        row2.columnconfigure(1, weight=1, uniform="r2")
        row2.columnconfigure(2, weight=1, uniform="r2")
        share = ttk.LabelFrame(row2, text="Sharing sales between PCs", padding=8)
        share.grid(row=0, column=0, sticky="nsew", padx=(0, 4))
        self.sync_info = ttk.Label(share, justify="left")
        self.sync_info.pack(anchor="w")
        sbtn = ttk.Frame(share)
        sbtn.pack(anchor="w", pady=(6, 0))
        ttk.Button(sbtn, text="Set up sharing…", command=lambda: SyncDialog(self, app)).pack(side="left")
        ttk.Button(sbtn, text="Sync now", command=self.sync_now).pack(side="left", padx=6)

        sec = ttk.LabelFrame(row2, text="Devices and security", padding=8)
        sec.grid(row=0, column=2, sticky="nsew", padx=(8, 0))
        ttk.Label(sec, text="Join codes for new PCs and phones, lost phones, and who changed what.",
                  foreground=MUTED, wraplength=300, justify="left").pack(anchor="w")
        secb = ttk.Frame(sec)
        secb.pack(anchor="w", pady=(6, 0))
        ttk.Button(secb, text="Add device…", command=self.join_code).grid(row=0, column=0, sticky="we")
        ttk.Button(secb, text="Devices…", command=lambda: DevicesDialog(self, app)).grid(row=0, column=1, sticky="we",
                                                                                        padx=(6, 0))
        ttk.Button(secb, text="Change history…", command=lambda: HistoryDialog(self, app)).grid(
            row=1, column=0, columnspan=2, sticky="we", pady=(6, 0))

        deliv = ttk.LabelFrame(row2, text="Website delivery", padding=8)
        deliv.grid(row=0, column=1, sticky="nsew", padx=(4, 0))
        self.deliv_info = ttk.Label(deliv, justify="left", wraplength=420)
        self.deliv_info.pack(anchor="w")
        ttk.Button(deliv, text="Change delivery options…", command=self.change_delivery).pack(anchor="w", pady=(6, 0))

        bottom = ttk.Frame(self)
        bottom.pack(fill="both", expand=True, pady=8)
        bottom.columnconfigure(0, weight=3)
        bottom.columnconfigure(1, weight=2)
        bottom.rowconfigure(0, weight=1)
        extra = ttk.LabelFrame(bottom, text="Receipts, stock and discounts", padding=8)
        extra.grid(row=0, column=1, sticky="nsew", padx=(8, 0))
        ttk.Label(extra, text="Receipt printer").grid(row=0, column=0, sticky="w")
        self.paper = ttk.Combobox(extra, state="readonly", width=28,
                                  values=[label for label, _w in receipts.PAPER.values()])
        self.paper.grid(row=0, column=1, sticky="we", padx=6, pady=3)
        ttk.Label(extra, text="Receipt message").grid(row=1, column=0, sticky="w")
        self.footer = ttk.Entry(extra, width=30)
        self.footer.grid(row=1, column=1, sticky="we", padx=6, pady=3)
        self.auto_print = tk.BooleanVar()
        ttk.Checkbutton(extra, text="Print a receipt after every sale (this PC)", variable=self.auto_print).grid(
            row=2, column=0, columnspan=2, sticky="w", pady=(4, 0))
        self.staff_disc = tk.BooleanVar()
        ttk.Checkbutton(extra, text="Staff can give discounts and change prices", variable=self.staff_disc).grid(
            row=3, column=0, columnspan=2, sticky="w", pady=(4, 0))
        low = ttk.Frame(extra)
        low.grid(row=4, column=0, columnspan=2, sticky="we", pady=(8, 0))
        ttk.Label(low, text="Low-stock warning at").pack(side="left")
        self.low_level = ttk.Entry(low, width=5)
        self.low_level.pack(side="left", padx=4)
        ttk.Label(low, text="left").pack(side="left")
        ttk.Button(low, text="Save", command=self.save_extra).pack(side="right")
        extra.columnconfigure(1, weight=1)

        staff = ttk.LabelFrame(bottom, text="Staff", padding=8)
        staff.grid(row=0, column=0, sticky="nsew")
        add = ttk.Frame(staff)
        add.pack(fill="x")
        ttk.Label(add, text="Name").pack(side="left")
        self.s_name = ttk.Entry(add, width=16)
        self.s_name.pack(side="left", padx=4)
        ttk.Label(add, text=f"PIN ({NEW_PIN_MIN}-8 digits)").pack(side="left")
        self.s_pin = ttk.Entry(add, width=10, show="•")
        self.s_pin.pack(side="left", padx=4)
        self.s_role = ttk.Combobox(add, values=["staff", "owner"], state="readonly", width=8)
        self.s_role.set("staff")
        self.s_role.pack(side="left", padx=4)
        ttk.Button(add, text="Add person", command=self.add_staff).pack(side="left", padx=4)

        self.table = ttk.Treeview(staff, columns=("name", "role", "active", "finger"), show="headings", height=4)
        for c, t in (("name", "Name"), ("role", "Role"), ("active", "Can sign in"),
                     ("finger", "Fingerprint on this PC")):
            self.table.heading(c, text=t)
        self.table.pack(fill="both", expand=True, pady=6)
        row = ttk.Frame(staff)
        row.pack(fill="x", side="bottom", before=self.table)
        ttk.Button(row, text="Turn sign-in on/off", command=self.toggle).pack(side="left")
        ttk.Button(row, text="Reset PIN", command=self.reset_pin).pack(side="left", padx=4)
        ttk.Button(row, text="Fingerprint on/off", command=self.toggle_finger).pack(side="left", padx=4)
        self.refresh()

    def save_extra(self):
        db = self.app.db
        db.set_low_stock_level(self.low_level.get())
        labels = {label: key for key, (label, _w) in receipts.PAPER.items()}
        db.set_local("receipt_paper", labels.get(self.paper.get(), receipts.DEFAULT_PAPER))
        db.set_local("auto_print", "1" if self.auto_print.get() else "0")
        if self.footer.get().strip() != db.get_setting("receipt_footer"):
            db.set_setting("receipt_footer", self.footer.get().strip())
        if ("1" if self.staff_disc.get() else "0") != db.get_setting("staff_discounts"):
            db.set_setting("staff_discounts", "1" if self.staff_disc.get() else "0")
        self.app.request_sync()
        if isinstance(getattr(self.app, "screen", None), MainScreen):
            self.app.screen.update_low_stock()
        messagebox.showinfo("Saved", "Receipt, stock and discount settings saved.", parent=self)

    def change_delivery(self):
        DeliveryOptionsDialog(self, self.app.db)
        self.deliv_info.config(text=delivery_summary(self.app.db.delivery_options()))
        self.app.request_sync()

    def refresh(self):
        self.shop_name.delete(0, tk.END)
        self.shop_name.insert(0, self.app.db.get_setting("shop_name"))
        self.tax.delete(0, tk.END)
        self.tax.insert(0, self.app.db.get_setting("tax_rate"))
        self.show_sync_status()
        self.deliv_info.config(text=delivery_summary(self.app.db.delivery_options()))
        db = self.app.db
        self.paper.set(receipts.PAPER.get(db.get_local("receipt_paper", receipts.DEFAULT_PAPER),
                                          receipts.PAPER[receipts.DEFAULT_PAPER])[0])
        self.auto_print.set(db.get_local("auto_print") == "1")
        self.low_level.delete(0, tk.END)
        self.low_level.insert(0, str(db.low_stock_level))
        self.footer.delete(0, tk.END)
        self.footer.insert(0, db.get_setting("receipt_footer"))
        self.staff_disc.set(db.staff_discounts)
        self.table.delete(*self.table.get_children())
        self.staff = {s.id: s for s in self.app.db.list_staff()}
        for s in self.staff.values():
            self.table.insert("", tk.END, iid=str(s.id), values=(
                s.name, s.role, "Yes" if s.active else "No", "On" if self.app.db.fingerprint_on(s.id) else "Off"))

    def show_sync_status(self):
        db = self.app.db
        folder, code, key = db.get_local("sync_folder"), db.get_local("sync_code"), db.get_local("device_key")
        lines = [f"This PC: {db.get_local('device_name')}",
                 f"Shop folder: {folder or 'off'}",
                 "Online: " + ("on, with this PC's own key" if key else
                               "on (old sync code; it switches to its own key at the next sync)" if code else "off"),
                 db.get_local("last_sync") or "Not synced yet"]
        self.sync_info.config(text="\n".join(lines))

    def join_code(self):
        def show(out):
            messagebox.showinfo(
                "Add a phone or PC",
                f"On the new phone or PC, choose Join and type this code:\n\n      {out['code']}\n\n"
                f"It works once, for the next {out['minutes']} minutes. Don't send it to anyone else.", parent=self)

        self.app.owner_rpc("owner_join_code", show)

    def sync_now(self):
        if not self.app.sync_enabled():
            raise ShopError("Sharing is off. Click Set up sharing first.")
        self.app.request_sync(on_done=lambda ok, msg: (
            self.refresh(),
            messagebox.showinfo("Sync", msg, parent=self) if ok else messagebox.showerror("Sync", msg, parent=self)))

    def open_backups(self):
        folder = self.app.db.backups_folder()
        try:
            self.app.db.backup_daily()  # make sure there's today's copy to look at
            folder.mkdir(parents=True, exist_ok=True)
            import os, subprocess, sys
            if sys.platform == "win32":
                os.startfile(str(folder))  # noqa: S606 - opens Explorer on the app's own folder
            else:
                subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(folder)])
        except Exception as e:
            messagebox.showinfo("Backups", f"Backups are kept in:\n{folder}\n\n({e})", parent=self)

    def save_shop(self):
        self.app.db.set_tax_rate(self.tax.get())
        if self.shop_name.get().strip():
            self.app.db.set_setting("shop_name", self.shop_name.get().strip())
        messagebox.showinfo("Saved", "Shop settings saved.", parent=self)

    def add_staff(self):
        self.app.db.add_staff(self.s_name.get(), self.s_pin.get(), self.s_role.get())
        self.s_name.delete(0, tk.END)
        self.s_pin.delete(0, tk.END)
        self.refresh()

    def _selected(self):
        sel = self.table.selection()
        if not sel:
            raise ShopError("Select a person in the list first.")
        return self.staff[int(sel[0])]

    def toggle(self):
        s = self._selected()
        self.app.db.set_staff_active(s.id, not s.active)
        self.refresh()

    def toggle_finger(self):
        s, db = self._selected(), self.app.db
        if db.fingerprint_on(s.id):
            db.set_fingerprint(s.id, False)
            return self.refresh()
        what = biometrics.kind()
        if not messagebox.askokcancel(
                f"{what} for {s.name}",
                f"{s.name} will be able to pick their name and sign in with a fingerprint or face on this PC "
                f"instead of the PIN. Their PIN still works too.\n\n"
                f"Windows and Mac can't tell whose finger it is: anyone whose finger or face is set up on this "
                f"computer could sign in under this name. Only switch it on for people you trust.\n\n"
                f"Next, {s.name} touches the reader (or looks at the camera) once to check it works.", parent=self):
            return

        def done(ok):
            if ok:
                db.set_fingerprint(s.id, True)
                self.refresh()
                messagebox.showinfo(what, f"{s.name} can now sign in with {what} on this PC.", parent=self)

        self.app.in_background(lambda: biometrics.verify(f"Check {what} for {s.name}"), done)

    def reset_pin(self):
        s = self._selected()
        pin = simpledialog.askstring("Reset PIN", f"New PIN for {s.name} ({NEW_PIN_MIN} to 8 digits)", parent=self, show="•")
        if pin is not None:
            self.app.db.reset_pin(s.id, pin)
            messagebox.showinfo("Done", f"PIN changed for {s.name}.", parent=self)


class SyncDialog(tk.Toplevel):
    """Set where this PC shares its sales: a shared shop folder, the online database, or both."""

    def __init__(self, master, app: ShopApp, joining: bool = False):
        super().__init__(master)
        self.app, self.joining = app, joining
        self.title("Join my shop" if joining else "Sharing sales between PCs")
        self.transient(master)
        self.resizable(False, False)
        db = app.db
        body = ttk.Frame(self, padding=16)
        body.pack(fill="both")
        ttk.Label(body, text="Use one or both. Every PC in the shop should use the same settings.",
                  wraplength=520).grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 10))

        ttk.Label(body, text="This PC's name").grid(row=1, column=0, sticky="w")
        self.pc_name = ttk.Entry(body, width=40)
        self.pc_name.insert(0, db.get_local("device_name"))
        self.pc_name.grid(row=1, column=1, sticky="w", pady=4)

        ttk.Label(body, text="Shop folder", font=(theme.HEAD, 10, "bold")).grid(row=2, column=0, sticky="w", pady=(12, 0))
        ttk.Label(body, text="A folder every PC can open, for example a shared folder on the shop network\n"
                             "(like \\\\SHOP-PC\\ShopSales) or a OneDrive or Google Drive folder. Works without internet "
                             "on the shop network.", wraplength=520, foreground=MUTED).grid(
            row=3, column=0, columnspan=3, sticky="w")
        self.folder = ttk.Entry(body, width=48)
        self.folder.insert(0, db.get_local("sync_folder"))
        self.folder.grid(row=4, column=0, columnspan=2, sticky="we", pady=4)
        ttk.Button(body, text="Browse…", style="Ghost.TButton", command=self.browse).grid(row=4, column=2, padx=(6, 0))

        ttk.Label(body, text="Online", font=(theme.HEAD, 10, "bold")).grid(row=5, column=0, sticky="w", pady=(12, 0))
        self.has_key = bool(db.get_local("device_key"))
        self.code = ttk.Entry(body, width=30)
        self.new_shop = tk.BooleanVar()
        self.online_off = tk.BooleanVar()
        if self.has_key:
            ttk.Label(body, text="Online sharing is on. This PC has its own secret key, so there's no code to type.",
                      wraplength=520, foreground=MUTED).grid(row=6, column=0, columnspan=3, sticky="w")
            ttk.Checkbutton(body, text="Turn online sharing off on this PC", variable=self.online_off).grid(
                row=7, column=0, columnspan=3, sticky="w")
        else:
            ttk.Label(body, text="Needs internet. Type the join code the owner made (on the owner's PC: Settings, "
                                 "Devices and security, Add a phone or PC). A code works once, for 30 minutes.",
                      wraplength=520, foreground=MUTED).grid(row=6, column=0, columnspan=3, sticky="w")
            ttk.Label(body, text="Join code").grid(row=7, column=0, sticky="w")
            self.code.insert(0, db.get_local("sync_code"))
            self.code.grid(row=7, column=1, sticky="w", pady=4)


        buttons = ttk.Frame(body)
        buttons.grid(row=8, column=0, columnspan=3, sticky="e", pady=(16, 0))
        self.go = ttk.Button(buttons, text="Join and copy my shop" if joining else "Save and sync", command=self.save)
        self.go.pack(side="right")
        ttk.Button(buttons, text="Cancel", style="Ghost.TButton", command=self.destroy).pack(side="right", padx=6)
        self.msg = ttk.Label(body, foreground=MUTED, wraplength=520)
        self.msg.grid(row=9, column=0, columnspan=3, sticky="w", pady=(8, 0))
        self.grab_set()

    def browse(self):
        path = filedialog.askdirectory(parent=self, title="Pick the shared shop folder")
        if path:
            self.folder.delete(0, tk.END)
            self.folder.insert(0, path)

    def save(self):
        folder, code = self.folder.get().strip(), self.code.get().strip()
        db = self.app.db
        if self.pc_name.get().strip():
            db.set_local("device_name", self.pc_name.get().strip())
        db.set_local("sync_folder", folder)
        if self.has_key and self.online_off.get():
            db.set_local("device_key", "")
            db.set_local("owner_session", "")
        online_wanted = (self.has_key and not self.online_off.get()) or bool(code) or self.new_shop.get()
        if self.joining and not folder and not code:
            raise ShopError("Enter the shop folder, the join code, or both.")
        if not folder and not online_wanted:
            db.set_local("last_sync", "Sharing is off")
            self.app.status.set("Sharing is off")
            self.destroy()
            return
        self.go.config(state="disabled")
        if (code or self.new_shop.get()) and not self.has_key:
            self.msg.config(text="Connecting…")
            name = (db.get_local("device_name") or "Shop PC")[:60]
            compact = "".join(ch for ch in code if ch.isalnum())

            def connect():
                if self.new_shop.get() and not code:
                    return ("key", online._rpc("device_first", {"p_name": name, "p_kind": "pc"}))
                join_error = ""
                if len(compact) == 10:
                    out = online._rpc("device_join", {"p_join_code": code, "p_name": name, "p_kind": "pc"}) or {}
                    if out.get("key"):
                        return ("key", out["key"])
                    join_error = out.get("error") or "That join code didn't work."
                if len(code) < 8:
                    raise ShopError(join_error or "Type the join code from the owner, like ABCDE-FGHJK.")
                try:  # the old shared sync code still works until the owner switches it off
                    return ("key", online._rpc("device_register_with_code",
                                               {"p_code": code, "p_name": name, "p_kind": "pc"}))
                except ShopError as e:
                    raise ShopError(join_error or str(e))

            def connected(result):
                db.set_local("device_key", result[1])
                db.set_local("sync_code", "")
                db.set_local("online_cursor", "0")
                self._sync()

            def failed(e):
                self.msg.config(text=str(e))
                self.go.config(state="normal")

            self.app.in_background(connect, connected, failed)
            return
        self._sync()

    def _sync(self):
        if not self.winfo_exists():
            return
        self.msg.config(text="Syncing… this can take a minute the first time.")
        if not self.app.request_sync(on_done=self.done):
            self.after(1000, self._sync)  # a sync was already running; try again when it ends

    def done(self, ok, msg):
        if not self.winfo_exists():
            return
        if ok:
            if self.joining and not self.app.db.has_owner():
                self.msg.config(text="Connected, but no shop was found there yet. Check the folder or code, "
                                     "and that the other PC has synced.")
                self.go.config(state="normal")
                return
            messagebox.showinfo("Sync", msg, parent=self)
            self.destroy()
        else:
            self.msg.config(text=msg)
            self.go.config(state="normal")


def _ago(iso: str | None) -> str:
    if not iso:
        return "never"
    try:
        then = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return str(iso)
    m = int((datetime.now(then.tzinfo) - then).total_seconds() // 60)
    return "just now" if m < 2 else f"{m} min ago" if m < 60 else f"{m // 60} h ago" if m < 48 * 60 else f"{m // 1440} days ago"


class DevicesDialog(tk.Toplevel):
    """Owner only: the shop's PCs and phones, removing one, and switching off the old shared sync code."""

    def __init__(self, master, app: ShopApp):
        super().__init__(master)
        self.app = app
        self.title("Devices")
        self.transient(master)
        self.geometry("720x460")
        body = ttk.Frame(self, padding=14)
        body.pack(fill="both", expand=True)
        self.info = ttk.Label(body, wraplength=680, justify="left")
        self.info.pack(anchor="w", pady=(0, 8))
        self.table = ttk.Treeview(body, columns=("name", "kind", "seen", "how"), show="headings", height=10)
        for c, t, w in (("name", "Name", 230), ("kind", "Type", 70), ("seen", "Last seen", 120), ("how", "Status", 200)):
            self.table.heading(c, text=t, anchor="w")
            self.table.column(c, width=w, anchor="w")
        self.table.pack(fill="both", expand=True)
        row = ttk.Frame(body)
        row.pack(fill="x", pady=(8, 0))
        ttk.Button(row, text="Remove selected device", command=self.remove).pack(side="left")
        self.code_btn = ttk.Button(row, text="Switch off the old sync code", command=self.code_off)
        ttk.Button(row, text="Close", style="Ghost.TButton", command=self.destroy).pack(side="right")
        self.devices = {}
        self.load()

    def load(self):
        self.info.config(text="Loading…")
        self.app.owner_rpc("owner_devices", self.show, lambda e: self.info.config(text=str(e)))

    def show(self, out):
        if not self.winfo_exists():
            return
        self.table.delete(*self.table.get_children())
        self.devices = {d["id"]: d for d in out.get("devices", [])}
        for d in self.devices.values():
            status = "removed" if d.get("removed") else "this PC" if d.get("this") else "active"
            self.table.insert("", tk.END, iid=d["id"], values=(
                d.get("name") or "Unnamed", {"pc": "PC", "phone": "Phone"}.get(d.get("kind"), "Device"),
                _ago(d.get("last_seen")), status))
        if out.get("sync_code_on"):
            self.info.config(text="The old shared sync code still works. Switch it off once every shop PC shows "
                                  "version 0.2.0 or newer and every staff phone has opened the app since the update. "
                                  "Devices that already have their own key keep working.")
            self.code_btn.pack(side="left", padx=8)
        else:
            self.info.config(text="The old shared sync code is switched off. New devices join with a join code.")
            self.code_btn.pack_forget()

    def remove(self):
        sel = self.table.selection()
        if not sel:
            raise ShopError("Select a device in the list first.")
        d = self.devices[sel[0]]
        if d.get("this"):
            raise ShopError("That's this PC. Remove it from another PC or phone.")
        if d.get("removed"):
            return
        if messagebox.askyesno("Remove device", f"Remove {d.get('name') or 'this device'}? It stops syncing straight "
                                                "away and has to join again with a new code.", parent=self):
            self.app.owner_rpc("owner_device_remove", lambda _o: self.load(), p_id=d["id"])

    def code_off(self):
        if messagebox.askyesno("Switch off the old sync code",
                               "Any PC or phone that hasn't updated yet will stop syncing until it joins with a join "
                               "code. Switch it off?", parent=self):
            self.app.owner_rpc("owner_sync_code_off", lambda _o: self.load())


SETTING_NAMES = {"shop_name": "Shop name", "tax_rate": "Tax rate", "momo": "Website MoMo number",
                 "delivery": "Website delivery", "low_stock": "Low-stock warning", "receipt_footer": "Receipt message",
                 "staff_discounts": "Staff can give discounts",
                 "bookings": "Setups and booking fees"}


def change_text(h: dict) -> str:
    """One line describing a change from the online change history."""
    o, n, kind = h.get("old") or {}, h.get("new") or {}, h.get("kind")
    name = n.get("name") or o.get("name") or n.get("title") or o.get("title") or ""

    def m(v):
        try:
            return money(Decimal(str(v)))
        except Exception:
            return str(v)

    if h.get("op") == "DELETE":
        return f"{kind} deleted {name}"
    if kind == "sale":
        if h.get("op") == "INSERT":
            extra = f", {n.get('customer')} owes {m(n.get('owed'))}" if n.get("customer") and n.get("owed") not in \
                (None, "", "0", "0.00") else ""
            return f"New sale {m(n.get('total'))} ({n.get('payment', '')}{extra}) by {n.get('staff_name', '?')}"
        if int(n.get("voided") or 0) and not int(o.get("voided") or 0):
            return f"Sale {m(n.get('total'))} undone: {n.get('void_reason') or 'no reason'}"
        return f"Sale {m(n.get('total'))} changed"
    if kind == "web_order":
        if h.get("op") == "INSERT":
            return f"New website order {n.get('reference', '')} {m(n.get('total'))}"
        bits = []
        if n.get("status") != o.get("status"):
            bits.append(f"{o.get('status') or 'new'} → {n.get('status')}")
        if n.get("paid") and not o.get("paid"):
            bits.append(f"marked paid ({n.get('payment', '')})")
        who = n.get("handled_by") or n.get("confirmed_by") or ""
        return f"Website order {n.get('reference') or o.get('reference') or ''}: {', '.join(bits) or 'updated'}" + \
            (f" · {who}" if who else "")
    if kind == "setting":
        def v(x):
            if isinstance(x, dict):
                return f"{x.get('number') or 'off'} {x.get('name', '')}".strip() if "number" in x else str(x.get("mode", x))
            return "" if x is None else str(x)
        before = "" if h.get("op") == "INSERT" else f"{v(o.get('value'))} → "
        return f"{SETTING_NAMES.get(h.get('uid'), h.get('uid'))}: {before}{v(n.get('value'))}"
    if kind == "product":
        if h.get("op") == "INSERT":
            return f"Added product {name} at {m(n.get('price'))}"
        bits = []
        if n.get("price") != o.get("price"):
            bits.append(f"price {m(o.get('price'))} → {m(n.get('price'))}")
        if n.get("name") != o.get("name"):
            bits.append(f"renamed from {o.get('name')}")
        if bool(int(n.get("hidden") or 0)) != bool(int(o.get("hidden") or 0)):
            bits.append("hidden" if int(n.get("hidden") or 0) else "shown again")
        if n.get("sizes") != o.get("sizes"):
            bits.append("sizes changed")
        if n.get("image") != o.get("image"):
            bits.append("photo changed")
        if n.get("stock_at") != o.get("stock_at") and "stock" in n:
            bits.append(f"stock set to {n.get('stock')}" if str(n.get("stock") or "") != "" else "stock no longer counted")
        return f"Product {name}: {', '.join(bits) or 'changed'}"
    if kind == "staff":
        if h.get("op") == "INSERT":
            return f"Added {'owner' if n.get('role') == 'owner' else 'staff member'} {name}"
        bits = []
        if h.get("pin_changed"):
            bits.append("PIN changed")
        if n.get("role") != o.get("role"):
            bits.append(f"role {o.get('role')} → {n.get('role')}")
        if bool(int(n.get("active") or 0)) != bool(int(o.get("active") or 0)):
            bits.append("allowed to sign in again" if int(n.get("active") or 0) else "can no longer sign in")
        if n.get("name") != o.get("name"):
            bits.append(f"renamed from {o.get('name')}")
        return f"Staff {name}: {', '.join(bits) or 'changed'}"
    if kind == "booking":
        who = (n.get("customer") or {}).get("name", "")
        if h.get("op") == "INSERT":
            return f"New booking {n.get('reference', '')}: {n.get('setup', '')} on {n.get('date', '')} for {who}"
        bits = []
        if n.get("status") != o.get("status"):
            bits.append(f"{o.get('status') or 'new'} → {n.get('status')}")
        if n.get("deposit_paid") and not o.get("deposit_paid"):
            bits.append("booking fee paid")
        if n.get("balance_sale_uid") and not o.get("balance_sale_uid"):
            bits.append("paid in full")
        return f"Booking {n.get('reference') or o.get('reference') or ''}: {', '.join(bits) or 'updated'}" + \
            (f" · {n.get('handled_by')}" if n.get("handled_by") else "")
    if kind == "debt_payment":
        return f"{n.get('customer', '?')} paid back {m(n.get('amount'))} ({n.get('payment', '')}) · {n.get('staff_name', '')}"
    if kind == "promo":
        state = "added" if h.get("op") == "INSERT" else "removed" if n.get("deleted") else "showing" if n.get("active") else "hidden"
        return f"Promotion {name or '(no title)'}: {state}"
    return f"{kind} {'added' if h.get('op') == 'INSERT' else 'changed'}"


class HistoryDialog(tk.Toplevel):
    """Owner only: every change made to the shop online, with who made it. Nobody can edit this list."""

    def __init__(self, master, app: ShopApp):
        super().__init__(master)
        self.app = app
        self.title("Change history")
        self.transient(master)
        self.geometry("980x560")
        body = ttk.Frame(self, padding=14)
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="Every change to prices, staff, settings, sales and website orders, with who made it "
                             "and on which device. Nobody can edit or delete this list.", foreground=MUTED,
                  wraplength=940).pack(anchor="w")
        self.all = tk.BooleanVar()
        ttk.Checkbutton(body, text="Show every new sale and order too", variable=self.all,
                        command=self.draw).pack(anchor="w", pady=6)
        self.table = ttk.Treeview(body, columns=("when", "what", "who"), show="headings")
        for c, t, w in (("when", "When", 140), ("what", "What changed", 560), ("who", "Who", 230)):
            self.table.heading(c, text=t, anchor="w")
            self.table.column(c, width=w, anchor="w")
        self.table.pack(fill="both", expand=True)
        row = ttk.Frame(body)
        row.pack(fill="x", pady=(8, 0))
        self.more = ttk.Button(row, text="Load older", command=self.load)
        self.more.pack(side="left")
        self.note = ttk.Label(row, foreground=MUTED)
        self.note.pack(side="left", padx=10)
        ttk.Button(row, text="Close", style="Ghost.TButton", command=self.destroy).pack(side="right")
        self.items: list[dict] = []
        self.load()

    def load(self):
        self.note.config(text="Loading…")
        before = self.items[-1]["id"] if self.items else None
        self.app.owner_rpc("owner_history", self.got, lambda e: self.note.config(text=str(e)),
                           p_before=before, p_limit=200)

    def got(self, more):
        if not self.winfo_exists():
            return
        more = more or []
        self.items += more
        self.note.config(text="" if len(more) == 200 else "That's everything.")
        self.draw()

    def draw(self):
        self.table.delete(*self.table.get_children())
        for h in self.items:
            if not self.all.get() and h.get("op") == "INSERT" and h.get("kind") in ("sale", "web_order"):
                continue
            try:
                when = datetime.fromisoformat(str(h["at"]).replace("Z", "+00:00")).astimezone().strftime("%Y-%m-%d %H:%M")
            except ValueError:
                when = str(h.get("at", ""))
            self.table.insert("", tk.END, values=(when, change_text(h), h.get("actor", "")))


def self_test(marker: str) -> int:
    """Used by the build machine: open the window parts, then write 'ok <version>' to marker."""
    import os
    import sys
    try:
        from PIL import ImageTk  # noqa: F401  (photos need it inside the .exe)
        import certifi  # our own certificate list must be inside the app (see use_bundled_certificates)
        if not os.path.exists(certifi.where()) or os.environ.get("SSL_CERT_FILE") != certifi.where():
            raise RuntimeError("the certificate list isn't in the app")
        root = tk.Tk()
        theme.load_fonts()
        theme.apply_style(root)
        theme.logo(root).pack()
        # product cards: Pillow's fonts and drawing must work inside the app
        tk.Label(root, image=ImageTk.PhotoImage(cards.render("Gift box", "GHS 10.00", None, 180, 3), master=root))
        root.update()
        root.destroy()
        latest = updater._latest_from_page()  # the update check must work from a Windows .exe too
        result = f"ok {__version__} {os.path.basename(sys.executable)} latest={latest}"
        # and a secure connection to the online shop (any answer, even "not allowed", means it worked)
        import urllib.error
        import urllib.request
        from .sync import ONLINE_URL
        try:
            urllib.request.urlopen(ONLINE_URL + "/rest/v1/", timeout=15).close()
        except urllib.error.HTTPError:
            pass
        result += " online=ok"
        finger = biometrics.availability()
        if finger.startswith("error"):  # the Windows Hello / Touch ID check itself must work inside the app
            raise RuntimeError(f"fingerprint check: {finger}")
        result += f" fingerprint={finger.split(':')[0]}"
    except Exception as e:
        result = f"failed {type(e).__name__}: {e}"
    with open(marker, "w", encoding="utf-8") as fh:
        fh.write(result)
    return 0 if result.startswith("ok") else 1


def use_bundled_certificates():
    """Secure (https) connections need a list of trusted certificates.
    Mac: the app's own Python can't see the Mac's list at all.
    Windows: Python only sees the certificates Windows has already downloaded; a PC that never opened a
    site using the same certificate authority (or an older, rarely updated PC) is missing some, and every
    connection to GitHub or the online shop then failed as "no internet". Ship our own up-to-date list too:
    on Windows it is used together with the PC's own, so antivirus and company certificates still work."""
    import os
    try:
        import certifi
        os.environ["SSL_CERT_FILE"] = certifi.where()
    except Exception:
        pass


def main():
    import os
    import sys
    use_bundled_certificates()
    theme.load_fonts()  # before the first window, so the Mac sees them too
    marker = os.environ.pop("SHOPSALES_SELF_TEST", "")
    if marker:
        sys.exit(self_test(marker))
    if "--test-update" in sys.argv:
        # build machine only: swap this .exe for new.exe beside it, like a real update does
        new, marker = updater.test_update_paths()
        os.environ["SHOPSALES_SELF_TEST"] = str(marker)
        updater.install_and_restart(new)
    db = ShopDB()
    try:
        ShopApp(db).mainloop()
    finally:
        db.close()
