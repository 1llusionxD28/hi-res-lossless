#!/usr/bin/env python3
"""Builds extension.zip deterministically for Revera/Orpheon (Myspoti API v1)."""
import hashlib
import json
import os
import sys
import zipfile

KEPT = ["icon.png", "LICENSE", "LICENSE.txt", "README.md"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "extension.zip")
    with open(os.path.join(ROOT, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    names = ["manifest.json", manifest.get("main", "main.js")]
    if manifest.get("icon"):
        names.append(manifest["icon"])
    names += [n for n in KEPT if os.path.isfile(os.path.join(ROOT, n))]
    names = list(dict.fromkeys(names))
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name in names:
            path = os.path.join(ROOT, name)
            if not os.path.isfile(path):
                sys.exit(f"{name} is missing")
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            with open(path, "rb") as f:
                z.writestr(info, f.read())
    with open(out, "rb") as f:
        data = f.read()
    print(f"{out}  {len(names)} files  {len(data)} bytes  sha256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__":
    main()
