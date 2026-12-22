"use strict";

/* eslint-disable @shopify/prefer-module-scope-constants, compat/compat, n/no-missing-require, n/no-unsupported-features/node-builtins --
   Node 22 Lambda runtime: global fetch and the bundled AWS SDK v3 are available. The repo's .eslintrc.json
   disables these too, but Codacy does not apply it yet (#276). */

// Public, CORS-gated proxy for the monthly playlists shown on /music.
// Uses GET /me/playlists with the owner's refresh token: the older GET /users/{id}/playlists that
// client-credentials could call stopped returning playlists created after Oct 2025.
// Spotify client credentials live in SSM Parameter Store (SecureString, put by hand,
// never in Terraform or the Lambda environment):
//   aws ssm put-parameter --name /ctbus-site/spotify/client_id --type SecureString --value ...
//   aws ssm put-parameter --name /ctbus-site/spotify/client_secret --type SecureString --value ...
//   aws ssm put-parameter --name /ctbus-site/spotify/refresh_token --type SecureString --value ...

const PARAM_CLIENT_ID = "/ctbus-site/spotify/client_id";
const PARAM_CLIENT_SECRET = "/ctbus-site/spotify/client_secret";
// Long-lived refresh token for the owner (scopes: playlist-read-private, playlist-read-collaborative).
const PARAM_REFRESH_TOKEN = "/ctbus-site/spotify/refresh_token";
const OWNER_ID = "charlie_bushman";
const DEFAULT_ORIGIN = "https://charliebushman.com";
// Explicit allow-list: a dangling subdomain must not inherit access.
const ALLOWED_ORIGINS = new Set([
  DEFAULT_ORIGIN,
  "https://www.charliebushman.com",
  "https://dev.charliebushman.com",
]);
// Used for both the credentials and the playlist result (also the browser max-age).
const CACHE_SECONDS = 300;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
// "Nov '25", with any apostrophe variant Spotify or a keyboard may produce (' ‘ ’ ′ ´ `).
const MONTHLY = /^([A-Z][a-z]{2}) ?['‘’′´`]?(\d{2})$/;

function pickOrigin(origin) {
  return ALLOWED_ORIGINS.has(origin) ? origin : DEFAULT_ORIGIN;
}

function toResult(playlists) {
  const filtered = playlists
    // Only the owner's own, public playlists: visitors cannot open anything else.
    .filter((p) => p.owner?.id === OWNER_ID && p.public !== false)
    .map((p) => ({ p, m: MONTHLY.exec((p.name || "").trim()) }))
    .filter(({ m }) => m && MONTHS.includes(m[1]))
    .map(({ p, m }) => ({ ...p, name: `${m[1]} '${m[2]}` }));

  filtered.sort((a, b) => {
    const aYear = parseInt(a.name.slice(-2));
    const bYear = parseInt(b.name.slice(-2));
    if (aYear !== bYear) return bYear - aYear;
    return (
      MONTHS.indexOf(b.name.slice(0, 3)) - MONTHS.indexOf(a.name.slice(0, 3))
    );
  });

  return filtered.map((p) => ({
    name: p.name,
    url: p.external_urls?.spotify || "#",
    image: (p.images && p.images[2] && p.images[2].url) || "#",
  }));
}

function createHandler({ ssm, fetchFn, now }) {
  let creds = null; // { id, secret, at }
  let cached = null; // { body, at }

  async function getCredentials() {
    if (creds && now() - creds.at < CACHE_SECONDS * 1000) return creds;
    const params = await ssm.getParameters([
      PARAM_CLIENT_ID,
      PARAM_CLIENT_SECRET,
      PARAM_REFRESH_TOKEN,
    ]);
    const byName = Object.fromEntries(params.map((p) => [p.Name, p.Value]));
    if (
      !byName[PARAM_CLIENT_ID] ||
      !byName[PARAM_CLIENT_SECRET] ||
      !byName[PARAM_REFRESH_TOKEN]
    ) {
      throw new Error("Spotify credentials missing in SSM");
    }
    creds = {
      id: byName[PARAM_CLIENT_ID],
      secret: byName[PARAM_CLIENT_SECRET],
      refresh: byName[PARAM_REFRESH_TOKEN],
      at: now(),
    };
    return creds;
  }

  async function fetchPlaylists() {
    const { id, secret, refresh } = await getCredentials();
    const tokenRes = await fetchFn("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization:
          "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refresh,
      }).toString(),
    });
    if (!tokenRes.ok) {
      throw new Error(`Spotify token request failed: ${tokenRes.status}`);
    }
    const { access_token: token } = await tokenRes.json();
    if (!token) throw new Error("Spotify token response had no access_token");

    let url = "https://api.spotify.com/v1/me/playlists?limit=50";
    const playlists = [];
    while (url) {
      const res = await fetchFn(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        throw new Error(`Spotify playlists request failed: ${res.status}`);
      }
      const data = await res.json();
      playlists.push(...(data.items || []).filter(Boolean));
      url = data.next;
    }
    return JSON.stringify(toResult(playlists));
  }

  return async function handler(event) {
    const corsOrigin = pickOrigin(event?.headers?.origin);
    const headers = {
      "Access-Control-Allow-Origin": corsOrigin,
      Vary: "Origin",
      "Content-Type": "application/json",
    };
    const fresh = {
      ...headers,
      "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
    };

    if (cached && now() - cached.at < CACHE_SECONDS * 1000) {
      return { statusCode: 200, headers: fresh, body: cached.body };
    }

    try {
      const body = await fetchPlaylists();
      cached = { body, at: now() };
      return { statusCode: 200, headers: fresh, body };
    } catch (e) {
      console.error("Failed to fetch playlists", e);
      // Serve the last good result rather than a blank page, but only briefly.
      if (cached) {
        return {
          statusCode: 200,
          headers: { ...headers, "Cache-Control": "public, max-age=30" },
          body: cached.body,
        };
      }
      return {
        statusCode: 502,
        headers: { ...headers, "Cache-Control": "no-store" },
        body: JSON.stringify({ error: "Playlists are unavailable right now" }),
      };
    }
  };
}

exports.createHandler = createHandler;
exports.pickOrigin = pickOrigin;

// The AWS SDK v3 ships with the Lambda runtime; it is loaded lazily so tests do not need it.
function sdkSsm() {
  const { SSMClient, GetParametersCommand } = require("@aws-sdk/client-ssm");
  const client = new SSMClient({});
  return {
    async getParameters(names) {
      const out = await client.send(
        new GetParametersCommand({ Names: names, WithDecryption: true })
      );
      return out.Parameters || [];
    },
  };
}

let handler;
exports.handler = (event) => {
  handler ??= createHandler({
    ssm: sdkSsm(),
    fetchFn: (...args) => fetch(...args),
    now: () => Date.now(),
  });
  return handler(event);
};
