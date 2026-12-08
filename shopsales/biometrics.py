"""Fingerprint or face sign-in: Windows Hello on Windows, Touch ID on a Mac.

Windows and macOS only answer "a finger (or face) enrolled on this computer matched"; they never say whose.
So Shop Sales asks for the person's name first and only offers this for names the owner switched it on for,
on this PC. The PIN always works as well.
"""
from __future__ import annotations

import subprocess
import sys
import threading

from .db import ShopError

_WIN_PRELUDE = r"""
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, $type) {
  $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$v = [Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]
"""
_WIN_CHECK = _WIN_PRELUDE + r"""
Write-Output (Await ($v::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]))
"""
_WIN_VERIFY = _WIN_PRELUDE + r"""
Write-Output (Await ($v::RequestVerificationAsync($env:SHOPSALES_REASON)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult]))
"""

_cache: dict = {}


def kind() -> str:
    """What to call it on this computer."""
    return "Touch ID" if sys.platform == "darwin" else "Windows Hello" if sys.platform == "win32" else "fingerprint"


def _powershell(script: str, reason: str = "", timeout: int = 120) -> str:
    import os
    env = dict(os.environ, SHOPSALES_REASON=reason)
    out = subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"],
        input=script, capture_output=True, text=True, timeout=timeout, env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return (out.stdout or "").strip().splitlines()[-1].strip() if (out.stdout or "").strip() else (
        "error: " + (out.stderr or "no answer").strip()[:200])


def _mac_context():
    from LocalAuthentication import LAContext  # pyobjc, inside the Mac app
    return LAContext.alloc().init()


_MAC_POLICY = 1  # LAPolicyDeviceOwnerAuthenticationWithBiometrics


def availability() -> str:
    """'Available', or a short reason it can't be used here. Never raises; remembered once known."""
    if "a" in _cache:
        return _cache["a"]
    try:
        if sys.platform == "win32":
            answer = _powershell(_WIN_CHECK, timeout=30)
        elif sys.platform == "darwin":
            ok, err = _mac_context().canEvaluatePolicy_error_(_MAC_POLICY, None)
            answer = "Available" if ok else f"NotAvailable: {err.localizedDescription() if err else 'no Touch ID'}"
        else:
            answer = "NotSupported"
    except Exception as e:  # missing PowerShell or pyobjc, a timeout: just no fingerprint sign-in
        answer = f"error: {type(e).__name__}: {e}"
    if answer == "Available" or not answer.startswith("error"):
        _cache["a"] = answer
    return answer


def available() -> bool:
    return availability() == "Available"


def why_not() -> str:
    a = availability()
    if a == "Available":
        return ""
    if sys.platform == "win32":
        return {"DeviceNotPresent": "This PC has no fingerprint reader or Windows Hello camera.",
                "NotConfiguredForUser": "Windows Hello isn't set up. In Windows Settings, open Accounts, "
                                        "Sign-in options, and set up Fingerprint or Face.",
                "DisabledByPolicy": "Windows Hello is turned off on this PC by its settings.",
                "DeviceBusy": "The fingerprint reader is busy. Try again in a moment."}.get(
            a, f"Windows Hello isn't ready on this PC ({a}).")
    if sys.platform == "darwin":
        return "Touch ID isn't ready on this Mac. Set it up in System Settings, Touch ID and Password."
    return "Fingerprint sign-in works on Windows and Mac only."


def verify(reason: str) -> bool:
    """Show the system's fingerprint or face prompt. True if it matched, False if cancelled.
    Raises ShopError if it can't be used. Blocks, so call it off the window's thread."""
    if not available():
        raise ShopError(why_not())
    if sys.platform == "win32":
        answer = _powershell(_WIN_VERIFY, reason)
        if answer == "Verified":
            return True
        if answer in ("Canceled", "RetriesExhausted"):
            return False
        raise ShopError(f"Windows Hello didn't work ({answer}). Use your PIN.")
    done, box = threading.Event(), {}

    def reply(success, error):
        box["ok"] = bool(success)
        box["err"] = error
        done.set()

    _mac_context().evaluatePolicy_localizedReason_reply_(_MAC_POLICY, reason, reply)
    if not done.wait(120):
        return False
    return box.get("ok", False)
