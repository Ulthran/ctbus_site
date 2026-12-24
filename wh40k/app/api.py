#!/usr/bin/env python3
"""Read-only JSON API + static UI over the Wahapedia SQLite db.

Run: uvicorn api:app --app-dir wh40k/app --port 8040   (data: see paths.py)
"""
import json
import sqlite3
from pathlib import Path
import paths
from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

HERE = Path(__file__).resolve().parent
DB = paths.DATA / "wahapedia.db"
app = FastAPI(title="Local Wahapedia", description="Data courtesy of Wahapedia (wahapedia.ru)")

def q(sql, *args):
    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in con.execute(sql, args)]
    finally:
        con.close()

def like(s): return f"%{s}%"

ORDINAL = {8: "8th", 9: "9th", 10: "10th", 11: "11th", 12: "12th"}

def ruleset():
    """Which edition and data revision the site is running on; stamped onto locked lists so an old roster says what it was priced with."""
    from datetime import datetime
    lu = q("SELECT last_update FROM last_update")[0]["last_update"]
    link = (q("SELECT link FROM datasheets LIMIT 1") or [{"link": ""}])[0]["link"]
    m = re.search(r"wh40k(\d+)ed", link or "")
    ed = ORDINAL.get(int(m.group(1)), m.group(1) + "th") if m else ""
    mfm = ""
    bp = paths.DATA / "rules" / "books.json"
    if bp.exists():
        try:
            b = json.loads(bp.read_text())[0]
            d = datetime.strptime(b["date"], "%B %d, %Y").strftime("%Y-%m-%d") if b.get("date") else ""
            mfm = f"MFM v{b['version']}" + (f" ({d})" if d else "")
        except Exception: pass  # nosec B110 - a missing or odd date just leaves the label without one
    date = lu[:10]
    return {"edition": ed, "data_date": date, "mfm": mfm, "label": " · ".join(x for x in (f"{ed} edition" if ed else "", mfm, f"Wahapedia data {date}") if x)}

@app.get("/api/meta")
def meta():
    return {"last_update": q("SELECT last_update FROM last_update")[0]["last_update"], "ruleset": ruleset(),
            "counts": {t: q(f"SELECT count(*) n FROM {t}")[0]["n"]  # nosec B608 - t comes from the fixed tuple below
                       for t in ("datasheets", "stratagems", "enhancements", "detachments")}}

@app.get("/api/glossary")
def glossary():
    """Wahapedia's own tooltip text (fetch_glossary.py) + keyword -> datasheets-by-faction usage lists."""
    gp = paths.DATA / "glossary.json"
    rules = json.loads(gp.read_text()) if gp.exists() else {}
    # Core-rule and weapon-ability terms come from the core rules themselves (kb_build.py, Games Workshop's rules site): [LETHAL HITS], Fights First, ...
    kp = paths.DATA / "rules" / "rules.jsonl"
    if kp.exists():
        for line in kp.open(encoding="utf-8"):
            r = json.loads(line)
            if r["kind"] != "core" or not re.match(r"core\.\d\d-\d\d$", r["id"]) or not r["text"]: continue
            name = re.sub(r"^\d\d(?:\.\d\d)*\s*", "", r["title"]).strip("[] ")
            if name: rules[name.lower()] = {"name": name.title() if name.isupper() else name, "text": r["text"][:700]}
    usage = {}
    for r in q("SELECT k.keyword, d.faction_id, d.name FROM datasheets_keywords k JOIN datasheets d ON d.id=k.datasheet_id WHERE k.keyword!=''"):
        names = usage.setdefault(r["keyword"].lower(), {}).setdefault(r["faction_id"], [])
        if r["name"] not in names: names.append(r["name"])
    return {"rules": rules, "keyword_usage": usage}

@app.get("/api/factions")
def factions():
    return q("SELECT f.id, f.name, (SELECT count(*) FROM datasheets d WHERE d.faction_id=f.id) AS datasheets "
             "FROM factions f ORDER BY f.name")

