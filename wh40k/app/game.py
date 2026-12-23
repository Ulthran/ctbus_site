#!/usr/bin/env python3
"""Game event log: the single source of truth for a live game's numbers.

Every change (kill, reanimation, CP, VP, stratagem, beacon, round...) is one line in
<game dir>/events.jsonl.  `state` in game-state.json is REBUILT from that log (meta and
rounds are left alone), so a wrong entry is fixed by voiding it, never by patching totals.

  python3 game.py kill "flayed ones" 10 --by Bob          # preview only
  python3 game.py kill "flayed ones" 10 --by Bob --apply  # save
  python3 game.py kill kroot 9 --by Bob:4,Tau:5 --apply   # split by models killed
  python3 game.py credit 7 --by Tau --apply               # attribute an earlier unassigned kill
  python3 game.py reanimate "praetorians" 2 --apply
  python3 game.py cp Alice -1 --why "Command Re-roll" --apply   (or --set 4)
  python3 game.py strat Alice "Mortis Protocols" --apply        (CP cost from Wahapedia)
  python3 game.py vp Tau 1 --source beacon --apply
  python3 game.py beacon --apply     python3 game.py round 2 "R2 ..." --apply
  python3 game.py damage "angron" "5 wounds taken" --apply
  python3 game.py setup                       # start of battle: what to ask (names, leaders)
  python3 game.py name "breacher team (1)" Alpha --apply
  python3 game.py attach technomancer "necron warriors" --apply   # losses hit the bodyguard first
  python3 game.py turn Bob --apply            # later events are filed under this player's turn
  python3 game.py reinforce Tau "Broadside Battlesuits" 2 170 --apply
  python3 game.py endround --holder Bob [--contested] --apply   # objective VP, CP, next round
  python3 game.py batch turn.txt [--apply --publish]   # one command per line, all or nothing
  python3 game.py note "anything freeform" --apply
  python3 game.py set state.beacons.active '"2 up"' --apply       # raw escape hatch
  python3 game.py log | show | undo | void N | rebuild | init
Add -g <dir name> to pick a game (default: newest).
Kills credit the player who destroyed the model; kill VP = 1 per 100 pts (pro-rated per model).
Reanimated models come back but never remove kill points already scored.
"""
import argparse, copy, datetime, difflib, json, pathlib, re, shlex, sqlite3, subprocess, sys  # nosec B404 - runs this repo's own scripts and the aws/terraform CLIs

import paths
ROOT = paths.GAMES
DB = paths.DATA / "wahapedia.db"
KILL_VP_PER = 100


def die(msg):
    print("ERROR:", msg, file=sys.stderr); sys.exit(2)


# ---------------------------------------------------------------- loading
def game_dirs():
    out = []
    for p in ROOT.iterdir():
        f = p / "game-state.json"
        if f.is_file():
            out.append((json.loads(f.read_text())["meta"].get("date", ""), p))
    return [p for _, p in sorted(out, reverse=True)]


def pick_dir(name):
    ds = game_dirs()
    if name:
        m = [d for d in ds if d.name == name]
        if not m: die(f"no game '{name}'. Games: {[d.name for d in ds]}")
        return m[0]
    if not ds: die("no games found")
    return ds[0]


def read_events(d):
    f = d / "events.jsonl"
    return [json.loads(l) for l in f.read_text().splitlines() if l.strip()] if f.is_file() else []


# ---------------------------------------------------------------- names
def norm(s): return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def players_of(meta): return list(meta["armies"])


def resolve_player(meta, s):
    al = {norm(p): p for p in players_of(meta)}
    for k, v in (meta.get("player_aliases") or {}).items(): al[norm(k)] = v
    n = norm(s)
    if n in al: return al[n]
    c = difflib.get_close_matches(n, list(al), 1, 0.7)
    if c: return al[c[0]]
    die(f"unknown player '{s}'. Known: {sorted(set(al.values()))}")


