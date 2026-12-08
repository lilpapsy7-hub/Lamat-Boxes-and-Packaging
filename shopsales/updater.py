"""Checks GitHub for a newer ShopSales.exe (Windows) or ShopSales.app (Mac) and swaps it in.

New versions are built by GitHub Actions and published as releases of the shop's repository.
The app asks once at start-up (in the background); if there's a newer one, the owner can update
with one click. The swap happens after the app closes, then the new version starts by itself.
"""
from __future__ import annotations

import json
import os
import platform
import shlex
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from . import __version__

REPO = "lilpapsy7-hub/Lamat-Boxes-and-Packaging"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET = "ShopSales.exe"
MAC_ASSETS = {"arm64": "ShopSales-mac-apple-chip.zip", "x86_64": "ShopSales-mac-intel.zip"}


def asset_name() -> str:
    """The release file for this computer."""
    if sys.platform == "darwin":
        return MAC_ASSETS.get(platform.machine(), MAC_ASSETS["arm64"])
    return ASSET


def _ver(text: str) -> tuple:
    parts = []
    for p in text.strip().lstrip("vV").split("."):
        digits = "".join(ch for ch in p if ch.isdigit())
        parts.append(int(digits or 0))
    return tuple(parts + [0] * (3 - len(parts)))


def is_newer(remote: str, local: str = __version__) -> bool:
    return _ver(remote) > _ver(local)


def running_as_exe() -> bool:
    """True for the built app (Windows .exe or Mac .app), False when run from the source code."""
    return getattr(sys, "frozen", False) and sys.platform in ("win32", "darwin")


def app_bundle() -> Path:
    """Mac: the ShopSales.app folder this copy runs from (…/ShopSales.app/Contents/MacOS/ShopSales)."""
    return Path(sys.executable).resolve().parents[2]


def update_blocker() -> str:
    """Why this copy can't update itself, or ''."""
    if sys.platform == "darwin" and running_as_exe():
        where = str(app_bundle())
        if "/AppTranslocation/" in where or where.startswith("/Volumes/"):
            return ("Move Shop Sales into your Applications folder first (drag it there in Finder), "
                    "then open it from there and update.")
        if not os.access(app_bundle().parent, os.W_OK):
            return f"Shop Sales can't replace itself in {app_bundle().parent}. Move it to Applications and try again."
    return ""


LATEST_PAGE = f"https://github.com/{REPO}/releases/latest"
LATEST_EXE = f"https://github.com/{REPO}/releases/latest/download/{asset_name()}"


class CheckFailed(Exception):
    """Couldn't reach GitHub, so we don't know whether there's a newer version."""