@app.get("/api/datasheets")
def datasheets(q_: str = Query("", alias="q"), faction: str = "", role: str = "", keyword: str = "", limit: int = 200):
    sql = ("SELECT d.id, d.name, d.faction_id, d.role, d.link FROM datasheets d WHERE d.name LIKE ?")
    a = [like(q_)]
    if faction: sql += " AND d.faction_id=?"; a.append(faction)
    if role: sql += " AND d.role=?"; a.append(role)
    if keyword:
        sql += " AND d.id IN (SELECT datasheet_id FROM datasheets_keywords WHERE keyword LIKE ?)"; a.append(keyword)
    return q(sql + " ORDER BY d.name LIMIT ?", *a, limit)

@app.get("/api/datasheets/{ds_id}")
def datasheet(ds_id: str):
    ds = q("SELECT * FROM datasheets WHERE id=?", ds_id)
    if not ds: raise HTTPException(404, "no such datasheet")
    ds = ds[0]
    ds["faction"] = (q("SELECT name FROM factions WHERE id=?", ds["faction_id"]) or [{}])[0].get("name")
    ds["models"] = q("SELECT * FROM datasheets_models WHERE datasheet_id=? ORDER BY CAST(line AS INT)", ds_id)
    ds["weapons"] = q("SELECT * FROM datasheets_wargear WHERE datasheet_id=? ORDER BY CAST(line AS INT)", ds_id)
    ds["abilities"] = q(
        "SELECT da.type, da.model, da.parameter, COALESCE(NULLIF(da.name,''), a.name) AS name, "
        "COALESCE(NULLIF(da.description,''), a.description) AS description "
        "FROM datasheets_abilities da LEFT JOIN abilities a ON a.id=da.ability_id "
        "WHERE da.datasheet_id=? ORDER BY CAST(da.line AS INT)", ds_id)
    ds["keywords"] = q("SELECT keyword, model, is_faction_keyword FROM datasheets_keywords WHERE datasheet_id=?", ds_id)
    ds["composition"] = q("SELECT description FROM datasheets_unit_composition WHERE datasheet_id=? ORDER BY CAST(line AS INT)", ds_id)
    ds["points"], ds["upgrades"] = price_tiers(ds_id)
    ds["options"] = q("SELECT button, description FROM datasheets_options WHERE datasheet_id=? ORDER BY CAST(line AS INT)", ds_id)
    ds["can_lead"] = q("SELECT d.id, d.name FROM datasheets_leader l JOIN datasheets d ON d.id=l.attached_id WHERE l.leader_id=?", ds_id)
    ds["led_by"] = q("SELECT d.id, d.name FROM datasheets_leader l JOIN datasheets d ON d.id=l.leader_id WHERE l.attached_id=?", ds_id)
    ds["stratagems"] = q("SELECT s.* FROM datasheets_stratagems x JOIN stratagems s ON s.id=x.stratagem_id WHERE x.datasheet_id=?", ds_id)
    ds["enhancements"] = q("SELECT e.* FROM datasheets_enhancements x JOIN enhancements e ON e.id=x.enhancement_id WHERE x.datasheet_id=?", ds_id)
    return ds

@app.get("/api/detachments")
def detachments(faction: str = "", q_: str = Query("", alias="q")):
    sql, a = "SELECT * FROM detachments WHERE name LIKE ?", [like(q_)]
    if faction: sql += " AND faction_id=?"; a.append(faction)
    return q(sql + " ORDER BY faction_id, name", *a)

@app.get("/api/detachments/{det_id}")
def detachment(det_id: str):
    d = q("SELECT * FROM detachments WHERE id=?", det_id)
    if not d: raise HTTPException(404, "no such detachment")
    d = d[0]
    d["abilities"] = q("SELECT * FROM detachment_abilities WHERE detachment_id=?", det_id)
    d["enhancements"] = q("SELECT * FROM enhancements WHERE detachment_id=?", det_id)
    d["stratagems"] = q("SELECT * FROM stratagems WHERE detachment_id=?", det_id)
    return d

