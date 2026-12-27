// fam.charliebushman.com: a sandbox where family members publish small single-page sites without running any
// hosting. One Lambda serves the dashboard, the hosted sites, a JSON data API and an MCP server (so Claude
// Desktop can deploy). Everything is behind the shared sign-in (auth.charliebushman.com, app "fam").
//
// createApp() takes its dependencies (storage, secret, access check, clock), so the same code runs in Lambda
// (index.mjs), in the local dev server and in tests.
import { createHmac } from "node:crypto";
import {
  sign,
  verify,
  randomToken,
  pkceChallenge,
  parseCookies,
  cookie,
  safePath,
  escapeHtml,
  html,
  json,
  respond,
  redirect,
  pageCsp,
} from "./lib.mjs";
import { BACK_BUTTON, HOME_SCROLL_SCRIPT, HOME_SCROLL_HASH } from "./back.mjs";

export const APP = "fam";
export const SESSION_SECONDS = 8 * 3600;
// "__Host-": a page on a sibling subdomain cannot plant or shadow it.
export const COOKIE = "__Host-gate";
const ACCESS_TOKEN_SECONDS = 3600;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 3600;
const CODE_SECONDS = 60;

export const RESERVED_SLUGS = new Set([
  "api",
  "mcp",
  "oauth",
  "connect",
  "auth",
  "_auth",
  "admin",
  "assets",
  "static",
  "health",
  "favicon.ico",
  "robots.txt",
]);
// 1-40 characters: lowercase letters, digits and dashes, not starting or ending with a dash.
const isSlug = (s) =>
  typeof s === "string" &&
  s.length >= 1 &&
  s.length <= 40 &&
  /^[a-z0-9-]+$/.test(s) &&
  !s.startsWith("-") &&
  !s.endsWith("-");
const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PATH_RE = /^[\w./-]{1,200}$/;
// A call is a Lambda request, which the platform caps at 6 MB (JSON, base64 included): keep each call near 3 MB of
// file data. A whole site may be larger, sent over several calls with keep_other_files.
export const LIMITS = {
  files: 100, // per site
  siteBytes: 8 * 1024 * 1024, // per site
  callBytes: 3 * 1024 * 1024, // per deploy_site call
  fileBytes: 3 * 1024 * 1024, // one file must also be served inside a 6 MB response (base64)
  dataBytes: 256 * 1024,
  sites: 500,
  keysPerSite: 200,
};
const MAX_BATCH = 10;

const MIME = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  wasm: "application/wasm",
  map: "application/json",
};
const mimeOf = (p) =>
  MIME[p.split(".").pop().toLowerCase()] || "application/octet-stream";
const isText = (type) =>
  type.startsWith("text/") ||
  type.startsWith("application/json") ||
  type.includes("svg") ||
  type.includes("javascript");

// Hosted sites share one origin, so they may only talk to themselves: no fetch/XHR/WebSocket to elsewhere.
// Scripts and styles may come from the usual CDNs, and eval is allowed, because AI-built pages often use
// in-browser Vue templates, Babel or the Tailwind CDN. (Inline script is allowed too, so blocking eval would add
// little.)
const CDNS =
  "https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://cdn.tailwindcss.com";
export const SITE_CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${CDNS}`,
  `style-src 'self' 'unsafe-inline' ${CDNS} https://fonts.googleapis.com`,
  `font-src 'self' data: ${CDNS} https://fonts.gstatic.com`,
  "img-src 'self' data: blob: https:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

// Claude's connector callback, and RFC 8252 loopback redirects (Claude Code). Nothing else may be registered.
export function redirectAllowed(uri, registered) {
  let u;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  const loopback = (x) =>
    x.protocol === "http:" && ["localhost", "127.0.0.1"].includes(x.hostname);
  const fixed = [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
  ];
  if (registered) {
    return registered.some((r) => {
      if (r === uri) return true;
      try {
        const a = new URL(r);
        return (
          loopback(a) &&
          loopback(u) &&
          a.hostname === u.hostname &&
          a.pathname === u.pathname
        );
      } catch {
        return false;
      }
    });
  }
  return fixed.includes(uri) || (loopback(u) && !u.search && !u.hash);
}

