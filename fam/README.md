# fam.charliebushman.com: a family sandbox for small sites

Family members describe an app to Claude Desktop ("a shared grocery list", "a chore chart"), Claude builds it and
deploys it, and everyone opens it from any device at `https://fam.charliebushman.com/<site>/`. There is nothing to
host and no backend to write: a site is a few static files, and its data is JSON stored by the service.

```
Claude Desktop ──MCP + OAuth──▶ ┐
                                ├─▶ API Gateway ─▶ one Lambda ─▶ S3 (sites/<slug>/..., meta/<slug>.json, data/<slug>/<key>.json)
browser ──family sign-in────────┘      (fam.charliebushman.com)
```

One Lambda (`lambda/app.mjs`, Node 22, no dependencies) serves everything:

| Path | What | Who |
| --- | --- | --- |
| `/` | dashboard listing the sites, plus how to connect Claude | signed-in family |
| `/<slug>/...` | a hosted site (static files, single-page-app fallback to `index.html`) | signed-in family |
| `/api/data/<slug>[/<key>]` | the site's JSON store (GET/PUT/DELETE) | signed-in family, same-origin pages only |
| `/mcp` | MCP server (Streamable HTTP, JSON responses) | OAuth bearer token |
| `/.well-known/oauth-*`, `/oauth/{register,authorize,token}` | OAuth for the connector | public / sign-in |

## Sign-in

* **Browsers** use the existing auth service as app `fam` (see `../auth/README.md`): Google sign-in, per-app HMAC
  hand-off, host-only `__Host-gate` cookie (8h). The 60s hand-off token and the cookie are typed (`handoff` / `session`), each endpoint accepts only its own type. The Lambda does what `auth/gate/gate.js` does at the edge, so there is
  no CloudFront function. Who may use it is the same DynamoDB access list: give a person `fam` in their `apps`.
* **Claude Desktop** needs OAuth (MCP spec 2025-11-25). The Lambda is its own small OAuth server: dynamic client
  registration (only Claude's callback `https://claude.ai/api/mcp/auth_callback`, `claude.com`, and loopback
  addresses are accepted), PKCE S256 only, an explicit consent page, 1h access tokens and 30-day refresh tokens.
  Identity comes from the browser sign-in above, so no second login system exists. Tokens are stateless signed
  values (key derived from the app secret). The access list is re-checked on every MCP call and every refresh, so
  removing someone cuts the connector off immediately.

## Rules for sites (also served to Claude by the `guide` tool)

