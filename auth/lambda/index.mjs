// auth.charliebushman.com: Google sign-in once, then a short-lived signed token per app.
//
//   GET /login?app=wh40k&return=/path   start (or reuse the SSO session)
//   GET /callback                      Google redirects here
//   GET /logout                        clear the SSO session
//   GET /                              who am I (plain text)
//
// A gated site's edge function sends people to /login, and receives them back at
// https://<app host>/_auth/callback?t=<60s token signed with that app's own secret>.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import {
  SSMClient,
  GetParametersByPathCommand,
  GetParameterCommand,
} from "@aws-sdk/client-ssm";
import {
  sign,
  verify,
  randomToken,
  pkceChallenge,
  parseCookies,
  cookie,
  safePath,
  mayAccess,
  escapeHtml,
  html,
  redirect,
} from "./lib.mjs";

const SSM_PREFIX = process.env.SSM_PREFIX || "/ctbus-auth"; // {prefix}/google_client_id, google_client_secret, session_secret, apps/<app>/secret
const TABLE = process.env.ACCESS_TABLE || "ctbus-auth-access";
const AUTH_ORIGIN =
  process.env.AUTH_ORIGIN || "https://auth.charliebushman.com";
const APPS = JSON.parse(process.env.APPS || "{}"); // { wh40k: { host: "wh40k.charliebushman.com" } }
const SESSION_DAYS = 14;
const HANDOFF_SECONDS = 60;
// "__Host-" makes browsers refuse a copy set from a sibling subdomain (hosted pages could otherwise plant one).
const SSO_COOKIE = "__Host-sso";
const configTtlMs = 5 * 60 * 1000; // a rotated secret is picked up within this long

const ssm = new SSMClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
let config;
let configExpires = 0;

async function load() {
  if (config && Date.now() < configExpires) return config;
  const get = async (n) =>
    (
      await ssm.send(
        new GetParameterCommand({
          Name: `${SSM_PREFIX}/${n}`,
          WithDecryption: true,
        })
      )
    ).Parameter.Value;
  const [clientId, clientSecret, sessionSecret] = await Promise.all([
    get("google_client_id"),
    get("google_client_secret"),
    get("session_secret"),
  ]);
  const appSecrets = {};
  const res = await ssm.send(
    new GetParametersByPathCommand({
      Path: `${SSM_PREFIX}/apps`,
      Recursive: true,
      WithDecryption: true,
    })
  );
  for (const p of res.Parameters || []) {
    const m = p.Name.match(/\/apps\/([^/]+)\/secret$/);
    if (m) appSecrets[m[1]] = p.Value;
  }
  config = { clientId, clientSecret, sessionSecret, appSecrets };
  configExpires = Date.now() + configTtlMs;
  return config;
}

const footer =
  '<p style="font-size:14px;margin-top:3rem"><a href="https://charliebushman.com/privacy">Privacy Policy</a> &middot; <a href="https://charliebushman.com/terms-of-service">Terms of Service</a></p>';
const document = (title, body) =>
  `<!doctype html><meta charset=utf-8><title>${title}</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto">${body}${footer}`;
// msg is HTML: escape anything that came from outside before putting it in.
const page = (status, title, msg, cookies = []) =>
  html(status, document(title, `<h1>${title}</h1><p>${msg}</p>`), cookies);
const signOutForm =
  '<form method="post" action="/logout"><button type="submit">Sign out</button></form>';

async function emailApps(email) {
  const r = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { email: email.toLowerCase() } })
  );
  return r.Item?.apps ? [...r.Item.apps] : [];
}

// Hand the browser back to the app with a one-minute token only that app's secret can verify.
async function handoff(cfg, email, app, ret, sessionCookies) {
  const apps = await emailApps(email);
  if (!mayAccess(apps, app)) return { denied: true, cookies: sessionCookies };
  const now = Math.floor(Date.now() / 1000);
  const t = sign(
    {
      typ: "handoff",
      aud: app,
      sub: email.toLowerCase(),
      exp: now + HANDOFF_SECONDS,
      ret: safePath(ret),
    },
    cfg.appSecrets[app]
  );
  return {
    url: `https://${APPS[app].host}/_auth/callback?t=${encodeURIComponent(t)}`,
    cookies: sessionCookies,
  };
}

