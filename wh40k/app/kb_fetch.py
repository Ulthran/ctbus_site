#!/usr/bin/env python3
"""Fetch the Wahapedia HTML pages that the CSV export lacks (core rules + each faction page).

Usage: kb_fetch.py [--force] [--only SLUG,...] [--delay 15]

Raw pages are untrusted data: core goes to wahapedia-data/core-raw/core.html and each faction to
wahapedia-data/factions-raw/<slug>.html. manifest.json (in wahapedia-data/) records sha256 and fetch time
per page. Unchanged pages (same sha) are reported as such. Requests are spaced --delay seconds apart.
"""
import argparse, csv, hashlib, json, sys, time, urllib.request
import paths

D = paths.DATA
UA = "Mozilla/5.0 (personal local reference tool)"
CORE = "https://40k-rules.warhammer-community.com/en/core-rules"   # Games Workshop's own rules site (11th edition); Wahapedia's copy lags
LOG = "https://40k-rules.warhammer-community.com/en/update-log"


def pages():
    yield "core", CORE, D / "core-raw" / "core.html"
    yield "update-log", LOG, D / "core-raw" / "update-log.html"
    with open(D / "current" / "Factions.csv", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f, delimiter="|"):
            slug = r["link"].rstrip("/").rsplit("/", 1)[-1]
            yield slug, r["link"], D / "factions-raw" / f"{slug}.html"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true", help="refetch pages that already exist")
    ap.add_argument("--only", default="", help="comma-separated slugs (core, necrons, ...)")
    ap.add_argument("--delay", type=float, default=15)
    a = ap.parse_args()
    only = {s for s in a.only.split(",") if s}
    man_p = D / "manifest.json"
    man = json.loads(man_p.read_text()) if man_p.exists() else {}
    first = True
    for slug, url, dest in pages():  # adopt pages saved before the manifest existed
        if dest.exists() and slug not in man:
            b = dest.read_bytes()
            man[slug] = {"url": url, "sha256": hashlib.sha256(b).hexdigest(), "bytes": len(b), "fetched": "pre-manifest"}
    for slug, url, dest in pages():
        if only and slug not in only:
            continue
        if dest.exists() and not a.force and slug in man:
            print(f"skip   {slug} (have it; --force to refetch)")
            continue
        if not first:
            time.sleep(a.delay)
        first = False
        try:
            data = urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=90).read()  # nosec B310 - fixed https URLs only
        except Exception as e:
            print(f"FAIL   {slug}: {e}", file=sys.stderr)
            continue
        if len(data) < (5000 if slug == "update-log" else 20000):
            print(f"FAIL   {slug}: suspiciously small ({len(data)} bytes), not saved", file=sys.stderr)
            continue
        sha = hashlib.sha256(data).hexdigest()
        old = man.get(slug, {}).get("sha256")
        dest.parent.mkdir(exist_ok=True)
        dest.write_bytes(data)
        man[slug] = {"url": url, "sha256": sha, "bytes": len(data), "fetched": time.strftime("%Y-%m-%d %H:%M:%S")}
        man_p.write_text(json.dumps(man, indent=1))
        print(f"{'same' if old == sha else 'NEW ' if old is None else 'CHG '}   {slug} {len(data):,} bytes", flush=True)


if __name__ == "__main__":
    main()
