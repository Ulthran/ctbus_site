import test from "node:test";
import assert from "node:assert/strict";
import { setup, connect, tool, ORIGIN } from "./helpers.mjs";
import { sign, pageCsp } from "../lambda/lib.mjs";
import { createHash } from "node:crypto";
import { SITE_CSP, redirectAllowed } from "../lambda/app.mjs";
import { BACK_BUTTON } from "../lambda/back.mjs";

const files = (extra = []) => [
  { path: "index.html", content: "<h1>Hi</h1><script src=app.js></script>" },
  { path: "app.js", content: "console.log(1)" },
  ...extra,
];

test("browser access needs the family sign-in", async () => {
  const env = setup();
  const anon = await env.call("GET", "/");
  assert.equal(anon.statusCode, 302);
  assert.match(
    anon.headers.location,
    /^https:\/\/auth\.test\/login\?app=fam&return=%2F$/
  );
  const stranger = await env.call("GET", "/", {
    cookie: env.gate("stranger@example.com"),
  });
  assert.equal(stranger.statusCode, 403);
  const ok = await env.call("GET", "/", {
    cookie: env.gate("mom@example.com"),
  });
  assert.equal(ok.statusCode, 200);
  assert.match(ok.body, /Family sandbox/);
  assert.match(ok.body, new RegExp(`${ORIGIN}/mcp`));
});

test("the connect page needs sign-in, shows the connector address and is not a site name", async () => {
  const env = setup();
  const anon = await env.call("GET", "/connect");
  assert.equal(anon.statusCode, 302);
  const stranger = await env.call("GET", "/connect", {
    cookie: env.gate("stranger@example.com"),
  });
  assert.equal(stranger.statusCode, 403);
  const ok = await env.call("GET", "/connect", {
    cookie: env.gate("mom@example.com"),
  });
  assert.equal(ok.statusCode, 200);
  assert.match(ok.body, /Add custom connector/);
  assert.match(ok.body, new RegExp(`${ORIGIN}/mcp`));
  const home = await env.call("GET", "/", {
    cookie: env.gate("mom@example.com"),
  });
  assert.match(home.body, /href="\/connect"/);
});

test("the sign-in hand-off sets a host-only gate cookie", async () => {
  const env = setup();
  const t = env.handoff("mom@example.com", "/grocery/");
  const r = await env.call("GET", "/_auth/callback", {
    query: `t=${encodeURIComponent(t)}`,
  });
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, "/grocery/");
  assert.match(r.cookies[0], /^__Host-gate=.*HttpOnly.*Secure.*SameSite=Lax/);
  assert.doesNotMatch(r.cookies[0], /Domain=/);
  const bad = await env.call("GET", "/_auth/callback", {
    query: "t=forged.token",
  });
  assert.equal(bad.headers.location, "/");
});

test("MCP: 401 points at the protected resource metadata", async () => {
  const env = setup();
  const r = await env.call("POST", "/mcp", {
    body: { jsonrpc: "2.0", id: 1, method: "ping" },
  });
  assert.equal(r.statusCode, 401);
  assert.equal(
    r.headers["www-authenticate"],
    `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`
  );
  const meta = JSON.parse(
    (await env.call("GET", "/.well-known/oauth-protected-resource")).body
  );
  assert.equal(meta.resource, `${ORIGIN}/mcp`);
  assert.deepEqual(meta.authorization_servers, [ORIGIN]);
  const as = JSON.parse(
    (await env.call("GET", "/.well-known/oauth-authorization-server")).body
  );
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.ok(as.registration_endpoint);
});

