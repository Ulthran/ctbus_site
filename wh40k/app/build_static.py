#!/usr/bin/env python3
"""Build the static site from the local db: python3 build_static.py OUTDIR [--mine]

OUTDIR gets index.html, shim.js and data/*.json. Without --mine only Wahapedia library data is written
(rosters.json / games.json are empty), so nothing personal is published until you ask for it.
"""
import json, shutil, sys
from pathlib import Path
import api, paths

out = Path(sys.argv[1]).resolve()
mine = "--mine" in sys.argv
# publish.sh follows this with `aws s3 sync --delete`, so a build made from missing data must fail here, not publish.
if not api.DB.is_file(): sys.exit(f"build_static: no database at {api.DB} (WH40K_HOME={paths.HOME}); run fetch.py and build_db.py first")
if out.exists(): shutil.rmtree(out)
(out / "data").mkdir(parents=True)

def put(rel, obj):
    f = out / "data" / rel
    f.parent.mkdir(parents=True, exist_ok=True)
    f.write_text(json.dumps(obj, separators=(",", ":")))

html = (Path(__file__).parent / "static" / "index.html").read_text()
html = html.replace("<script>\nconst $=", '<script src="shim.js"></script>\n<script>\nconst $=', 1)
assert 'src="shim.js"' in html
(out / "index.html").write_text(html)
shutil.copy(Path(__file__).parent / "static" / "shim.js", out / "shim.js")
(out / "static").mkdir()
for f in ("rostercalc.js", "builder.js"): shutil.copy(Path(__file__).parent / "static" / f, out / "static" / f)
shutil.copy(Path(__file__).parent / "static" / "favicon.svg", out / "favicon.svg")

put("meta.json", api.meta())
put("factions.json", api.factions())
put("glossary.json", api.glossary())
sheets = api.datasheets(q_="", faction="", role="", keyword="", limit=100000)
put("datasheets.json", sheets)
for d in sheets: put(f"datasheets/{d['id']}.json", api.datasheet(d["id"]))
dets = api.detachments(faction="", q_="")
put("detachments.json", dets)
for d in dets: put(f"detachments/{d['id']}.json", api.detachment(d["id"]))
put("stratagems.json", api.stratagems(q_="", faction="", detachment="", phase="", limit=100000))

for f in api.factions(): put(f"builder/{f['id']}.json", api.builder(f["id"]))
rules = api.rules_all(); rules_n = len(rules) if hasattr(rules, "__len__") else 1; put("rules.json", rules)
put("rules-meta.json", api.rules_meta())
put("search-index.json", api.search_index())

if mine:
    rs = api.rosters(); put("rosters.json", rs)
    for r in rs: put(f"rosters/{r['id']}.json", api.roster(r["id"]))
    gs = api.games(); put("games.json", gs)
    for g in gs: put(f"games/{g['dir']}.json", api.game(g["dir"]))
else:
    put("rosters.json", []); put("games.json", []); gs = []
if len(sheets) < 500 or not rules_n: sys.exit(f"build_static: refusing to publish a near-empty library ({len(sheets)} datasheets, {rules_n} rules)")
if mine and not gs: sys.exit(f"build_static: --mine found no games under {paths.GAMES}; refusing, since publishing would delete the live game data")
print(f"{sum(1 for _ in (out/'data').rglob('*.json'))} files, {sum(f.stat().st_size for f in out.rglob('*') if f.is_file())/1e6:.1f} MB -> {out}")
