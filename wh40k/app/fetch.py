#!/usr/bin/env python3
"""Fetch the Wahapedia 10th-edition CSV data export into a local directory.

Usage: fetch.py [--out DIR] [--force]

Checks Last_update.csv first and skips the download if the local copy is
already current. Each run lands in DIR/current/; the replaced copy is kept in
DIR/archive/<edition>-<date>/ so a list can still be locked or compared against it. Data: pipe-delimited, UTF-8 (BOM).
Data courtesy of Wahapedia (wahapedia.ru) - "powered by Wahapedia".
"""
import argparse, shutil, sys, time, urllib.request
from pathlib import Path
import paths

EDITION = "wh40k11ed"   # was wh40k10ed until 2026-12-23; the 10th-edition export stopped updating on 2026-06-13
BASE = f"https://wahapedia.ru/{EDITION}/"
FILES = [
    "Last_update", "Factions", "Source", "Datasheets", "Datasheets_abilities",
    "Datasheets_keywords", "Datasheets_models", "Datasheets_options",
    "Datasheets_wargear", "Datasheets_unit_composition", "Datasheets_models_cost",
    "Datasheets_stratagems", "Datasheets_enhancements", "Datasheets_detachment_abilities",
    "Datasheets_leader", "Stratagems", "Abilities", "Enhancements",
    "Detachment_abilities", "Detachments",
]
UA = "Mozilla/5.0 (personal local reference tool)"


def get(name: str) -> bytes:
    req = urllib.request.Request(f"{BASE}{name}.csv", headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:  # nosec B310 - BASE is a fixed https URL
        return r.read()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(paths.DATA))
    ap.add_argument("--force", action="store_true", help="download even if up to date")
    args = ap.parse_args()
    out = Path(args.out)
    cur, prev, tmp = out / "current", out / "previous", out / ".tmp"

    remote_stamp = get("Last_update")
    local = cur / "Last_update.csv"
    if not args.force and local.exists() and local.read_bytes() == remote_stamp:
        print("Already up to date:", remote_stamp.decode("utf-8-sig").split()[-1].strip("|"))
        return 0

    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    for name in FILES:
        data = remote_stamp if name == "Last_update" else get(name)
        if not data.strip():
            print(f"ERROR: {name}.csv came back empty; aborting, nothing replaced", file=sys.stderr)
            shutil.rmtree(tmp, ignore_errors=True)
            return 1
        (tmp / f"{name}.csv").write_bytes(data)
        print(f"  {name}.csv  {len(data):>9,} bytes")
        time.sleep(0.5)  # be polite to a one-person site

    # Swap in only after everything downloaded successfully.
    if cur.exists():   # keep every replaced export: archive/<edition>-<date>/current
        import re
        try:
            ed = re.search(r"wh40k(\d+)ed", (cur / "Factions.csv").read_text(encoding="utf-8-sig")).group(1) + "ed"
            day = (cur / "Last_update.csv").read_text(encoding="utf-8-sig").split()[-1].strip("|")
        except Exception:
            ed, day = "unknown", time.strftime("%Y-%m-%d")
        dest = out / "archive" / f"{ed}-{day}"
        dest.mkdir(parents=True, exist_ok=True)
        shutil.rmtree(dest / "current", ignore_errors=True)
        cur.rename(dest / "current")
        print("Archived previous export ->", dest / "current")
    shutil.rmtree(prev, ignore_errors=True)
    tmp.rename(cur)
    print("Updated ->", cur)
    return 0


if __name__ == "__main__":
    sys.exit(main())