export async function handler(event) {
  const cfg = await load();
  const path = event.rawPath;
  const q = event.queryStringParameters || {};
  const ck = parseCookies((event.cookies || []).join("; "));
  const redirectUri = `${AUTH_ORIGIN}/callback`;

  if (path === "/login") {
    const app = q.app;
    if (!Object.keys(APPS).includes(app) || !cfg.appSecrets[app])
      return page(400, "400 Unknown app", "That app is not registered.");
    const ret = safePath(q.return);
    const sess = verify(ck[SSO_COOKIE], cfg.sessionSecret, { aud: "sso" });
    if (sess) {
      const h = await handoff(cfg, sess.sub, app, ret, []);
      if (h.url) return redirect(h.url);
      return page(
        403,
        "403 No access",
        `${escapeHtml(sess.sub)} is signed in but does not have access to ${escapeHtml(app)}.${signOutForm}`
      );
    }
    const verifier = randomToken(32),
      nonce = randomToken(16);
    const state = sign(
      {
        aud: "state",
        app,
        ret,
        nonce,
        v: verifier,
        n: randomToken(8),
        exp: Math.floor(Date.now() / 1000) + 600,
      },
      cfg.sessionSecret
    );
    const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    u.search = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid email",
      state,
      nonce,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return redirect(u.toString(), [
      cookie("oauth_state", state, { maxAge: 600, path: "/callback" }),
    ]);
  }

  if (path === "/callback") {
    const st = verify(q.state, cfg.sessionSecret, { aud: "state" });
    if (!st || ck.oauth_state !== q.state || !q.code)
      return page(
        400,
        "400 Sign-in expired",
        "Start again from the app you were visiting."
      );
    const tok = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: q.code,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: st.v,
      }),
    });
    if (!tok.ok)
      return page(400, "400 Sign-in failed", "Google rejected the sign-in.");
    // The ID token came straight from Google's token endpoint over TLS, so its signature need not be re-checked (OIDC Core 3.1.3.7).
    const claims = JSON.parse(
      Buffer.from(
        (await tok.json()).id_token.split(".")[1],
        "base64url"
      ).toString()
    );
    const okIss =
      claims.iss === "https://accounts.google.com" ||
      claims.iss === "accounts.google.com";
    if (
      !okIss ||
      claims.aud !== cfg.clientId ||
      claims.nonce !== st.nonce ||
      claims.exp * 1000 < Date.now() ||
      claims.email_verified !== true ||
      !claims.email
    ) {
      return page(
        400,
        "400 Sign-in failed",
        "The identity could not be verified."
      );
    }
    const now = Math.floor(Date.now() / 1000);
    const sso = sign(
      {
        aud: "sso",
        sub: claims.email.toLowerCase(),
        exp: now + SESSION_DAYS * 86400,
      },
      cfg.sessionSecret
    );
    const cookies = [
      cookie(SSO_COOKIE, sso, { maxAge: SESSION_DAYS * 86400 }),
      cookie("oauth_state", "", { maxAge: 0, path: "/callback" }),
    ];
    const h = await handoff(cfg, claims.email, st.app, st.ret, cookies);
    if (h.url) return redirect(h.url, cookies);
    return page(
      403,
      "No access",
      `${escapeHtml(claims.email)} is not on the list for ${escapeHtml(st.app)}. Ask Charlie.${signOutForm}`,
      cookies
    );
  }

  // A plain link (GET) only shows the button, so another site cannot sign anyone out.
  if (path === "/logout") {
    if (event.requestContext?.http?.method !== "POST")
      return page(200, "Sign out", signOutForm);
    if (event.headers?.origin !== AUTH_ORIGIN)
      return page(403, "403 Forbidden", "Sign out from this site.");
    return redirect(
      `${AUTH_ORIGIN}/`,
      [cookie(SSO_COOKIE, "", { maxAge: 0 })],
      303
    );
  }

  if (path === "/") {
    const sess = verify(ck[SSO_COOKIE], cfg.sessionSecret, { aud: "sso" });
    return html(
      200,
      document(
        "auth",
        sess
          ? `Signed in as ${escapeHtml(sess.sub)}.${signOutForm}`
          : "Not signed in."
      )
    );
  }
  return page(404, "404 Not found", "Nothing here.");
}