@app.get("/api/stratagems")
def stratagems(q_: str = Query("", alias="q"), faction: str = "", detachment: str = "", phase: str = "", limit: int = 200):
    sql, a = "SELECT * FROM stratagems WHERE (name LIKE ? OR description LIKE ?)", [like(q_)] * 2
    if faction: sql += " AND faction_id=?"; a.append(faction)
    if detachment: sql += " AND detachment LIKE ?"; a.append(like(detachment))
    if phase: sql += " AND phase LIKE ?"; a.append(like(phase))
    return q(sql + " ORDER BY name LIMIT ?", *a, limit)

@app.get("/api/stratagems/{sid}")
def stratagem_by_id(sid: str):
    r = q("SELECT * FROM stratagems WHERE id=?", sid)
    if not r: raise HTTPException(404, "no such stratagem")
    return r[0]

@app.get("/api/abilities")
def abilities(q_: str = Query("", alias="q"), faction: str = "", limit: int = 100):
    sql, a = "SELECT * FROM abilities WHERE (name LIKE ? OR description LIKE ?)", [like(q_)] * 2
    if faction: sql += " AND faction_id=?"; a.append(faction)
    return q(sql + " ORDER BY name LIMIT ?", *a, limit)

@app.get("/api/search")
def search(q_: str = Query(..., alias="q"), limit: int = 15):
    return {
        "datasheets": q("SELECT id, name, faction_id FROM datasheets WHERE name LIKE ? ORDER BY name LIMIT ?", like(q_), limit),
        "stratagems": q("SELECT id, name, detachment, cp_cost, phase FROM stratagems WHERE name LIKE ? OR description LIKE ? LIMIT ?", like(q_), like(q_), limit),
        "enhancements": q("SELECT id, name, detachment, cost FROM enhancements WHERE name LIKE ? OR description LIKE ? LIMIT ?", like(q_), like(q_), limit),
        "abilities": q("SELECT id, name, faction_id FROM abilities WHERE name LIKE ? OR description LIKE ? LIMIT ?", like(q_), like(q_), limit),
    }

# ---------------- rules knowledge base (built by kb_build.py -> wahapedia-data/rules/rules.jsonl)
RULES = paths.DATA / "rules" / "rules.jsonl"
_rc = {"m": None, "recs": []}

def _rules():
    if not RULES.exists(): return []
    m = RULES.stat().st_mtime
    if _rc["m"] != m:
        _rc["recs"] = [json.loads(l) for l in RULES.open(encoding="utf-8")]; _rc["m"] = m
    return _rc["recs"]

def rules_all():
    """Every rule record for the static build (html kept, plain text dropped; search uses search_index)."""
    return [{k: v for k, v in r.items() if k not in ("text", "anchor")} for r in _rules()]

def _plain(h):
    import html as H
    return H.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", h or ""))).strip()

def search_index():
    """Compact index for in-browser search: [{t,id,n,s,x}] over rules, datasheets, stratagems, enhancements, detachments."""
    out = [{"t": "rule", "id": r["id"], "n": r["title"], "s": " › ".join(dict.fromkeys(([r["scope"]["faction_name"]] if r["scope"].get("faction_name") else []) + r["path"])) or r["kind"], "k": r["kind"], "f": r["scope"].get("faction", ""), "x": r["text"]} for r in _rules()]
    out += [{"t": "ds", "id": r["id"], "n": r["name"], "s": r["role"] or "", "f": r["faction_id"], "x": ""} for r in q("SELECT id,name,role,faction_id FROM datasheets WHERE virtual!='true' OR virtual IS NULL")]
    out += [{"t": "strat", "id": r["id"], "n": r["name"], "s": f'{r["detachment"] or r["type"]} · {r["cp_cost"]}CP · {r["phase"]}', "d": r["detachment_id"], "x": _plain(r["description"])} for r in q("SELECT id,name,type,cp_cost,phase,detachment,detachment_id,description FROM stratagems")]
    out += [{"t": "enh", "id": r["id"], "n": r["name"], "s": f'{r["detachment"]} · {r["cost"]} pts', "d": r["detachment_id"], "x": _plain(r["description"])} for r in q("SELECT id,name,detachment,detachment_id,cost,description FROM enhancements")]
    out += [{"t": "det", "id": r["id"], "n": r["name"], "s": r["faction_id"], "x": ""} for r in q("SELECT id,name,faction_id FROM detachments")]
    return out

