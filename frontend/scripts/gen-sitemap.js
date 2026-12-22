"use strict";

/* eslint-disable @shopify/prefer-module-scope-constants, security/detect-non-literal-fs-filename --
   build script: paths are fixed relative to this file, nothing user-supplied. */

// Generates src/public/sitemap.xml from the router and the posts/projects data.
//   node frontend/scripts/gen-sitemap.js          rewrite src/public/sitemap.xml
// test/sitemap.test.js fails if the committed file is stale.

const fs = require("node:fs");
const path = require("node:path");

const ORIGIN = "https://charliebushman.com";
const root = path.join(__dirname, "..");

// Pages worth indexing (/jupyter redirects away and /session is a private tool).
const STATIC_PAGES = [
  "/",
  "/about",
  "/blog",
  "/certifications",
  "/education",
  "/favorite-number",
  "/music",
  "/past-work",
  "/pcmp",
  "/privacy",
  "/projects",
  "/resume",
  "/sports",
  "/terms-of-service",
  "/whoop",
];

function loadData(file) {
  const text = fs.readFileSync(path.join(root, "src/src/data", file), "utf8");
  return new Function(text.replace(/^export default/m, "return"))();
}

function build() {
  const posts = loadData("posts.js");
  const projects = loadData("projects.js");
  const urls = [
    ...STATIC_PAGES,
    ...Object.keys(posts)
      .filter((slug) => posts[slug].published !== false)
      .map((slug) => `/blog/${slug}`),
    ...Object.keys(projects).map((slug) => `/projects/${slug}`),
  ];
  const body = urls
    .map((u) => `  <url><loc>${ORIGIN}${u === "/" ? "" : u}</loc></url>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

module.exports = { build };

if (require.main === module) {
  fs.writeFileSync(path.join(root, "src/public/sitemap.xml"), build());
}
