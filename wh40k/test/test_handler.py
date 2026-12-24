"""Write-API Lambda auth (lambda/handler.py): it must accept exactly the cookie that terraform/gate.js sets."""
import base64, hashlib, importlib.util, hmac, json, os, pathlib, sys, time, types, unittest

os.environ.update(GATE_SECRET="test-secret", TABLE="t", APP="wh40k", AWS_DEFAULT_REGION="us-east-1")
if importlib.util.find_spec("boto3") is None:  # CI installs only the app requirements
    b = types.ModuleType("boto3"); b.resource = lambda *a, **k: types.SimpleNamespace(Table=lambda n: None)
    sys.modules["boto3"] = b
here = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(here / "lambda"), str(here / "app")]
import handler


def token(typ="session", aud="wh40k", exp=None, secret=b"test-secret"):
    body = base64.urlsafe_b64encode(json.dumps({"typ": typ, "aud": aud, "sub": "u", "exp": exp or time.time() + 60}).encode()).rstrip(b"=")
    sig = base64.urlsafe_b64encode(hmac.new(secret, body, hashlib.sha256).digest()).rstrip(b"=")
    return (body + b"." + sig).decode()


def call(cookie_name, tok):
    ev = {"requestContext": {"http": {"method": "GET"}}, "rawPath": "/w/nope", "cookies": [f"{cookie_name}={tok}"]}
    return handler.lambda_handler(ev, None)["statusCode"]


class Auth(unittest.TestCase):
    def test_gate_cookie_name(self):
        self.assertEqual(handler.COOKIE, "__Host-gate")
        self.assertNotEqual(call("__Host-gate", token()), 401)
        self.assertEqual(call("gate", token()), 401)

    def test_rejects_bad_tokens(self):
        for t in (token(typ="handoff"), token(aud="other"), token(exp=time.time() - 1), token(secret=b"x"), "junk"):
            self.assertEqual(call("__Host-gate", t), 401)


if __name__ == "__main__":
    unittest.main()
