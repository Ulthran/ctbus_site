#!/usr/bin/env python3
"""Create a per-game directory (roster JSONs + blank game-state.json) from rosters/*.json.

Usage: new_game.py DIRNAME YYYY-MM-DD "Scenario text" PLAYER=ROSTER_ID [PLAYER=ROSTER_ID ...]
  ROSTER_ID is a rosters/*.json id, or @LIST_ID for a list built on the website (snapshotted into the game dir here).
  @LIST_ID reads the local store, or the DynamoDB table named by $WH_TABLE (needs AWS credentials).
e.g.   new_game.py tau-necrons-world-eaters-12-19-26 2026-12-19 "Three-way" Alice=necrons Bob=world-eaters Cy=tau
"""
import json, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import api
import paths

ROOT = paths.GAMES

def roster_file(player, r, ruleset=""):
    names = Counter(u["name"] for u in r["units"])
    seen, units = Counter(), []
    for u in r["units"]:
        for _ in range(u["copies"]):
            seen[u["name"]] += 1
            label = u["name"] if names[u["name"]] + sum(x["copies"] - 1 for x in r["units"] if x["name"] == u["name"]) == 1 else f'{u["name"]} ({seen[u["name"]]})'
            e = {"name": label, "models": u["models"], "points": u["points_each"],
                 "profile": {k: u["profile"].get(k) for k in ("M", "T", "Sv", "inv_sv", "W", "Ld", "OC") if u["profile"].get(k)}}
            if u["enhancement"]:
                e.update(base_points=u["points_each"] - u["enhancement_points"], enhancement=u["enhancement"], enhancement_points=u["enhancement_points"])
            if u["note"]: e["note"] = u["note"]
            if u["approx"]: e["points_approximate"] = True
            link = api.q("SELECT link FROM datasheets WHERE id=?", u["datasheet_id"])
            if link: e["wahapedia"] = link[0]["link"]
            units.append(e)
    return {"player": player, "faction": api.factions_by_id()[r["faction_id"]], "detachment": r["detachment"] or "TBD",
            "ruleset": ruleset, "total_points": sum(u["points"] for u in units), "units": units}

def note(u, units):
    """Nickname and attachment, so the game ledger can tell twin units apart and knows who leads whom."""
    host = next((x for x in units if x["uid"] == u.get("attached_to")), None)
    bits = [f'nickname: {u["label"]}' if u.get("label") else "", f'leads {host.get("label") or host["name"]}' if host else "", u.get("note") or "",
            ("wargear: " + ", ".join(f'{o["n"]}x {o["text"]}' for o in u["options"])) if u.get("options") else ""]
    return "; ".join(x for x in bits if x)

def store_roster(list_id):
    """A list from the editable store, converted to the rosters/*.json shape so api._resolve can price it."""
    import os, store
    if os.environ.get("WH_TABLE"):
        import boto3
        st = store.DynamoStore(boto3.resource("dynamodb").Table(os.environ["WH_TABLE"]))
    else:
        st = api.WSTORE
    rec = st.get("list", list_id)
    if not rec: raise SystemExit(f"no such list: {list_id}")
    b = rec["body"]
    return {"id": list_id, "name": b["name"], "player": b["player"], "faction_id": b["faction_id"], "detachment": b["detachment"],
            "detachment_id": b["detachment_id"], "detachment_note": b["detachment_note"], "site_game": b.get("game", ""), "source": f"website list {list_id} v{rec['version']}",
            "units": [{"datasheet": u["name"], "models": u["models"], **({"enhancement": u["enhancement"]} if u["enhancement"] else {}),
                       **({"note": note(u, b["units"])} if note(u, b["units"]) else {})} for u in b["units"]]}

def main():
    d, date, scenario, *pairs = sys.argv[1:]
    out = ROOT / d; out.mkdir(exist_ok=False)
    rosters = api._load_rosters()
    for pair in pairs:
        _, rid = pair.split("=")
        if rid.startswith("@"): rosters[rid] = store_roster(rid[1:])
    RULESET = api.ruleset()["label"]
    armies, kill, alive = {}, {}, {}
    for pair in pairs:
        player, rid = pair.split("=")
        rf = roster_file(player, api._resolve(rosters[rid]), RULESET)
        rid = rid.lstrip("@")
        fn = f"{rid}.json" if player.lower() == rid else f"{player.lower()}-{rid}.json"
        (out / fn).write_text(json.dumps(rf, indent=2, ensure_ascii=False) + "\n")
        armies[player] = f"{d}/{fn}"
        kill[player] = {u["name"]: {"models": u["models"], "pts": u["points"], "pts_per_model": round(u["points"] / u["models"], 2)} for u in rf["units"]}
        alive[player] = {u["name"]: u["models"] for u in rf["units"]}
    players = list(armies)
    site_games = {rosters[p.split("=")[1]].get("site_game") for p in pairs if p.split("=")[1].startswith("@")} - {"", None}
    gs = {"meta": {"date": date, **({"site_game": site_games.pop()} if len(site_games) == 1 else {}), "scenario": scenario, "ruleset": RULESET, "result": "NOT STARTED", "armies": armies,
                   "rules": {"starting_cp": 5, "cp_per_quarter_controlled": 1, "cp_per_quarter_unanimous": 2, "vp_per_objective_controlled": 1,
                             "kill_vp_pts_threshold": 100,
                             "kill_pts_method": "roster_pts_per_unit / roster_model_count * models_killed — cumulative across whole game; +1 VP each time bank crosses a new 100 threshold. Reanimated models that die again do NOT count toward kill pts."},
                   "objectives": ["obj_north", "obj_center", "obj_south"], "quarters": ["NW", "NE", "SW", "SE"], "kill_values": kill},
          "state": {"round": 0, "round_status": "NOT STARTED", "cp": {p: 5 for p in players}, "vp": {p: 0 for p in players},
                    "kill_pts_bank": {p: 0.0 for p in players}, "kill_vp_thresholds_crossed": {p: 0 for p in players}, "models_alive": alive},
          "rounds": []}
    (out / "game-state.json").write_text(json.dumps(gs, indent=2, ensure_ascii=False) + "\n")
    print("Points and stats in these roster files are fixed as of:", RULESET, "(lock the website lists too: Lock all lists on the game page)")
    print("created", out, {p: sum(u["points"] for u in json.loads((out / Path(a).name).read_text())["units"]) for p, a in armies.items()})

if __name__ == "__main__":
    main()