@app.get("/api/rules")
def rules(q_: str = Query("", alias="q"), kind: str = "", faction: str = "", full: int = 0):
    ql = q_.lower()
    return [{k: v for k, v in r.items() if k not in (("text", "anchor") if full else ("html", "text", "anchor"))} for r in _rules()
            if (not kind or r["kind"] == kind) and (not faction or r["scope"].get("faction") == faction) and (not ql or ql in r["title"].lower() or ql in r["text"].lower())]

@app.get("/api/rules/{rid}")
def rule(rid: str):
    for r in _rules():
        if r["id"] == rid: return {k: v for k, v in r.items() if k not in ("text", "anchor")}
    raise HTTPException(404, "no such rule")

@app.get("/api/search-index")
def search_index_ep(): return search_index()

@app.get("/api/rules-meta")
def rules_meta():
    bp = RULES.parent / "books.json"
    return {"books": json.loads(bp.read_text()) if bp.exists() else [], "counts": {k: sum(1 for r in _rules() if r["kind"] == k) for k in {r["kind"] for r in _rules()}}}

@app.get("/")
def index(): return FileResponse(HERE / "static" / "index.html")
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")


# ---------------------------------------------------------------- rosters
import re

ROSTERS = paths.ROSTERS

def _load_rosters():
    return {r["id"]: r for r in (json.loads(p.read_text()) for p in sorted(ROSTERS.glob("*.json")))}

def _tier_models(desc):
    """Models in a points tier: '10 models' -> 10, '1 Spanner and 4 Burna Boyz' -> 5, 'Attack Bike' -> None."""
    d = re.sub(r"<[^>]*>", "", desc or "")
    m = re.match(r"\s*(\d+) models?\b", d)
    if m: return int(m.group(1))
    ns = [int(x) for x in re.findall(r"(\d+)\s+[A-Za-z]", d)]
    return sum(ns) if ns else None

def group_tiers(rows):
    """datasheets_models_cost rows -> ([tier], [upgrade]). A tier is {label, n, cost, later:[[from_copy, cost]]}: `cost` is what the
    first copy of the datasheet in an army pays; `later` lists the price changes for 2nd/3rd/4th+ copies (Munitorum Field Manual brackets).
    An upgrade is a per-wargear surcharge like 'per Hades lascannon'."""
    tiers, ups = {}, {}
    for r in rows:
        frm, cost = int(r["copy_from"] or 1), int(r["cost"])
        if r["upgrade"]:
            ups.setdefault(r["description"], {"label": r["description"], "cost": cost, "from": frm})
            continue
        t = tiers.setdefault(r["description"], {"label": re.sub(r"<[^>]*>", "", r["description"]), "n": _tier_models(r["description"]), "cost": None, "later": []})
        if frm <= 1 or t["cost"] is None: t["cost"] = cost
        else: t["later"].append([frm, cost])
    for t in tiers.values(): t["later"].sort()
    return list(tiers.values()), list(ups.values())

def price_tiers(ds_id):
    return group_tiers(q("SELECT description, cost, copy_from, upgrade FROM datasheets_models_cost WHERE datasheet_id=? ORDER BY CAST(line AS INT)", ds_id))

def tier_cost(t, copy=1):
    c = t["cost"]
    for frm, cost in t["later"]:
        if copy >= frm: c = cost
    return c

