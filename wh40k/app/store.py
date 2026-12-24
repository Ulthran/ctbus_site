"""Editable-data store for the roster builder, shared by the local FastAPI app and the AWS Lambda.

Three record kinds, each a JSON body with its own integer `version`:
  collection  a player's army: which datasheets they own and how many models
  list        a (partial) roster built from a collection, for a game
  game        an upcoming game that lists attach to

Writes are optimistic: the client sends the version it started from (0 = create). A mismatch is a Conflict that
carries the current record, so the UI can keep the user's draft. Every successful write also stores the new body
in history, so a bad save can be undone.

Two backends with the same interface: FileStore (local dev, one JSON file) and DynamoStore (Lambda).
"""
import json, re, time, threading
from pathlib import Path

KINDS = ("collection", "list", "game")
ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")      # ids end up in URLs and inline handlers: keep them boring
MAX_BODY = 60_000          # a record without a locked snapshot
MAX_FROZEN = 160_000       # a locked list carries stats, weapons and ability text for every unit
MAX_UNITS = 200


class Conflict(Exception):
    def __init__(self, current): self.current = current


class NotFound(Exception): pass
class Invalid(Exception): pass


# ---------------------------------------------------------------- validation
def _s(v, n=300):
    if not isinstance(v, str) or len(v) > n: raise Invalid("expected a short string")
    return v

def _i(v, lo=0, hi=1000):
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi: raise Invalid("expected a small integer")
    return v

def _uid(v):
    if not isinstance(v, str) or not ID_RE.match(v): raise Invalid("bad id")
    return v


_TAG = re.compile(r"<(/?)(b|i|br)\s*/?>", re.I)

def _html(v, n):
    """Ability text arrives as HTML. Keep only <b>, <i> and <br> (no attributes), drop every other tag, and cut at n characters."""
    t = re.sub(r"<(?!/?(?:b|i|br)\s*/?>)[^>]*>", "", str(v if v is not None else ""), flags=re.I)
    t = re.sub(r"<(/?)(b|i|br)\s*/?>", lambda m: "<br>" if m.group(2).lower() == "br" else f"<{m.group(1)}{m.group(2).lower()}>", t, flags=re.I)
    t = t.replace("<br><br><br>", "<br><br>")
    if len(t) > n:
        t = t[:n]
        if t.rfind("<") > t.rfind(">"): t = t[:t.rfind("<")]
        t += "…"
    return t

def _strs(v, n, count, each=300, html=False):
    if not isinstance(v, list): raise Invalid("expected a list")
    return [(_html(x, each) if html and i == len(v) - 1 else str(x if x is not None else "")[:each]) for i, x in enumerate(v[:n])]

def _opts(v):
    """A unit's chosen wargear options: [{text, n}] where n models take that option (n=0 entries are dropped)."""
    if v in (None, ""): return []
    if not isinstance(v, list): raise Invalid("options must be a list")
    return [{"text": _s(o.get("text", ""), 300), "n": _i(o.get("n", 0), 1, 500)} for o in v[:30] if isinstance(o, dict) and o.get("text") and (o.get("n") or 0) > 0]