* Files only (HTML/CSS/JS/images), `index.html` required, relative paths, at most 100 files and 8 MB per site, 3 MB per file. One `deploy_site` call carries about 3 MB (Lambda's request limit is 6 MB including base64 and JSON escaping), so a bigger site is sent in several calls with `keep_other_files: true`; the limits apply to the finished site.
* Data: `fetch("../api/data/<slug>/<key>")`, JSON values up to 256 KB, 200 keys per site. Last write wins.
* Every HTML page is served with a "Back" button (bottom-left) to the dashboard, which keeps its scroll position. It is added when the page is served (`lambda/back.mjs`), so existing sites have it without redeploying and stored files are unchanged.
* A CSP on hosted pages: `connect-src 'self'` (no fetch/XHR/WebSocket to other sites), scripts/styles only from the
  page itself and jsDelivr / unpkg / cdnjs / the Tailwind CDN. Inline script and `eval` are allowed, so pages built
  with React+Babel, in-browser Vue templates or Tailwind's CDN work (tested).
* Data calls use the absolute path `/api/data/<slug>/<key>`; a signed-out call gets a JSON 401 (not a redirect), and
  the guide tells Claude to treat only 404 as "empty", so a failed read can never overwrite the family's data.
* Only a site's owner (its first deployer) can redeploy or delete it. Everyone can open every site and its data.

MCP tools: `guide`, `list_sites`, `get_site`, `read_file`, `deploy_site`, `delete_site`, `list_data`, `read_data`,
`write_data`. Starting a new chat, Claude can `list_sites` / `read_file` and keep iterating on an existing site.

## Security model, honestly

* **All sites share one origin.** A site's JavaScript could read or write another site's data (requests carry the
  signed-in cookie). Everyone on the list is trusted, and `connect-src 'self'` stops a site calling out with
  fetch/XHR, but it can still leak through image URLs (`img-src https:`) or by navigating the page, and the CDNs
  it allows (jsDelivr, unpkg) will serve any published package, so this is neither isolation
  between family members' apps nor a data-loss-proof sandbox. Do not put secrets in a site.
  Stronger isolation would need a hostname per site (`<slug>.fam.charliebushman.com`, which needs a second-level
  wildcard certificate) and per-site data tokens.
* The cookie is `HttpOnly`, host-only, `SameSite=Lax`. The MCP endpoint never accepts the cookie, only bearer
  tokens. A hosted page cannot mint one: `/oauth/authorize` refuses anything that is not a real page navigation
  (`Sec-Fetch-Dest` other than `document`, or a cross-site form post), needs the user to click Allow on a consent page
  carrying a CSRF value, and sends `Cross-Origin-Opener-Policy: same-origin` so a popup gives no handle on it. Data
  writes require `content-type: application/json` and reject `Sec-Fetch-Site: cross-site`.
* Refresh tokens are stateless: each refresh issues a new one, but the old one stays valid until it expires, and
  a single token cannot be revoked (revoking everything: rotate the app secret `/ctbus-auth/apps/fam/secret`, which also
  signs everyone out). Removing a person from the list is enough for normal offboarding, because the list is checked on
  every request, every MCP call and every refresh. Authorization codes are signed, not single-use, and live 60s
  (bound to the PKCE verifier).
* Cookies use the `__Host-` prefix, so a page on any sibling subdomain cannot plant or shadow them.
* Every change (deploy, delete, data write) logs one JSON line with who did it, to the Lambda's CloudWatch log group
  (kept 90 days). Reads are not logged.
* `/mcp` caps JSON-RPC batches at 10 messages.
* The MCP tools hand Claude text written by other family members (site titles, files, data). A hostile site could
  carry instructions aimed at Claude. The blast radius is the signed-in person's own sites and data (only owners can
  deploy, delete or write data from MCP), and Claude Desktop asks before using tools. Treat sites from others like any
  untrusted file.
* `delete_site` keeps a site's data unless asked: the next person to claim the slug inherits it. Deleted objects stay
  recoverable as old versions for 90 days.
* Versioning is on for the bucket, so an overwritten site or value can be restored (old versions expire after 90 days).

## Run it locally

```sh
node fam/dev/server.mjs          # http://localhost:8787, two sample sites, no AWS, everyone is dev@example.com
node --test "fam/test/*.test.mjs"
```

`/_dev-login` stands in for the auth service; OAuth, MCP, the data API and the CSP are the real code.

## Deploying (by hand, needs an admin session)

1. Apply `auth/terraform` first, from code that has both the `fam` app and the typed tokens (this fam code only accepts
   typed hand-offs, so against the old auth Lambda sign-in would loop). That creates `/ctbus-auth/apps/fam/secret`.
2. Give each family member the app (the list is not in git, this repo is public). Read the item first and use
   `update-item` so existing grants (such as `wh40k`) are kept, `put-item` would replace them:
   `aws dynamodb update-item --table-name ctbus-auth-access --key '{"email":{"S":"x@example.com"}}' --update-expression 'ADD apps :a' --expression-attribute-values '{":a":{"SS":["fam"]}}'`
   (`"*"` instead of `"fam"` for a person who gets every app). Emails are lower-case and must match what Google returns.
3. `cd fam/terraform && terraform init && terraform apply`.
4. Check the discovery header survived API Gateway: `curl -i -X POST https://fam.charliebushman.com/mcp` must answer
   `401` with a header literally named `www-authenticate: Bearer resource_metadata="https://fam.charliebushman.com/.well-known/oauth-protected-resource"`.
5. Connect Claude: Settings → Connectors → Add custom connector → `https://fam.charliebushman.com/mcp`.

## Not done yet / ideas

* No CI deploy job on purpose (like auth). Cost is a few cents a month: one Lambda, one bucket.
* The dashboard lists every site (a few hundred is fine, it reads one small file per site).
* No per-site visibility (private vs family), no site transfer, no usage dashboard, no rate limit beyond the API throttle.
* Optional later: per-site subdomains for real isolation, a "starter template" tool, scheduled snapshot export.
