"""Sharing sales, products, staff and settings between PCs.

Each PC keeps its own database and keeps working with no network. A sync swaps changes with:
  * a shared shop folder: each PC writes one file of its records there and reads the others', and
  * the online database (Supabase): each PC sends its changes and fetches everyone else's.
Both can be on at once; a PC that reaches both passes changes between them.
For every record the newest change wins.
"""
from __future__ import annotations

import gzip
import json
import os
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

from .db import ShopDB, ShopError

ONLINE_URL = "https://dkcbbdrlytsevnvlabdp.supabase.co"
ONLINE_KEY = ("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRrY2JiZHJseXRzZXZudmxhYmRw"
              "Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY1NzgxNzksImV4cCI6MjExMjE1NDE3OX0."
              "MrthrpPgChfgWeFBwDk_p26p1kIY_U9j1W4QnI249AA")
FOLDER_NAME = "ShopSales-sync"
BATCH = 200


# ---------------------------------------------------------------- shared folder
def folder_sync(db: ShopDB, folder: str) -> tuple[int, int]:
    """Returns (records brought in, whether this PC's file was written)."""
    base = Path(folder)
    if not base.is_dir():
        raise ShopError(f"Can't reach the shop folder {folder}. Check the PC that shares it is on.")
    hub = base / FOLDER_NAME
    hub.mkdir(exist_ok=True)
    mine = f"{db.device_id}.json.gz"
    seen = json.loads(db.get_local("folder_seen", "{}"))
    brought = 0
    for f in sorted(hub.glob("*.json.gz")):
        if f.name == mine:
            continue
        stamp = f"{f.stat().st_mtime_ns}:{f.stat().st_size}"
        if seen.get(f.name) == stamp:
            continue
        try:
            with gzip.open(f, "rt", encoding="utf-8") as fh:
                records = json.load(fh)["records"]
        except (OSError, ValueError, KeyError):
            continue  # being written right now; try next time
        brought += db.merge(records)
        seen[f.name] = stamp
    db.set_local("folder_seen", json.dumps(seen))

    wrote = 0
    if db.get_local("folder_written_lseq", "-1") != str(db.last_lseq) or not (hub / mine).exists():
        lseq = db.last_lseq
        payload = {"device": db.device_id, "name": db.get_local("device_name"),
                   "written": datetime.now().isoformat(timespec="seconds"), "records": db.records(0)}
        tmp = hub / f".{mine}.tmp"
        with gzip.open(tmp, "wt", encoding="utf-8") as fh:
            json.dump(payload, fh)
        os.replace(tmp, hub / mine)
        db.set_local("folder_written_lseq", str(lseq))
        wrote = 1
    return brought, wrote


# ---------------------------------------------------------------- online
def _rpc(name: str, body: dict, timeout: int = 20):
    req = urllib.request.Request(
        f"{ONLINE_URL}/rest/v1/rpc/{name}", data=json.dumps(body).encode(), method="POST",
        headers={"apikey": ONLINE_KEY, "Authorization": f"Bearer {ONLINE_KEY}",
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read() or "null")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")
        if "Wrong sync code" in detail:
            raise ShopError("The online sync code is wrong. Use the same code on every PC.")
        if "at least 8" in detail:
            raise ShopError("The online sync code must be at least 8 characters.")
        raise ShopError(f"Online sync failed ({e.code}). Try again later.")
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ShopError("No internet connection. Sales are safe on this PC and will sync later.")


def online_sync(db: ShopDB, code: str) -> tuple[int, int]:
    """Returns (records brought in, records sent)."""
    # fetch first, so what we then send includes anything we pass along from the shop folder
    cursor = int(db.get_local("online_cursor", "0"))
    after = max(0, cursor - 100)  # small overlap: merging the same record twice is harmless
    brought = 0
    while True:
        rows = _rpc("pull_records", {"p_code": code, "p_after": after, "p_limit": 500}) or []
        if not rows:
            break
        brought += db.merge(rows)
        after = max(r["seq"] for r in rows)
        cursor = max(cursor, after)
        if len(rows) < 500:
            break
    db.set_local("online_cursor", str(cursor))

    pushed_to = int(db.get_local("online_pushed_lseq", "0"))
    lseq = db.last_lseq
    records = db.records(pushed_to)
    for i in range(0, len(records), BATCH):
        _rpc("push_records", {"p_code": code, "p_records": records[i:i + BATCH]}, timeout=60)
    db.set_local("online_pushed_lseq", str(lseq))
    return brought, len(records)


# ---------------------------------------------------------------- both
def sync_now(db_path: str) -> str:
    """Run one sync using this PC's saved sync settings. Opens its own connection so it can run
    in the background. Returns a short summary; raises ShopError when nothing could sync."""
    db = ShopDB(db_path)
    try:
        folder, code = db.get_local("sync_folder"), db.get_local("sync_code")
        if not folder and not code:
            return "Sync is off"
        parts, problems, brought = [], [], 0
        if folder:
            try:
                n, _ = folder_sync(db, folder)
                brought += n
                parts.append("shop folder")
            except ShopError as e:
                problems.append(str(e))
            except OSError as e:
                problems.append(f"Shop folder problem: {e}")
        if code:
            try:
                n, _ = online_sync(db, code)
                brought += n
                parts.append("online")
            except ShopError as e:
                problems.append(str(e))
        when = datetime.now().strftime("%H:%M")
        if parts and folder and code and "shop folder" in parts and "online" in parts:
            # a second folder pass shares what just came from online with the folder right away
            try:
                folder_sync(db, folder)
            except (ShopError, OSError):
                pass
        if not parts:
            raise ShopError(" ".join(problems))
        msg = f"Synced with {' and '.join(parts)} at {when}"
        if brought:
            msg += f", {brought} updates came in"
        if problems:
            msg += ". " + " ".join(problems)
        db.set_local("last_sync", msg)
        return msg
    finally:
        db.close()
