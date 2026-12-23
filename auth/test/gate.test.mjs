import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { sign } from "../lambda/lib.mjs";

const SECRET = "app-secret";
const src = readFileSync(new URL("../gate/gate.js", import.meta.url), "utf8")
  .replace("__APP__", "wh40k")
  .replace("__AUTH_ORIGIN__", "https://auth.example")
  .replace("__SECRET__", SECRET);
const ctx = { require: createRequire(import.meta.url), Buffer, Date, JSON };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const handler = ctx.handler;
const now = Math.floor(Date.now() / 1000);
const ev = (uri, { cookies = {}, qs = {} } = {}) => ({
  request: { uri, method: "GET", cookies, querystring: qs },
});

test("no cookie -> redirect to auth login", () => {
  const r = handler(ev("/games/x"));
  assert.equal(r.statusCode, 302);
  assert.equal(
    r.headers.location.value,
    "https://auth.example/login?app=wh40k&return=%2Fgames%2Fx"
  );
});
test("valid cookie passes through", () => {
  const c = sign(
    { typ: "session", aud: "wh40k", exp: now + 100, sub: "a@b.c" },
    SECRET
  );
  const req = ev("/x", { cookies: { "__Host-gate": { value: c } } }).request;
  assert.equal(handler({ request: req }), req);
});
test("cookie for another app / wrong secret / expired is refused", () => {
  for (const c of [
    sign({ typ: "session", aud: "frisbee", exp: now + 100 }, SECRET),
    sign({ typ: "session", aud: "wh40k", exp: now + 100 }, "nope"),
    sign({ typ: "session", aud: "wh40k", exp: now - 1 }, SECRET),
  ]) {
    assert.equal(
      handler(ev("/x", { cookies: { "__Host-gate": { value: c } } }))
        .statusCode,
      302
    );
  }
});
test("callback with valid handoff sets cookie and returns to ret", () => {
  const t = sign(
    {
      typ: "handoff",
      aud: "wh40k",
      exp: now + 30,
      sub: "a@b.c",
      ret: "/games/x",
    },
    SECRET
  );
  const r = handler(ev("/_auth/callback", { qs: { t: { value: t } } }));
  assert.equal(r.headers.location.value, "/games/x");
  assert.match(r.cookies["__Host-gate"].attributes, /HttpOnly/);
  assert.ok(r.cookies["__Host-gate"].value.includes("."));
});
test("callback never redirects to a path with control characters", () => {
  for (const ret of ["/\t/evil.com", "/\n/evil.com", "/a\r\nb"]) {
    const t = sign(
      { typ: "handoff", aud: "wh40k", exp: now + 30, sub: "a", ret },
      SECRET
    );
    const r = handler(ev("/_auth/callback", { qs: { t: { value: t } } }));
    assert.equal(r.headers.location.value, "/");
  }
});
test("callback with bad token or hostile ret does not set cookie", () => {
  assert.equal(
    handler(ev("/_auth/callback", { qs: { t: { value: "x.y" } } })).cookies,
    undefined
  );
  const t = sign(
    {
      typ: "handoff",
      aud: "wh40k",
      exp: now + 30,
      sub: "a",
      ret: "//evil.com",
    },
    SECRET
  );
  assert.equal(
    handler(ev("/_auth/callback", { qs: { t: { value: t } } })).headers.location
      .value,
    "/"
  );
});

test("each token type is accepted only where it belongs", () => {
  const c = sign(
    { typ: "session", aud: "wh40k", exp: now + 100, sub: "a" },
    SECRET
  );
  const r = handler(ev("/_auth/callback", { qs: { t: { value: c } } }));
  assert.equal(r.cookies, undefined);
  assert.equal(r.headers.location.value, "/");
});
test("a hand-off token is not a session cookie", () => {
  const t = sign(
    { typ: "handoff", aud: "wh40k", exp: now + 30, sub: "a" },
    SECRET
  );
  assert.equal(
    handler(ev("/x", { cookies: { "__Host-gate": { value: t } } })).statusCode,
    302
  );
});
test("tokens without a type are refused (cookies minted before this change)", () => {
  const t = sign({ aud: "wh40k", exp: now + 30, sub: "a" }, SECRET);
  assert.equal(
    handler(ev("/_auth/callback", { qs: { t: { value: t } } })).cookies,
    undefined
  );
  assert.equal(
    handler(ev("/x", { cookies: { "__Host-gate": { value: t } } })).statusCode,
    302
  );
});

test("the wh40k gate is the shared gate plus its /w/ branch", () => {
  const copy = readFileSync(
    new URL("../../wh40k/terraform/gate.js", import.meta.url),
    "utf8"
  );
  const branch = copy.slice(
    copy.indexOf("  // fetch() calls to the write API"),
    copy.indexOf("\n\n", copy.indexOf("  // fetch() calls to the write API")) +
      2
  );
  assert.ok(branch.includes('"/w/"'));
  assert.equal(
    copy.replace(branch, ""),
    readFileSync(new URL("../gate/gate.js", import.meta.url), "utf8")
  );
});
