#!/usr/bin/env python3
"""One command to refresh all rules/data when Wahapedia or GW publish updates.

  python3 -E -s refresh_rules.py            # check for updates, refetch what changed, rebuild, print what changed
  python3 -E -s refresh_rules.py --force    # refetch every page regardless
  python3 -E -s refresh_rules.py --publish  # also republish the site (with --mine)

Steps: (1) fetch.py: CSV export, skipped if Last_update is unchanged; (2) build_db.py when the CSVs changed;
(3) kb_fetch.py: HTML pages (core rules + faction pages), refetched when the CSV export changed or --force
(unchanged pages are reported 'same'); (4) kb_build.py: parse, sanity-check, diff against the previous build.
If the sanity checks fail the old rules.jsonl is kept and this exits non-zero. Pages are fetched 15 s apart.
"""
import subprocess, sys  # nosec B404 - runs this repo's own scripts and the aws/terraform CLIs
from pathlib import Path
import paths
H = Path(__file__).resolve().parent
D = paths.DATA
# -E -s ignore PYTHON* variables and user site-packages; running a script by path puts only its own directory on sys.path
py = lambda *a: subprocess.run([sys.executable, "-E", "-s", str(H / a[0]), *a[1:]]).returncode  # nosec B603 - runs this repo's own scripts
force = "--force" in sys.argv
before = (D / "current" / "Last_update.csv").read_bytes() if (D / "current" / "Last_update.csv").exists() else b""
if py("fetch.py", *(["--force"] if force else [])): sys.exit("fetch.py failed")
changed = force or before != (D / "current" / "Last_update.csv").read_bytes()
if changed and py("build_db.py"): sys.exit("build_db.py failed")
print("CSV export changed:" , changed)
if changed or force:
    if py("kb_fetch.py", "--force"): sys.exit("kb_fetch.py failed")
else:
    if py("kb_fetch.py"): sys.exit("kb_fetch.py failed")   # only fetches pages we do not have yet
if py("kb_build.py"): sys.exit("kb_build.py failed: rules NOT updated (see messages above)")
if "--publish" in sys.argv:
    sys.exit(subprocess.run([str(H.parent / "scripts" / "publish.sh"), "--mine"]).returncode)  # nosec B603 - runs this repo's own script
print("Rules rebuilt. Run site/publish.sh --mine to publish.")