def validate_frozen(fz, uids):
    """A locked snapshot of a list: the version it was priced under, plus each unit's points, stats, weapons and abilities
    exactly as they were at lock time, so later data updates never change an old roster."""
    if not isinstance(fz, dict): raise Invalid("frozen must be an object")
    v = fz.get("version"); us = fz.get("units")
    if not isinstance(v, dict) or not isinstance(us, dict): raise Invalid("frozen needs version and units")
    if set(us) != set(uids): raise Invalid("frozen units must match the list's units")
    out = {}
    for uid, u in us.items():
        if not isinstance(u, dict): raise Invalid("bad frozen unit")
        pr = u.get("profile") or {}
        if not isinstance(pr, dict): raise Invalid("bad profile")
        out[_uid(uid)] = {
            "points": _i(u.get("points", 0), 0, 20000), "enh_points": _i(u.get("enh_points", 0), 0, 1000), "approx": bool(u.get("approx", False)),
            "datasheet_name": _s(u.get("datasheet_name", ""), 80), "role": _s(u.get("role", ""), 40),
            "profile": {k: _s(pr.get(k, "") or "", 80) for k in ("M", "T", "Sv", "inv_sv", "inv_sv_descr", "W", "Ld", "OC")},
            "kw": _strs(u.get("kw", []), 40, 40, 40), "enh_text": _html(u.get("enh_text", ""), 1200),
            "weapons": [_strs(w, 10, 10, 300) for w in (u.get("weapons") or [])[:30]] if isinstance(u.get("weapons", []), list) else [],
            "abilities": [_strs(a, 5, 5, 1500, html=True) for a in (u.get("abilities") or [])[:30]] if isinstance(u.get("abilities", []), list) else []}
    return {"version": {"edition": _s(v.get("edition", ""), 12), "data_date": _s(v.get("data_date", ""), 10), "mfm": _s(v.get("mfm", ""), 60), "label": _s(v.get("label", ""), 160)},
            "locked_at": _s(fz.get("locked_at", ""), 30), "total": _i(fz.get("total", 0), 0, 20000), "units": out}

def validate(kind, body):
    """Return a cleaned copy of body (unknown keys dropped) or raise Invalid."""
    if kind not in KINDS: raise Invalid("unknown kind")
    if not isinstance(body, dict): raise Invalid("body must be an object")
    if len(json.dumps(body)) > MAX_FROZEN: raise Invalid("record too large")
    if len(json.dumps({k: v for k, v in body.items() if k != "frozen"})) > MAX_BODY: raise Invalid("record too large")
    if kind == "collection":
        owned = body.get("owned", [])
        if not isinstance(owned, list) or len(owned) > MAX_UNITS: raise Invalid("owned must be a list")
        return {"name": _s(body.get("name", ""), 80), "player": _s(body.get("player", ""), 40),
                "faction_id": _s(body.get("faction_id", ""), 8), "note": _s(body.get("note", ""), 500),
                "owned": [{"datasheet_id": _s(o.get("datasheet_id", ""), 16), "name": _s(o.get("name", ""), 80),
                           "models": _i(o.get("models", 0), 0, 500)} for o in owned]}
    if kind == "list":
        units = body.get("units", [])
        if not isinstance(units, list) or len(units) > MAX_UNITS: raise Invalid("units must be a list")
        seen = set()
        out = []
        for u in units:
            uid = _uid(u.get("uid", ""))
            if uid in seen: raise Invalid("duplicate unit uid")
            seen.add(uid)
            out.append({"uid": uid, "datasheet_id": _s(u.get("datasheet_id", ""), 16), "name": _s(u.get("name", ""), 80),
                        "models": _i(u.get("models", 1), 1, 500), "enhancement_id": _s(u.get("enhancement_id", ""), 16),
                        "enhancement": _s(u.get("enhancement", ""), 80), "note": _s(u.get("note", ""), 300),
                        "label": _s(u.get("label", ""), 40), "attached_to": _s(u.get("attached_to", ""), 48),
                        "options": _opts(u.get("options"))})
        for u in out:   # a leader attaches to another unit in this list, never to itself
            if u["attached_to"] and (u["attached_to"] not in seen or u["attached_to"] == u["uid"]): raise Invalid("attached_to must be another unit in the list")
        res = {"name": _s(body.get("name", ""), 80), "collection_id": _s(body.get("collection_id", ""), 48),
               "player": _s(body.get("player", ""), 40), "faction_id": _s(body.get("faction_id", ""), 8),
               "detachment_id": _s(body.get("detachment_id", ""), 16), "detachment": _s(body.get("detachment", ""), 80),
               "detachment_note": _s(body.get("detachment_note", ""), 300), "game": _s(body.get("game", ""), 64),
               "points_limit": _i(body.get("points_limit", 0), 0, 10000), "units": out}
        if body.get("frozen"): res["frozen"] = validate_frozen(body["frozen"], [u["uid"] for u in out])
        return res
    return {"name": _s(body.get("name", ""), 80), "date": _s(body.get("date", ""), 10),
            "scenario": _s(body.get("scenario", ""), 300), "note": _s(body.get("note", ""), 500)}


