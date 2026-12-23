// Runs the real handler with the AWS SDK (which only the Lambda runtime provides) swapped for stubs.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { sign } from "../lambda/lib.mjs";

const stub = `
export class DynamoDBClient {}
export class SSMClient {
  async send(cmd) {
    return cmd.input.Path
      ? { Parameters: [{ Name: "/ctbus-auth/apps/wh40k/secret", Value: "app-secret" }] }
      : { Parameter: { Value: "session-secret" } };
  }
}
export class GetParameterCommand { constructor(input) { this.input = input; } }
export class GetParametersByPathCommand extends GetParameterCommand {}
export class GetCommand extends GetParameterCommand {}
export const DynamoDBDocumentClient = { from: () => ({ send: async (cmd) => cmd.input.Key.email === "ok@x.test" ? { Item: { apps: new Set(["wh40k"]) } } : {} }) };
`;
const hooks = `
export const resolve = (spec, ctx, next) =>
  spec.startsWith("@aws-sdk/")
    ? { url: ${JSON.stringify("data:text/javascript," + encodeURIComponent(stub))}, shortCircuit: true }
    : next(spec, ctx);
`;
register("data:text/javascript," + encodeURIComponent(hooks));

process.env.APPS = JSON.stringify({ wh40k: { host: "wh40k.example" } });
const { handler } = await import("../lambda/index.mjs");

const ORIGIN = "https://auth.charliebushman.com";
const call = (rawPath, { method = "GET", headers = {}, ...rest } = {}) =>
  handler({
    rawPath,
    headers,
    requestContext: { http: { method } },
    ...rest,
  });
const session = (sub) =>
  `__Host-sso=${sign({ aud: "sso", sub, exp: Date.now() / 1000 + 60 }, "session-secret")}`;

test("every response carries the security headers", async () => {
  for (const r of [
    await call("/"),
    await call("/nope"),
    await call("/login", { queryStringParameters: { app: "wh40k" } }),
  ]) {
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.match(
      r.headers["content-security-policy"],
      /frame-ancestors 'none'/
    );
    assert.match(r.headers["strict-transport-security"], /max-age=/);
    assert.ok(r.headers["referrer-policy"]);
  }
});

test("a GET or a cross-site POST does not sign anyone out", async () => {
  for (const r of [
    await call("/logout"),
    await call("/logout", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    }),
    await call("/logout", { method: "POST" }),
  ])
    assert.deepEqual(r.cookies, []);
});

test("a same-origin POST signs out", async () => {
  const r = await call("/logout", {
    method: "POST",
    headers: { origin: ORIGIN },
  });
  assert.equal(r.statusCode, 303);
  assert.match(r.cookies[0], /^__Host-sso=;.*Max-Age=0/);
});

test("the signed-in name is escaped", async () => {
  const r = await call("/", { cookies: [session('<img src=x>"&')] });
  assert.ok(r.body.includes("&lt;img src=x&gt;&quot;&amp;"));
  assert.ok(!r.body.includes("<img"));
});

test("only registered apps are accepted", async () => {
  for (const app of [
    "constructor",
    "toString",
    "__proto__",
    "nope",
    undefined,
  ]) {
    const r = await call("/login", { queryStringParameters: { app } });
    assert.equal(r.statusCode, 400, String(app));
  }
});

test("every HTML page links to the privacy policy and terms", async () => {
  const res = await handler({
    rawPath: "/nope",
    requestContext: { http: { method: "GET" } },
    headers: {},
  });
  assert.match(res.body, /charliebushman\.com\/privacy/);
  assert.match(res.body, /charliebushman\.com\/terms-of-service/);
});

test("the hand-off token is typed", async () => {
  const r = await call("/login", {
    queryStringParameters: { app: "wh40k", return: "/x" },
    cookies: [session("ok@x.test")],
  });
  assert.equal(r.statusCode, 302);
  const t = new URL(r.headers.location).searchParams.get("t");
  const p = JSON.parse(Buffer.from(t.split(".")[0], "base64url").toString());
  assert.equal(p.typ, "handoff");
  assert.equal(p.aud, "wh40k");
  assert.equal(p.sub, "ok@x.test");
});
