"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { build } = require("../scripts/gen-sitemap.js");

test("src/public/sitemap.xml is up to date (run: node frontend/scripts/gen-sitemap.js)", () => {
  const committed = fs.readFileSync(
    path.join(__dirname, "../src/public/sitemap.xml"),
    "utf8"
  );
  assert.equal(committed, build());
});

test("unpublished posts are not listed", () => {
  const xml = build();
  assert.ok(!xml.includes("/blog/vibe-bfx"));
  assert.ok(xml.includes("<loc>https://charliebushman.com</loc>"));
});