def check_id(kind, rid):
    if kind not in KINDS: raise NotFound("unknown kind")
    if not ID_RE.match(rid or ""): raise Invalid("bad id")


# ---------------------------------------------------------------- operations (backend-independent)
def op_list(store, kind):
    check_id(kind, "x")
    return store.list(kind)

def op_get(store, kind, rid):
    check_id(kind, rid)
    r = store.get(kind, rid)
    if not r: raise NotFound(f"no such {kind}")
    return r

def op_put(store, kind, rid, version, body, user):
    check_id(kind, rid)
    if isinstance(version, bool) or not isinstance(version, int) or version < 0: raise Invalid("version must be an integer >= 0")
    return store.put(kind, rid, version, validate(kind, body), user)

def op_delete(store, kind, rid, version, user):
    check_id(kind, rid)
    if isinstance(version, bool) or not isinstance(version, int) or version < 1: raise Invalid("version must be a positive integer")
    return store.delete(kind, rid, version, user)

def op_history(store, kind, rid):
    check_id(kind, rid)
    return store.history(kind, rid)


def handle(store, method, path, payload, user):
    """HTTP-ish dispatch shared by FastAPI and Lambda. path is e.g. /w/list/necrons-2000. Returns (status, obj)."""
    parts = [p for p in path.split("/") if p]
    try:
        if len(parts) >= 2 and parts[0] == "w":
            kind = parts[1]
            if len(parts) == 2 and method == "GET": return 200, op_list(store, kind)
            if len(parts) == 3 and method == "GET": return 200, op_get(store, kind, parts[2])
            if len(parts) == 3 and method == "PUT":
                if not isinstance(payload, dict): raise Invalid("expected a JSON object")
                return 200, op_put(store, kind, parts[2], payload.get("version"), payload.get("body"), user)
            if len(parts) == 3 and method == "DELETE":
                if not isinstance(payload, dict): raise Invalid("expected a JSON object")
                return 200, op_delete(store, kind, parts[2], payload.get("version"), user)
            if len(parts) == 4 and parts[3] == "history" and method == "GET": return 200, op_history(store, kind, parts[2])
        return 404, {"error": "not found"}
    except Conflict as c: return 409, {"error": "conflict", "current": c.current}
    except NotFound as e: return 404, {"error": str(e) or "not found"}
    except Invalid as e: return 400, {"error": str(e)}


def _hsk(): return f"{time.time_ns():020d}"     # history sort key: time-ordered, so delete-then-recreate never overwrites history

def _now(): return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

def _rec(kind, rid, version, body, user, ts=None):
    return {"kind": kind, "id": rid, "version": version, "updated_at": ts or _now(), "updated_by": user, "body": body}


# ---------------------------------------------------------------- local backend
class FileStore:
    """One JSON file: {"records": {"kind/id": record}, "history": {"kind/id": [record, ...]}}. Thread-safe within a process."""
    def __init__(self, path):
        self.path, self.lock = Path(path), threading.Lock()

    def _load(self):
        return json.loads(self.path.read_text()) if self.path.is_file() else {"records": {}, "history": {}}

    def _save(self, d):
        tmp = self.path.with_suffix(".tmp"); tmp.write_text(json.dumps(d, indent=1)); tmp.replace(self.path)

    def list(self, kind):
        return [r for k, r in sorted(self._load()["records"].items()) if k.startswith(kind + "/")]

    def get(self, kind, rid): return self._load()["records"].get(f"{kind}/{rid}")

    def put(self, kind, rid, version, body, user):
        with self.lock:
            d, key = self._load(), f"{kind}/{rid}"
            cur = d["records"].get(key)
            if (cur["version"] if cur else 0) != version: raise Conflict(cur)
            rec = _rec(kind, rid, version + 1, body, user)
            d["records"][key] = rec; d["history"].setdefault(key, []).append(rec); self._save(d)
            return rec

    def delete(self, kind, rid, version, user):
        with self.lock:
            d, key = self._load(), f"{kind}/{rid}"
            cur = d["records"].get(key)
            if not cur: raise NotFound(f"no such {kind}")
            if cur["version"] != version: raise Conflict(cur)
            d["history"].setdefault(key, []).append({**cur, "version": version + 1, "updated_at": _now(), "updated_by": user, "deleted": True})
            del d["records"][key]; self._save(d)
            return {"deleted": True}

    def history(self, kind, rid): return list(reversed(self._load()["history"].get(f"{kind}/{rid}", [])))