def _latest_from_page() -> str:
    """The newest version number, from where github.com/.../releases/latest sends us
    (…/releases/tag/v0.0.6). This isn't the GitHub API, so it has no hourly limit: a shop
    with several PCs behind one internet connection can check as often as it likes."""
    req = urllib.request.Request(LATEST_PAGE, method="HEAD", headers={"User-Agent": "ShopSales-updater"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        final = resp.geturl()
    tag = final.rstrip("/").rsplit("/", 1)[-1]
    if "/releases/tag/" not in final or not tag:
        raise CheckFailed("GitHub didn't say which version is newest.")
    return tag


def _latest_from_api() -> dict:
    req = urllib.request.Request(LATEST, headers={"Accept": "application/vnd.github+json",
                                                  "User-Agent": "ShopSales-updater"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read())


def check(raise_errors: bool = False) -> dict | None:
    """Returns {'version', 'url', 'notes', 'size'} when a newer .exe is available, else None.
    When GitHub can't be reached: None, or CheckFailed if raise_errors."""
    try:
        tag = _latest_from_page()
    except Exception as first:
        try:  # fall back on the API
            tag = _latest_from_api().get("tag_name", "")
        except Exception:
            if raise_errors:
                from .sync import network_problem
                raise CheckFailed(network_problem(first, "GitHub, where updates come from") or
                                  f"Couldn't reach GitHub to check for updates ({first}). "
                                  "Check the internet connection and try again.")
            return None
    if not is_newer(tag):
        return None
    upd = {"version": tag.lstrip("vV"), "url": LATEST_EXE, "notes": "", "size": 0}
    try:  # nice to have: the release notes and exact size
        rel = _latest_from_api()
        if rel.get("tag_name") == tag:
            asset = next((a for a in rel.get("assets", []) if a.get("name") == asset_name()), None)
            upd["notes"] = (rel.get("body") or "").strip()
            if asset:
                upd["url"] = asset["browser_download_url"]
                upd["size"] = int(asset.get("size") or 0)
    except Exception:
        pass
    return upd


def download(url: str, expected_size: int = 0) -> Path:
    suffix = ".zip" if sys.platform == "darwin" else ".exe"
    target = Path(tempfile.gettempdir()) / f"ShopSales-update-{os.getpid()}{suffix}"
    req = urllib.request.Request(url, headers={"User-Agent": "ShopSales-updater"})
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, open(target, "wb") as f:
            while chunk := resp.read(1 << 16):
                f.write(chunk)
    except OSError:
        target.unlink(missing_ok=True)
        raise OSError("The download stopped part way. Check the internet and try again.")
    size = target.stat().st_size
    if size < 1_000_000 or (expected_size and size != expected_size):
        target.unlink(missing_ok=True)
        raise OSError("The download looks incomplete. Try again later.")
    return target


def test_update_paths() -> tuple[Path, Path]:
    """Build machine only: (the new version to swap in, the file the new version writes when it starts)."""
    if sys.platform == "darwin":
        return app_bundle().with_name("new.zip"), app_bundle().with_name("after-update.txt")
    return Path(sys.executable).with_name("new.exe"), Path(sys.executable).with_name("after-update.txt")


def clean_environment() -> dict:
    """The environment for the new version, without this copy's private settings.

    A one-file .exe unpacks itself into a temporary folder and points some settings at it
    (_PYI_*, _MEI*, TCL_LIBRARY, TK_LIBRARY). That folder is deleted when this copy closes,
    so a new version that inherited them would fail to start ("Failed to load Python DLL",
    "Can't find a usable init.tcl")."""
    env = {k: v for k, v in os.environ.items()
           if not k.upper().startswith(("_PYI_", "_MEI", "TCL_", "TK_"))}
    env["PYINSTALLER_RESET_ENVIRONMENT"] = "1"
    return env


def update_script(new_exe: Path, current: Path) -> str:
    """A small script that waits for this app to close, swaps the .exe and starts it again.
    If the swap keeps failing (file still locked, no permission) it starts the old version."""
    backup = current.with_name(current.stem + "-old.exe")
    return (
        "@echo off\r\n"
        "setlocal\r\n"
        "set tries=0\r\n"
        "ping 127.0.0.1 -n 3 > nul\r\n"
        ":retry\r\n"
        f'move /y "{current}" "{backup}" > nul 2>&1 && goto swap\r\n'
        "set /a tries+=1\r\n"
        "if %tries% geq 30 goto giveup\r\n"
        "ping 127.0.0.1 -n 2 > nul\r\n"
        "goto retry\r\n"
        ":swap\r\n"
        f'move /y "{new_exe}" "{current}" > nul 2>&1 || (move /y "{backup}" "{current}" > nul 2>&1 & goto giveup)\r\n'
        f'start "" "{current}"\r\n'
        "ping 127.0.0.1 -n 6 > nul\r\n"
        f'del /f /q "{backup}" > nul 2>&1\r\n'
        'del "%~f0"\r\n'
        "exit /b\r\n"
        ":giveup\r\n"
        f'del /f /q "{new_exe}" > nul 2>&1\r\n'
        f'start "" "{current}"\r\n'
        'del "%~f0"\r\n')


def mac_update_script(new_zip: Path, app: Path, pid: int) -> str:
    """Wait for this app to quit, put the new ShopSales.app in place of the old one and open it.
    If anything goes wrong the old app stays and is opened again."""
    q = shlex.quote
    old = app.with_name(app.name + ".old")
    return f"""#!/bin/sh
while kill -0 {pid} 2>/dev/null; do sleep 0.5; done
start() {{
  if [ -n "$SHOPSALES_SELF_TEST" ]; then {q(str(app))}/Contents/MacOS/ShopSales & else open {q(str(app))}; fi
}}
tmp=$(mktemp -d)
rm -rf {q(str(old))}
if ditto -x -k {q(str(new_zip))} "$tmp" && [ -d "$tmp/ShopSales.app" ] && mv {q(str(app))} {q(str(old))}; then
  if ditto "$tmp/ShopSales.app" {q(str(app))}; then
    xattr -dr com.apple.quarantine {q(str(app))} 2>/dev/null
    rm -rf {q(str(old))}
  else
    rm -rf {q(str(app))}; mv {q(str(old))} {q(str(app))}
  fi
fi
rm -rf "$tmp" {q(str(new_zip))}
start
rm -f "$0"
"""


def cleanup_old():
    """Remove the previous version left behind by an update, if it is still there."""
    if running_as_exe() and sys.platform == "darwin":
        import shutil
        shutil.rmtree(app_bundle().with_name("ShopSales.app.old"), ignore_errors=True)
    elif running_as_exe():
        try:
            current = Path(sys.executable)
            current.with_name(current.stem + "-old.exe").unlink(missing_ok=True)
        except OSError:
            pass


def install_and_restart(new_exe: Path):
    if sys.platform == "darwin":
        script = Path(tempfile.gettempdir()) / f"ShopSales-update-{os.getpid()}.sh"
        script.write_text(mac_update_script(new_exe, app_bundle(), os.getpid()), encoding="utf-8")
        subprocess.Popen(["/bin/sh", str(script)], env=clean_environment(), start_new_session=True, close_fds=True,
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        os._exit(0)
    current = Path(sys.executable)
    script = Path(tempfile.gettempdir()) / f"ShopSales-update-{os.getpid()}.bat"
    # cmd reads .bat files in the PC's own code page, which matters for folders with accents
    script.write_text(update_script(new_exe, current), encoding="mbcs" if sys.platform == "win32" else "utf-8",
                      errors="replace")
    subprocess.Popen(["cmd", "/c", str(script)], env=clean_environment(), cwd=str(current.parent),
                     creationflags=0x08000000,  # no console window
                     close_fds=True)
    os._exit(0)
