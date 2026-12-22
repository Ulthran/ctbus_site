"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHandler, pickOrigin } = require("../lambda/index.js");

const json = (body, ok = true, status = 200) => ({
  ok,
  status,
  json: async () => body,
});

function makeDeps({ playlists, tokenOk = true, ssmParams } = {}) {
  const calls = { ssm: 0, fetch: [] };
  let clock = 1_000_000;
  const deps = {
    calls,
    advance: (ms) => (clock += ms),
    now: () => clock,
    ssm: {
      async getParameters() {
        calls.ssm++;
        return (
          ssmParams ?? [
            { Name: "/ctbus-site/spotify/client_id", Value: "id" },
            { Name: "/ctbus-site/spotify/client_secret", Value: "secret" },
            { Name: "/ctbus-site/spotify/refresh_token", Value: "refresh" },
          ]
        );
      },
    },
    failing: false,
    fetchFn: async (url) => {
      calls.fetch.push(url);
      if (deps.failing) return json({}, false, 500);
      if (url.includes("accounts.spotify.com")) {
        return tokenOk
          ? json({ access_token: "tok" })
          : json({ error: "invalid_client" }, false, 400);
      }
      return json({ items: playlists ?? [], next: null });
    },
  };
  return deps;
}

const pl = (name, extra = {}) => ({
  name,
  owner: { id: "charlie_bushman" },
  public: true,
  ...extra,
  external_urls: { spotify: `https://open.spotify.com/${name}` },
  images: [{}, {}, { url: "img" }],
});

test("only the explicit allow-list is reflected as CORS origin", () => {
  assert.equal(
    pickOrigin("https://www.charliebushman.com"),
    "https://www.charliebushman.com"
  );
  assert.equal(
    pickOrigin("https://dev.charliebushman.com"),
    "https://dev.charliebushman.com"
  );
  assert.equal(
    pickOrigin("https://dangling.charliebushman.com"),
    "https://charliebushman.com"
  );
  assert.equal(
    pickOrigin("https://evil.example"),
    "https://charliebushman.com"
  );
  assert.equal(pickOrigin(undefined), "https://charliebushman.com");
});

test("filters and sorts monthly playlists, newest first", async () => {
  const d = makeDeps({
    playlists: [pl("Jan '24"), pl("Other"), pl("Dec ‘24"), pl("Mar '25")],
  });
  const res = await createHandler(d)({ headers: {} });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    JSON.parse(res.body).map((p) => p.name),
    ["Mar '25", "Dec '24", "Jan '24"]
  );
  assert.match(res.headers["Cache-Control"], /max-age=300/);
});

test("accepts apostrophe variants and ignores private or foreign playlists", async () => {
  const d = makeDeps({
    playlists: [
      pl("Nov ’25"),
      pl("Dec ‘26"),
      pl("Oct '26", { public: false }),
      pl("Sep '26", { owner: { id: "someone_else" } }),
      pl("Foo '26"),
    ],
  });
  const res = await createHandler(d)({ headers: {} });
  assert.deepEqual(
    JSON.parse(res.body).map((p) => p.name),
    ["Dec '26", "Nov '25"]
  );
});

test("uses the refresh token grant and the /me/playlists endpoint", async () => {
  const bodies = [];
  const d = makeDeps({ playlists: [pl("Jan '24")] });
  const inner = d.fetchFn;
  d.fetchFn = async (url, init) => {
    bodies.push([url, init?.body]);
    return inner(url, init);
  };
  await createHandler(d)({});
  assert.match(bodies[0][1], /grant_type=refresh_token/);
  assert.match(bodies[0][1], /refresh_token=refresh/);
  assert.match(bodies[1][0], /\/v1\/me\/playlists/);
});

test("caches the result and the credentials", async () => {
  const d = makeDeps({ playlists: [pl("Jan '24")] });
  const h = createHandler(d);
  await h({});
  await h({});
  assert.equal(d.calls.ssm, 1);
  assert.equal(d.calls.fetch.length, 2); // one token + one page, second call served from cache
  d.advance(301_000);
  await h({});
  assert.equal(d.calls.fetch.length, 4);
});

test("a failed token request returns 502 and never calls the playlist API", async () => {
  const d = makeDeps({ tokenOk: false });
  const res = await createHandler(d)({});
  assert.equal(res.statusCode, 502);
  assert.equal(res.headers["Cache-Control"], "no-store");
  assert.ok(!d.calls.fetch.some((u) => u.includes("api.spotify.com")));
});

test("missing SSM parameters fail closed", async () => {
  const d = makeDeps({ ssmParams: [] });
  const res = await createHandler(d)({});
  assert.equal(res.statusCode, 502);
});

test("serves the last good result when Spotify starts failing", async () => {
  const d = makeDeps({ playlists: [pl("Jan '24")] });
  const h = createHandler(d);
  const first = await h({});
  d.failing = true;
  d.advance(301_000); // cache expired, upstream now failing
  const res = await h({});
  assert.equal(res.statusCode, 200);
  assert.equal(res.body, first.body);
  assert.equal(res.headers["Cache-Control"], "public, max-age=30");
});