# ---------------------------------------------------------------- DynamoDB backend
class DynamoStore:
    """Table keys: pk (S), sk (S). Current record: pk="REC", sk="kind/id". History: pk="H#kind/id", sk=time-ordered key.
    The record body is kept as a JSON string, which avoids boto3's Decimal handling."""
    def __init__(self, table):
        self.t = table
        self.client = table.meta.client
        self.name = table.name

    @staticmethod
    def _out(item):
        return {"kind": item["kind"], "id": item["rid"], "version": int(item["version"]), "updated_at": item["updated_at"],
                "updated_by": item["updated_by"], "body": json.loads(item["body"]), **({"deleted": True} if item.get("deleted") else {})}

    def _item(self, rec, pk, sk, extra=None):
        return {"pk": pk, "sk": sk, "kind": rec["kind"], "rid": rec["id"], "version": rec["version"], "updated_at": rec["updated_at"],
                "updated_by": rec["updated_by"], "body": json.dumps(rec["body"]), **(extra or {})}

    def list(self, kind):
        from boto3.dynamodb.conditions import Key
        items, kw = [], dict(KeyConditionExpression=Key("pk").eq("REC") & Key("sk").begins_with(kind + "/"))
        while True:
            r = self.t.query(**kw); items += r["Items"]
            if "LastEvaluatedKey" not in r: break
            kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
        return [self._out(i) for i in items]

    def get(self, kind, rid):
        r = self.t.get_item(Key={"pk": "REC", "sk": f"{kind}/{rid}"}, ConsistentRead=True).get("Item")
        return self._out(r) if r else None

    def put(self, kind, rid, version, body, user):
        key = f"{kind}/{rid}"     # table.meta.client is the resource-level client: it takes plain Python values
        rec = _rec(kind, rid, version + 1, body, user)
        cur_item = self._item(rec, "REC", key)
        hist_item = self._item(rec, f"H#{key}", _hsk())
        cond = ("attribute_not_exists(pk)" if version == 0 else "version = :v")
        put = {"TableName": self.name, "Item": cur_item, "ConditionExpression": cond}
        if version: put["ExpressionAttributeValues"] = {":v": version}
        try:
            self.client.transact_write_items(TransactItems=[
                {"Put": put}, {"Put": {"TableName": self.name, "Item": hist_item}}])
        except self.client.exceptions.TransactionCanceledException as e:
            reasons = [x.get("Code") for x in e.response.get("CancellationReasons", [])]
            if "ConditionalCheckFailed" in reasons: raise Conflict(self.get(kind, rid))
            raise
        return rec

    def delete(self, kind, rid, version, user):
        key = f"{kind}/{rid}"
        cur = self.get(kind, rid)
        if not cur: raise NotFound(f"no such {kind}")
        if cur["version"] != version: raise Conflict(cur)
        tomb = {**cur, "version": version + 1, "updated_at": _now(), "updated_by": user}
        hist_item = self._item(tomb, f"H#{key}", _hsk(), {"deleted": True})
        try:
            self.client.transact_write_items(TransactItems=[
                {"Delete": {"TableName": self.name, "Key": {"pk": "REC", "sk": key}, "ConditionExpression": "version = :v",
                            "ExpressionAttributeValues": {":v": version}}},
                {"Put": {"TableName": self.name, "Item": hist_item}}])
        except self.client.exceptions.TransactionCanceledException as e:
            if "ConditionalCheckFailed" in [x.get("Code") for x in e.response.get("CancellationReasons", [])]:
                raise Conflict(self.get(kind, rid))
            raise
        return {"deleted": True}

    def history(self, kind, rid):
        from boto3.dynamodb.conditions import Key
        r = self.t.query(KeyConditionExpression=Key("pk").eq(f"H#{kind}/{rid}"), ScanIndexForward=False, Limit=50)
        return [self._out(i) for i in r["Items"]]
