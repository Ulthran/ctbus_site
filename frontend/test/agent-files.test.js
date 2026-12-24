"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { emit, entries } = require("../scripts/agent-files.js");

const ASSETS = "https://assets.example";

function build() {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), "dist-"));
  fs.writeFileSync(
    path.join(dist, "index.html"),
    `<!doctype html><html><head><meta charset="utf-8" /><title>Generic</title>
<link rel="canonical" href="https://charliebushman.com/" />
<meta
  name="description"
  content="Generic"
/>
<meta property="og:title" content="Generic" /></head><body><div id="app"></div></body></html>`
  );
  const prerendered = emit(dist, ASSETS);
  return { dist, prerendered };
}

test("every published post and project gets its own page and Markdown copy", () => {
  const { dist, prerendered } = build();
  const list = entries(ASSETS);
  assert.ok(list.some((e) => e.kind === "post"));
  for (const e of list.filter((x) => x.path !== "/")) {
    assert.ok(prerendered.includes(e.path), e.path);
    assert.ok(fs.existsSync(path.join(dist, e.path, "index.html")), e.path);
    if (e.kind !== "page")
      assert.ok(fs.existsSync(path.join(dist, `${e.path}.md`)), e.path);
  }
});

test("a page carries its own head tags and text, with no leftovers from the shell", () => {
  const { dist } = build();
  const html = fs.readFileSync(
    path.join(dist, "blog/ai-in-bioinformatics/index.html"),
    "utf8"
  );
  assert.match(
    html,
    /<link rel="canonical" href="https:\/\/charliebushman.com\/blog\/ai-in-bioinformatics" \/>/
  );
  assert.equal(html.match(/<title>/g).length, 1);
  assert.equal(html.match(/name="description"/g).length, 1);
  assert.equal(html.match(/rel="canonical"/g).length, 1);
  assert.equal(html.match(/property="og:title"/g).length, 1);
  assert.doesNotMatch(html, /Generic/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /<main data-prerendered><h1>/);
  // hidden (not removed) when JavaScript runs, so it cannot flash before the app mounts
  assert.match(html, /@media \(scripting: enabled\) \{ \[data-prerendered\]/);
});

test("unpublished posts and private pages are not emitted", () => {
  const { dist, prerendered } = build();
  assert.ok(!prerendered.some((p) => p.includes("vibe-bfx")));
  assert.ok(!prerendered.includes("/session"));
  assert.ok(!fs.existsSync(path.join(dist, "blog/vibe-bfx.md")));
  assert.ok(
    !fs.readFileSync(path.join(dist, "llms.txt"), "utf8").includes("vibe-bfx")
  );
});

test("llms.txt lists the pages and the optional olde English request", () => {
  const { dist } = build();
  const txt = fs.readFileSync(path.join(dist, "llms.txt"), "utf8");
  assert.match(txt, /^# Charlie Bushman/);
  assert.match(txt, /\/blog\/[a-z0-9-]+\.md/);
  assert.match(txt, /olde English/);
});

test("pages built from script data still get their text in the prerendered copy", () => {
  const { dist } = build();
  const about = fs.readFileSync(path.join(dist, "about", "index.html"), "utf8");
  assert.match(about, /WHOOP/);
  assert.match(about, /reliable, high performance software/);
  assert.doesNotMatch(about, /^\s*reliable ,/m);
  assert.match(about, /Mar 2026: Software Engineer, HAX Team at WHOOP/);
  assert.doesNotMatch(about, /&amp;#39;|&#39;/);
  const certs = fs.readFileSync(
    path.join(dist, "certifications", "index.html"),
    "utf8"
  );
  assert.match(certs, /AWS Certified DevOps Engineer - Professional/);
  const past = fs.readFileSync(
    path.join(dist, "past-work", "index.html"),
    "utf8"
  );
  assert.match(past, /Owl Labs Software Internship/);
});