const TOOLS = [
  {
    name: "guide",
    description:
      "Read this first. Explains how fam sites work: where files live, what a site can and cannot do, how to store data, and how to deploy.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_sites",
    description: "List every site on fam.charliebushman.com.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_site",
    description:
      "Describe one site: its title, owner and file list. Use read_file to fetch a file before changing it.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
    },
  },
  {
    name: "read_file",
    description: "Read one text file of a site (to iterate on it).",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" }, path: { type: "string" } },
      required: ["slug", "path"],
    },
  },
  {
    name: "deploy_site",
    description:
      "Create or update a site you own. Sends the complete set of files; files not listed are removed unless keep_other_files is true (use that to send a big site in several calls of about 3 MB). The finished site needs an index.html. The site goes live at https://fam.charliebushman.com/<slug>/.",
    inputSchema: {
      type: "object",
      properties: {
        slug: {
          type: "string",
          description:
            "lowercase letters, digits and dashes, e.g. grocery-list",
        },
        title: { type: "string" },
        description: { type: "string" },
        files: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "relative, e.g. index.html or css/app.css",
              },
              content: { type: "string" },
              encoding: { type: "string", enum: ["utf8", "base64"] },
            },
            required: ["path", "content"],
          },
        },
        keep_other_files: { type: "boolean" },
      },
      required: ["slug", "title", "files"],
    },
  },
  {
    name: "delete_site",
    description:
      "Permanently delete a site you own, and optionally its data. Ask the user to confirm first.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        delete_data: { type: "boolean" },
      },
      required: ["slug"],
    },
  },
  {
    name: "list_data",
    description: "List the data keys a site has stored.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" } },
      required: ["slug"],
    },
  },
  {
    name: "read_data",
    description: "Read one JSON data value of a site.",
    inputSchema: {
      type: "object",
      properties: { slug: { type: "string" }, key: { type: "string" } },
      required: ["slug", "key"],
    },
  },
  {
    name: "write_data",
    description:
      "Write one JSON data value of a site you own (for seeding or fixing data).",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string" },
        key: { type: "string" },
        value: {},
      },
      required: ["slug", "key", "value"],
    },
  },
];

const GUIDE = `# Building a fam site

A fam site is a small single-page web app made of static files. Claude can write it, deploy it with deploy_site, and the family opens it at https://fam.charliebushman.com/<slug>/ from any device. There is no server to run.

## Rules for the files
- Always include index.html. Everything else is optional (css, js, images).
- Refer to your OWN files with RELATIVE paths ("app.js", "css/app.css", "./img/logo.png"), never "/app.js": the site lives under /<slug>/, not at the root. Use hash routing (#/page) rather than path routing, so reloads and relative paths keep working.
- Keep it small: at most ${LIMITS.files} files and ${LIMITS.siteBytes / 1024 / 1024} MB per site, ${LIMITS.fileBytes / 1024 / 1024} MB per file. One deploy_site call carries about ${LIMITS.callBytes / 1024 / 1024} MB, so for a bigger site put index.html in the FIRST call (without keep_other_files), then send the rest in further calls with keep_other_files: true. Send images as base64 (encoding: "base64").
- Plain HTML, CSS and JavaScript work best. You may load libraries (React, Vue, Tailwind, Chart.js, Babel...) from cdn.jsdelivr.net, unpkg.com, cdnjs.cloudflare.com or cdn.tailwindcss.com.
- Every page gets a "Back" button to the family home page, added automatically in the bottom-left corner. Do not build your own, and keep that corner clear.
- Pages may only talk to their own site. fetch() to other websites is blocked, so there are no third-party APIs. Images from any https site are fine.

## Saving data (no database)
Each site has its own JSON store, shared by everyone who can open the site. Always use the ABSOLUTE path /api/data/<slug>/<key> (it works from any page of the site):
- List keys: GET /api/data/<slug>
- Read:   GET /api/data/<slug>/<key>   (404 means "not saved yet")
- Write:  PUT /api/data/<slug>/<key> with header content-type: application/json and a JSON body
- Delete: DELETE /api/data/<slug>/<key>
Replace <slug> with the site's slug. <key> is lowercase letters, digits, ".", "-" or "_" (max 64 chars). Each value is at most ${LIMITS.dataBytes / 1024} KB of JSON, and a site has at most ${LIMITS.keysPerSite} keys.

IMPORTANT, to avoid losing the family's data:
- Treat ONLY a 404 as "empty". For any other failed response (500, 429, 401, a network error) throw or show an error, and never save over the data, because the next save would erase it.
- A 401 means the sign-in expired: reload the page (location.reload()) so the user can sign in again.
- Last write wins, so keep one value per thing (e.g. one key per list) and re-read just before writing when several people edit at once.

A safe pattern:
  async function load(key, fallback) {
    const r = await fetch("/api/data/<slug>/" + key);
    if (r.status === 404) return fallback;
    if (r.status === 401) { location.reload(); throw new Error("signed out"); }
    if (!r.ok) throw new Error("could not load " + key);
    return r.json();
  }
  async function save(key, value) {
    const r = await fetch("/api/data/<slug>/" + key, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
    if (!r.ok) throw new Error("could not save " + key);
  }

## Workflow
1. Call list_sites to see what exists. To change an existing site, call get_site and read_file for the files first.
2. Write the complete site and call deploy_site. Tell the user the URL.
3. Only the site's owner can redeploy or delete it. Everyone in the family can open it and use its data.
4. Everyone who can sign in can see every site and its data. Do not put secrets in a site.`;

const text = (t, isError = false) => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
});