test("connector sign-in: register, consent, token (PKCE), refresh", async () => {
  const env = setup();
  const c = await connect(env);
  assert.equal(c.tokenResponse.statusCode, 200);
  assert.equal(c.tokens.token_type, "Bearer");
  assert.match(c.consent.body, /claude\.ai/);
  assert.match(c.approved.headers.location, /state=xyz/);
  const init = await env.call("POST", "/mcp", {
    headers: { authorization: `Bearer ${c.tokens.access_token}` },
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18" },
    },
  });
  assert.equal(JSON.parse(init.body).result.protocolVersion, "2025-06-18");
  const refreshed = await env.call("POST", "/oauth/token", {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(c.tokens.refresh_token)}&client_id=${encodeURIComponent(c.client.client_id)}`,
  });
  assert.equal(refreshed.statusCode, 200);
  // The access token expires after an hour.
  env.clock.advance(3601);
  const late = await env.call("POST", "/mcp", {
    headers: { authorization: `Bearer ${c.tokens.access_token}` },
    body: { jsonrpc: "2.0", id: 1, method: "ping" },
  });
  assert.equal(late.statusCode, 401);
});

test("connector sign-in rejects bad PKCE, reused-elsewhere codes and foreign redirects", async () => {
  const env = setup();
  const c = await connect(env);
  const post = (body) =>
    env.call("POST", "/oauth/token", {
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  const base = {
    grant_type: "authorization_code",
    code: c.code,
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    client_id: c.client.client_id,
  };
  assert.equal(
    JSON.parse(
      (await post({ ...base, code_verifier: "wrong".repeat(10) })).body
    ).error,
    "invalid_grant"
  );
  assert.equal(
    JSON.parse(
      (
        await post({
          ...base,
          code_verifier: c.verifier,
          redirect_uri: "https://evil.example/cb",
        })
      ).body
    ).error,
    "invalid_grant"
  );
  env.clock.advance(61);
  assert.equal(
    JSON.parse((await post({ ...base, code_verifier: c.verifier })).body).error,
    "invalid_grant"
  );

  const reg = await env.call("POST", "/oauth/register", {
    body: { redirect_uris: ["https://evil.example/cb"] },
  });
  assert.equal(reg.statusCode, 400);
  assert.ok(redirectAllowed("http://localhost:3118/callback"));
  assert.ok(!redirectAllowed("http://evil.example/callback"));
  assert.ok(!redirectAllowed("javascript:alert(1)"));
});

test("authorize needs the browser sign-in, then explicit consent", async () => {
  const env = setup();
  const reg = JSON.parse(
    (
      await env.call("POST", "/oauth/register", {
        body: { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] },
      })
    ).body
  );
  const query = `response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&code_challenge=abc&code_challenge_method=S256`;
  const anon = await env.call("GET", "/oauth/authorize", { query });
  assert.match(
    anon.headers.location,
    /^https:\/\/auth\.test\/login\?app=fam&return=/
  );
  // A POST without the consent token never issues a code.
  const forged = await env.call("POST", "/oauth/authorize", {
    cookie: env.gate("mom@example.com"),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: query,
  });
  assert.equal(forged.statusCode, 400);
});

test("someone removed from the list loses the connector within the hour", async () => {
  const allowed = ["mom@example.com"];
  const env = setup({ allowed });
  const c = await connect(env);
  allowed.length = 0;
  const r = await env.call("POST", "/mcp", {
    headers: { authorization: `Bearer ${c.tokens.access_token}` },
    body: { jsonrpc: "2.0", id: 1, method: "ping" },
  });
  assert.equal(r.statusCode, 401);
  const refresh = await env.call("POST", "/oauth/token", {
    headers: { "content-type": "application/json" },
    body: {
      grant_type: "refresh_token",
      refresh_token: c.tokens.refresh_token,
    },
  });
  assert.equal(JSON.parse(refresh.body).error, "invalid_grant");
});

test("deploy a site over MCP, then open it in the browser", async () => {
  const env = setup();
  const { tokens } = await connect(env);
  const a = tokens.access_token;
  const guide = await tool(env, a, "guide");
  assert.match(guide.text, /RELATIVE paths/);
  const d = await tool(env, a, "deploy_site", {
    slug: "grocery",
    title: "Groceries",
    description: "Shared list",
    files: files(),
  });
  assert.match(d.text, /fam\.test\/grocery\//);

  const cookie = env.gate("kid@example.com");
  const redirectToSlash = await env.call("GET", "/grocery", { cookie });
  assert.equal(redirectToSlash.headers.location, "/grocery/");
  const index = await env.call("GET", "/grocery/", { cookie });
  assert.equal(index.statusCode, 200);
  assert.match(index.body, /<h1>Hi/);
  assert.equal(index.headers["content-security-policy"], SITE_CSP);
  assert.match(SITE_CSP, /connect-src 'self'/);
  assert.match(SITE_CSP, /cdn\.tailwindcss\.com/);
  const js = await env.call("GET", "/grocery/app.js", { cookie });
  assert.match(js.headers["content-type"], /javascript/);
  // single-page app route falls back to index.html; a missing asset does not
  assert.match(
    (await env.call("GET", "/grocery/some/route", { cookie })).body,
    /<h1>Hi/
  );
  assert.equal(
    (await env.call("GET", "/grocery/missing.png", { cookie })).statusCode,
    404
  );
  assert.equal(
    (await env.call("GET", "/grocery/_site.json", { cookie })).statusCode,
    404
  );
  assert.match((await env.call("GET", "/", { cookie })).body, /Groceries/);

  const list = await tool(env, a, "list_sites");
  assert.match(list.text, /grocery: Groceries \(owner mom\)/);
  const read = await tool(env, a, "read_file", {
    slug: "grocery",
    path: "app.js",
  });
  assert.equal(read.text, "console.log(1)");
});

test("redeploy replaces files; binary files round-trip", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "pics",
    title: "Pics",
    files: files([
      {
        path: "img/a.png",
        content: Buffer.from([1, 2, 3]).toString("base64"),
        encoding: "base64",
      },
    ]),
  });
  const png = await env.call("GET", "/pics/img/a.png", {
    cookie: env.gate("mom@example.com"),
  });
  assert.equal(png.isBase64Encoded, true);
  assert.deepEqual([...Buffer.from(png.body, "base64")], [1, 2, 3]);
  await tool(env, a, "deploy_site", {
    slug: "pics",
    title: "Pics 2",
    files: [{ path: "index.html", content: "<p>v2</p>" }],
  });
  const info = JSON.parse(
    (await tool(env, a, "get_site", { slug: "pics" })).text
  );
  assert.deepEqual(info.fileList, ["index.html"]);
  assert.equal(info.title, "Pics 2");
});

test("only the owner can change or delete a site", async () => {
  const env = setup();
  const mom = (await connect(env, "mom@example.com")).tokens.access_token;
  const kid = (await connect(env, "kid@example.com")).tokens.access_token;
  await tool(env, mom, "deploy_site", {
    slug: "plan",
    title: "Plan",
    files: files(),
  });
  const hijack = await tool(env, kid, "deploy_site", {
    slug: "plan",
    title: "Mine",
    files: files(),
  });
  assert.equal(hijack.isError, true);
  assert.match(hijack.text, /belongs to mom/);
  assert.equal(
    (await tool(env, kid, "delete_site", { slug: "plan" })).isError,
    true
  );
  assert.equal(
    (await tool(env, kid, "get_site", { slug: "plan" })).isError,
    false
  );
  assert.match(
    (await tool(env, mom, "delete_site", { slug: "plan", delete_data: true }))
      .text,
    /deleted plan/
  );
  assert.equal(
    (await env.call("GET", "/plan/", { cookie: env.gate("mom@example.com") }))
      .statusCode,
    404
  );
});

test("bad slugs, paths and sizes are rejected", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  for (const slug of [
    "api",
    "mcp",
    "Bad Slug",
    "-x",
    "x".repeat(41),
    "a/b",
    "..",
  ])
    assert.equal(
      (await tool(env, a, "deploy_site", { slug, title: "t", files: files() }))
        .isError,
      true,
      slug
    );
  for (const path of ["../x", "/abs", "a//b", "a/../b", "a b.html", "dir/"])
    assert.equal(
      (
        await tool(env, a, "deploy_site", {
          slug: "ok",
          title: "t",
          files: files([{ path, content: "x" }]),
        })
      ).isError,
      true,
      path
    );
  assert.equal(
    (
      await tool(env, a, "deploy_site", {
        slug: "ok",
        title: "t",
        files: [{ path: "app.js", content: "x" }],
      })
    ).isError,
    true
  ); // no index.html
  const big = "x".repeat(5 * 1024 * 1024);
  assert.match(
    (
      await tool(env, a, "deploy_site", {
        slug: "ok",
        title: "t",
        files: files([{ path: "big.txt", content: big }]),
      })
    ).text,
    /too large/
  );
});

test("data API: per-site JSON, same-origin writes only", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "notes",
    title: "Notes",
    files: files(),
  });
  const cookie = env.gate("kid@example.com");
  const put = (
    key,
    value,
    headers = {
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    }
  ) =>
    env.call("PUT", `/api/data/notes/${key}`, { cookie, headers, body: value });
  assert.equal((await put("list", [1, 2])).statusCode, 200);
  assert.deepEqual(
    JSON.parse(
      (await env.call("GET", "/api/data/notes/list", { cookie })).body
    ),
    [1, 2]
  );
  assert.deepEqual(
    JSON.parse((await env.call("GET", "/api/data/notes", { cookie })).body),
    ["list"]
  );
  assert.equal(
    (await env.call("GET", "/api/data/notes/none", { cookie })).statusCode,
    404
  );
  assert.equal(
    (
      await put("x", 1, {
        "content-type": "application/json",
        "sec-fetch-site": "cross-site",
      })
    ).statusCode,
    403
  );
  assert.equal(
    (await put("x", 1, { "content-type": "text/plain" })).statusCode,
    415
  );
  assert.equal((await put("Bad Key", 1)).statusCode, 400);
  assert.equal((await put("big", "y".repeat(300 * 1024))).statusCode, 400);
  assert.equal(
    (
      await env.call("PUT", "/api/data/ghost/k", {
        cookie,
        headers: { "content-type": "application/json" },
        body: 1,
      })
    ).statusCode,
    400
  );
  const signedOut = await env.call("GET", "/api/data/notes/list");
  assert.equal(signedOut.statusCode, 401); // a JSON status the page can act on, not a redirect
  assert.equal(JSON.parse(signedOut.body).error, "signed out");
  assert.equal(
    (
      await env.call("DELETE", "/api/data/notes/list", {
        cookie,
        headers: { "sec-fetch-site": "same-origin" },
      })
    ).statusCode,
    200
  );
  // data survives a redeploy
  await put("keep", { a: 1 });
  await tool(env, a, "deploy_site", {
    slug: "notes",
    title: "Notes",
    files: files(),
  });
  assert.deepEqual(
    JSON.parse(
      (await env.call("GET", "/api/data/notes/keep", { cookie })).body
    ),
    { a: 1 }
  );
  // and the owner can seed it from Claude
  assert.equal(
    (
      await tool(env, a, "write_data", {
        slug: "notes",
        key: "seed",
        value: [1],
      })
    ).isError,
    false
  );
  assert.equal(
    (
      await tool(env, a, "read_data", { slug: "notes", key: "seed" })
    ).text.replace(/\s/g, ""),
    "[1]"
  );
});

test("a hosted page cannot read the consent page or approve on the user's behalf", async () => {
  const env = setup();
  const reg = JSON.parse(
    (
      await env.call("POST", "/oauth/register", {
        body: { redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] },
      })
    ).body
  );
  const query = `response_type=code&client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&code_challenge=abc&code_challenge_method=S256`;
  const cookie = env.gate("kid@example.com");
  // a real navigation works and the page opts out of sharing a browsing context
  const nav = await env.call("GET", "/oauth/authorize", {
    cookie,
    query,
    headers: { "sec-fetch-dest": "document" },
  });
  assert.equal(nav.statusCode, 200);
  assert.equal(nav.headers["cross-origin-opener-policy"], "same-origin");
  // fetch()/XHR from a page (any other destination) is refused, and so is a cross-site form post
  for (const dest of ["empty", "iframe"])
    assert.equal(
      (
        await env.call("GET", "/oauth/authorize", {
          cookie,
          query,
          headers: { "sec-fetch-dest": dest },
        })
      ).statusCode,
      403,
      dest
    );
  const post = await env.call("POST", "/oauth/authorize", {
    cookie,
    query,
    headers: {
      "sec-fetch-dest": "document",
      "sec-fetch-site": "cross-site",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: query,
  });
  assert.equal(post.statusCode, 403);
});

test("tokens are typed: each type is accepted only where it belongs", async () => {
  const env = setup();
  const cookieValue = env.gate("mom@example.com").split("=")[1];
  const r = await env.call("GET", "/_auth/callback", {
    query: `t=${encodeURIComponent(cookieValue)}`,
  });
  assert.equal(r.headers.location, "/");
  assert.equal(r.cookies.length, 0);
  const hand = env.handoff("mom@example.com");
  assert.equal(
    (await env.call("GET", "/", { cookie: `__Host-gate=${hand}` })).statusCode,
    302
  );
  // an untyped token (the old shape) is refused too
  const old = sign(
    { aud: "fam", sub: "mom@example.com", exp: env.clock.now() + 60 },
    "test-secret-test-secret-test-secret"
  );
  assert.equal(
    (await env.call("GET", "/", { cookie: `__Host-gate=${old}` })).statusCode,
    302
  );
});

test("the consent page needs a real navigation: missing Sec-Fetch headers are refused", async () => {
  const env = setup();
  const q = "response_type=code&client_id=x&redirect_uri=y";
  for (const headers of [
    { "sec-fetch-dest": "" },
    { "sec-fetch-dest": "empty" },
    { "sec-fetch-dest": "iframe" },
  ])
    assert.equal(
      (
        await env.call("GET", "/oauth/authorize", {
          cookie: env.gate("mom@example.com"),
          query: q,
          headers,
        })
      ).statusCode,
      403
    );
  assert.equal(
    (
      await env.call("POST", "/oauth/authorize", {
        cookie: env.gate("mom@example.com"),
        headers: { "sec-fetch-site": "", "sec-fetch-dest": "document" },
        body: "x=1",
      })
    ).statusCode,
    403
  );
});

test("MCP: batches are capped and every message is validated", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  const post = (body) =>
    env.call("POST", "/mcp", {
      headers: {
        authorization: `Bearer ${a}`,
        "content-type": "application/json",
      },
      body,
    });
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await post([ping, ping])).statusCode, 200);
  assert.equal((await post(Array(11).fill(ping))).statusCode, 400);
  assert.equal((await post([null])).statusCode, 400);
  assert.equal((await post(null)).statusCode, 400);
  assert.equal((await post([])).statusCode, 400);
});

test("a site can be larger than one call, but never above the site limits", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  const mb = (n) => "x".repeat(Math.floor(n * 1024 * 1024));
  const deploy = (extra) =>
    tool(env, a, "deploy_site", { slug: "big", title: "Big", ...extra });
  // a single call over ~3 MB is refused with a hint
  const over = await deploy({
    files: files([
      { path: "a.txt", content: mb(2) },
      { path: "b.txt", content: mb(1.5) },
    ]),
  });
  assert.equal(over.isError, true);
  assert.match(over.text, /several calls with keep_other_files/);
  // two calls build one site of ~5 MB
  assert.equal(
    (await deploy({ files: files([{ path: "a.txt", content: mb(2.5) }]) }))
      .isError,
    false
  );
  assert.equal(
    (
      await deploy({
        keep_other_files: true,
        files: [{ path: "b.txt", content: mb(2.5) }],
      })
    ).isError,
    false
  );
  // ...and the next chunk would push it past 8 MB
  await deploy({
    keep_other_files: true,
    files: [{ path: "c.txt", content: mb(2.5) }],
  });
  const full = await deploy({
    keep_other_files: true,
    files: [{ path: "d.txt", content: mb(1) }],
  });
  assert.equal(full.isError, true);
  assert.match(full.text, /site too large/);
  // a chunk without index.html is fine when an earlier call supplied it, and files are counted
  assert.match(
    (await tool(env, a, "get_site", { slug: "big" })).text,
    /"files": 5/
  );
  // a file over its own limit
  const huge = await tool(env, a, "deploy_site", {
    slug: "huge",
    title: "x",
    files: files([{ path: "h.txt", content: mb(3.2) }]),
  });
  assert.match(huge.text, /too large/);
});

test("a path like x/_site.json is an ordinary file and cannot duplicate a site in the list", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "one",
    title: "One",
    files: files([{ path: "x/_site.json", content: "{}" }]),
  });
  const list = (await tool(env, a, "list_sites")).text.split("\n");
  assert.equal(list.length, 1);
});

test("changes are written to the audit log with who did them", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "log",
    title: "L",
    files: files(),
  });
  await env.call("PUT", "/api/data/log/k", {
    cookie: env.gate("kid@example.com"),
    headers: { "content-type": "application/json" },
    body: { a: 1 },
  });
  await tool(env, a, "delete_site", { slug: "log", delete_data: true });
  assert.deepEqual(
    env.logs.map((l) => [l.event, l.user, l.slug]),
    [
      ["deploy", "mom@example.com", "log"],
      ["put_data", "kid@example.com", "log"],
      ["delete", "mom@example.com", "log"],
    ]
  );
});

test("a later deploy call keeps the site's description unless given a new one", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "d",
    title: "D",
    description: "keep me",
    files: files(),
  });
  await tool(env, a, "deploy_site", {
    slug: "d",
    title: "D",
    keep_other_files: true,
    files: [{ path: "more.txt", content: "x" }],
  });
  assert.match((await tool(env, a, "get_site", { slug: "d" })).text, /keep me/);
});

test("hosted pages get a Back button; other files are served as stored", async () => {
  const env = setup();
  const a = (await connect(env)).tokens.access_token;
  await tool(env, a, "deploy_site", {
    slug: "grocery",
    title: "Groceries",
    files: files([{ path: "sub/page.html", content: "<p>sub</p>" }]),
  });
  const cookie = env.gate("kid@example.com");
  for (const path of [
    "/grocery/",
    "/grocery/a/route",
    "/grocery/sub/page.html",
  ])
    assert.ok(
      (await env.call("GET", path, { cookie })).body.endsWith(BACK_BUTTON)
    );
  const fetched = await env.call("GET", "/grocery/sub/page.html", {
    cookie,
    headers: { "sec-fetch-dest": "empty" },
  });
  assert.equal(fetched.body, "<p>sub</p>");
  const js = await env.call("GET", "/grocery/app.js", { cookie });
  assert.equal(js.body, "console.log(1)");
  const stored = await tool(env, a, "read_file", {
    slug: "grocery",
    path: "sub/page.html",
  });
  assert.equal(stored.text, "<p>sub</p>");
});

test("only the dashboard may run its scroll script, and only that one", async () => {
  const env = setup();
  const cookie = env.gate("mom@example.com");
  const home = await env.call("GET", "/", { cookie });
  const script = /<script>([\s\S]*?)<\/script>/.exec(home.body)[1];
  const hash = createHash("sha256").update(script).digest("base64");
  assert.equal(
    home.headers["content-security-policy"],
    `${pageCsp}; script-src 'sha256-${hash}'`
  );
  const connectPage = await env.call("GET", "/connect", { cookie });
  assert.equal(connectPage.headers["content-security-policy"], pageCsp);
});
