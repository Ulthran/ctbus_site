// Pure helpers for the auth service: signed tokens, cookies, PKCE, redirect safety.
import {
  createHmac,
  createHash,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export const b64u = (buf) => Buffer.from(buf).toString("base64url");
export const fromB64u = (s) => Buffer.from(s, "base64url");

export function sign(payload, secret) {
  const body = b64u(JSON.stringify(payload));
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${mac}`;
}

// Returns the payload, or null if the signature, expiry or audience is wrong.
export function verify(token, secret, { aud, now = Date.now() / 1000 } = {}) {
  if (typeof token !== "string") return null;
  const [body, mac, extra] = token.split(".");
  if (!body || !mac || extra !== undefined) return null;
  const want = createHmac("sha256", secret).update(body).digest();
  const got = fromB64u(mac);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  let payload;
  try {
    payload = JSON.parse(fromB64u(body).toString());
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp <= now) return null;
  if (aud !== undefined && payload.aud !== aud) return null;
  return payload;
}

export const randomToken = (n = 32) => b64u(randomBytes(n));
export const pkceChallenge = (verifier) =>
  createHash("sha256").update(verifier).digest("base64url");

export function parseCookies(header) {
  const out = {};
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function cookie(name, value, { maxAge, path = "/" } = {}) {
  // Host-only on purpose (no Domain attribute): other subdomains never receive it.
  const parts = [
    `${name}=${value}`,
    `Path=${path}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join("; ");
}

// Only same-site relative paths may be used as a post-login destination (no open redirect).
export function safePath(p) {
  if (
    typeof p !== "string" ||
    !p.startsWith("/") ||
    p.startsWith("//") ||
    p.includes("\\")
  )
    return "/";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(p)) return "/";
  return p;
}

// ACCESS entries are { email: [app, ...] }; email compare is case-insensitive.
export function mayAccess(apps, app) {
  return Array.isArray(apps) && (apps.includes(app) || apps.includes("*"));
}

export const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[c]
  );

// Sent on every response. The pages have no scripts and nothing may frame them.
// Referrer-Policy stays "same-origin" rather than "no-referrer": the latter makes browsers send "Origin: null" on the
// logout form, which would fail the origin check.
export const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "referrer-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

export const html = (status, body, cookies = []) => ({
  statusCode: status,
  headers: {
    ...SECURITY_HEADERS,
    "content-type": "text/html; charset=utf-8",
  },
  cookies,
  body,
});

export const redirect = (url, cookies = [], status = 302) => ({
  statusCode: status,
  headers: { ...SECURITY_HEADERS, location: url },
  cookies,
  body: "",
});
