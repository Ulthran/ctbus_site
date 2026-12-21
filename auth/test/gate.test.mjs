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
  const c = sign({ aud: "wh40k", exp: now + 100, sub: "a@b.c" }, SECRET);
  const req = ev("/x", { cookies: { gate: { value: c } } }).request;
  assert.equal(handler({ request: req }), req);
});
test("cookie for another app / wrong secret / expired is refused", () => {
  for (const c of [
    sign({ aud: "frisbee", exp: now + 100 }, SECRET),
    sign({ aud: "wh40k", exp: now + 100 }, "nope"),
    sign({ aud: "wh40k", exp: now - 1 }, SECRET),
  ]) {
    assert.equal(
      handler(ev("/x", { cookies: { gate: { value: c } } })).statusCode,
      302
    );
  }
});
test("callback with valid handoff sets cookie and returns to ret", () => {
  const t = sign(
    { aud: "wh40k", exp: now + 30, sub: "a@b.c", ret: "/games/x" },
    SECRET
  );
  const r = handler(ev("/_auth/callback", { qs: { t: { value: t } } }));
  assert.equal(r.headers.location.value, "/games/x");
  assert.match(r.cookies.gate.attributes, /HttpOnly/);
  assert.ok(r.cookies.gate.value.includes("."));
});
test("callback never redirects to a path with control characters", () => {
  for (const ret of ["/\t/evil.com", "/\n/evil.com", "/a\r\nb"]) {
    const t = sign({ aud: "wh40k", exp: now + 30, sub: "a", ret }, SECRET);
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
    { aud: "wh40k", exp: now + 30, sub: "a", ret: "//evil.com" },
    SECRET
  );
  assert.equal(
    handler(ev("/_auth/callback", { qs: { t: { value: t } } })).headers.location
      .value,
    "/"
  );
});
