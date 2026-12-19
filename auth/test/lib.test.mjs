import test from "node:test";
import assert from "node:assert/strict";
import {
  sign,
  verify,
  safePath,
  mayAccess,
  parseCookies,
  cookie,
  pkceChallenge,
} from "../lambda/lib.mjs";

const S = "secret-a";
const now = Math.floor(Date.now() / 1000);

test("sign/verify round trip", () => {
  const t = sign({ aud: "wh40k", exp: now + 60, sub: "a@b.c" }, S);
  assert.equal(verify(t, S, { aud: "wh40k" }).sub, "a@b.c");
});
test("rejects wrong secret, audience, expiry, tampering", () => {
  const t = sign({ aud: "wh40k", exp: now + 60 }, S);
  assert.equal(verify(t, "other"), null);
  assert.equal(verify(t, S, { aud: "frisbee" }), null);
  assert.equal(verify(sign({ aud: "wh40k", exp: now - 1 }, S), S), null);
  const [b, m] = t.split(".");
  assert.equal(
    verify(
      `${Buffer.from('{"aud":"wh40k","exp":9999999999}').toString("base64url")}.${m}`,
      S
    ),
    null
  );
  assert.equal(verify(`${b}.${m}.x`, S), null);
  assert.equal(verify(undefined, S), null);
  assert.equal(verify("", S), null);
});
test("safePath blocks open redirects", () => {
  for (const bad of [
    "//evil.com",
    "https://evil.com",
    "evil",
    "/\\evil",
    "/a\nb",
    undefined,
  ])
    assert.equal(safePath(bad), "/");
  assert.equal(safePath("/games/x?y=1"), "/games/x?y=1");
});
test("mayAccess", () => {
  assert.ok(mayAccess(["wh40k"], "wh40k"));
  assert.ok(mayAccess(["*"], "frisbee"));
  assert.ok(!mayAccess(["frisbee"], "wh40k"));
  assert.ok(!mayAccess(undefined, "wh40k"));
});
test("cookies are host-only and httponly", () => {
  const c = cookie("sso", "v", { maxAge: 5 });
  assert.ok(
    c.includes("HttpOnly") && c.includes("Secure") && !c.includes("Domain")
  );
  assert.equal(parseCookies("a=1; b=2=3").b, "2=3");
});
test("pkce matches RFC 7636 example", () => {
  assert.equal(
    pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
  );
});
