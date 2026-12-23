// CloudFront Function (cloudfront-js-2.0, viewer-request) that gates a static site.
// Terraform replaces the three __PLACEHOLDERS__ below (see terraform/gate.tf.example).
//
//   no valid cookie  -> 302 to the auth service /login
//   /_auth/callback  -> verify the 60s token from the auth service, set a host-only cookie, 302 back
//   valid cookie     -> pass the request through to S3
var crypto = require("crypto");

var APP = "__APP__";
var AUTH = "__AUTH_ORIGIN__";
var SECRET = "__SECRET__";
var COOKIE = "__Host-gate"; // "__Host-": a sibling subdomain cannot plant or shadow it
var SESSION_SECONDS = 28800; // 8 hours; access removed from the list bites within this window

function mac(body) {
  return crypto.createHmac("sha256", SECRET).update(body).digest("base64url");
}

function verify(token, typ) {
  if (!token) return null;
  var parts = token.split(".");
  if (parts.length !== 2) return null;
  var want = mac(parts[0]);
  if (want.length !== parts[1].length) return null;
  var diff = 0;
  for (var i = 0; i < want.length; i++)
    diff |= want.charCodeAt(i) ^ parts[1].charCodeAt(i);
  if (diff !== 0) return null;
  var p;
  try {
    p = JSON.parse(Buffer.from(parts[0], "base64url").toString());
  } catch (e) {
    return null;
  }
  if (
    p.typ !== typ ||
    p.aud !== APP ||
    typeof p.exp !== "number" ||
    p.exp <= Date.now() / 1000
  )
    return null;
  return p;
}

function sign(p) {
  var body = Buffer.from(JSON.stringify(p)).toString("base64url");
  return body + "." + mac(body);
}

function redirect(location, cookies) {
  var r = {
    statusCode: 302,
    statusDescription: "Found",
    headers: {
      location: { value: location },
      "cache-control": { value: "no-store" },
    },
  };
  if (cookies) r.cookies = cookies;
  return r;
}

function safePath(p) {
  if (
    typeof p !== "string" ||
    p.charAt(0) !== "/" ||
    p.charAt(1) === "/" ||
    p.indexOf("\\") !== -1
  )
    return "/";
  // Browsers drop tabs and newlines from URLs, which would turn "/\t/host" into "//host".
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(p)) return "/";
  return p;
}

function handler(event) {
  var req = event.request;

  if (req.uri === "/_auth/callback") {
    var t = req.querystring.t && req.querystring.t.value;
    var p = verify(t, "handoff");
    if (!p) return redirect("/");
    var now = Math.floor(Date.now() / 1000);
    var session = sign({
      typ: "session",
      aud: APP,
      sub: p.sub,
      exp: now + SESSION_SECONDS,
    });
    return redirect(safePath(p.ret), {
      [COOKIE]: {
        value: session,
        attributes:
          "Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + SESSION_SECONDS,
      },
    });
  }

  var c = req.cookies[COOKIE];
  if (c && verify(c.value, "session")) return req;

  // fetch() calls to the write API cannot follow a login redirect: answer 401 so the page can keep the user's draft
  if (req.uri.indexOf("/w/") === 0)
    return {
      statusCode: 401,
      statusDescription: "Unauthorized",
      headers: {
        "content-type": { value: "application/json" },
        "cache-control": { value: "no-store" },
      },
    };

  return redirect(
    AUTH +
      "/login?app=" +
      encodeURIComponent(APP) +
      "&return=" +
      encodeURIComponent(safePath(req.uri))
  );
}
