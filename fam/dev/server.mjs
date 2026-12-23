/* eslint-disable security/detect-non-literal-fs-filename --
   local dev tool: every path is built from storage keys the service has already validated. */

// Run the fam service locally with no AWS and no real sign-in:  node fam/dev/server.mjs  (http://localhost:8787)
// Storage is the folder fam/dev/.data; the sample sites are loaded on first start. Anyone is "dev@example.com"
// (or ?as=someone@example.com). The OAuth and MCP endpoints work for real, so you can point a client at /mcp.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../lambda/app.mjs";
import { sign } from "../lambda/lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, ".data");
const PORT = Number(process.env.PORT || 8787);
const ORIGIN = `http://localhost:${PORT}`;
const SECRET = "local-dev-secret-local-dev-secret-0000";
const file = (key) => path.join(dataDir, ...key.split("/"));

const store = {
  async get(key) {
    try {
      return { body: fs.readFileSync(file(key)) };
    } catch {
      return null;
    }
  },
  async put(key, body) {
    fs.mkdirSync(path.dirname(file(key)), { recursive: true });
    fs.writeFileSync(file(key), body);
  },
  async delete(key) {
    fs.rmSync(file(key), { force: true });
  },
  async list(prefix) {
    const out = [];
    const walk = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else
          out.push({
            key: path.relative(dataDir, p).split(path.sep).join("/"),
            size: fs.statSync(p).size,
          });
      }
    };
    walk(dataDir);
    return out.filter((o) => o.key.startsWith(prefix));
  },
};

const app = createApp({
  store,
  secret: SECRET,
  isAllowed: async () => true,
  origin: ORIGIN,
  authOrigin: ORIGIN + "/_dev-login",
});

function putSync(key, text) {
  fs.mkdirSync(path.dirname(file(key)), { recursive: true });
  fs.writeFileSync(file(key), text);
}

function seed() {
  const samples = path.join(here, "../samples");
  for (const slug of fs.readdirSync(samples)) {
    if (fs.existsSync(file(`sites/${slug}/_site.json`))) continue;
    const files = [];
    const walk = (dir, rel = "") => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(path.join(dir, e.name), `${rel}${e.name}/`);
        else
          files.push({
            path: rel + e.name,
            content: fs.readFileSync(path.join(dir, e.name), "utf8"),
          });
      }
    };
    walk(path.join(samples, slug));
    const meta = {
      slug,
      title: slug === "counter" ? "Pizza counter" : "Family notes",
      description:
        slug === "counter"
          ? "A counter everyone shares."
          : "A shared note list.",
      owner: "dev@example.com",
      created: 1,
      updated: Math.floor(Date.now() / 1000),
    };
    for (const f of files) putSync(`sites/${slug}/${f.path}`, f.content);
    putSync(`sites/${slug}/_site.json`, JSON.stringify(meta));
  }
}
seed();

async function serve(req, res) {
  const url = new URL(req.url, ORIGIN);
  // Stand-in for the auth service: /_dev-login/login?app=fam&return=/x signs in and bounces back.
  if (url.pathname === "/_dev-login/login") {
    const t = sign(
      {
        aud: "fam",
        sub: url.searchParams.get("as") || "dev@example.com",
        ret: url.searchParams.get("return") || "/",
        exp: Date.now() / 1000 + 60,
      },
      SECRET
    );
    res.writeHead(302, {
      location: `/_auth/callback?t=${encodeURIComponent(t)}`,
    });
    return res.end();
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await app.handle({
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: Object.fromEntries(
      Object.entries(req.headers).map(([k, v]) => [k, String(v)])
    ),
    requestContext: { http: { method: req.method } },
    body: chunks.length ? Buffer.concat(chunks).toString("utf8") : undefined,
  });
  const headers = { ...r.headers };
  if (r.cookies?.length)
    headers["set-cookie"] = r.cookies.map((c) => c.replace("; Secure", ""));
  res.writeHead(r.statusCode, headers);
  res.end(r.isBase64Encoded ? Buffer.from(r.body, "base64") : r.body);
}

http
  .createServer((req, res) => {
    serve(req, res).catch((e) => {
      console.error(e);
      res.writeHead(500);
      res.end("server error");
    });
  })
  .listen(PORT, () => console.log(`fam dev server on ${ORIGIN}`));
