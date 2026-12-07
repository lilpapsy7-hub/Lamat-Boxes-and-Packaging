"""Receipts: the text of a receipt, and sending it to the printer.

Plain text in a fixed-width font prints the same on a small receipt printer (58 mm or 80 mm)
and on an ordinary A4 printer.
"""
from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import textwrap
from decimal import Decimal
from pathlib import Path

from .db import ShopError, money

# letters per line for each paper; kept local to each PC because each PC has its own printer
PAPER = {"58mm": ("Small receipt printer (58 mm)", 32),
         "80mm": ("Wide receipt printer (80 mm)", 42),
         "a4": ("Ordinary printer (A4)", 60)}
DEFAULT_PAPER = "80mm"


def width_for(paper: str) -> int:
    return PAPER.get(paper, PAPER[DEFAULT_PAPER])[1]


def _row(left: str, right: str, width: int) -> str:
    room = width - len(right) - 1
    if len(left) > room:
        return "\n".join(_wrap(left, width, "  ") + [right.rjust(width)])
    return left.ljust(room) + " " + right


def _wrap(text: str, width: int, indent: str = "") -> list[str]:
    return textwrap.wrap(text, width, subsequent_indent=indent) or [""]


def sale_receipt(data: dict, shop_name: str, footer: str = "", width: int = 42) -> list[str]:
    """Lines of a receipt for a sale from ShopDB.get_sale()."""
    sale, items = data["sale"], data["items"]
    m = lambda v: money(Decimal(str(v or "0")))  # noqa: E731
    rule = "-" * width
    out = [line.center(width).rstrip() for line in _wrap(shop_name.upper(), width)]
    out += [rule, f"Sale no. {sale['id']}", sale["created_at"].replace("T", " "), f"Served by {sale['staff_name']}"]
    if sale.get("customer"):
        who = sale["customer"] + (f" ({sale['customer_phone']})" if sale.get("customer_phone") else "")
        out += _wrap(f"Customer: {who}", width, "  ")
    out.append(rule)
    for i in items:
        out += _wrap(f"{i['quantity']} x {i['name']}", width, "  ")
        each = f"  {m(i['price'])} each" if i["quantity"] != 1 or i.get("list_price") else ""
        out.append(_row(each, m(i["line_total"]), width))
        if i.get("list_price"):
            out.append(f"  (was {m(i['list_price'])} each)")
    out.append(rule)
    discount = Decimal(str(sale.get("discount") or "0"))
    out.append(_row("Subtotal", m(sale["subtotal"]), width))
    if discount:
        out.append(_row("Discount", "-" + m(discount), width))
    out.append(_row(f"Tax {sale['tax_rate']}%", m(sale["tax"]), width))
    out.append(_row("TOTAL", m(sale["total"]), width))
    owed = Decimal(str(sale.get("owed") or "0"))
    if owed:
        paid = Decimal(sale["total"]) - owed
        out.append(_row(f"Paid now ({sale['payment']})" if paid else "Paid now", m(paid), width))
        out.append(_row("STILL OWED", m(owed), width))
    else:
        out.append(f"Paid by {sale['payment']}")
        if sale["payment"] == "Cash" and sale.get("cash_given"):
            out.append(_row("Cash given", m(sale["cash_given"]), width))
            out.append(_row("Change", m(sale["change_given"]), width))
    if sale.get("reference"):
        out += _wrap(f"Reference: {sale['reference']}", width, "  ")
    if sale.get("voided"):
        out += [rule, "UNDONE: " + str(sale.get("void_reason") or "")]
    if footer.strip():
        out.append(rule)
        for para in footer.strip().splitlines():
            out += [line.center(width).rstrip() for line in _wrap(para, width)]
    return out


def payment_receipt(p: dict, shop_name: str, footer: str = "", width: int = 42) -> list[str]:
    """Lines of a slip for money paid back by a customer who owed (from ShopDB.record_debt_payment)."""
    rule = "-" * width
    out = [line.center(width).rstrip() for line in _wrap(shop_name.upper(), width)]
    out += [rule, "PAYMENT RECEIVED", p["created_at"].replace("T", " "), f"Received by {p['staff_name']}"]
    out += _wrap("From: " + p["customer"] + (f" ({p['phone']})" if p.get("phone") else ""), width, "  ")
    out.append(rule)
    out.append(_row(f"Paid by {p['payment']}", money(Decimal(p["amount"])), width))
    out.append(_row("Still owed", money(Decimal(p["balance"])), width))
    if p.get("note"):
        out += _wrap(f"Note: {p['note']}", width, "  ")
    if footer.strip():
        out.append(rule)
        for para in footer.strip().splitlines():
            out += [line.center(width).rstrip() for line in _wrap(para, width)]
    return out


def receipt_file(lines: list[str], folder: str | Path | None = None) -> Path:
    folder = Path(folder or tempfile.gettempdir()) / "ShopSales receipts"
    folder.mkdir(parents=True, exist_ok=True)
    for old in sorted(folder.glob("receipt-*.txt"))[:-20]:  # keep the last few, for reprinting
        try:
            old.unlink()
        except OSError:
            pass
    fd, name = tempfile.mkstemp(prefix="receipt-", suffix=".txt", dir=folder)
    # a few blank lines at the end so a receipt printer's cutter doesn't cut through the last line
    with os.fdopen(fd, "w", encoding="utf-8", newline="\r\n" if sys.platform == "win32" else "\n") as f:
        f.write("\n".join(lines) + "\n\n\n\n")
    return Path(name)


def print_lines(lines: list[str]) -> None:
    """Send a receipt to this computer's default printer."""
    path = receipt_file(lines)
    try:
        if sys.platform == "win32":
            os.startfile(str(path), "print")  # Notepad prints it in its fixed-width font, then closes
        else:
            subprocess.run(["lp", "-o", "cpi=12", "-o", "page-left=10", str(path)], check=True,
                           capture_output=True, timeout=30)
    except (OSError, subprocess.SubprocessError) as e:
        raise ShopError("The receipt couldn't be printed. Check that a printer is set up as this computer's "
                        f"default printer and is switched on.\n\n({e})")
