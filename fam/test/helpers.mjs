import { createApp, COOKIE } from "../lambda/app.mjs";
import { sign, pkceChallenge } from "../lambda/lib.mjs";

export const SECRET = "test-secret-test-secret-test-secret";
export const ORIGIN = "https://fam.test";

export function memoryStore() {
  const m = new Map();
  return {
    m,
    async get(key) {
      return m.has(key)
        ? { body: m.get(key).body, contentType: m.get(key).type }
        : null;
    },
    async put(key, body, type) {
      m.set(key, { body: Buffer.from(body), type });
    },
    async delete(key) {
      m.delete(key);
    },
    async list(prefix) {
      return [...m.keys()]
        .filter((k) => k.startsWith(prefix))
        .map((key) => ({ key, size: m.get(key).body.length }));
    },
  };
}

export function setup({
  allowed = ["mom@example.com", "kid@example.com"],
} = {}) {
  const store = memoryStore();
  const logs = [];
  let t = 1_800_000_000;
  const clock = { now: () => t, advance: (s) => (t += s) };
  const app = createApp({
    store,
    secret: SECRET,
    isAllowed: async (e) => allowed.includes(e),
    origin: ORIGIN,
    authOrigin: "https://auth.test",
    now: clock.now,
    logger: (line) => logs.push(JSON.parse(line)),
  });
  const gate = (email) =>
    `${COOKIE}=${sign({ typ: "session", aud: "fam", sub: email, exp: clock.now() + 3600 }, SECRET)}`;
  const handoff = (email, ret = "/") =>
    sign(
      { typ: "handoff", aud: "fam", sub: email, exp: clock.now() + 60, ret },
      SECRET
    );
  async function call(
    method,
    path,
    { headers = {}, body, cookie, query = "" } = {}
  ) {
    // A real browser navigation to the consent page sends these.
    const nav =
      path === "/oauth/authorize"
        ? {
            "sec-fetch-dest": "document",
            ...(method === "POST" ? { "sec-fetch-site": "same-origin" } : {}),
          }
        : {};
    const event = {
      rawPath: path,
      rawQueryString: query,
      headers: { ...nav, ...headers, ...(cookie ? { cookie } : {}) },
      requestContext: { http: { method } },
      body:
        body === undefined
          ? undefined
          : typeof body === "string"
            ? body
            : JSON.stringify(body),
    };
    return app.handle(event);
  }
  return { app, store, clock, gate, handoff, logs, call };
}

// Runs the whole connector sign-in as `email` and returns the tokens.
export async function connect(env, email = "mom@example.com") {
  const verifier = "v".repeat(50);
  const reg = await env.call("POST", "/oauth/register", {
    body: {
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      client_name: "Claude",
    },
  });
  const client = JSON.parse(reg.body);
  const q = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: "https://claude.ai/api/mcp/auth_callback",
    code_challenge: pkceChallenge(verifier),
    code_challenge_method: "S256",
    state: "xyz",
  });
  const consent = await env.call("GET", "/oauth/authorize", {
    cookie: env.gate(email),
    query: q.toString(),
  });
  const csrf = /name="csrf" value="([^"]+)"/.exec(consent.body)[1];
  const form = new URLSearchParams({ ...Object.fromEntries(q), csrf });
  const approved = await env.call("POST", "/oauth/authorize", {
    cookie: env.gate(email),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  const code = new URL(approved.headers.location).searchParams.get("code");
  const tok = await env.call("POST", "/oauth/token", {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      client_id: client.client_id,
      code_verifier: verifier,
    }).toString(),
  });
  return {
    client,
    tokens: JSON.parse(tok.body),
    tokenResponse: tok,
    consent,
    approved,
    verifier,
    code,
  };
}

export async function tool(env, accessToken, name, args = {}) {
  const r = await env.call("POST", "/mcp", {
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
    },
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
  });
  const out = JSON.parse(r.body).result;
  return { text: out.content[0].text, isError: !!out.isError };
}