def _cost(tiers, models, copy=1):
    """Points for one unit of `models`, as the `copy`th unit of its datasheet. Exact tier match, else pro-rate the closest tier."""
    ts = [t for t in tiers if t["n"] is not None]
    for t in ts:
        if t["n"] == models: return tier_cost(t, copy), False
    if not ts: return 0, True
    t = min(ts, key=lambda t: abs(t["n"] - models))
    return round(tier_cost(t, copy) / t["n"] * models), True

def _num(v):
    m = re.search(r"\d+", v or ""); return int(m.group()) if m else 0

def copy_indexes(units, ds_of, copies_of=lambda u: 1):
    """Which copy (1st, 2nd, ...) of its datasheet each unit is. Larger units take the earlier copies, so list order never changes
    the total. Returns {id(unit): [copy numbers]} (several numbers when a roster row stands for more than one copy)."""
    by_ds, out = {}, {}
    for u in units: by_ds.setdefault(ds_of(u), []).append(u)
    for us in by_ds.values():
        k = 0
        for u in sorted(us, key=lambda u: -u["models"]):
            out[id(u)] = list(range(k + 1, k + 1 + copies_of(u))); k += copies_of(u)
    return out

def _resolve(r):
    out_units, flags = [], []
    fid0 = r["faction_id"]
    def _ds(u):
        row = q("SELECT id FROM datasheets WHERE name=? AND faction_id=?", u["datasheet"], fid0) or q("SELECT id FROM datasheets WHERE name=? ORDER BY faction_id='CSM'", u["datasheet"])
        return row[0]["id"] if row else None
    cidx = copy_indexes([u for u in r["units"] if _ds(u)], _ds, lambda u: u.get("copies", 1))
    for u in r["units"]:
        name, fid = u["datasheet"], r["faction_id"]
        row = q("SELECT * FROM datasheets WHERE name=? AND faction_id=?", name, fid) or q("SELECT * FROM datasheets WHERE name=? ORDER BY faction_id='CSM'", name)
        if not row:
            flags.append(f"datasheet not found: {name}"); continue
        d = row[0]
        tiers, _ups = price_tiers(d["id"])
        copies, models = u.get("copies", 1), u["models"]
        priced = [_cost(tiers, models, k) for k in cidx.get(id(u), [1])]
        base, approx = round(sum(p[0] for p in priced) / len(priced)), any(p[1] for p in priced)
        enh = 0
        if u.get("enhancement"):
            e = q("SELECT cost FROM enhancements WHERE name=?", u["enhancement"])
            enh = int(e[0]["cost"]) if e else 0
        m = q("SELECT * FROM datasheets_models WHERE datasheet_id=? ORDER BY CAST(line AS INT)", d["id"])
        kws = [k["keyword"] for k in q("SELECT keyword FROM datasheets_keywords WHERE datasheet_id=?", d["id"])]
        w = q("SELECT type, count(*) n FROM datasheets_wargear WHERE datasheet_id=? GROUP BY type", d["id"])
        weapons = q("SELECT name, type, range, A, BS_WS, S, AP, D, dice, description FROM datasheets_wargear WHERE datasheet_id=? ORDER BY CAST(line AS INT)", d["id"])
        abilities = q("SELECT da.type, da.model, da.parameter, COALESCE(NULLIF(da.name,''), a.name) AS name, "
                      "COALESCE(NULLIF(da.description,''), a.description) AS description "
                      "FROM datasheets_abilities da LEFT JOIN abilities a ON a.id=da.ability_id WHERE da.datasheet_id=? ORDER BY CAST(da.line AS INT)", d["id"])
        enh_text = None
        if u.get("enhancement"):
            e = q("SELECT description FROM enhancements WHERE name=?", u["enhancement"]); enh_text = e[0]["description"] if e else None
        out_units.append({"weapons": weapons, "abilities": abilities, "enhancement_text": enh_text,
            "datasheet_id": d["id"], "faction_id": d["faction_id"], "name": d["name"], "role": d["role"], "models": models, "copies": copies,
            "points_each": base + enh, "points": sum(p[0] for p in priced) + enh * copies, "approx": approx,
            "enhancement": u.get("enhancement"), "enhancement_points": enh, "note": u.get("note"),
            "profile": {k: m[0][k] for k in ("M", "T", "Sv", "inv_sv", "inv_sv_descr", "W", "Ld", "OC")} if m else {},
            "wounds_total": sum(_num(x["W"]) for x in m[:1]) * models * copies if m else 0,
            "keywords": kws, "weapon_types": {x["type"]: x["n"] for x in w}})
    tot = lambda f: sum(f(u) for u in out_units)
    by_role = {}
    for u in out_units: by_role[u["role"]] = by_role.get(u["role"], 0) + u["points"]
    return {**{k: r.get(k) for k in ("id", "name", "player", "faction_id", "detachment", "detachment_id", "detachment_note", "source")},
            "points": tot(lambda u: u["points"]), "models": tot(lambda u: u["models"] * u["copies"]),
            "units_count": tot(lambda u: u["copies"]), "wounds": tot(lambda u: u["wounds_total"]),
            "approx_points": tot(lambda u: u["points"] if u["approx"] else 0),
            "by_role": by_role, "units": out_units, "flags": flags}

