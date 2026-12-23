# fam.charliebushman.com: a family sandbox for small sites

Family members describe an app to Claude Desktop ("a shared grocery list", "a chore chart"), Claude builds it and
deploys it, and everyone opens it from any device at `https://fam.charliebushman.com/<site>/`. There is nothing to
host and no backend to write: a site is a few static files, and its data is JSON stored by the service.

```
Claude Desktop ──MCP + OAuth──▶ ┐
                                ├─▶ API Gateway ─▶ one Lambda ─▶ S3 (sites/<slug>/..., data/<slug>/<key>.json)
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
  hand-off, host-only `gate` cookie (8h). The Lambda does what `auth/gate/gate.js` does at the edge, so there is
  no CloudFront function. Who may use it is the same DynamoDB access list: give a person `fam` in their `apps`.
* **Claude Desktop** needs OAuth (MCP spec 2025-11-25). The Lambda is its own small OAuth server: dynamic client
  registration (only Claude's callback `https://claude.ai/api/mcp/auth_callback`, `claude.com`, and loopback
  addresses are accepted), PKCE S256 only, an explicit consent page, 1h access tokens and 30-day refresh tokens.
  Identity comes from the browser sign-in above, so no second login system exists. Tokens are stateless signed
  values (key derived from the app secret). The access list is re-checked on every MCP call and every refresh, so
  removing someone cuts the connector off immediately.

## Rules for sites (also served to Claude by the `guide` tool)

* Files only (HTML/CSS/JS/images), `index.html` required, relative paths, at most 100 files / 4 MB per deploy.
* Data: `fetch("../api/data/<slug>/<key>")`, JSON values up to 256 KB, 200 keys per site. Last write wins.
* A strict CSP on hosted pages: `connect-src 'self'` (no calls to other sites), no `eval`, scripts/styles only from
  the page itself and jsDelivr / unpkg / cdnjs.
* Only a site's owner (its first deployer) can redeploy or delete it. Everyone can open every site and its data.

MCP tools: `guide`, `list_sites`, `get_site`, `read_file`, `deploy_site`, `delete_site`, `list_data`, `read_data`,
`write_data`. Starting a new chat, Claude can `list_sites` / `read_file` and keep iterating on an existing site.

## Security model, honestly

* **All sites share one origin.** A site's JavaScript could read or write another site's data (or any family
  member's, since requests carry the signed-in cookie). Everyone on the list is trusted, and the CSP stops a site
  sending anything out, but this is not isolation between family members' apps. Do not put secrets in a site.
  Stronger isolation would need a hostname per site (`<slug>.fam.charliebushman.com`, which needs a second-level
  wildcard certificate) and per-site data tokens.
* The cookie is `HttpOnly`, host-only, `SameSite=Lax`. The MCP endpoint never accepts the cookie, only bearer
  tokens, so a hosted site cannot deploy anything. Data writes also require `content-type: application/json` and
  reject `Sec-Fetch-Site: cross-site`.
* Refresh tokens are stateless and rotate on use but are not revocable one by one (revoking everything: rotate the
  app secret `/ctbus-auth/apps/fam/secret`, which also signs everyone out). Removing a person from the list is
  enough for normal offboarding.
* Versioning is on for the bucket, so an overwritten site or value can be restored (old versions expire after 90 days).

## Run it locally

```sh
node fam/dev/server.mjs          # http://localhost:8787, two sample sites, no AWS, everyone is dev@example.com
node --test "fam/test/*.test.mjs"
```

`/_dev-login` stands in for the auth service; OAuth, MCP, the data API and the CSP are the real code.

## Deploying (by hand, needs an admin session)

1. In `auth/terraform`, `fam` is added to `apps`; `terraform apply` there creates `/ctbus-auth/apps/fam/secret`.
2. Give each family member the app (the list is not in git, this repo is public):
   `aws dynamodb put-item --table-name ctbus-auth-access --item '{"email":{"S":"x@example.com"},"apps":{"SS":["fam"]}}'`
   (merge with their existing apps if any).
3. `cd fam/terraform && terraform init && terraform apply`.
4. Connect Claude: Settings → Connectors → Add custom connector → `https://fam.charliebushman.com/mcp`.

## Not done yet / ideas

* No CI deploy job on purpose (like auth). Cost is a few cents a month: one Lambda, one bucket.
* No per-site visibility (private vs family), no site transfer, no usage dashboard, no rate limit beyond the API throttle.
* Optional later: per-site subdomains for real isolation, a "starter template" tool, scheduled snapshot export.
