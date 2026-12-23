"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

function loadFunction() {
  const ctx = vm.createContext({});
  vm.runInContext(read("terraform/spa-redirect.js"), ctx);
  return ctx;
}
const route = (ctx, uri) => ctx.handler({ request: { uri } }).uri;

test("known client-side routes get the SPA shell", () => {
  const ctx = loadFunction();
  for (const uri of [
    "/about",
    "/blog/ai-in-bioinformatics",
    "/projects/chaos",
    "/session",
  ]) {
    assert.equal(route(ctx, uri), "/index.html", uri);
  }
});

test("unknown paths and static files are left alone (S3 answers 404)", () => {
  const ctx = loadFunction();
  for (const uri of [
    "/nonexistent",
    "/robots.txt",
    "/src/main.js",
    "/",
    "/favicon.ico",
  ]) {
    assert.equal(route(ctx, uri), uri, uri);
  }
});

test("SPA_ROUTES covers every route in main.js", () => {
  const ctx = loadFunction();
  const main = read("src/src/main.js");
  const segments = new Set(
    [...main.matchAll(/^\s+path: "\/([^":/]*)[^"]*",/gm)]
      .map((m) => m[1])
      .filter(Boolean)
  );
  assert.ok(segments.size > 10, "found the routes");
  for (const seg of segments) {
    assert.equal(
      route(ctx, `/${seg}`),
      "/index.html",
      `route /${seg} is not in SPA_ROUTES`
    );
  }
});

test("prerendered pages are served from their own file; other known routes keep the shell", () => {
  const code = read("terraform/spa-redirect.js").replace(
    'JSON.parse("[]")',
    JSON.stringify(["/about", "/blog/ai-in-bioinformatics"])
  );
  const ctx = vm.createContext({});
  vm.runInContext(code, ctx);
  assert.equal(route(ctx, "/about"), "/about/index.html");
  assert.equal(route(ctx, "/about/"), "/about/index.html");
  assert.equal(
    route(ctx, "/blog/ai-in-bioinformatics"),
    "/blog/ai-in-bioinformatics/index.html"
  );
  // A draft post (not prerendered) still gets the SPA shell.
  assert.equal(route(ctx, "/blog/vibe-bfx"), "/index.html");
  assert.equal(route(ctx, "/nonexistent"), "/nonexistent");
  assert.equal(
    route(ctx, "/blog/ai-in-bioinformatics.md"),
    "/blog/ai-in-bioinformatics.md"
  );
});