# ---------------------------------------------------------------- roster-builder picker data
@app.get("/api/builder/{faction_id}")
def builder(faction_id: str):
    """Everything the in-browser list builder needs for one faction, in one compact file."""
    if not q("SELECT 1 FROM factions WHERE id=?", faction_id): raise HTTPException(404, "no such faction")
    rows = {}
    for t in q("SELECT c.datasheet_id, c.description, c.cost, c.copy_from, c.upgrade FROM datasheets_models_cost c JOIN datasheets d ON d.id=c.datasheet_id "
               "WHERE d.faction_id=? ORDER BY c.datasheet_id, CAST(c.line AS INT)", faction_id):
        rows.setdefault(t["datasheet_id"], []).append(t)
    tiers, ups = {}, {}
    for i, rs in rows.items(): tiers[i], ups[i] = group_tiers(rs)
    prof = {}
    for m in q("SELECT m.* FROM datasheets_models m JOIN datasheets d ON d.id=m.datasheet_id WHERE d.faction_id=? ORDER BY CAST(m.line AS INT)", faction_id):
        prof.setdefault(m["datasheet_id"], m)
    kws = {}
    for k in q("SELECT k.datasheet_id, k.keyword FROM datasheets_keywords k JOIN datasheets d ON d.id=k.datasheet_id WHERE d.faction_id=?", faction_id):
        if k["keyword"]: kws.setdefault(k["datasheet_id"], []).append(k["keyword"])
    leads = {}
    for l in q("SELECT l.leader_id, l.attached_id FROM datasheets_leader l JOIN datasheets d ON d.id=l.leader_id WHERE d.faction_id=?", faction_id):
        leads.setdefault(l["leader_id"], []).append(l["attached_id"])
    joins = {}   # units that join a unit led by a given kind of model, e.g. Cryptothralls: "Cryptek Infantry"
    for a in q("SELECT da.datasheet_id, da.description FROM datasheets_abilities da JOIN datasheets d ON d.id=da.datasheet_id WHERE d.faction_id=?", faction_id):
        m = re.search(r"can join one other unit from your army that is being led by an? ([A-Za-z ]{1,40}?) model", re.sub(r"<[^>]*>", "", a["description"] or ""))
        if m: joins[a["datasheet_id"]] = m.group(1).lower().split()
    sheets = []
    for d in q("SELECT id, name, role, is_support FROM datasheets WHERE faction_id=? AND virtual='false' ORDER BY name", faction_id):
        m = prof.get(d["id"], {})
        sheets.append({"id": d["id"], "name": d["name"], "role": d["role"], "kw": kws.get(d["id"], []), "leads": leads.get(d["id"], []), "joins": joins.get(d["id"], []), "tiers": tiers.get(d["id"], []), "ups": ups.get(d["id"], []), "support": d["is_support"] == "true",
                       **{k: m.get(k, "") for k in ("M", "T", "Sv", "inv_sv", "W", "OC")}})
    dets = [{"id": x["id"], "name": x["name"], "enh": [{"id": e["id"], "name": e["name"], "cost": int(e["cost"]), "upgrade": e["upgrade"] == "true"}
              for e in q("SELECT id, name, cost, upgrade FROM enhancements WHERE detachment_id=? ORDER BY name", x["id"])],
             "dp": x["dp"], "fd": x["force_disposition"]}
            for x in q("SELECT id, name, dp, force_disposition FROM detachments WHERE faction_id=? ORDER BY name", faction_id)]
    return {"faction_id": faction_id, "name": factions_by_id().get(faction_id, faction_id), "datasheets": sheets, "detachments": dets}

