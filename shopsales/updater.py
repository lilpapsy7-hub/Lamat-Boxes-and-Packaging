"""Checks GitHub for a newer ShopSales.exe and swaps it in.

New versions are built by GitHub Actions and published as releases of the shop's repository.
The app asks once at start-up (in the background); if there's a newer one, the owner can update
with one click. The swap happens after the app closes, then the new version starts by itself.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

from . import __version__

REPO = "lilpapsy7-hub/Lamat-Boxes-and-Packaging-"
LATEST = f"https://api.github.com/repos/{REPO}/releases/latest"
ASSET = "ShopSales.exe"


def _ver(text: str) -> tuple:
    parts = []
    for p in text.strip().lstrip("vV").split("."):
        digits = "".join(ch for ch in p if ch.isdigit())
        parts.append(int(digits or 0))
    return tuple(parts + [0] * (3 - len(parts)))


def is_newer(remote: str, local: str = __version__) -> bool:
    return _ver(remote) > _ver(local)


def running_as_exe() -> bool:
    return getattr(sys, "frozen", False) and sys.platform == "win32"


def check() -> dict | None:
    """Returns {'version', 'url', 'notes'} when a newer .exe is available, else None. Never raises."""
    try:
        req = urllib.request.Request(LATEST, headers={"Accept": "application/vnd.github+json",
                                                      "User-Agent": "ShopSales-updater"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            rel = json.loads(resp.read())
        version = rel.get("tag_name", "")
        asset = next((a for a in rel.get("assets", []) if a.get("name") == ASSET), None)
        if asset and is_newer(version):
            return {"version": version.lstrip("vV"), "url": asset["browser_download_url"],
                    "size": int(asset.get("size") or 0),
                    "notes": (rel.get("body") or "").strip()}
    except Exception:
        pass
    return None


def download(url: str, expected_size: int = 0) -> Path:
    target = Path(tempfile.gettempdir()) / f"ShopSales-update-{os.getpid()}.exe"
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


def cleanup_old():
    """Remove the previous version left behind by an update, if it is still there."""
    if running_as_exe():
        try:
            current = Path(sys.executable)
            current.with_name(current.stem + "-old.exe").unlink(missing_ok=True)
        except OSError:
            pass


def install_and_restart(new_exe: Path):
    current = Path(sys.executable)
    script = Path(tempfile.gettempdir()) / f"ShopSales-update-{os.getpid()}.bat"
    # cmd reads .bat files in the PC's own code page, which matters for folders with accents
    script.write_text(update_script(new_exe, current), encoding="mbcs" if sys.platform == "win32" else "utf-8",
                      errors="replace")
    subprocess.Popen(["cmd", "/c", str(script)], env=clean_environment(), cwd=str(current.parent),
                     creationflags=0x08000000,  # no console window
                     close_fds=True)
    os._exit(0)