export function createApp({
  store,
  secret,
  isAllowed,
  origin = "https://fam.charliebushman.com",
  authOrigin = "https://auth.charliebushman.com",
  now = () => Date.now() / 1000,
  logger = console.log,
}) {
  // One line per change (who, what, which site): the only audit trail, since API Gateway access logs are off.
  const log = (event, user, slug, extra = {}) =>
    logger(JSON.stringify({ event, user, slug, ...extra }));
  // OAuth tokens use a key derived from the app secret, so they can never be mistaken for the sign-in cookie.
  const oauthKey = createHmac("sha256", secret)
    .update("fam-oauth-v1")
    .digest("hex");
  const secs = () => Math.floor(now());

  const signIn = (path) =>
    redirect(
      `${authOrigin}/login?app=${APP}&return=${encodeURIComponent(safePath(path))}`
    );

  function currentUser(event) {
    const c = parseCookies(
      event.headers?.cookie || (event.cookies || []).join("; ")
    );
    const p = verify(c[COOKIE], secret, { aud: APP, now: now() });
    return p && p.typ === "session" ? p.sub : null;
  }

  function bearerUser(event) {
    const h = event.headers?.authorization || "";
    const t = /^Bearer (.+)$/i.exec(h)?.[1];
    const p = t && verify(t, oauthKey, { aud: "mcp", now: now() });
    return p && p.typ === "access" ? p.sub : null;
  }

  // ---------------------------------------------------------------- storage helpers
  // Site info lives apart from the files (meta/), so listing sites never walks every file and no file path can clash.
  const metaKey = (slug) => `meta/${slug}.json`;
  async function readMeta(slug) {
    const o = await store.get(metaKey(slug));
    return o ? JSON.parse(o.body.toString("utf8")) : null;
  }
  async function listSites() {
    const keys = await store.list("meta/");
    const slugs = keys
      .map((k) => k.key.slice("meta/".length).replace(/\.json$/, ""))
      .filter(isSlug);
    const metas = await Promise.all(slugs.map(readMeta));
    return metas.filter(Boolean).sort((a, b) => a.slug.localeCompare(b.slug));
  }

  function checkSlug(slug) {
    if (typeof slug !== "string" || !isSlug(slug) || RESERVED_SLUGS.has(slug))
      throw new Error(
        "slug must be lowercase letters, digits and dashes (1-40 chars, not starting or ending with a dash), and not a reserved name"
      );
  }
  function checkKey(key) {
    if (typeof key !== "string" || !KEY_RE.test(key))
      throw new Error(
        "key must be lowercase letters, digits, '.', '-' or '_' (max 64 chars)"
      );
  }
  function checkPath(p) {
    if (
      typeof p !== "string" ||
      !PATH_RE.test(p) ||
      p.startsWith("/") ||
      p.endsWith("/") ||
      p.split("/").some((seg) => seg === "" || seg === "." || seg === "..")
    )
      throw new Error(`bad file path: ${String(p).slice(0, 80)}`);
  }

  // ---------------------------------------------------------------- operations (shared by MCP and the API)
  async function deploySite(user, a) {
    checkSlug(a.slug);
    if (typeof a.title !== "string" || !a.title.trim() || a.title.length > 80)
      throw new Error("title is required (max 80 chars)");
    if (
      !Array.isArray(a.files) ||
      a.files.length === 0 ||
      a.files.length > LIMITS.files
    )
      throw new Error(`files must be a list of 1-${LIMITS.files} files`);
    const seen = new Set();
    let callBytes = 0;
    const prepared = a.files.map((f) => {
      if (!f || typeof f !== "object")
        throw new Error("each file needs a path and content");
      checkPath(f.path);
      if (seen.has(f.path)) throw new Error(`duplicate path ${f.path}`);
      seen.add(f.path);
      if (typeof f.content !== "string")
        throw new Error(`${f.path}: content must be a string`);
      const body =
        f.encoding === "base64"
          ? Buffer.from(f.content, "base64")
          : Buffer.from(f.content, "utf8");
      if (body.length > LIMITS.fileBytes)
        throw new Error(
          `${f.path} is too large (${body.length} bytes; limit ${LIMITS.fileBytes})`
        );
      callBytes += body.length;
      return { path: f.path, body };
    });
    if (callBytes > LIMITS.callBytes)
      throw new Error(
        `this call is too large (${callBytes} bytes; limit ${LIMITS.callBytes}). Send the site in several calls with keep_other_files: true`
      );

    const existing = await readMeta(a.slug);
    if (existing && existing.owner !== user)
      throw new Error(
        `${a.slug} belongs to ${existing.owner.split("@")[0]}; only the owner can change it`
      );
    if (!existing && (await listSites()).length >= LIMITS.sites)
      throw new Error("the family sandbox is full; delete an old site first");

    // The finished site (files kept from earlier calls plus these) must fit the per-site limits.
    const prefix = `sites/${a.slug}/`;
    const kept = a.keep_other_files
      ? (await store.list(prefix))
          .map((o) => ({ rel: o.key.slice(prefix.length), size: o.size || 0 }))
          .filter((o) => !seen.has(o.rel))
      : [];
    const finalFiles = kept.length + prepared.length;
    const finalBytes =
      kept.reduce((n, o) => n + o.size, 0) +
      prepared.reduce((n, f) => n + f.body.length, 0);
    if (!seen.has("index.html") && !kept.some((o) => o.rel === "index.html"))
      throw new Error("a site needs an index.html");
    if (finalFiles > LIMITS.files)
      throw new Error(`a site may have at most ${LIMITS.files} files`);
    if (finalBytes > LIMITS.siteBytes)
      throw new Error(
        `site too large (${finalBytes} bytes; limit ${LIMITS.siteBytes})`
      );

    await Promise.all(
      prepared.map((f) =>
        store.put(`${prefix}${f.path}`, f.body, mimeOf(f.path))
      )
    );
    if (!a.keep_other_files) {
      const old = await store.list(prefix);
      await Promise.all(
        old
          .map((o) => o.key.slice(prefix.length))
          .filter((rel) => !seen.has(rel))
          .map((rel) => store.delete(`${prefix}${rel}`))
      );
    }
    const meta = {
      slug: a.slug,
      title: a.title.trim(),
      description: String(a.description ?? existing?.description ?? "").slice(
        0,
        200
      ),
      owner: user,
      created: existing?.created || secs(),
      updated: secs(),
      files: finalFiles,
    };
    await store.put(
      metaKey(a.slug),
      Buffer.from(JSON.stringify(meta)),
      "application/json"
    );
    log("deploy", user, a.slug, { files: finalFiles, bytes: finalBytes });
    return meta;
  }

  async function deleteSite(user, a) {
    checkSlug(a.slug);
    const meta = await readMeta(a.slug);
    if (!meta) throw new Error(`no site ${a.slug}`);
    if (meta.owner !== user)
      throw new Error("only the owner can delete a site");
    for (const prefix of [
      `sites/${a.slug}/`,
      ...(a.delete_data ? [`data/${a.slug}/`] : []),
    ]) {
      const keys = await store.list(prefix);
      await Promise.all(keys.map((k) => store.delete(k.key)));
    }
    await store.delete(metaKey(a.slug)); // last, so a half-finished delete can be retried
    log("delete", user, a.slug, { data: !!a.delete_data });
    return `deleted ${a.slug}${a.delete_data ? " and its data" : " (its data was kept)"}`;
  }

  async function requireSite(slug) {
    checkSlug(slug);
    const meta = await readMeta(slug);
    if (!meta) throw new Error(`no site ${slug}`);
    return meta;
  }

  async function listData(slug) {
    await requireSite(slug);
    return (await store.list(`data/${slug}/`)).map((k) =>
      k.key.slice(`data/${slug}/`.length).replace(/\.json$/, "")
    );
  }
  async function readData(slug, key) {
    await requireSite(slug);
    checkKey(key);
    const o = await store.get(`data/${slug}/${key}.json`);
    return o ? JSON.parse(o.body.toString("utf8")) : undefined;
  }
  async function writeData(slug, key, value) {
    await requireSite(slug);
    checkKey(key);
    const body = Buffer.from(JSON.stringify(value));
    if (body.length > LIMITS.dataBytes)
      throw new Error(
        `value too large (${body.length} bytes; limit ${LIMITS.dataBytes})`
      );
    const keys = await listData(slug);
    if (!keys.includes(key) && keys.length >= LIMITS.keysPerSite)
      throw new Error(`a site may have at most ${LIMITS.keysPerSite} keys`);
    await store.put(`data/${slug}/${key}.json`, body, "application/json");
  }

  // ---------------------------------------------------------------- MCP
  async function callTool(user, name, a = {}) {
    try {
      switch (name) {
        case "guide":
          return text(GUIDE);
        case "list_sites": {
          const sites = await listSites();
          return text(
            sites.length
              ? sites
                  .map(
                    (s) =>
                      `${s.slug}: ${s.title} (owner ${s.owner.split("@")[0]}) ${origin}/${s.slug}/`
                  )
                  .join("\n")
              : "No sites yet."
          );
        }
        case "get_site": {
          const meta = await requireSite(a.slug);
          const files = (await store.list(`sites/${a.slug}/`)).map((k) =>
            k.key.slice(`sites/${a.slug}/`.length)
          );
          return text(
            JSON.stringify(
              { ...meta, url: `${origin}/${a.slug}/`, fileList: files },
              null,
              2
            )
          );
        }
        case "read_file": {
          await requireSite(a.slug);
          checkPath(a.path);
          const o = await store.get(`sites/${a.slug}/${a.path}`);
          if (!o) return text(`no file ${a.path}`, true);
          return isText(mimeOf(a.path))
            ? text(o.body.toString("utf8"))
            : text(`${a.path} is binary (${o.body.length} bytes)`, true);
        }
        case "deploy_site": {
          const meta = await deploySite(user, a);
          return text(
            `Deployed ${meta.files} files. Live at ${origin}/${meta.slug}/`
          );
        }
        case "delete_site":
          return text(await deleteSite(user, a));
        case "list_data":
          return text(JSON.stringify(await listData(a.slug)));
        case "read_data": {
          const v = await readData(a.slug, a.key);
          return v === undefined
            ? text("no such key", true)
            : text(JSON.stringify(v, null, 2));
        }
        case "write_data": {
          const meta = await requireSite(a.slug);
          if (meta.owner !== user)
            throw new Error("only the owner can write data from here");
          await writeData(a.slug, a.key, a.value);
          log("write_data", user, a.slug, { key: a.key });
          return text("ok");
        }
        default:
          return text(`unknown tool ${name}`, true);
      }
    } catch (e) {
      return text(e.message, true);
    }
  }

  const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26"];
  async function rpc(user, msg) {
    const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
    const fail = (code, message) => ({
      jsonrpc: "2.0",
      id: msg.id ?? null,
      error: { code, message },
    });
    if (msg.id === undefined) return null; // a notification
    switch (msg.method) {
      case "initialize": {
        const want = msg.params?.protocolVersion;
        return reply({
          protocolVersion: SUPPORTED.includes(want) ? want : SUPPORTED[0],
          capabilities: { tools: {} },
          serverInfo: { name: "fam", version: "1.0.0" },
          instructions:
            "Call the guide tool first. It explains how fam sites are built, stored and deployed.",
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: TOOLS });
      case "tools/call":
        return reply(
          await callTool(user, msg.params?.name, msg.params?.arguments)
        );
      default:
        return fail(-32601, `method not found: ${msg.method}`);
    }
  }

  async function mcp(event, method) {
    const user = bearerUser(event);
    if (!user || !(await isAllowed(user)))
      return respond(
        401,
        {
          "www-authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
          "content-type": "application/json",
        },
        JSON.stringify({ error: "unauthorized" })
      );
    if (method !== "POST") return respond(405, { allow: "POST" }, "");
    let body;
    try {
      body = JSON.parse(bodyText(event));
    } catch {
      return json(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "parse error" },
      });
    }
    const isMsg = (m) => m && typeof m === "object" && !Array.isArray(m);
    const batch = Array.isArray(body);
    if (
      batch
        ? body.length === 0 || body.length > MAX_BATCH || !body.every(isMsg)
        : !isMsg(body)
    )
      return json(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "invalid request" },
      });
    const out = batch
      ? (await Promise.all(body.map((m) => rpc(user, m)))).filter(Boolean)
      : await rpc(user, body);
    if (out === null || (Array.isArray(out) && out.length === 0))
      return respond(202, {}, "");
    return json(200, out);
  }

  // ---------------------------------------------------------------- OAuth (so Claude's connector can sign in)
  const oauthError = (status, error, description) =>
    json(status, { error, error_description: description });

  function metadata(path) {
    if (path.startsWith("/.well-known/oauth-protected-resource"))
      return json(200, {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        scopes_supported: ["fam"],
      });
    return json(200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["fam", "offline_access"],
    });
  }

  function register(event) {
    let req;
    try {
      req = JSON.parse(bodyText(event));
    } catch {
      return oauthError(400, "invalid_client_metadata", "body must be JSON");
    }
    const uris = req.redirect_uris;
    if (
      !Array.isArray(uris) ||
      uris.length === 0 ||
      !uris.every((u) => redirectAllowed(u))
    )
      return oauthError(
        400,
        "invalid_redirect_uri",
        "redirect_uri is not allowed"
      );
    // Stateless: the client id carries its redirect URIs, signed, so nothing is stored.
    const clientId = sign(
      { typ: "client", uris, exp: secs() + 365 * 24 * 3600 },
      oauthKey
    );
    return json(201, {
      client_id: clientId,
      client_name: String(req.client_name || "client").slice(0, 80),
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  }

  function clientOf(clientId) {
    const p = verify(clientId, oauthKey, { now: now() });
    return p && p.typ === "client" ? p : null;
  }

  function authorizeParams(q) {
    const client = clientOf(q.client_id);
    if (!client || !redirectAllowed(q.redirect_uri, client.uris))
      return { fatal: "Unknown client or redirect address." };
    const bounce = (error) => ({
      bounce: `${q.redirect_uri}${q.redirect_uri.includes("?") ? "&" : "?"}error=${error}${q.state ? `&state=${encodeURIComponent(q.state)}` : ""}`,
    });
    if (q.response_type !== "code") return bounce("unsupported_response_type");
    if (q.code_challenge_method !== "S256" || !q.code_challenge)
      return bounce("invalid_request");
    return { client };
  }

  async function authorize(event, method) {
    // Hosted sites share this origin, so refuse anything that is not a real page navigation (a site's own
    // fetch() could otherwise read the consent page and approve on the user's behalf).
    const dest = event.headers?.["sec-fetch-dest"];
    const site = event.headers?.["sec-fetch-site"];
    // Fail closed: every browser that can run the connector sends these headers.
    if (dest !== "document" || (method === "POST" && site !== "same-origin"))
      return html(
        403,
        page("Cannot continue", "<p>Start again from Claude.</p>")
      );
    const user = currentUser(event);
    const query = Object.fromEntries(
      new URLSearchParams(event.rawQueryString || "")
    );
    const q =
      method === "POST"
        ? Object.fromEntries(new URLSearchParams(bodyText(event)))
        : query;
    if (!user) {
      if (method === "POST") return redirect("/");
      return signIn(`/oauth/authorize?${event.rawQueryString || ""}`);
    }
    if (!(await isAllowed(user)))
      return html(
        403,
        page("No access", "<p>This account is not on the family list.</p>")
      );
    const check = authorizeParams(q);
    if (check.fatal)
      return html(
        400,
        page("Cannot continue", `<p>${escapeHtml(check.fatal)}</p>`)
      );
    if (check.bounce) return redirect(check.bounce);

    if (method === "GET") {
      const csrf = sign(
        { typ: "csrf", sub: user, exp: secs() + 600 },
        oauthKey
      );
      const fields = [
        "client_id",
        "redirect_uri",
        "state",
        "code_challenge",
        "code_challenge_method",
        "response_type",
      ]
        .map(
          (k) =>
            `<input type="hidden" name="${k}" value="${escapeHtml(q[k] || "")}">`
        )
        .join("");
      const host = new URL(q.redirect_uri).host;
      // COOP: a hosted site that opens this page in a popup gets no handle on it.
      const consent = html(
        200,
        page(
          "Connect Claude",
          `<p>Let <b>${escapeHtml(host)}</b> list, read and deploy fam sites as <b>${escapeHtml(user)}</b>?</p>
<form method="post" action="/oauth/authorize">${fields}<input type="hidden" name="csrf" value="${csrf}">
<button type="submit">Allow</button> <a href="${escapeHtml(origin)}/">Cancel</a></form>`
        )
      );
      consent.headers["cross-origin-opener-policy"] = "same-origin";
      return consent;
    }

    const c = verify(q.csrf, oauthKey, { now: now() });
    if (!c || c.typ !== "csrf" || c.sub !== user)
      return html(
        400,
        page(
          "Cannot continue",
          "<p>That page expired. Start again from Claude.</p>"
        )
      );
    const code = sign(
      {
        typ: "code",
        sub: user,
        cid: q.client_id,
        ru: q.redirect_uri,
        cc: q.code_challenge,
        exp: secs() + CODE_SECONDS,
      },
      oauthKey
    );
    const sep = q.redirect_uri.includes("?") ? "&" : "?";
    return redirect(
      `${q.redirect_uri}${sep}code=${encodeURIComponent(code)}${q.state ? `&state=${encodeURIComponent(q.state)}` : ""}`
    );
  }

  const issue = (user, clientId) => ({
    access_token: sign(
      {
        typ: "access",
        aud: "mcp",
        sub: user,
        exp: secs() + ACCESS_TOKEN_SECONDS,
      },
      oauthKey
    ),
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: sign(
      {
        typ: "refresh",
        sub: user,
        cid: clientId,
        jti: randomToken(8),
        exp: secs() + REFRESH_TOKEN_SECONDS,
      },
      oauthKey
    ),
    scope: "fam",
  });

  async function token(event) {
    const type = event.headers?.["content-type"] || "";
    let q;
    try {
      q = type.includes("json")
        ? JSON.parse(bodyText(event))
        : Object.fromEntries(new URLSearchParams(bodyText(event)));
    } catch {
      return oauthError(400, "invalid_request", "unreadable body");
    }
    if (q.grant_type === "authorization_code") {
      const c = verify(q.code, oauthKey, { now: now() });
      if (
        !c ||
        c.typ !== "code" ||
        c.cid !== q.client_id ||
        c.ru !== q.redirect_uri ||
        typeof q.code_verifier !== "string" ||
        pkceChallenge(q.code_verifier) !== c.cc
      )
        return oauthError(400, "invalid_grant", "code is invalid or expired");
      if (!(await isAllowed(c.sub)))
        return oauthError(400, "invalid_grant", "access removed");
      return json(200, issue(c.sub, c.cid));
    }
    if (q.grant_type === "refresh_token") {
      const r = verify(q.refresh_token, oauthKey, { now: now() });
      if (!r || r.typ !== "refresh" || (q.client_id && r.cid !== q.client_id))
        return oauthError(
          400,
          "invalid_grant",
          "refresh token is invalid or expired"
        );
      // Re-checked on every refresh, so removing someone from the list cuts them off within an hour.
      if (!(await isAllowed(r.sub)))
        return oauthError(400, "invalid_grant", "access removed");
      return json(200, issue(r.sub, r.cid));
    }
    return oauthError(
      400,
      "unsupported_grant_type",
      "use authorization_code or refresh_token"
    );
  }

  // ---------------------------------------------------------------- pages
  const page = (title, body) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;color:#1f2933}a{color:#0b6e4f}.card{border:1px solid #d0d7de;border-radius:10px;padding:1rem;margin:.75rem 0}.card h2{margin:.1rem 0}.muted{color:#616e7c;font-size:.9rem}code{background:#f0f3f5;padding:.1rem .3rem;border-radius:4px}button{font:inherit;padding:.4rem 1rem;border-radius:8px;border:1px solid #0b6e4f;background:#0b6e4f;color:#fff;cursor:pointer}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;

  async function dashboard(user) {
    const sites = await listSites();
    const cards = sites.length
      ? sites
          .map(
            (s) =>
              `<div class="card"><h2><a href="/${escapeHtml(s.slug)}/">${escapeHtml(s.title)}</a></h2><div>${escapeHtml(s.description)}</div><div class="muted">/${escapeHtml(s.slug)}/ · by ${escapeHtml(s.owner.split("@")[0])} · updated ${new Date(s.updated * 1000).toISOString().slice(0, 10)}</div></div>`
          )
          .join("")
      : "<p>No sites yet. Ask Claude to build one!</p>";
    const home = html(
      200,
      page(
        "Family sandbox",
        `<p class="muted">Signed in as ${escapeHtml(user)}</p>${cards}
<div class="card"><h2>Build your own</h2><p>Connect Claude Desktop to this site, then tell Claude what you want to make. <a href="/connect">Step-by-step instructions</a></p><p>Connector address: <code>${escapeHtml(origin)}/mcp</code></p></div>
<script>${HOME_SCROLL_SCRIPT}</script>`
      )
    );
    home.headers["content-security-policy"] =
      `${pageCsp}; script-src ${HOME_SCROLL_HASH}`;
    return home;
  }

  function connectPage() {
    const url = escapeHtml(`${origin}/mcp`);
    return html(
      200,
      page(
        "Connect Claude Desktop",
        `<p>This lets Claude build and publish small websites for you here. You only do this once.</p>
<div class="card"><h2>1. Add the connector</h2><ol>
<li>Open Claude Desktop.</li>
<li>Select <b>Plugins</b>, then open the <b>Add</b> dropdown and choose <b>Add custom connector</b>.</li>
<li>Name: <code>Family sandbox</code></li>
<li>Remote MCP server URL: <code>${url}</code></li>
<li>Leave the sign-in settings as they are: the sign-in method is <b>OAuth</b> (detected) and the client is <b>DCR</b> (dynamic client registration). There is no client ID, secret or extra header to fill in.</li>
<li>Click <b>Add</b>.</li></ol>
<p class="muted">If you do not see an add option, your plan may only let an owner or admin add connectors. Ask them to add it, or ask Charlie.</p></div>
<div class="card"><h2>2. Sign in</h2><ol>
<li>Click <b>Connect</b> next to Family sandbox. Your browser opens.</li>
<li>Sign in with the Google account that Charlie added (the one this page knows you by).</li>
<li>Click <b>Allow</b> on the consent page, then return to Claude Desktop.</li></ol></div>
<div class="card"><h2>3. Build something</h2><ol>
<li>Start a new chat and make sure <b>Family sandbox</b> is switched on in the connectors menu.</li>
<li>Ask for what you want, for example: <i>"Make me a recipe box page where I can add and search recipes, and publish it on the family sandbox."</i></li>
<li>Claude gives you the address, which looks like <code>${escapeHtml(origin)}/your-site/</code>. Everyone on the family list can open it after signing in.</li>
<li>To change it, just ask Claude, for example <i>"add a photo of the dish to each recipe"</i>.</li></ol></div>
<div class="card"><h2>Good to know</h2><ul>
<li>Sites are small and simple: plain web pages. Pages can save data on the server, so lists and notes stay put.</li>
<li>Everyone signed in can see your sites and their saved data, so do not put secrets or passwords in them.</li>
<li>You can ask Claude to list your sites, change them or delete them.</li>
<li>If the connector stops working, remove it and add it again.</li></ul></div>
<p><a href="/">Back to the dashboard</a></p>`
      )
    );
  }

  async function serveSite(slug, rest, dest) {
    const meta = await readMeta(slug);
    if (!meta)
      return html(
        404,
        page(
          "Not found",
          `<p>There is no site called ${escapeHtml(slug)}.</p><p><a href="/">Back to the dashboard</a></p>`
        )
      );
    let rel = rest || "index.html";
    if (rel.endsWith("/")) rel += "index.html";
    let obj = await store.get(`sites/${slug}/${rel}`);
    // Single-page apps: an unknown path without an extension is a client-side route.
    if (!obj && !rel.split("/").pop().includes(".")) {
      rel = "index.html";
      obj = await store.get(`sites/${slug}/index.html`);
    }
    if (!obj)
      return respond(404, { "content-type": "text/plain" }, "not found");
    const type = mimeOf(rel);
    const headers = {
      "content-type": type,
      "cache-control": "no-cache",
      "content-security-policy": SITE_CSP,
    };
    // Pages opened by a person get the Back button; HTML a site fetches for itself is left as stored.
    const isPage =
      type.startsWith("text/html") && (!dest || dest === "document");
    return isText(type)
      ? respond(
          200,
          headers,
          obj.body.toString("utf8") + (isPage ? BACK_BUTTON : "")
        )
      : {
          ...respond(200, headers, obj.body.toString("base64")),
          isBase64Encoded: true,
        };
  }

  // ---------------------------------------------------------------- data API (browser, cookie auth)
  async function dataApi(user, event, method, parts) {
    const [slug, key] = parts;
    try {
      if (method !== "GET") {
        // Same-origin pages only: refuse cross-site requests and non-JSON bodies (which force a preflight).
        const site = event.headers?.["sec-fetch-site"];
        if (site && !["same-origin", "none"].includes(site))
          return json(403, { error: "cross-site writes are not allowed" });
        if (
          method === "PUT" &&
          !(event.headers?.["content-type"] || "").includes("application/json")
        )
          return json(415, { error: "send content-type: application/json" });
      }
      if (!key) {
        if (method !== "GET") return json(405, { error: "method not allowed" });
        return json(200, await listData(slug));
      }
      if (method === "GET") {
        const v = await readData(slug, key);
        return v === undefined
          ? json(404, { error: "no such key" })
          : json(200, v);
      }
      if (method === "PUT") {
        let value;
        try {
          value = JSON.parse(bodyText(event));
        } catch {
          return json(400, { error: "body must be JSON" });
        }
        await writeData(slug, key, value);
        log("put_data", user, slug, { key });
        return json(200, { ok: true });
      }
      if (method === "DELETE") {
        await requireSite(slug);
        checkKey(key);
        await store.delete(`data/${slug}/${key}.json`);
        log("delete_data", user, slug, { key });
        return json(200, { ok: true });
      }
      return json(405, { error: "method not allowed" });
    } catch (e) {
      return json(400, { error: e.message });
    }
  }

  // ---------------------------------------------------------------- entry point
  function bodyText(event) {
    if (!event.body) return "";
    return event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;
  }

  async function handle(event) {
    const method = event.requestContext?.http?.method || "GET";
    const path = event.rawPath || "/";

    // Public: discovery, registration, token exchange, the sign-in hand-off.
    if (path.startsWith("/.well-known/oauth-")) return metadata(path);
    if (path === "/oauth/register" && method === "POST") return register(event);
    if (path === "/oauth/token" && method === "POST") return token(event);
    if (path === "/mcp") return mcp(event, method);

    if (path === "/_auth/callback") {
      const t = new URLSearchParams(event.rawQueryString || "").get("t");
      const p = verify(t, secret, { aud: APP, now: now() });
      // Only a hand-off token is accepted here (each token type has one place it works).
      if (!p || p.typ !== "handoff") return redirect("/");
      const session = sign(
        { typ: "session", aud: APP, sub: p.sub, exp: secs() + SESSION_SECONDS },
        secret
      );
      return redirect(safePath(p.ret), [
        cookie(COOKIE, session, { maxAge: SESSION_SECONDS }),
      ]);
    }

    if (path === "/oauth/authorize" && ["GET", "POST"].includes(method))
      return authorize(event, method);

    // Everything below needs the browser sign-in and a place on the family list.
    const user = currentUser(event);
    if (!user) {
      // Pages call the data API with fetch(): answer with a status they can act on, not a redirect to another site.
      if (path.startsWith("/api/")) return json(401, { error: "signed out" });
      return signIn(
        path + (event.rawQueryString ? `?${event.rawQueryString}` : "")
      );
    }
    if (!(await isAllowed(user)))
      return html(
        403,
        page(
          "No access",
          "<p>This account is not on the family list. Ask Charlie.</p>"
        )
      );

    if (path === "/") return dashboard(user);
    if (path === "/connect") return connectPage();
    const parts = path.split("/").slice(1);
    if (parts[0] === "api" && parts[1] === "data")
      return dataApi(user, event, method, parts.slice(2));
    if (parts[0] === "api") return json(404, { error: "not found" });
    if (method !== "GET" && method !== "HEAD")
      return respond(405, { allow: "GET, HEAD" }, "");

    const slug = parts[0];
    if (!isSlug(slug) || RESERVED_SLUGS.has(slug))
      return html(
        404,
        page("Not found", '<p><a href="/">Back to the dashboard</a></p>')
      );
    if (parts.length === 1) return redirect(`/${slug}/`);
    return serveSite(
      slug,
      parts.slice(1).join("/"),
      event.headers?.["sec-fetch-dest"]
    );
  }

  return { handle };
}