def resolve_unit(meta, s, owner=None, alive=None):
    kv = meta["kill_values"]
    names = {f"{name}": f["units"][0] for name, f in (meta.get("attachments") or {}).items()}
    names.update(meta.get("unit_aliases") or {})
    for u, nick in (meta.get("nicknames") or {}).items(): names.update({nick: u, label(meta, u): u})
    s = {norm(k): v for k, v in names.items()}.get(norm(s), s)
    pool = [(o, u) for o in ([owner] if owner else kv) for u in kv[o]]
    q = norm(s)
    ex = [(o, u) for o, u in pool if norm(u) == q]
    if len(ex) == 1: return ex[0]
    qt = set(q.split())
    sq = q.replace(" ", "")
    hits = [(o, u) for o, u in pool if qt <= set(norm(u).split())] or [(o, u) for o, u in pool if q in norm(u)] \
        or [(o, u) for o, u in pool if sq in norm(u).replace(" ", "")]
    if len(hits) > 1 and alive:
        hits = [(o, u) for o, u in hits if alive[o][u]] or hits
    if len(hits) == 1: return hits[0]
    if not hits:
        sug = difflib.get_close_matches(q, [norm(u) for _, u in pool], 3, 0.5)
        die(f"no unit matches '{s}'" + (f" — did you mean {[u for _, u in pool if norm(u) in sug]}?" if sug else ""))
    die(f"'{s}' is ambiguous — say which: " + "; ".join(f"{u} ({o})" for o, u in hits))


def parse_by(meta, s, models, owner):
    """'Bob' -> all models; 'Bob:4,Tau:6' -> model counts; '' / None -> unassigned."""
    if not s: return {}
    out = {}
    parts = [p for p in s.split(",") if p.strip()]
    for p in parts:
        name, _, n = p.partition(":")
        pl = resolve_player(meta, name.strip())
        if pl == owner: die(f"{pl} can't be credited with killing their own {owner} models")
        out[pl] = out.get(pl, 0) + (float(n) if n else (models if len(parts) == 1 else 0))
    if len(parts) > 1 and any(":" not in p for p in parts): die("with several killers give counts, e.g. Bob:4,Tau:6")
    if sum(out.values()) > models + 1e-9: die(f"credited {sum(out.values()):g} models but only {models} were killed")
    return {k: (int(v) if float(v).is_integer() else v) for k, v in out.items()}


def label(meta, u):
    """'Breacher Team (1)' nicknamed Alpha reads 'Breacher Team Alpha'."""
    nick = (meta.get("nicknames") or {}).get(u)
    return f"{re.sub(r' [(][0-9]+[)]$', '', u)} {nick}" if nick else u


def formation_of(meta, s, owner, unit):
    """Units that take `s`'s losses, in dying order: the bodyguard, then its leader(s)."""
    for name, f in (meta.get("attachments") or {}).items():
        if f["owner"] == owner and (unit == f["units"][0] or norm(s) == norm(name)): return f["units"]
    return [unit]


def voided_ids(events): return {e["target"] for e in events if e["type"] == "void"}


def merged(meta, events):
    """meta whose kill_values also holds the units that arrived as reinforcements."""
    vo = voided_ids(events); m = copy.deepcopy(meta)
    for e in events:
        if e["type"] == "reinforce" and e["id"] not in vo:
            m["kill_values"][e["owner"]][e["unit"]] = {"models": e["models"], "pts": e["pts"], "pts_per_model": e["pts"] / e["models"], "reinforcement": True}
    return m


# ---------------------------------------------------------------- fold
def base_state(meta):
    ps = players_of(meta)
    return {"round": 1, "round_status": "",
            "cp": {p: meta["rules"].get("starting_cp", 0) for p in ps},
            "vp_objective": {p: 0 for p in ps}, "vp_sources": {p: {} for p in ps},
            "models_alive": {o: {u: v["models"] for u, v in us.items()} for o, us in meta["kill_values"].items()},
            "beacons": {"captured": 0, "captured_this_round": 0}, "damage": {}}


def setpath(d, path, val):
    ks = path.split(".")
    for k in ks[:-1]: d = d.setdefault(k, {})
    d[ks[-1]] = val