# ---------------------------------------------------------------- editable data (/w/...): same handler as the Lambda
import store as _store
from fastapi import Request
from fastapi.responses import JSONResponse
WSTORE = _store.FileStore(paths.DATA / "store.json")

@app.api_route("/w/{rest:path}", methods=["GET", "PUT", "DELETE"])
async def w(rest: str, request: Request):
    payload = None
    if request.method != "GET":
        if not request.headers.get("content-type", "").startswith("application/json"): return JSONResponse({"error": "json only"}, 415)
        try: payload = await request.json()
        except ValueError: return JSONResponse({"error": "bad json"}, 400)
    status, obj = _store.handle(WSTORE, request.method, "/w/" + rest, payload, "local")
    return JSONResponse(obj, status, headers={"cache-control": "no-store"})

@app.get("/api/rosters")
def rosters():
    return [{k: v[k] for k in ("id", "name", "faction_id", "detachment", "points", "models", "units_count", "wounds", "approx_points")}
            for v in (_resolve(r) for r in _load_rosters().values())]

@app.get("/api/rosters/{rid}")
def roster(rid: str):
    r = _load_rosters().get(rid)
    if not r: raise HTTPException(404, "no such roster")
    out = _resolve(r)
    ap = paths.DATA / "army_rules.json"
    out["army_rules"] = (json.loads(ap.read_text()).get(r.get("faction_id"), []) if ap.exists() else [])
    out["detachment_rules"] = (q("SELECT name, legend, description FROM detachment_abilities WHERE detachment_id=?", r["detachment_id"])
                               if r.get("detachment_id") else [])
    return out

@app.get("/api/rosters/{rid}/stratagems")
def roster_stratagems(rid: str, detachment_id: str = "", phase: str = "", turn: str = ""):
    """Core stratagems + the chosen detachment's (defaults to the roster's) + stratagems of the roster's datasheets."""
    r = _load_rosters().get(rid)
    if not r: raise HTTPException(404, "no such roster")
    return stratagems_for(detachment_id or r.get("detachment_id") or "", phase, turn)

@app.get("/api/stratagems-for")
def stratagems_for(detachment_id: str = "", phase: str = "", turn: str = ""):
    """Core stratagems plus one detachment's, filtered by phase/turn. Used by the list builder (lists live in the /w store)."""
    det = detachment_id
    sql = ("SELECT s.*, CASE WHEN s.detachment_id='' AND s.faction_id='' THEN 'core' ELSE 'detachment' END AS scope FROM stratagems s "
           "WHERE (s.faction_id='' AND s.detachment_id='' AND s.type LIKE 'Core%' ) OR s.detachment_id=?")
    rows = q(sql, det)
    if phase:  # a stratagem usable in Shooting also matches 'Shooting or Fight phase'; 'Any phase' always matches
        rows = [s for s in rows if phase.lower() in s["phase"].lower() or s["phase"] == "Any phase"]
    if turn:
        rows = [s for s in rows if turn.lower() in s["turn"].lower() or "either" in s["turn"].lower()]
    return sorted(rows, key=lambda s: (s["scope"] != "detachment", s["name"]))

