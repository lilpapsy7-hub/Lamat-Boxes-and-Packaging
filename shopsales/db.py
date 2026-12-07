"""Data layer for Shop Sales: SQLite storage, sign-in, products, sales and reports.

Kept free of any window code so it can be tested on its own.
"""
from __future__ import annotations

import csv
import hashlib
import hmac
import json
import os
import secrets
import socket
import sys
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

CURRENCY = "GHS"
CENT = Decimal("0.01")
PAYMENT_METHODS = ("Cash", "MoMo", "Card")
ROLES = ("owner", "staff")

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staff (
    id        INTEGER PRIMARY KEY,
    name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role      TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
    pin_salt  TEXT NOT NULL,
    pin_hash  TEXT NOT NULL,
    active    INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS products (
    id        INTEGER PRIMARY KEY,
    name      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    price     TEXT NOT NULL,
    category  TEXT NOT NULL DEFAULT '',
    hidden    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sales (
    id            INTEGER PRIMARY KEY,
    created_at    TEXT NOT NULL,
    staff_id      INTEGER NOT NULL REFERENCES staff(id),
    subtotal      TEXT NOT NULL,
    tax_rate      TEXT NOT NULL,
    tax           TEXT NOT NULL,
    total         TEXT NOT NULL,
    payment       TEXT NOT NULL CHECK (payment IN ('Cash', 'MoMo', 'Card')),
    cash_given    TEXT,
    change_given  TEXT,
    reference     TEXT NOT NULL DEFAULT '',
    voided        INTEGER NOT NULL DEFAULT 0,
    void_reason   TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sale_items (
    id          INTEGER PRIMARY KEY,
    sale_id     INTEGER NOT NULL REFERENCES sales(id),
    product_id  INTEGER REFERENCES products(id),
    name        TEXT NOT NULL,
    price       TEXT NOT NULL,
    quantity    INTEGER NOT NULL CHECK (quantity > 0),
    line_total  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
CREATE TABLE IF NOT EXISTS web_orders (
    uid         TEXT PRIMARY KEY,
    updated_at  TEXT NOT NULL DEFAULT '',
    device      TEXT NOT NULL DEFAULT '',
    lseq        INTEGER NOT NULL DEFAULT 0,
    data        TEXT NOT NULL
);
"""

DEFAULT_SETTINGS = {"shop_name": "My Shop", "tax_rate": "10"}
SYNCED_SETTINGS = ("shop_name", "tax_rate", "delivery")
JSON_SETTINGS = ("delivery",)  # kept as text here, sent as an object (the phone app and website read it)

# Delivery: a sale line with this product_uid is a delivery fee, not a product. It isn't taxed.
DELIVERY_UID = "delivery"
DELIVERY_MODES = {
    "off": "No delivery, pickup only",
    "areas": "A fee for each area",
    "flat": "One flat fee",
    "free": "Free delivery",
    "rider": "Fee varies: agree it by phone",
}

# Columns added for syncing between PCs. Every shared row carries a uid that is the same on
# every PC, the time it last changed (UTC), the PC that changed it, and a local change
# counter (lseq) so each PC knows what it still has to send.
MIGRATIONS = {
    "settings": ["updated_at TEXT NOT NULL DEFAULT ''", "device TEXT NOT NULL DEFAULT ''",
                 "lseq INTEGER NOT NULL DEFAULT 0"],
    "staff": ["uid TEXT", "updated_at TEXT NOT NULL DEFAULT ''", "device TEXT NOT NULL DEFAULT ''",
              "lseq INTEGER NOT NULL DEFAULT 0"],
    "products": ["uid TEXT", "updated_at TEXT NOT NULL DEFAULT ''", "device TEXT NOT NULL DEFAULT ''",
                 "lseq INTEGER NOT NULL DEFAULT 0", "image TEXT NOT NULL DEFAULT ''",
                 "sizes TEXT NOT NULL DEFAULT '[]'"],
    "sales": ["uid TEXT", "staff_uid TEXT", "updated_at TEXT NOT NULL DEFAULT ''",
              "device TEXT NOT NULL DEFAULT ''", "lseq INTEGER NOT NULL DEFAULT 0"],
    "sale_items": ["product_uid TEXT"],
}


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_uid() -> str:
    return uuid.uuid4().hex


class ShopError(ValueError):
    """A problem the person can fix, with a message fit to show them."""


def money(amount: Decimal) -> str:
    return f"{CURRENCY} {Decimal(amount).quantize(CENT, ROUND_HALF_UP):,.2f}"


def parse_money(text: str, what: str = "Price") -> Decimal:
    try:
        value = Decimal(str(text).strip().replace(",", ""))
    except Exception:
        raise ShopError(f"{what} must be a number, like 12.50.")
    if not value.is_finite() or value < 0:
        raise ShopError(f"{what} must be a number, like 12.50.")
    return value.quantize(CENT, ROUND_HALF_UP)


def clean_sizes(sizes) -> list[tuple[str, Decimal]]:
    """Check a list of (size name, price) pairs. Names must be filled in and different."""
    out, seen = [], set()
    for name, price in sizes or ():
        name = str(name).strip()
        if not name:
            raise ShopError("Each size needs a name, like Small or A4.")
        if name.lower() in seen:
            raise ShopError(f"The size {name} is listed twice.")
        seen.add(name.lower())
        out.append((name, parse_money(price, f"The price for {name}")))
    return out


def sizes_to_json(sizes) -> str:
    return json.dumps([{"name": n, "price": str(p)} for n, p in sizes])


def sizes_from_json(text) -> tuple:
    try:
        items = json.loads(text) if isinstance(text, str) else (text or [])
        return tuple((str(i["name"]), parse_money(i["price"])) for i in items)
    except (ValueError, TypeError, KeyError, ShopError):
        return ()


def calculate_totals(lines, tax_rate: Decimal):
    """lines: iterable of (price, quantity). Same maths as the original checkout app."""
    subtotal = sum((Decimal(p) * q for p, q in lines), Decimal("0.00")).quantize(CENT, ROUND_HALF_UP)
    tax = (subtotal * Decimal(tax_rate) / 100).quantize(CENT, ROUND_HALF_UP)
    return subtotal, tax, subtotal + tax


def default_db_path() -> Path:
    if sys.platform == "darwin":
        base = str(Path.home() / "Library" / "Application Support")
    else:
        base = os.environ.get("APPDATA") or str(Path.home())
    folder = Path(base) / "ShopSales"
    folder.mkdir(parents=True, exist_ok=True)
    return folder / "shop.db"


def _hash_pin(pin: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), bytes.fromhex(salt), 120_000).hex()


NEW_PIN_MIN = 6  # new and changed PINs; older 4-digit PINs still sign in until they're changed
PIN_TRIES, PIN_LOCK_MINUTES = 5, 15


def _check_pin_format(pin: str) -> str:
    pin = str(pin).strip()
    if not (pin.isdigit() and NEW_PIN_MIN <= len(pin) <= 8):
        raise ShopError(f"PIN must be {NEW_PIN_MIN} to 8 digits.")
    return pin


class NeedsOnlineSignIn(ShopError):
    """This person's PIN is only checked by the online shop (the owner, on a PC that joined online)."""

    def __init__(self, uid: str, name: str):
        super().__init__(f"{name} signs in online. Connect this PC to the internet and try again.")
        self.uid, self.name = uid, name


@dataclass(frozen=True)
class Staff:
    id: int
    name: str
    role: str
    active: bool

    @property
    def is_owner(self) -> bool:
        return self.role == "owner"


@dataclass(frozen=True)
class Product:
    id: int
    name: str
    price: Decimal
    category: str
    hidden: bool
    image: str = ""  # public web address of the product photo, '' when there is none
    sizes: tuple = ()  # ((size name, price), ...); empty when the product has one size

    def line(self, size: str | None = None, quantity: int = 1) -> "CartLine":
        """A cart line for this product, in the given size."""
        if size is None:
            return CartLine(self.id, self.name, self.price, quantity)
        for name, price in self.sizes:
            if name == size:
                return CartLine(self.id, f"{self.name} ({name})", price, quantity)
        raise ShopError(f"{self.name} doesn't come in {size}.")


@dataclass
class CartLine:
    product_id: int
    name: str
    price: Decimal
    quantity: int
    product_uid: str | None = None  # set when the product isn't on this PC yet (website orders)

    @property
    def line_total(self) -> Decimal:
        return self.price * self.quantity

    @property
    def is_delivery(self) -> bool:
        return self.product_uid == DELIVERY_UID


def delivery_line(fee: str, area: str = "") -> CartLine:
    value = parse_money(fee, "The delivery fee")
    if value <= 0:
        raise ShopError("Type the delivery fee, like 25.")
    area = area.strip()
    return CartLine(None, f"Delivery ({area})" if area else "Delivery", value, 1, DELIVERY_UID)


def cart_totals(cart, tax_rate: Decimal):
    """Subtotal, tax and total for a cart. Delivery fees are added but not taxed, as on the website."""
    goods = calculate_totals(((l.price, l.quantity) for l in cart if not l.is_delivery), tax_rate)
    fees = sum((l.line_total for l in cart if l.is_delivery), Decimal("0.00")).quantize(CENT, ROUND_HALF_UP)
    return goods[0] + fees, goods[1], goods[2] + fees


class ShopDB:
    def __init__(self, path: str | Path | None = None):
        self.path = str(path or default_db_path())
        self.conn = sqlite3.connect(self.path, timeout=15)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        if self.path != ":memory:":
            self.conn.execute("PRAGMA journal_mode = WAL")  # lets the background sync and the till work at once
        self.conn.executescript(SCHEMA)
        self.conn.execute("CREATE TABLE IF NOT EXISTS local_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        for key, value in DEFAULT_SETTINGS.items():
            self.conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (key, value))
        self.conn.commit()
        self._migrate()

    def _migrate(self):
        with self.conn:
            for table, cols in MIGRATIONS.items():
                have = {r["name"] for r in self.conn.execute(f"PRAGMA table_info({table})")}
                for col in cols:
                    if col.split()[0] not in have:
                        self.conn.execute(f"ALTER TABLE {table} ADD COLUMN {col}")
            if self.get_local("device_id") == "":
                self.set_local("device_id", uuid.uuid4().hex[:12], commit=False)
                self.set_local("device_name", socket.gethostname() or "PC", commit=False)
            for table in ("staff", "products", "sales"):
                for row in self.conn.execute(f"SELECT id FROM {table} WHERE uid IS NULL").fetchall():
                    self.conn.execute(f"UPDATE {table} SET uid = ? WHERE id = ?", (new_uid(), row["id"]))
                    self._touch(table, row["id"])
                self.conn.execute(f"CREATE UNIQUE INDEX IF NOT EXISTS idx_{table}_uid ON {table}(uid)")
            if self.get_local("data_version", "1") < "2":
                # Older versions skipped website orders while syncing: fetch everything once more.
                self.set_local("online_cursor", "0", commit=False)
                self.set_local("folder_seen", "{}", commit=False)
                self.set_local("data_version", "2", commit=False)
            self.conn.execute("""UPDATE sales SET staff_uid = (SELECT uid FROM staff WHERE staff.id = sales.staff_id)
                                 WHERE staff_uid IS NULL""")
            self.conn.execute("""UPDATE sale_items SET product_uid =
                                 (SELECT uid FROM products WHERE products.id = sale_items.product_id)
                                 WHERE product_uid IS NULL AND product_id IS NOT NULL""")

    # ---------- local (this PC only, never synced) ----------
    def get_local(self, key: str, default: str = "") -> str:
        row = self.conn.execute("SELECT value FROM local_state WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default

    def set_local(self, key: str, value: str, commit: bool = True):
        self.conn.execute("INSERT OR REPLACE INTO local_state(key, value) VALUES (?, ?)", (key, str(value)))
        if commit:
            self.conn.commit()

    @property
    def device_id(self) -> str:
        return self.get_local("device_id")

    def _next_lseq(self) -> int:
        n = int(self.get_local("lseq", "0")) + 1
        self.set_local("lseq", str(n), commit=False)
        return n

    def _touch(self, table: str, row_id, key_col: str = "id"):
        """Mark a row as changed here, now, so it gets sent to the other PCs."""
        stamp = now_utc()
        row = self.conn.execute(f"SELECT updated_at FROM {table} WHERE {key_col} = ?", (row_id,)).fetchone()
        if row and row[0] and stamp <= row[0]:
            # Windows' clock can give the same time twice in a row; a change must always be newer
            # than the one before it, or the other PCs would ignore it.
            try:
                stamp = (datetime.fromisoformat(row[0]) + timedelta(microseconds=1)).isoformat(
                    timespec="microseconds")
            except ValueError:
                pass
        self.conn.execute(f"UPDATE {table} SET updated_at = ?, device = ?, lseq = ? WHERE {key_col} = ?",
                          (stamp, self.device_id, self._next_lseq(), row_id))

    def close(self):
        self.conn.close()

    # ---------- settings ----------
    def get_setting(self, key: str) -> str:
        row = self.conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else DEFAULT_SETTINGS.get(key, "")

    def set_setting(self, key: str, value: str):
        self.conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (key, str(value)))
        self.conn.execute("UPDATE settings SET value = ? WHERE key = ?", (str(value), key))
        self._touch("settings", key, "key")
        self.conn.commit()

    # ---------- website delivery ----------
    def delivery_options(self) -> dict:
        """{mode, flat_fee, areas:[{name, fee}]}, the same shape the phone app and website use."""
        try:
            d = json.loads(self.get_setting("delivery") or "null")
        except ValueError:
            d = None
        if not isinstance(d, dict) or d.get("mode") not in DELIVERY_MODES:
            return {"mode": "off", "flat_fee": "0", "areas": []}
        d.setdefault("flat_fee", "0")
        d["areas"] = [a for a in d.get("areas") or [] if isinstance(a, dict) and a.get("name")]
        return d

    def set_delivery_options(self, mode: str, flat_fee: str = "", areas_text: str = ""):
        """areas_text: one area per line, like 'Osu 20'."""
        if mode not in DELIVERY_MODES:
            raise ShopError("Pick a delivery option.")
        value = {"mode": mode, "flat_fee": "0", "areas": []}
        if mode == "flat":
            value["flat_fee"] = str(parse_money(flat_fee, "The delivery fee"))
        if mode == "areas":
            import re
            for raw in areas_text.splitlines():
                line = raw.strip()
                if not line:
                    continue
                m = re.match(r"^(.*?)[\s:,\-–]+(?:GHS|GH₵|₵)?\s*(\d+(?:\.\d{1,2})?)$", line, re.I)
                if not m or not m.group(1).strip():
                    raise ShopError(f'"{line}" needs an area name and a fee, like "Osu 20".')
                value["areas"].append({"name": m.group(1).strip()[:60], "fee": str(parse_money(m.group(2)))})
            if not value["areas"]:
                raise ShopError('Add at least one area, like "Osu 20".')
        self.set_setting("delivery", json.dumps(value))

    @property
    def tax_rate(self) -> Decimal:
        return Decimal(self.get_setting("tax_rate"))

    def set_tax_rate(self, text: str):
        try:
            rate = Decimal(str(text).strip())
        except Exception:
            raise ShopError("Tax rate must be a number, like 10.")
        if not rate.is_finite() or rate < 0 or rate > 100:
            raise ShopError("Tax rate must be between 0 and 100.")
        self.set_setting("tax_rate", str(rate))

    # ---------- staff ----------
    def has_owner(self) -> bool:
        return self.conn.execute("SELECT 1 FROM staff WHERE role = 'owner' AND active = 1").fetchone() is not None

    def add_staff(self, name: str, pin: str, role: str = "staff") -> Staff:
        name = name.strip()
        if not name:
            raise ShopError("Please enter a name.")
        if role not in ROLES:
            raise ShopError("Unknown role.")
        pin = _check_pin_format(pin)
        salt = secrets.token_hex(16)
        try:
            cur = self.conn.execute(
                "INSERT INTO staff(uid, name, role, pin_salt, pin_hash) VALUES (?, ?, ?, ?, ?)",
                (new_uid(), name, role, salt, _hash_pin(pin, salt)),
            )
        except sqlite3.IntegrityError:
            raise ShopError(f"Someone called {name} already exists.")
        self._touch("staff", cur.lastrowid)
        self.conn.commit()
        return Staff(cur.lastrowid, name, role, True)

    def list_staff(self, include_inactive: bool = True) -> list[Staff]:
        sql = "SELECT id, name, role, active FROM staff"
        if not include_inactive:
            sql += " WHERE active = 1"
        rows = self.conn.execute(sql + " ORDER BY role, name").fetchall()
        return [Staff(r["id"], r["name"], r["role"], bool(r["active"])) for r in rows]

    def set_staff_active(self, staff_id: int, active: bool):
        row = self.conn.execute("SELECT role FROM staff WHERE id = ?", (staff_id,)).fetchone()
        if row and row["role"] == "owner" and not active:
            owners = self.conn.execute(
                "SELECT COUNT(*) FROM staff WHERE role = 'owner' AND active = 1").fetchone()[0]
            if owners <= 1:
                raise ShopError("You can't turn off the only owner.")
        self.conn.execute("UPDATE staff SET active = ? WHERE id = ?", (int(active), staff_id))
        self._touch("staff", staff_id)
        self.conn.commit()

    def reset_pin(self, staff_id: int, pin: str):
        pin = _check_pin_format(pin)
        salt = secrets.token_hex(16)
        self.conn.execute("UPDATE staff SET pin_salt = ?, pin_hash = ? WHERE id = ?",
                          (salt, _hash_pin(pin, salt), staff_id))
        self._touch("staff", staff_id)
        self.conn.commit()

    def sign_in(self, name: str, pin: str) -> Staff:
        row = self.conn.execute(
            "SELECT * FROM staff WHERE name = ? AND active = 1", (name.strip(),)).fetchone()
        pin = str(pin).strip()
        key = row["uid"] if row is not None else name.strip().lower()
        fails = json.loads(self.get_local("pin_fails", "{}") or "{}")
        cutoff = (datetime.now(timezone.utc) - timedelta(minutes=PIN_LOCK_MINUTES)).isoformat()
        recent = [t for t in fails.get(key, []) if t > cutoff]
        if len(recent) >= PIN_TRIES:
            raise ShopError(f"Too many wrong PINs. Wait {PIN_LOCK_MINUTES} minutes, then try again.")
        if row is not None and not row["pin_hash"]:
            raise NeedsOnlineSignIn(row["uid"], row["name"])
        if row is None or not pin.isdigit() or not hmac.compare_digest(
                _hash_pin(pin, row["pin_salt"]), row["pin_hash"]):
            fails[key] = recent + [datetime.now(timezone.utc).isoformat()]
            self.set_local("pin_fails", json.dumps(fails))
            raise ShopError("Name or PIN is wrong.")
        if key in fails:
            fails.pop(key)
            self.set_local("pin_fails", json.dumps(fails))
        return Staff(row["id"], row["name"], row["role"], True)

    def staff_by_uid(self, uid: str) -> Staff:
        row = self.conn.execute("SELECT * FROM staff WHERE uid = ? AND active = 1", (uid,)).fetchone()
        if row is None:
            raise ShopError("That person can't sign in here.")
        return Staff(row["id"], row["name"], row["role"], True)

    def staff_uid(self, staff_id: int) -> str:
        return self.conn.execute("SELECT uid FROM staff WHERE id = ?", (staff_id,)).fetchone()["uid"]

    # ---------- products ----------
    @staticmethod
    def _product_fields(name: str, price: str, sizes):
        name = name.strip()
        if not name:
            raise ShopError("Please enter a product name.")
        sizes = clean_sizes(sizes)
        if sizes and not str(price).strip():
            value = min(p for _n, p in sizes)  # the "from" price
        else:
            value = parse_money(price)
        return name, value, sizes

    def add_product(self, name: str, price: str, category: str = "", sizes=()) -> Product:
        name, value, sizes = self._product_fields(name, price, sizes)
        try:
            cur = self.conn.execute(
                "INSERT INTO products(uid, name, price, category, sizes) VALUES (?, ?, ?, ?, ?)",
                (new_uid(), name, str(value), category.strip(), sizes_to_json(sizes)))
        except sqlite3.IntegrityError:
            raise ShopError(f"A product called {name} already exists.")
        self._touch("products", cur.lastrowid)
        self.conn.commit()
        return Product(cur.lastrowid, name, value, category.strip(), False, "", tuple(sizes))

    def update_product(self, product_id: int, name: str, price: str, category: str, hidden: bool, sizes=None):
        """sizes=None leaves the product's sizes as they are."""
        if sizes is None:
            row = self.conn.execute("SELECT sizes FROM products WHERE id = ?", (product_id,)).fetchone()
            sizes = sizes_from_json(row["sizes"]) if row else ()
        name, value, sizes = self._product_fields(name, price, sizes)
        try:
            self.conn.execute(
                "UPDATE products SET name = ?, price = ?, category = ?, hidden = ?, sizes = ? WHERE id = ?",
                (name, str(value), category.strip(), int(hidden), sizes_to_json(sizes), product_id))
        except sqlite3.IntegrityError:
            raise ShopError(f"A product called {name} already exists.")
        self._touch("products", product_id)
        self.conn.commit()

    def list_products(self, include_hidden: bool = False, search: str = "", category: str = "") -> list[Product]:
        sql = "SELECT * FROM products WHERE 1 = 1"
        args: list = []
        if not include_hidden:
            sql += " AND hidden = 0"
        if search.strip():
            sql += " AND name LIKE ?"
            args.append(f"%{search.strip()}%")
        if category:
            sql += " AND category = ?"
            args.append(category)
        rows = self.conn.execute(sql + " ORDER BY category, name", args).fetchall()
        return [Product(r["id"], r["name"], Decimal(r["price"]), r["category"], bool(r["hidden"]), r["image"],
                        sizes_from_json(r["sizes"]))
                for r in rows]

    def set_product_image(self, product_id: int, url: str):
        self.conn.execute("UPDATE products SET image = ? WHERE id = ?", (url or "", product_id))
        self._touch("products", product_id)
        self.conn.commit()

    def product_uid(self, product_id: int) -> str:
        row = self.conn.execute("SELECT uid FROM products WHERE id = ?", (product_id,)).fetchone()
        if row is None:
            raise ShopError("That product no longer exists.")
        return row["uid"]

    def categories(self) -> list[str]:
        rows = self.conn.execute(
            "SELECT DISTINCT category FROM products WHERE hidden = 0 AND category != '' ORDER BY category")
        return [r[0] for r in rows]

    # ---------- sales ----------
    def record_sale(self, staff: Staff, cart: list[CartLine], payment: str,
                    cash_given: str | None = None, reference: str = "", when: datetime | None = None,
                    web_order_uid: str | None = None) -> int:
        if not cart:
            raise ShopError("The cart is empty.")
        if payment not in PAYMENT_METHODS:
            raise ShopError("Pick how the customer paid.")
        tax_rate = self.tax_rate
        subtotal, tax, total = cart_totals(cart, tax_rate)
        given = change = None
        if payment == "Cash":
            if cash_given is None or str(cash_given).strip() == "":
                given = total
            else:
                given = parse_money(cash_given, "Cash given")
            if given < total:
                raise ShopError(f"Cash given is less than the total of {money(total)}.")
            change = given - total
        when = when or datetime.now()
        with self.conn:
            cur = self.conn.execute(
                """INSERT INTO sales(uid, created_at, staff_id, staff_uid, subtotal, tax_rate, tax, total,
                                     payment, cash_given, change_given, reference)
                   VALUES (?, ?, ?, (SELECT uid FROM staff WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?)""",
                (new_uid(), when.isoformat(timespec="seconds"), staff.id, staff.id, str(subtotal), str(tax_rate), str(tax),
                 str(total), payment, None if given is None else str(given),
                 None if change is None else str(change), reference.strip()))
            sale_id = cur.lastrowid
            self.conn.executemany(
                """INSERT INTO sale_items(sale_id, product_id, product_uid, name, price, quantity, line_total)
                   VALUES (?, ?, COALESCE(?, (SELECT uid FROM products WHERE id = ?)), ?, ?, ?, ?)""",
                [(sale_id, l.product_id, l.product_uid, l.product_id, l.name, str(l.price), l.quantity, str(l.line_total))
                 for l in cart])
            self._touch("sales", sale_id)
            if web_order_uid:
                sale_uid = self.conn.execute("SELECT uid FROM sales WHERE id = ?", (sale_id,)).fetchone()["uid"]
                self._set_web_order(web_order_uid, "collected", staff.name, sale_uid)
        return sale_id

    def get_sale(self, sale_id: int) -> dict:
        sale = self.conn.execute(
            "SELECT s.*, st.name AS staff_name FROM sales s JOIN staff st ON st.id = s.staff_id WHERE s.id = ?",
            (sale_id,)).fetchone()
        if sale is None:
            raise ShopError("Sale not found.")
        items = self.conn.execute("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id", (sale_id,)).fetchall()
        return {"sale": dict(sale), "items": [dict(i) for i in items]}

    def void_sale(self, sale_id: int, by: Staff, reason: str):
        if not by.is_owner:
            raise ShopError("Only the owner can undo a sale.")
        if not reason.strip():
            raise ShopError("Please give a reason for undoing the sale.")
        self.conn.execute("UPDATE sales SET voided = 1, void_reason = ? WHERE id = ?",
                          (f"{reason.strip()} (by {by.name})", sale_id))
        self._touch("sales", sale_id)
        self.conn.commit()

    def list_sales(self, start: date, end: date, staff_id: int | None = None) -> list[dict]:
        """Sales from the start of `start` to the end of `end`, newest first."""
        sql = """SELECT s.*, st.name AS staff_name FROM sales s JOIN staff st ON st.id = s.staff_id
                 WHERE s.created_at >= ? AND s.created_at < ?"""
        args: list = [start.isoformat(), (end + timedelta(days=1)).isoformat()]
        if staff_id is not None:
            sql += " AND s.staff_id = ?"
            args.append(staff_id)
        return [dict(r) for r in self.conn.execute(sql + " ORDER BY s.created_at DESC, s.id DESC", args)]

    def report(self, start: date, end: date, staff_id: int | None = None) -> dict:
        sales = [s for s in self.list_sales(start, end, staff_id) if not s["voided"]]
        by_payment = {m: Decimal("0.00") for m in PAYMENT_METHODS}
        by_staff: dict[str, Decimal] = {}
        total = tax = Decimal("0.00")
        for s in sales:
            t = Decimal(s["total"])
            total += t
            tax += Decimal(s["tax"])
            by_payment[s["payment"]] += t
            by_staff[s["staff_name"]] = by_staff.get(s["staff_name"], Decimal("0.00")) + t
        best: list[tuple[str, int, Decimal]] = []
        if sales:
            ids = [s["id"] for s in sales]
            marks = ",".join("?" * len(ids))
            totals: dict[str, list] = {}
            for r in self.conn.execute(f"SELECT name, quantity, line_total FROM sale_items WHERE sale_id IN ({marks})"
                                         " AND COALESCE(product_uid, '') != 'delivery'", ids):
                entry = totals.setdefault(r["name"], [0, Decimal("0.00")])
                entry[0] += r["quantity"]
                entry[1] += Decimal(r["line_total"])
            best = sorted(((n, q, v) for n, (q, v) in totals.items()), key=lambda x: (-x[2], x[0]))
        return {
            "count": len(sales),
            "total": total,
            "tax": tax,
            "by_payment": by_payment,
            "by_staff": dict(sorted(by_staff.items(), key=lambda kv: -kv[1])),
            "best_sellers": best,
        }

    def export_csv(self, start: date, end: date, path: str | Path) -> int:
        """One row per item sold. Returns the number of rows written."""
        rows = self.conn.execute(
            """SELECT s.id, s.created_at, st.name AS staff_name, s.payment, s.reference, s.voided,
                      i.name, i.quantity, i.price, i.line_total, s.subtotal, s.tax, s.total
               FROM sales s JOIN staff st ON st.id = s.staff_id JOIN sale_items i ON i.sale_id = s.id
               WHERE s.created_at >= ? AND s.created_at < ?
               ORDER BY s.created_at, s.id, i.id""",
            (start.isoformat(), (end + timedelta(days=1)).isoformat())).fetchall()
        with open(path, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.writer(f)
            w.writerow(["Sale no", "Date and time", "Staff", "Payment", "MoMo reference", "Undone",
                        "Item", "Qty", f"Unit price ({CURRENCY})", f"Line total ({CURRENCY})",
                        f"Sale subtotal ({CURRENCY})", f"Sale tax ({CURRENCY})", f"Sale total ({CURRENCY})"])
            for r in rows:
                w.writerow([r["id"], r["created_at"].replace("T", " "), r["staff_name"], r["payment"],
                            r["reference"], "Yes" if r["voided"] else "No", r["name"], r["quantity"],
                            r["price"], r["line_total"], r["subtotal"], r["tax"], r["total"]])
        return len(rows)

    # ---------- sync: turning rows into shareable records and back ----------
    def records(self, after_lseq: int = 0) -> list[dict]:
        """Every shared row changed on this PC (or merged into it) after `after_lseq`."""
        out: list[dict] = []
        q = self.conn.execute
        for r in q("SELECT * FROM settings WHERE lseq > ? AND updated_at != ''", (after_lseq,)):
            if r["key"] in SYNCED_SETTINGS:
                value = r["value"]
                if r["key"] in JSON_SETTINGS:
                    try:
                        value = json.loads(value)
                    except ValueError:
                        continue
                out.append(self._rec("setting", r["key"], r, {"value": value}))
        for r in q("SELECT * FROM staff WHERE lseq > ?", (after_lseq,)):
            keys = ("name", "role", "pin_salt", "pin_hash", "active") if r["pin_hash"] else ("name", "role", "active")
            out.append(self._rec("staff", r["uid"], r, {k: r[k] for k in keys}))
        for r in q("SELECT * FROM products WHERE lseq > ?", (after_lseq,)):
            out.append(self._rec("product", r["uid"], r, {k: r[k] for k in
                                 ("name", "price", "category", "hidden", "image")} |
                                 {"sizes": json.loads(r["sizes"] or "[]")}))
        for r in q("SELECT * FROM web_orders WHERE lseq > ?", (after_lseq,)):
            out.append(self._rec("web_order", r["uid"], r, json.loads(r["data"])))
        for r in q("""SELECT s.*, st.name AS staff_name FROM sales s JOIN staff st ON st.id = s.staff_id
                      WHERE s.lseq > ?""", (after_lseq,)).fetchall():
            data = {k: r[k] for k in ("created_at", "staff_uid", "staff_name", "subtotal", "tax_rate", "tax",
                                      "total", "payment", "cash_given", "change_given", "reference",
                                      "voided", "void_reason")}
            data["items"] = [{k: i[k] for k in ("product_uid", "name", "price", "quantity", "line_total")}
                             for i in q("SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id", (r["id"],))]
            out.append(self._rec("sale", r["uid"], r, data))
        return out

    @staticmethod
    def _rec(kind, uid, row, data) -> dict:
        return {"kind": kind, "uid": uid, "updated_at": row["updated_at"], "device": row["device"], "data": data}

    @property
    def last_lseq(self) -> int:
        return int(self.get_local("lseq", "0"))

    def merge(self, records: list[dict]) -> int:
        """Bring in records from other PCs. The newest change to each record wins.
        Returns how many records changed something here."""
        order = {"setting": 0, "staff": 1, "product": 2, "sale": 3, "web_order": 4}
        changed = 0
        with self.conn:
            for rec in sorted(records, key=lambda r: order.get(r.get("kind"), 9)):
                try:
                    handler = getattr(self, f"_merge_{rec['kind']}")
                except (AttributeError, KeyError):
                    continue
                if handler(rec):
                    changed += 1
        return changed

    @staticmethod
    def _newer(rec, row) -> bool:
        return row is None or (rec["updated_at"], rec["device"]) > (row["updated_at"], row["device"])

    def _stamp(self, table, key_col, key, rec):
        self.conn.execute(f"UPDATE {table} SET updated_at = ?, device = ?, lseq = ? WHERE {key_col} = ?",
                          (rec["updated_at"], rec["device"], self._next_lseq(), key))

    def _free_name(self, table, name, uid) -> str:
        """Two PCs may each add 'Bread' before syncing. Keep both, the second one renamed."""
        clash = self.conn.execute(f"SELECT uid FROM {table} WHERE name = ? AND uid != ?", (name, uid)).fetchone()
        return f"{name} ({uid[:4]})" if clash else name

    def _merge_setting(self, rec) -> bool:
        key = rec["uid"]
        if key not in SYNCED_SETTINGS:
            return False
        row = self.conn.execute("SELECT * FROM settings WHERE key = ?", (key,)).fetchone()
        if not self._newer(rec, row):
            return False
        value = rec["data"]["value"]
        if key in JSON_SETTINGS:
            value = json.dumps(value)
        self.conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (key, value))
        self.conn.execute("UPDATE settings SET value = ? WHERE key = ?", (value, key))
        self._stamp("settings", "key", key, rec)
        return True

    def _merge_staff(self, rec) -> bool:
        d, uid = rec["data"], rec["uid"]
        row = self.conn.execute("SELECT * FROM staff WHERE uid = ?", (uid,)).fetchone()
        if not self._newer(rec, row):
            return False
        name = self._free_name("staff", d["name"], uid)
        # The online shop never sends the owner's PIN check data: keep what this PC already has.
        salt, pin_hash = d.get("pin_salt") or "", d.get("pin_hash") or ""
        if not pin_hash and row is not None:
            salt, pin_hash = row["pin_salt"], row["pin_hash"]
        if row is None:
            self.conn.execute("INSERT INTO staff(uid, name, role, pin_salt, pin_hash, active) VALUES (?,?,?,?,?,?)",
                              (uid, name, d["role"], salt, pin_hash, int(d["active"])))
        else:
            self.conn.execute("UPDATE staff SET name=?, role=?, pin_salt=?, pin_hash=?, active=? WHERE uid=?",
                              (name, d["role"], salt, pin_hash, int(d["active"]), uid))
        self._stamp("staff", "uid", uid, rec)
        return True

    def _merge_product(self, rec) -> bool:
        d, uid = rec["data"], rec["uid"]
        row = self.conn.execute("SELECT * FROM products WHERE uid = ?", (uid,)).fetchone()
        if not self._newer(rec, row):
            return False
        name = self._free_name("products", d["name"], uid)
        # A change from an older app version has no "image": keep the photo we already have.
        image = d["image"] if "image" in d else (row["image"] if row is not None else "")
        if "sizes" in d:
            sizes = sizes_to_json(sizes_from_json(d["sizes"]))
        else:
            sizes = row["sizes"] if row is not None else "[]"
        if row is None:
            self.conn.execute(
                "INSERT INTO products(uid, name, price, category, hidden, image, sizes) VALUES (?,?,?,?,?,?,?)",
                (uid, name, d["price"], d["category"], int(d["hidden"]), image or "", sizes))
        else:
            self.conn.execute(
                "UPDATE products SET name=?, price=?, category=?, hidden=?, image=?, sizes=? WHERE uid=?",
                (name, d["price"], d["category"], int(d["hidden"]), image or "", sizes, uid))
        self._stamp("products", "uid", uid, rec)
        return True

    def _staff_id_for(self, staff_uid, staff_name) -> int:
        row = self.conn.execute("SELECT id FROM staff WHERE uid = ?", (staff_uid,)).fetchone()
        if row:
            return row["id"]
        # The person's own record hasn't arrived yet: keep a placeholder that can't sign in.
        # updated_at stays '' so their real record replaces it when it arrives.
        cur = self.conn.execute(
            "INSERT INTO staff(uid, name, role, pin_salt, pin_hash, active) VALUES (?, ?, 'staff', '', '', 0)",
            (staff_uid, self._free_name("staff", staff_name or "Unknown", staff_uid)))
        return cur.lastrowid

    def _merge_sale(self, rec) -> bool:
        d, uid = rec["data"], rec["uid"]
        row = self.conn.execute("SELECT * FROM sales WHERE uid = ?", (uid,)).fetchone()
        if not self._newer(rec, row):
            return False
        if row is not None:  # a sale's items never change; only undo can
            self.conn.execute("UPDATE sales SET voided = ?, void_reason = ? WHERE uid = ?",
                              (int(d["voided"]), d["void_reason"], uid))
        else:
            staff_id = self._staff_id_for(d["staff_uid"], d.get("staff_name"))
            cur = self.conn.execute(
                """INSERT INTO sales(uid, created_at, staff_id, staff_uid, subtotal, tax_rate, tax, total, payment,
                                     cash_given, change_given, reference, voided, void_reason)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (uid, d["created_at"], staff_id, d["staff_uid"], d["subtotal"], d["tax_rate"], d["tax"],
                 d["total"], d["payment"], d["cash_given"], d["change_given"], d["reference"],
                 int(d["voided"]), d["void_reason"]))
            for i in d["items"]:
                prod = self.conn.execute("SELECT id FROM products WHERE uid = ?", (i["product_uid"],)).fetchone()
                self.conn.execute(
                    """INSERT INTO sale_items(sale_id, product_id, product_uid, name, price, quantity, line_total)
                       VALUES (?,?,?,?,?,?,?)""",
                    (cur.lastrowid, prod["id"] if prod else None, i["product_uid"], i["name"], i["price"],
                     i["quantity"], i["line_total"]))
        self._stamp("sales", "uid", uid, rec)
        return True

    # ---------- website orders (placed on the customer website; handled here or on a phone) ----------
    def _merge_web_order(self, rec) -> bool:
        row = self.conn.execute("SELECT * FROM web_orders WHERE uid = ?", (rec["uid"],)).fetchone()
        if not self._newer(rec, row):
            return False
        self.conn.execute("INSERT OR REPLACE INTO web_orders(uid, updated_at, device, lseq, data) VALUES (?,?,?,?,?)",
                          (rec["uid"], rec["updated_at"], rec["device"], self._next_lseq(), json.dumps(rec["data"])))
        return True

    def list_web_orders(self) -> list[dict]:
        """Newest first. Each is the order's data plus its uid."""
        orders = [dict(json.loads(r["data"]), uid=r["uid"]) for r in self.conn.execute("SELECT * FROM web_orders")]
        return sorted(orders, key=lambda o: (str(o.get("created_at", "")), str(o.get("reference", ""))), reverse=True)

    def new_web_orders(self) -> int:
        return sum(1 for o in self.list_web_orders() if o.get("status") == "new")

    def get_web_order(self, uid: str) -> dict:
        row = self.conn.execute("SELECT data FROM web_orders WHERE uid = ?", (uid,)).fetchone()
        if row is None:
            raise ShopError("That website order isn't here.")
        return dict(json.loads(row["data"]), uid=uid)

    def _set_web_order(self, uid: str, status: str, by_name: str, sale_uid: str = ""):
        data = self.get_web_order(uid)
        data.pop("uid", None)
        data.update(status=status, handled_by=by_name, handled_at=datetime.now().isoformat(timespec="seconds"),
                    sale_uid=sale_uid)
        self.conn.execute("UPDATE web_orders SET data = ? WHERE uid = ?", (json.dumps(data), uid))
        self._touch("web_orders", uid, "uid")

    def finish_web_order(self, uid: str, status: str, by: Staff):
        """Mark a website order handed over (already paid online) or cancelled (not paid)."""
        order = self.get_web_order(uid)
        if order.get("status") != "new":
            raise ShopError("This order has already been dealt with.")
        if status == "cancelled" and order.get("paid"):
            raise ShopError("This order was paid online, so it can't be cancelled here. Refund it in Paystack first.")
        with self.conn:
            self._set_web_order(uid, status, by.name, order.get("sale_uid", "") if status == "collected" else "")

    def cart_for_web_order(self, uid: str) -> list[CartLine]:
        """The order's items as a cart, so staff can take payment when the customer collects."""
        lines = []
        for i in self.get_web_order(uid).get("items", []):
            prod = self.conn.execute("SELECT id FROM products WHERE uid = ?", (i.get("product_uid"),)).fetchone()
            lines.append(CartLine(prod["id"] if prod else None, i["name"], Decimal(i["price"]), int(i["quantity"]),
                                  i.get("product_uid")))
        return lines


MY_SALES_PERIODS = ("Today", "Yesterday", "This week", "This month")


def period_range(period: str, today: date) -> tuple[date, date]:
    """First and last day of a named period. Weeks start on Monday."""
    if period == "Yesterday":
        d = today - timedelta(days=1)
        return d, d
    if period == "This week":
        return today - timedelta(days=today.weekday()), today
    if period == "This month":
        return today.replace(day=1), today
    return today, today
