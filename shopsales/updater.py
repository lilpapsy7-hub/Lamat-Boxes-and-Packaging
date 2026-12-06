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
                    "notes": (rel.get("body") or "").strip()}
    except Exception:
        pass
    return None


def download(url: str) -> Path:
    target = Path(tempfile.gettempdir()) / "ShopSales-update.exe"
    req = urllib.request.Request(url, headers={"User-Agent": "ShopSales-updater"})
    with urllib.request.urlopen(req, timeout=120) as resp, open(target, "wb") as f:
        while chunk := resp.read(1 << 16):
            f.write(chunk)
    if target.stat().st_size < 1_000_000:  # a real build is many MB; anything tiny is an error page
        raise OSError("The download looks incomplete. Try again later.")
    return target


def install_and_restart(new_exe: Path):
    """Write a small script that waits for this app to close, swaps the .exe and starts it again."""
    current = Path(sys.executable)
    script = Path(tempfile.gettempdir()) / "ShopSales-update.bat"
    script.write_text(
        "@echo off\r\n"
        "ping 127.0.0.1 -n 3 > nul\r\n"
        ":retry\r\n"
        f'move /y "{new_exe}" "{current}" > nul 2>&1 || (ping 127.0.0.1 -n 2 > nul & goto retry)\r\n'
        f'start "" "{current}"\r\n'
        'del "%~f0"\r\n', encoding="ascii")
    subprocess.Popen(["cmd", "/c", str(script)], creationflags=0x08000000)  # no console window
    os._exit(0)
