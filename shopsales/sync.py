"""Sharing sales, products, staff and settings between PCs.

Each PC keeps its own database and keeps working with no network. A sync swaps changes with:
  * a shared shop folder: each PC writes one file of its records there and reads the others', and
  * the online database (Supabase): each PC sends its changes and fetches everyone else's.
Both can be on at once; a PC that reaches both passes changes between them.
For every record the newest change wins.

Online, each PC has its own secret device key (from a one-time join code the owner makes, or swapped once
for the old shared sync code). The online shop only takes new sales and website-order updates from a device;
owner changes (settings, products, staff, undoing sales) also need an owner session, which the owner gets by
signing in with internet on. Changes it holds back are sent again once the owner has signed in.
"""
from __future__ import annotations

import gzip
import json
import os
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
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
class DeviceRemoved(ShopError):
    """The owner removed this PC from the shop, or the online shop doesn't know its key."""


# messages our own database functions raise; anything else is shown as a plain failure
_OUR_MESSAGES = ("removed from the shop", "Unknown device", "switched off", "Owner sign-in needed",
                 "already set up", "join code")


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
        try:
            msg = str(json.loads(detail).get("message", ""))
        except (ValueError, AttributeError):
            msg = ""
        if "removed from the shop" in msg or "Unknown device" in msg:
            raise DeviceRemoved(msg)
        if any(m in msg for m in _OUR_MESSAGES):
            raise ShopError(msg)
        if "Wrong sync code" in detail:
            raise ShopError("The online sync code is wrong. Use the same code on every PC.")
        if "at least 8" in detail:
            raise ShopError("The online sync code must be at least 8 characters.")
        raise ShopError(f"Online sync failed ({e.code}). Try again later.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _offline(e, "No internet connection. Sales are safe on this PC and will sync later.")


def network_problem(e: Exception, where: str = "the online shop") -> str | None:
    """What went wrong with a connection, in plain words, when it isn't simply "no internet".
    None means it looks like there's no internet at all."""
    import socket
    import ssl
    reason = getattr(e, "reason", e)
    text = str(reason)
    if isinstance(reason, ssl.SSLError) or isinstance(e, ssl.SSLError) or "CERTIFICATE" in text.upper():
        if "expired" in text or "not yet valid" in text:
            return (f"This computer's date or time is wrong, so it can't make a secure connection to {where}. "
                    "Set the right date, time and time zone (Windows: Settings > Time & language > "
                    "'Set time automatically'), then try again.")
        return (f"The internet works, but this computer couldn't make a secure connection to {where} ({text}). "
                "Check the computer's date and time. If an antivirus or firewall checks web traffic, "
                "allow Shop Sales.")
    if isinstance(reason, (TimeoutError, socket.timeout)) or "timed out" in text:
        return f"{where[0].upper() + where[1:]} took too long to answer. The internet may be slow; try again in a minute."
    if isinstance(reason, ConnectionRefusedError) or "refused" in text or "403" in text or "407" in text:
        return (f"Something on this network blocked Shop Sales from reaching {where} ({text}). "
                "If the PC uses a proxy, an antivirus or a firewall that filters websites, allow Shop Sales.")
    return None


def _offline(e: Exception, message: str) -> ShopError:
    """A network failure as a message. A failed security check is not "no internet"."""
    return ShopError(network_problem(e) or message)


def _post_function(path: str, body: dict, timeout: int = 30) -> dict:
    req = urllib.request.Request(
        f"{ONLINE_URL}/functions/v1/{path}", data=json.dumps(body).encode(), method="POST",
        headers={"apikey": ONLINE_KEY, "Authorization": f"Bearer {ONLINE_KEY}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read() or "{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error", "")
        except ValueError:
            msg = ""
        if "removed from the shop" in msg or "Unknown device" in msg:
            raise DeviceRemoved(msg)
        raise ShopError(msg or f"The online shop said no ({e.code}). Try again.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _offline(e, "No internet connection. Connect and try again.")


def device_name(db: ShopDB) -> str:
    return (db.get_local("device_name") or "Shop PC")[:60]


def register_with_code(db: ShopDB, code: str) -> str:
    """Swap the old shared sync code for this PC's own device key (works until the owner switches it off)."""
    key = _rpc("device_register_with_code", {"p_code": code, "p_name": device_name(db), "p_kind": "pc"})
    db.set_local("device_key", key)
    db.set_local("sync_code", "")
    return key


def join_with_code(db: ShopDB, join_code: str) -> str:
    """Join the shop with a one-time code from the owner. Returns this PC's device key."""
    out = _rpc("device_join", {"p_join_code": join_code, "p_name": device_name(db), "p_kind": "pc"}) or {}
    if not out.get("key"):
        raise ShopError(out.get("error") or "That join code didn't work.")
    db.set_local("device_key", out["key"])
    db.set_local("sync_code", "")
    return out["key"]


def start_new_shop(db: ShopDB) -> str:
    """The very first device of a brand-new shop."""
    key = _rpc("device_first", {"p_name": device_name(db), "p_kind": "pc"})
    db.set_local("device_key", key)
    return key


def server_sign_in(key: str, staff_uid: str, pin: str) -> dict:
    """Check a PIN with the online shop. Returns {token, role, name, expires_at, short_pin}."""
    return _post_function("shop-auth/signin", {"device_key": key, "staff_uid": staff_uid, "pin": pin})


def owner_session(db: ShopDB) -> str | None:
    """The owner's current online session on this PC, if any (kept while the owner is signed in)."""
    try:
        s = json.loads(db.get_local("owner_session") or "{}")
    except ValueError:
        return None
    if s.get("token") and s.get("until", "") > datetime.now(timezone.utc).isoformat():
        return s["token"]
    return None


def save_owner_session(db: ShopDB, token: str):
    """Kept until the owner signs out (or for 11 hours; the online shop ends it after 12)."""
    until = (datetime.now(timezone.utc) + timedelta(hours=11)).isoformat()
    db.set_local("owner_session", json.dumps({"token": token, "until": until}))


def owner_call(db: ShopDB, name: str, **extra):
    """Run an owner-only online function (join codes, devices, change history)."""
    key, session = db.get_local("device_key"), owner_session(db)
    if not key:
        raise ShopError("Online sharing isn't set up on this PC. Open Settings, then Set up sharing.")
    if not session:
        raise ShopError("This needs the owner signed in with internet on. Sign out, then sign in again.")
    return _rpc(name, {"p_key": key, "p_session": session, **extra})


def online_sync(db: ShopDB, key: str, session: str | None = None) -> tuple[int, int]:
    """Returns (records brought in, records sent)."""
    # fetch first, so what we then send includes anything we pass along from the shop folder
    cursor = int(db.get_local("online_cursor", "0"))
    after = max(0, cursor - 100)  # small overlap: merging the same record twice is harmless
    brought = 0
    while True:
        rows = _rpc("sync_pull", {"p_key": key, "p_after": after, "p_limit": 500}) or []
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
    # changes the online shop held back last time (they need the owner): send their newest version again
    held_before = {tuple(k) for k in json.loads(db.get_local("online_held", "[]") or "[]")}
    if held_before:
        have = {(r["kind"], r["uid"]) for r in records}
        records += [r for r in db.records(0) if (r["kind"], r["uid"]) in held_before - have]
    held: set[tuple[str, str]] = set()
    for i in range(0, len(records), BATCH):
        out = _rpc("sync_push", {"p_key": key, "p_session": session, "p_records": records[i:i + BATCH]},
                   timeout=60) or {}
        held |= {(h["kind"], h["uid"]) for h in out.get("held", [])}
    db.set_local("online_pushed_lseq", str(lseq))
    db.set_local("online_held", json.dumps(sorted(held)))
    return brought, len(records) - len(held)


# ---------------------------------------------------------------- product photos
PHOTO_MAX_SIDE = 900


def prepare_photo(file_path: str) -> bytes:
    """Shrink a photo to at most 900 px on its longest side and save it as a JPEG."""
    from io import BytesIO

    from PIL import Image, ImageOps, UnidentifiedImageError
    try:
        with Image.open(file_path) as im:
            im = ImageOps.exif_transpose(im)  # phone photos: turn them the right way up
            if im.mode in ("RGBA", "LA", "P"):
                im = im.convert("RGBA")
                bg = Image.new("RGB", im.size, (255, 255, 255))
                bg.paste(im, mask=im.split()[-1])
                im = bg
            else:
                im = im.convert("RGB")
            im.thumbnail((PHOTO_MAX_SIDE, PHOTO_MAX_SIDE))
            out = BytesIO()
            im.save(out, "JPEG", quality=82, optimize=True)
            return out.getvalue()
    except (UnidentifiedImageError, OSError):
        raise ShopError("That file isn't a picture this app can open. Use a JPG or PNG photo.")


def upload_photo(key: str, session: str | None, product_uid: str, file_path: str) -> str:
    """Send a product photo to the online photo store. Returns its web address. Owner only."""
    import base64
    if not key:
        raise ShopError("Switch on Online sharing in Settings first. Photos are stored online "
                        "so every PC, phone and the website can show them.")
    if not session:
        raise ShopError("Saving a photo needs the owner signed in with internet on. Sign out, then sign in again.")
    body = {"device_key": key, "session": session, "product_uid": product_uid, "content_type": "image/jpeg",
            "data": base64.b64encode(prepare_photo(file_path)).decode()}
    req = urllib.request.Request(
        f"{ONLINE_URL}/functions/v1/product-image", data=json.dumps(body).encode(), method="POST",
        headers={"apikey": ONLINE_KEY, "Authorization": f"Bearer {ONLINE_KEY}",
                 "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            url = json.loads(resp.read()).get("url")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error", "")
        except ValueError:
            msg = ""
        if e.code == 403:
            raise ShopError("The photo wasn't saved: the owner's online sign-in has run out. Sign out, "
                            "then sign in again with internet on.")
        raise ShopError(msg or f"The photo couldn't be saved ({e.code}). Try again.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _offline(e, "No internet connection. Connect and try the photo again.")
    if not url:
        raise ShopError("The photo couldn't be saved. Try again.")
    return url


def _media(action: str, key: str, session: str | None, body: dict) -> dict:
    """The shop-media function: pictures for the website (setups, promotions). Owner only."""
    if not key:
        raise ShopError("Switch on Online sharing in Settings first. Photos are stored online "
                        "so every PC, phone and the website can show them.")
    if not session:
        raise ShopError("Saving a photo needs the owner signed in with internet on. Sign out, then sign in again.")
    req = urllib.request.Request(
        f"{ONLINE_URL}/functions/v1/shop-media/{action}", data=json.dumps(dict(body, device_key=key, session=session)).encode(),
        method="POST", headers={"apikey": ONLINE_KEY, "Authorization": f"Bearer {ONLINE_KEY}",
                                "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read() or "{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error", "")
        except ValueError:
            msg = ""
        raise ShopError(msg or f"The photo couldn't be saved ({e.code}). Try again.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _offline(e, "No internet connection. Connect and try the photo again.")


def upload_setup_photo(key: str, session: str | None, file_path: str) -> tuple[str, str]:
    """Send a setup photo to the website's picture store. Returns (web address, storage path)."""
    data = prepare_photo(file_path)
    signed = _media("sign", key, session, {"type": "image/jpeg"})
    url = signed.get("upload_url", "")
    if not url.startswith("https://"):
        raise ShopError("The photo couldn't be saved. Try again.")
    req = urllib.request.Request(url, data=data, method="PUT",
                                 headers={"Content-Type": "image/jpeg", "apikey": ONLINE_KEY})
    try:
        with urllib.request.urlopen(req, timeout=60):
            pass
    except urllib.error.HTTPError as e:
        raise ShopError(f"The upload failed ({e.code}). Try a smaller photo.")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise _offline(e, "The upload stopped. Check the internet and try again.")
    return signed["public_url"], signed["path"]


def delete_setup_photo(key: str, session: str | None, path: str):
    """Remove an old setup photo from the store. Failures don't matter: it's only tidying up."""
    try:
        if path:
            _media("delete", key, session, {"path": path})
    except ShopError:
        pass


def photo_cache_path(db_path: str, url: str) -> Path:
    import hashlib
    return Path(db_path).parent / "photos" / (hashlib.sha256(url.encode()).hexdigest()[:24] + ".img")


def fetch_photo(db_path: str, url: str) -> Path | None:
    """Download a product photo once and keep it next to the database. None when offline."""
    if not url:
        return None
    path = photo_cache_path(db_path, url)
    if path.exists():
        return path
    if not url.startswith(ONLINE_URL + "/storage/"):
        return None  # only fetch photos from our own photo store
    try:
        with urllib.request.urlopen(url, timeout=20) as resp:
            data = resp.read(3 * 1024 * 1024)
    except (urllib.error.URLError, TimeoutError, OSError):
        return None
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    os.replace(tmp, path)
    return path


# ---------------------------------------------------------------- both
def sync_now(db_path: str) -> str:
    """Run one sync using this PC's saved sync settings. Opens its own connection so it can run
    in the background. Returns a short summary; raises ShopError when nothing could sync."""
    db = ShopDB(db_path)
    try:
        folder, code, key = db.get_local("sync_folder"), db.get_local("sync_code"), db.get_local("device_key")
        online = bool(key or code)
        if not folder and not online:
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
        if online:
            try:
                if not key:  # first sync since this update: swap the shared code for our own key
                    key = register_with_code(db, code)
                n, _ = online_sync(db, key, owner_session(db))
                brought += n
                parts.append("online")
                if db.get_local("online_held", "[]") not in ("", "[]"):
                    problems.append("Some owner changes are waiting: the owner must sign in with internet on.")
            except DeviceRemoved as e:
                db.set_local("device_key", "")
                db.set_local("owner_session", "")
                problems.append(f"{e} Online sharing is off on this PC.")
            except ShopError as e:
                problems.append(str(e))
        when = datetime.now().strftime("%H:%M")
        if parts and folder and online and "shop folder" in parts and "online" in parts:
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
