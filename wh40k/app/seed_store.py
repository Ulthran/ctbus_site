#!/usr/bin/env python3
"""Seed the editable store from rosters/*.json (idempotent: existing records are left alone).

  seed_store.py                  -> local file store (wahapedia-data/store.json)
  seed_store.py --dynamo TABLE   -> the DynamoDB table (needs AWS credentials)
  seed_store.py --parity OUT     -> write Python-resolved totals for the JS parity test
"""
import json, re, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import api, store

GAME = "tau-necrons-world-eaters-12-19-26"
COLL = {"necrons": "charlie-necrons", "tau": "nick-tau", "world-eaters": "ben-world-eaters"}

def slug(s): return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:40]

def records():
    out = []
    for rid, r in api._load_rosters().items():
        res = api._resolve(r)
        units, owned = [], Counter()
        names = {}
        for i, u in enumerate(res["units"]):
            for c in range(u["copies"]):
                enh = api.q("SELECT id FROM enhancements WHERE name=? ORDER BY detachment_id=? DESC", u["enhancement"], r.get("detachment_id")) if u["enhancement"] else []
                units.append({"uid": f"u{len(units)+1}", "datasheet_id": u["datasheet_id"], "name": u["name"], "models": u["models"],
                              "enhancement_id": enh[0]["id"] if enh else "", "enhancement": u["enhancement"] or "", "note": u["note"] or ""})
            owned[u["datasheet_id"]] += u["models"] * u["copies"]; names[u["datasheet_id"]] = u["name"]
        cid = COLL.get(rid, rid + "-army")
        out.append(("collection", cid, {"name": r["name"], "player": r["player"], "faction_id": r["faction_id"], "note": r.get("source") or "",
                    "owned": [{"datasheet_id": d, "name": names[d], "models": n} for d, n in owned.items()]}))
        out.append(("list", rid, {"name": "12-19-26 three-way", "collection_id": cid, "player": r["player"], "faction_id": r["faction_id"],
                    "detachment_id": r.get("detachment_id") or "", "detachment": r.get("detachment") or "", "detachment_note": r.get("detachment_note") or "",
                    "game": GAME, "points_limit": 0, "units": units}))
    out.append(("game", GAME, {"name": "Three-way: Necrons v World Eaters v Tau", "date": "2026-12-19", "scenario": "Three-way", "note": ""}))
    return out

def main():
    if "--parity" in sys.argv:
        out = {}
        for kind, rid, body in records():
            if kind != "list": continue
            r = api._resolve(api._load_rosters()[rid])
            out[rid] = {"list": store.validate("list", body), "builder": api.builder(body["faction_id"]),
                        "points": r["points"], "models": r["models"], "wounds": r["wounds"], "approx_points": r["approx_points"], "units_count": r["units_count"]}
        Path(sys.argv[sys.argv.index("--parity") + 1]).write_text(json.dumps(out)); return
    if "--dynamo" in sys.argv:
        import boto3
        st = store.DynamoStore(boto3.resource("dynamodb").Table(sys.argv[sys.argv.index("--dynamo") + 1]))
    else:
        st = api.WSTORE
    for kind, rid, body in records():
        try: print("seeded", kind, rid, "v", st.put(kind, rid, 0, store.validate(kind, body), "seed")["version"])
        except store.Conflict: print("exists ", kind, rid)

if __name__ == "__main__": main()
