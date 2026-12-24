"""Lambda function URL handler for the roster-builder writes (/w/*). Kept dumb on purpose:
verify the gate cookie, parse JSON, hand off to store.handle (validation and optimistic locking live there)."""
import base64, hashlib, hmac, json, os, time

import boto3
import store

APP = os.environ.get("APP", "wh40k")
SECRET = os.environ["GATE_SECRET"].encode()
_table = boto3.resource("dynamodb").Table(os.environ["TABLE"])
_store = store.DynamoStore(_table)
MAX_BODY = 170_000
COOKIE = "__Host-gate"  # must match COOKIE in terraform/gate.js


def _b64d(s): return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def verify(token):
    """Same format as gate.js: base64url(json) + "." + base64url(hmac_sha256(body)). Returns the payload or None."""
    try:
        body, sig = token.split(".")
        want = base64.urlsafe_b64encode(hmac.new(SECRET, body.encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
        if not hmac.compare_digest(want, sig): return None
        p = json.loads(_b64d(body))
        if p.get("typ") != "session" or p.get("aud") != APP or not isinstance(p.get("exp"), (int, float)) or p["exp"] <= time.time(): return None
        return p
    except Exception:
        return None


def _resp(status, obj):
    return {"statusCode": status, "headers": {"content-type": "application/json", "cache-control": "no-store"}, "body": json.dumps(obj)}


def lambda_handler(event, context):
    method = event["requestContext"]["http"]["method"]
    cookies = {c.split("=", 1)[0].strip(): c.split("=", 1)[1] for c in event.get("cookies", []) if "=" in c}
    p = verify(cookies.get(COOKIE, ""))
    if not p: return _resp(401, {"error": "signed out"})
    payload = None
    if method in ("PUT", "POST", "DELETE"):
        h = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
        if not h.get("content-type", "").startswith("application/json"): return _resp(415, {"error": "json only"})
        raw = event.get("body") or ""
        if event.get("isBase64Encoded"): raw = base64.b64decode(raw).decode()
        if len(raw) > MAX_BODY: return _resp(413, {"error": "too large"})
        try: payload = json.loads(raw)
        except ValueError: return _resp(400, {"error": "bad json"})
    status, obj = store.handle(_store, method, event["rawPath"], payload, str(p.get("sub", "?")))
    return _resp(status, obj)
