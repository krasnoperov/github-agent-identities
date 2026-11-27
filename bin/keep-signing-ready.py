#!/usr/bin/env python3
"""Preset one signing subkey using a systemd credential passed over stdin."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time


def main():
    if len(sys.argv) != 2:
        raise ValueError("Usage: keep-signing-ready.py PROFILE.json")
    signing = json.loads(Path(sys.argv[1]).read_text())["signing"]
    if not signing or not Path(signing["gpgHome"]).is_absolute():
        raise ValueError("An explicit signing profile is required")
    grip = signing["keygrip"].upper()
    if not re.fullmatch(r"[A-F0-9]{40}", grip):
        raise ValueError("Expected full signing subkey keygrip")
    credential = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "gpg-passphrase"
    preset = os.environ.get("GPG_PRESET_BIN", "/usr/lib/gnupg/gpg-preset-passphrase")
    env = dict(os.environ, GNUPGHOME=signing["gpgHome"])

    def run(args, **kwargs):
        return subprocess.run(args, env=env, stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, timeout=20, **kwargs)

    def cached():
        result = run(["gpg-connect-agent", "--no-autostart", "KEYINFO " + grip, "/bye"])
        if result.returncode:
            return False
        for line in result.stdout.decode().splitlines():
            parts = line.split()
            if len(parts) >= 7 and parts[:3] == ["S", "KEYINFO", grip]:
                return parts[3] == "D" and parts[6] == "1"
        return False

    last = None
    while True:
        if not cached() or last is None or time.monotonic() - last >= 3600:
            if run(["gpgconf", "--launch", "gpg-agent"]).returncode:
                raise RuntimeError("Could not start GPG agent")
            with credential.open("rb") as secret:
                result = run([preset, "--preset", grip], stdin=secret)
            if result.returncode or not cached():
                raise RuntimeError("Signing key is unavailable; check keygrip, import, and credential")
            last = time.monotonic()
            print("Signing key ready", flush=True)
        time.sleep(2)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Never include subprocess output, file contents, or a passphrase in logs.
        print("Signing cache setup failed; check profile and systemd credential", file=sys.stderr)
        sys.exit(1)