@app.get("/api/factions/{fid}/detachments")
def faction_detachments(fid: str):
    return q("SELECT id, name FROM detachments WHERE faction_id=? ORDER BY name", fid)


def factions_by_id():
    return {f["id"]: f["name"] for f in q("SELECT id, name FROM factions")}

# ---------------------------------------------------------------- games
GAMES_ROOT = paths.GAMES

def _game_dirs():
    return sorted((p for p in GAMES_ROOT.iterdir() if (p / "game-state.json").is_file()), key=lambda p: json.loads((p / "game-state.json").read_text())["meta"].get("date", ""), reverse=True)

def _score(g):
    """Kill VP: 1 VP per 100 pts of enemy models destroyed, credited per state.kill_credit.
    state.vp is stored as objective/beacon VP; this adds kill VP and exposes the total as state.vp."""
    st, m = g["state"], g["meta"]
    credit = st.get("kill_credit")
    if credit is None or "vp_objective" in st: return g
    pts = {p: 0.0 for p in st.get("vp", {})}; unassigned = []
    for owner, units in (m.get("kill_values") or {}).items():
        for name, v in units.items():
            lost = v["models"] - (st.get("models_alive", {}).get(owner, {}).get(name, v["models"]))
            if lost <= 0: continue
            shares = credit.get(f"{owner}/{name}")
            if not shares: unassigned.append({"owner": owner, "unit": name, "models_lost": lost, "pts": round(lost * v["pts_per_model"], 1)}); continue
            for pl, sh in shares.items():
                # share of the lost models; credit entries may be partial (sum < 1 leaves the rest unassigned)
                pts[pl] = pts.get(pl, 0) + lost * v["pts_per_model"] * sh
    st["vp_objective"] = dict(st.get("vp", {}))
    st["kill_pts"] = {k: round(v, 1) for k, v in pts.items()}
    st["kill_vp"] = {k: int(v // 100) for k, v in pts.items()}
    st["kill_unassigned"] = unassigned
    st["vp"] = {k: st["vp_objective"].get(k, 0) + st["kill_vp"].get(k, 0) for k in st["vp_objective"]}
    return g

@app.get("/api/games")
def games():
    out = []
    for p in _game_dirs():
        g = _score(json.loads((p / "game-state.json").read_text()))
        out.append({"dir": p.name, "date": g["meta"].get("date"), "scenario": g["meta"].get("scenario"), "site_game": g["meta"].get("site_game"), "result": g["meta"].get("result"),
                    "round": g["state"].get("round"), "status": g["state"].get("round_status"),
                    "vp": g["state"].get("vp"), "cp": g["state"].get("cp")})
    return out

@app.get("/api/games/{gdir}")
def game(gdir: str):
    p = next((x for x in _game_dirs() if x.name == gdir), None)   # only known game dirs; no path traversal
    if not p: raise HTTPException(404, "no such game")
    g = _score(json.loads((p / "game-state.json").read_text()))
    armies = {}
    for player, rel in g["meta"].get("armies", {}).items():
        f = GAMES_ROOT / rel
        if f.is_file() and f.resolve().is_relative_to(GAMES_ROOT.resolve()): armies[player] = json.loads(f.read_text())
    summary = (p / "summary.md").read_text() if (p / "summary.md").is_file() else None
    events = []
    ef = p / "events.jsonl"
    if ef.is_file():
        import game as _gm   # same text/void logic as the CLI
        evs = [json.loads(l) for l in ef.read_text().splitlines() if l.strip()]
        vo = {e["target"] for e in evs if e["type"] == "void"}
        mm = _gm.merged(g["meta"], evs)
        events = [{"id": e["id"], "round": e.get("round"), "type": e["type"], "ts": e.get("ts"), "void": e["id"] in vo,
                   "turn": e.get("turn"), "text": _gm.event_text(mm, e)} for e in evs]
    return {"dir": p.name, "game": g, "armies": armies, "summary": summary, "events": events}