def fold(meta, events):
    meta = merged(meta, events)
    voided = {e["target"] for e in events if e["type"] == "void"}
    credit_by = {e["target"]: e["by"] for e in events if e["type"] == "credit" and e["id"] not in voided}
    st = base_state(meta); kv = meta["kill_values"]
    pts = {p: 0.0 for p in players_of(meta)}; unassigned = []
    # each unit's living models, split into never-destroyed and reanimated
    fresh = copy.deepcopy(st["models_alive"]); back = {o: {u: 0 for u in us} for o, us in fresh.items()}
    st["turn"] = None
    for e in events:
        if e["id"] in voided or e["type"] in ("void", "credit", "note"): continue
        t = e["type"]
        if t == "kill":
            o, u, n = e["owner"], e["unit"], e["models"]
            # a reanimated model never scores again; originals die first unless the event says otherwise
            rd = e["reanimated_died"] if "reanimated_died" in e else max(0, n - fresh[o][u])
            fd = min(n - rd, fresh[o][u])
            fresh[o][u] -= fd; back[o][u] = max(0, back[o][u] - rd)
            st["models_alive"][o][u] = fresh[o][u] + back[o][u]
            by = credit_by.get(e["id"], e.get("by") or {}); ppm = kv[o][u]["pts_per_model"]; share = fd / n
            for pl, k in by.items(): pts[pl] += k * share * ppm
            left = (n - sum(by.values())) * share
            if left > 1e-9: unassigned.append({"event": e["id"], "owner": o, "unit": u, "models_lost": left, "pts": round(left * ppm, 1)})
            if not st["models_alive"][o][u]:   # dead units carry no wound notes
                st["damage"].get(o, {}).pop(u, None)
                if not st["damage"].get(o, True): st["damage"].pop(o)
        elif t == "reanimate":
            o, u = e["owner"], e["unit"]
            back[o][u] += min(kv[o][u]["models"] - st["models_alive"][o][u], e["models"])
            st["models_alive"][o][u] = fresh[o][u] + back[o][u]
        elif t == "turn":
            st["turn"] = e["player"]
        elif t == "cp":
            st["cp"][e["player"]] = e["set"] if "set" in e else st["cp"][e["player"]] + e["delta"]
        elif t == "strat":
            st["cp"][e["player"]] -= e["cost"]
        elif t == "vp":
            p = e["player"]; st["vp_objective"][p] += e["delta"]
            st["vp_sources"][p][e["source"]] = st["vp_sources"][p].get(e["source"], 0) + e["delta"]
        elif t == "beacon":
            b = st["beacons"]; b["captured"] = b.get("captured", 0) + e["n"]; b["captured_this_round"] = b.get("captured_this_round", 0) + e["n"]
            if e.get("vp"):
                p = e["player"]; st["vp_objective"][p] += e["n"]; st["vp_sources"][p]["beacon"] = st["vp_sources"][p].get("beacon", 0) + e["n"]
        elif t == "round":
            if e["n"] != st["round"] or not e.get("keep"): st["beacons"]["captured_this_round"] = 0; st["turn"] = None
            st["round"] = e["n"]; st["round_status"] = e.get("status", "")
        elif t == "status":
            st["round_status"] = e["status"]
        elif t == "damage":
            d = st["damage"].setdefault(e["owner"], {})
            if e["text"]: d[e["unit"]] = e["text"]
            else: d.pop(e["unit"], None)
            if not d: st["damage"].pop(e["owner"])
        elif t == "set":
            setpath(st, e["path"], copy.deepcopy(e["value"]))
            ks = e["path"].split(".")
            if ks[0] == "models_alive" and len(ks) == 3: fresh[ks[1]][ks[2]], back[ks[1]][ks[2]] = e["value"], 0
    st["kill_pts"] = {p: round(v, 1) for p, v in pts.items()}
    st["kill_vp"] = {p: int(v // KILL_VP_PER + 1e-9) for p, v in pts.items()}
    st["kill_unassigned"] = unassigned
    st["units"] = kv
    st["reanimated_alive"] = {o: {u: n for u, n in us.items() if n} for o, us in back.items() if any(us.values())}
    st["vp"] = {p: st["vp_objective"][p] + st["kill_vp"][p] for p in pts}
    st["events_count"] = len([e for e in events if e["id"] not in voided and e["type"] != "void"])
    return st


def write_state(d, meta_game, st):
    meta_game["state"] = st
    (d / "game-state.json").write_text(json.dumps(meta_game, indent=2, ensure_ascii=False) + "\n")


def append_event(d, events, e):
    e = dict(e, id=max([x["id"] for x in events] + [0]) + 1, ts=datetime.datetime.now().isoformat(timespec="seconds"))
    with open(d / "events.jsonl", "a") as f: f.write(json.dumps(e, ensure_ascii=False) + "\n")
    return e


# ---------------------------------------------------------------- text + diff
def event_text(meta, e):
    t = e["type"]
    if "unit" in e and t != "reinforce": e = dict(e, shown=label(meta, e["unit"]))
    if t == "kill":
        ppm = meta["kill_values"][e["owner"]][e["unit"]]["pts_per_model"]
        by = e.get("by") or {}
        who = ", ".join(f"{p} ×{n:g}" for p, n in by.items()) or "killer not recorded"
        using = f" by {e['with']}" if e.get("with") else ""
        return f"{e['models']} {e['shown']} ({e['owner']}) destroyed{using} — {who} — {round(e['models'] * ppm, 1)} pts" + (f" — {e['why']}" if e.get("why") else "")
    if t == "reinforce": return f"{e['owner']} reinforcements: {e['models']} {e['unit']} ({e['pts']:g} pts)"
    if t == "turn": return f"{e['player']} turn"
    if t == "reanimate": return f"{e['models']} {e['shown']} ({e['owner']}) reanimated"
    if t == "cp": return f"{e['player']} CP " + (f"set to {e['set']}" if "set" in e else f"{e['delta']:+d}") + (f" — {e['why']}" if e.get("why") else "")
    if t == "strat": return f"{e['player']} used {e['name']} ({e['cost']} CP)" + (f" — {e['why']}" if e.get("why") else "")
    if t == "vp": return f"{e['player']} {e['delta']:+d} VP ({e['source']})" + (f" — {e['why']}" if e.get("why") else "")
    if t == "beacon": return f"{e['player']} captured {e['n']} beacon(s)" + (" (+VP)" if e.get("vp") else "")
    if t == "round": return f"Round {e['n']}: {e.get('status', '')}"
    if t == "status": return f"Status: {e['status']}"
    if t == "damage": return f"{e['shown']} ({e['owner']}): {e['text'] or 'damage cleared'}"
    if t == "note": return e["text"]
    if t == "set": return f"set {e['path']} = {json.dumps(e['value'], ensure_ascii=False)}"
    if t == "credit": return f"credit for #{e['target']}: " + (", ".join(f"{p} ×{n:g}" for p, n in e["by"].items()) or "none")
    if t == "void": return f"voided #{e['target']}"
    return json.dumps(e)


def diff(a, b):
    out = []
    for k in ("cp", "vp", "kill_pts", "kill_vp"):
        for p in b[k]:
            if a[k].get(p) != b[k][p]: out.append(f"  {k} {p}: {a[k].get(p)} -> {b[k][p]}")
    for o in b["models_alive"]:
        for u, n in b["models_alive"][o].items():
            was = a["models_alive"][o].get(u, 0)
            if was != n: out.append(f"  {u} ({o}): {was} -> {n} models")
    if a["round"] != b["round"]: out.append(f"  round: {a['round']} -> {b['round']}")
    if a["beacons"] != b["beacons"]: out.append(f"  beacons: {a['beacons']} -> {b['beacons']}")
    if len(b["kill_unassigned"]) != len(a["kill_unassigned"]) or b["kill_unassigned"] != a["kill_unassigned"]:
        out.append(f"  unassigned kills: {len(a['kill_unassigned'])} -> {len(b['kill_unassigned'])}")
    return out


# ---------------------------------------------------------------- validation helpers
def strat_lookup(name):
    if not DB.is_file(): return None, None
    rows = sqlite3.connect(DB).execute("SELECT name,cp_cost,description FROM stratagems WHERE upper(name)=upper(?)", (name,)).fetchall()
    if not rows:
        like = [r[0] for r in sqlite3.connect(DB).execute("SELECT DISTINCT name FROM stratagems WHERE upper(name) LIKE upper(?)", (f"%{name}%",))][:5]
        die(f"no stratagem '{name}' in the data" + (f" — similar: {like}" if like else "") + " (or pass --cost N)")
    costs = {r[1] for r in rows}
    if len(costs) > 1: die(f"'{name}' has several costs {sorted(costs)} across detachments; pass --cost N")
    return int(rows[0][1]), re.sub(r"<[^>]+>", "", rows[0][2] or "")


# ---------------------------------------------------------------- main
def publish(d):
    subprocess.run([sys.executable, str(pathlib.Path(__file__).resolve().parent.parent / "scripts" / "publish_game.py"), d.name], check=True)  # nosec B603 - runs this repo's own script with the game directory name


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-g", "--game"); ap.add_argument("--apply", action="store_true", help="save (default is preview only)")
    ap.add_argument("--publish", action="store_true", help="with --apply, push this game to the live site")
    sp = ap.add_subparsers(dest="cmd", required=True)
    common = argparse.ArgumentParser(add_help=False)   # let -g/--apply go after the subcommand too
    common.add_argument("-g", "--game", default=argparse.SUPPRESS); common.add_argument("--apply", action="store_true", default=argparse.SUPPRESS)
    common.add_argument("--publish", action="store_true", default=argparse.SUPPRESS)
    def add(name, *args, **kw):
        p = sp.add_parser(name, parents=[common])
        for a in args: p.add_argument(*a[0], **a[1])
        return p
    A = lambda *n, **k: (n, k)
    add("kill", A("unit"), A("models", type=int), A("--owner"), A("--by", default=""), A("--why", default=""),
        A("--with", dest="with_", default=""), A("--reanimated", type=int, help="how many of the dead were reanimated models"))
    add("reinforce", A("player"), A("unit"), A("models", type=int), A("pts", type=float))
    add("turn", A("player"))
    add("setup"); add("name", A("unit"), A("nickname")); add("attach", A("leader"), A("unit"), A("--as", dest="as_", default=""))
    add("endround", A("--holder", default="", help="player holding the centre; omit if nobody"), A("--contested", action="store_true"))
    add("batch", A("file", help="one command per line; all applied or none"))
    add("reanimate", A("unit"), A("models", type=int), A("--owner"), A("--why", default=""))
    add("credit", A("event", type=int), A("--by", default=""))
    c = add("cp", A("player"), A("delta", type=int, nargs="?"), A("--set", type=int, dest="set_"), A("--why", default=""))
    add("strat", A("player"), A("name"), A("--cost", type=int), A("--why", default=""))
    add("vp", A("player"), A("delta", type=int), A("--source", default="objective"), A("--why", default=""))
    add("beacon", A("-n", type=int, default=1), A("--player", default="Tau"), A("--no-vp", action="store_true"))
    add("round", A("n", type=int), A("status", nargs="?", default=""))
    add("status", A("status"))
    add("damage", A("unit"), A("text"), A("--owner"))
    add("note", A("text"))
    add("set", A("path"), A("value"))
    add("void", A("event", type=int)); add("undo"); add("log"); add("show"); add("rebuild"); add("init")
    a = ap.parse_args()

    d = pick_dir(a.game); full = json.loads((d / "game-state.json").read_text()); meta = full["meta"]
    events = read_events(d)
    a.publish = getattr(a, "publish", False)

    if a.cmd == "init":
        return init(d, full, events)
    if not events and a.cmd not in ("log",): die("no events.jsonl yet — run `init` once to migrate the current state")

    if a.cmd in ("log", "show", "rebuild"):
        st = fold(meta, events); meta = merged(meta, events)
        if a.cmd == "log":
            vo = {e["target"] for e in events if e["type"] == "void"}
            for e in events:
                print(f"#{e['id']:<3} R{e.get('round', '?')} {'[VOID] ' if e['id'] in vo else ''}{event_text(meta, e)}")
        elif a.cmd == "show":
            print(f"Round {st['round']} — {st['round_status']}")
            for p in st["cp"]:
                print(f"{p:8} VP {st['vp'][p]} (obj {st['vp_objective'][p]} {st['vp_sources'][p] or ''} + kills {st['kill_vp'][p]} / {st['kill_pts'][p]} pts)  CP {st['cp'][p]}")
            for o, us in st["models_alive"].items():
                for u, n in us.items():
                    s = meta["kill_values"][o][u]["models"]
                    if n != s: print(f"  {o}: {u} {n}/{s}")
            for u in st["kill_unassigned"]: print(f"  UNASSIGNED #{u['event']}: {u['models_lost']:g} {u['unit']} ({u['owner']}) {u['pts']} pts")
            for o, m in st["damage"].items():
                for u, t in m.items(): print(f"  damage {o}/{u}: {t}")
        else:
            write_state(d, full, st); print("rebuilt state from", len(events), "events")
            if a.apply and a.publish: publish(d)
            elif a.publish: print("not published: add --apply to publish")
        return

    if a.cmd in ("setup", "name", "attach"):
        return setup(a, d, full, events)
    lines = None
    if a.cmd == "batch":
        lines = [shlex.split(l, comments=True) for l in open(a.file).read().splitlines()]
        lines = [l for l in lines if l]
    elif a.cmd == "endround":
        lines = end_round_commands(meta, fold(meta, events), a)
    after_events = list(events)
    for argv in (lines if lines is not None else [None]):
        c = a if argv is None else ap.parse_args(argv)
        if c.cmd in ("batch", "endround", "init", "log", "show", "rebuild"):
            if not (c.cmd == "endround" and a.cmd == "batch"): die(f"`{c.cmd}` can't run inside a batch")
        subs = end_round_commands(meta, fold(meta, after_events), c) if c.cmd == "endround" else [None]
        for sub in subs:
            for e in build_events(c if sub is None else ap.parse_args(sub), meta, after_events):
                after_events.append(dict(e, id=next_id(after_events)))
    before, after = fold(meta, events), fold(meta, after_events)
    new = after_events[len(events):]
    mm = merged(meta, after_events)
    print("APPLIED:" if a.apply else "PREVIEW (not saved):")
    for e in new:
        if e["type"] == "void":
            tg = next(x for x in after_events if x["id"] == e["target"]); print(f"  void #{e['target']}: {event_text(mm, tg)}")
        else: print(" ", event_text(mm, e))
    for l in diff(before, after): print(l)
    if not a.apply:
        print("re-run with --apply to save"); return
    log = list(events)
    for e in new:
        e = {k: v for k, v in e.items() if k != "id"}
        log.append(append_event(d, log, e))
    write_state(d, full, after)
    print("saved.")
    if a.publish:
        publish(d)
    else:
        print(f"Publish with: python3 site/publish_game.py {d.name}  (or add --publish)")


def build_event(a, meta, events):
    """Validate one parsed command against the log so far and return its event."""
    meta = merged(meta, events)
    before = fold(meta, events)
    if a.cmd == "kill":
        o, u = resolve_unit(meta, a.unit, resolve_player(meta, a.owner) if a.owner else None, before["models_alive"])
        if a.models < 1: die("models must be ≥ 1")
        if a.models > before["models_alive"][o][u]: die(f"only {before['models_alive'][o][u]} {u} left alive")
        e = {"type": "kill", "owner": o, "unit": u, "models": a.models, "by": parse_by(meta, a.by, a.models, o), "why": a.why}
        if a.with_: e["with"] = a.with_
        if a.reanimated is not None:
            mixed = before["reanimated_alive"].get(o, {}).get(u, 0)
            if not 0 <= a.reanimated <= min(a.models, mixed): die(f"{u} has {mixed} reanimated models alive")
            e["reanimated_died"] = a.reanimated
        fresh_alive = before["models_alive"][o][u] - before["reanimated_alive"].get(o, {}).get(u, 0)
        rd = e.get("reanimated_died", max(0, a.models - fresh_alive))
        if rd: e["why"] = "; ".join(x for x in (a.why, f"{rd} were reanimated and don't score") if x)
    elif a.cmd == "reanimate":
        o, u = resolve_unit(meta, a.unit, resolve_player(meta, a.owner) if a.owner else None, before["models_alive"])
        lost = meta["kill_values"][o][u]["models"] - before["models_alive"][o][u]
        if a.models > lost: die(f"{u} is only missing {lost} models")
        e = {"type": "reanimate", "owner": o, "unit": u, "models": a.models}
    elif a.cmd == "credit":
        k = next((x for x in events if x["id"] == a.event and x["type"] == "kill"), None)
        if not k: die(f"#{a.event} is not a kill event")
        e = {"type": "credit", "target": a.event, "by": parse_by(meta, a.by, k["models"], k["owner"])}
    elif a.cmd == "cp":
        p = resolve_player(meta, a.player)
        if (a.delta is None) == (a.set_ is None): die("give a delta or --set N")
        e = {"type": "cp", "player": p, "why": a.why, **({"set": a.set_} if a.set_ is not None else {"delta": a.delta})}
    elif a.cmd == "strat":
        p = resolve_player(meta, a.player)
        cost, desc = (a.cost, None) if a.cost is not None else strat_lookup(a.name)
        if a.cost is None and desc and re.search(r"only (use|be used)[^.]{0,40}once(?! per)", desc, re.I) and any(x["type"] == "strat" and x["player"] == p and x["name"].upper() == a.name.upper() and x["id"] not in {v["target"] for v in events if v["type"] == "void"} for x in events):
            print(f"WARNING: {a.name} is once-per-battle and {p} already used it", file=sys.stderr)
        if before["cp"][p] < cost: print(f"WARNING: {p} has {before['cp'][p]} CP, cost {cost}", file=sys.stderr)
        e = {"type": "strat", "player": p, "name": a.name.upper(), "cost": cost, "why": a.why}
    elif a.cmd == "vp":
        e = {"type": "vp", "player": resolve_player(meta, a.player), "delta": a.delta, "source": a.source, "why": a.why}
    elif a.cmd == "beacon":
        e = {"type": "beacon", "player": resolve_player(meta, a.player), "n": a.n, "vp": not a.no_vp}
    elif a.cmd == "round":
        if a.n == before["round"]: die("already in that round; use `status` to change the text")
        e = {"type": "round", "n": a.n, "status": a.status, "keep": True}
    elif a.cmd == "reinforce":
        p = resolve_player(meta, a.player)
        name = a.unit; i = 2
        while name in meta["kill_values"][p]: name = f"{a.unit} (reinforcement {i - 1})"; i += 1
        e = {"type": "reinforce", "owner": p, "unit": name, "models": a.models, "pts": a.pts}
    elif a.cmd == "turn":
        e = {"type": "turn", "player": resolve_player(meta, a.player)}
    elif a.cmd == "status":
        e = {"type": "status", "status": a.status}
    elif a.cmd == "damage":
        o, u = resolve_unit(meta, a.unit, resolve_player(meta, a.owner) if a.owner else None, before["models_alive"])
        e = {"type": "damage", "owner": o, "unit": u, "text": a.text}
    elif a.cmd == "note":
        e = {"type": "note", "text": a.text}
    elif a.cmd == "set":
        try: val = json.loads(a.value)
        except ValueError: val = a.value
        path = a.path[6:] if a.path.startswith("state.") else a.path
        e = {"type": "set", "path": path, "value": val}
    elif a.cmd in ("void", "undo"):
        vo = {x["target"] for x in events if x["type"] == "void"}
        if a.cmd == "undo":
            cand = [x for x in events if x["id"] not in vo and x["type"] != "void"]
            if not cand: die("nothing to undo")
            tgt = cand[-1]["id"]
        else:
            tgt = a.event
            if not any(x["id"] == tgt for x in events): die(f"no event #{tgt}")
            if tgt in vo: die(f"#{tgt} is already voided")
        e = {"type": "void", "target": tgt}
    e["round"] = before["round"]
    if before["turn"] and e["type"] not in ("turn", "round", "void"): e["turn"] = before["turn"]
    if e["type"] == "turn": e["turn"] = e["player"]
    return e


def build_events(a, meta, events):
    """Like build_event, but a kill on a unit with an attached leader is split in dying order."""
    if a.cmd != "kill": return [build_event(a, meta, events)]
    m = merged(meta, events); alive = fold(meta, events)["models_alive"]
    o, u = resolve_unit(m, a.unit, resolve_player(m, a.owner) if a.owner else None, alive)
    units = formation_of(m, a.unit, o, u)
    if len(units) == 1: return [build_event(a, meta, events)]
    total = sum(alive[o][x] for x in units)
    if not 1 <= a.models <= total: die(f"{' + '.join(units)} has {total} models alive")
    takes, left = [], a.models
    for x in units:
        n = min(left, alive[o][x])
        if n: takes.append((x, n)); left -= n
    if len(takes) > 1 and "," in a.by: die("several killers across a unit and its leader: log each part by unit name")
    if len(takes) > 1 and ":" in a.by: a.by = a.by.split(":")[0]
    out, log = [], list(events)
    for x, n in takes:
        c = argparse.Namespace(**{**vars(a), "unit": x, "owner": o, "models": n, "reanimated": a.reanimated if x == units[0] else None})
        e = build_event(c, meta, log); out.append(e); log.append(dict(e, id=next_id(log)))
    return out


def next_id(events): return max([x["id"] for x in events] + [0]) + 1


def end_round_commands(meta, st, a):
    sc = meta.get("scoring") or die("meta.scoring is missing")
    out = []
    if a.holder:
        how = "contested" if a.contested else "uncontested"
        out.append(["vp", a.holder, str(sc[f"objective_{how}"]), "--source", "objective", "--why", f"R{st['round']} centre {how}"])
    for p in st["cp"]:
        if sc.get("cp_end_of_round"): out.append(["cp", p, str(sc["cp_end_of_round"]), "--why", f"End of Round {st['round']}"])
    out.append(["round", str(st["round"] + 1)])
    return out


def setup(a, d, full, events):
    meta = full["meta"]; m = merged(meta, events)
    att = meta.setdefault("attachments", {}); nicks = meta.setdefault("nicknames", {})
    if a.cmd == "setup":
        taken = {u for f in att.values() for u in f["units"][1:]}
        for o, us in m["kill_values"].items():
            print(o)
            for name, f in att.items():
                if f["owner"] == o: print(f"  attached: {label(m, f['units'][0])} + {', '.join(f['units'][1:])}  ('{name}')")
            twins = {}
            for u in us: twins.setdefault(re.sub(r" [(][0-9]+[)]$", "", u), []).append(u)
            for g in twins.values():
                todo = [u for u in g if u not in nicks]
                if len(g) > 1 and todo: print(f"  ASK for names: {', '.join(todo)}")
            solo = [u for u, v in us.items() if v["models"] == 1 and u not in taken]
            if solo: print(f"  ASK whether any of these lead a unit: {', '.join(solo)}")
        return
    if a.cmd == "name":
        o, u = resolve_unit(m, a.unit)
        if any(norm(n) == norm(a.nickname) and label(m, x).rsplit(" ", 1)[0] == re.sub(r" [(][0-9]+[)]$", "", u) for x, n in nicks.items() if x != u): die(f"another unit of that kind is already '{a.nickname}'")
        nicks[u] = a.nickname; msg = f"{u} ({o}) is now {label(meta, u)}"
    else:
        o, leader = resolve_unit(m, a.leader)
        _, body = resolve_unit(m, a.unit, o)
        if leader == body: die("a unit can't lead itself")
        if any(leader in f["units"][1:] and f["units"][0] != body for f in att.values()): die(f"{leader} is already attached elsewhere")
        name = next((n for n, f in att.items() if f["owner"] == o and f["units"][0] == body), a.as_ or f"{leader} + {body}")
        f = att.setdefault(name, {"owner": o, "units": [body]})
        if leader not in f["units"]: f["units"].append(leader)
        msg = f"{o}: {' then '.join(f['units'])} (dying order)"
    print(("APPLIED: " if a.apply else "PREVIEW (not saved): ") + msg)
    if a.apply:
        write_state(d, full, fold(meta, events))
        if a.publish: publish(d)


def init(d, full, events):
    if events: die("events.jsonl already exists")
    meta, s = full["meta"], full["state"]; ev = []
    def add(**e): ev.append(dict(e, id=len(ev) + 1, round=s["round"], ts="migrated"))
    for p, v in s["cp"].items(): add(type="cp", player=p, set=v, why="migrated from hand-kept state")
    for p, v in s["vp"].items():
        if v: add(type="vp", player=p, delta=v, source="objective", why="migrated from hand-kept state")
    credit = s.get("kill_credit", {})
    for o, us in meta["kill_values"].items():
        for u, v in us.items():
            lost = v["models"] - s["models_alive"][o][u]
            if lost > 0:
                sh = credit.get(f"{o}/{u}", {})
                add(type="kill", owner=o, unit=u, models=lost, by={k: lost * w for k, w in sh.items()}, why="migrated")
    for o, m in s.get("damage", {}).items():
        for u, t in m.items():
            uu = next((x for x in meta["kill_values"][o] if norm(x) == norm(u)), u)
            add(type="damage", owner=o, unit=uu, text=t)
    add(type="round", n=s["round"], status=s["round_status"])
    add(type="set", path="beacons", value=copy.deepcopy(s["beacons"]))
    st = fold(meta, ev)
    for k in ("cp", "models_alive", "round", "round_status", "beacons"):
        if st[k] != s[k]: die(f"migration mismatch on {k}: {st[k]} vs {s[k]}")
    if {p: st["vp_objective"][p] for p in st["cp"]} != s["vp"]: die("migration mismatch on vp")
    (d / "game-state.json.pre-events").write_text(json.dumps(full, indent=2, ensure_ascii=False))
    (d / "events.jsonl").write_text("".join(json.dumps(e, ensure_ascii=False) + "\n" for e in ev))
    write_state(d, full, st)
    print(f"migrated {len(ev)} events; state rebuilt. Backup: game-state.json.pre-events (keep out of the published data)")
    print("kill VP now:", st["kill_vp"], " unassigned:", st["kill_unassigned"])


if __name__ == "__main__":
    main()
