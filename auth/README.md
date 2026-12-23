# auth.charliebushman.com

Sign in with Google once, then get a per-app, short-lived signed token. Lets one login cover several private sites, with
a per-person list of which apps they may open (e.g. one friend gets `wh40k`, another gets `frisbee`).

## How it works

```
browser ─▶ wh40k.charliebushman.com (CloudFront + gate.js)   no valid cookie
        ◀─ 302 auth.charliebushman.com/login?app=wh40k&return=/x
browser ─▶ auth /login ─▶ Google (code + PKCE + nonce) ─▶ auth /callback
           auth checks DynamoDB: may this email open wh40k?   no -> 403 page
        ◀─ 302 https://wh40k.../_auth/callback?t=<60s token, HMAC with wh40k's own secret>
browser ─▶ gate.js verifies t, sets a host-only HttpOnly cookie (8h), 302 to /x
```

* Cookies are **host-only** and use the `__Host-` prefix: `__Host-sso` lives on `auth.` only, each gated site has its own
  `__Host-gate` cookie. A sibling subdomain never receives another app's cookie, and cannot plant or shadow one either.
* Tokens are **typed**: `handoff` (60s, in the URL) and `session` (the cookie). Each endpoint accepts only its own type.
* Each app has its **own secret** (`/ctbus-auth/apps/<app>/secret`), so a token or cookie for one app is worthless on another.
* Redirect targets come from the registered `apps` map, and the post-login path must be a same-site relative path.
* Removing someone from the access list takes effect on their next handoff, at most 8 hours (the gate cookie lifetime).

## Decisions

* **Sign out** is a POST from `auth.` itself. A plain link to `/logout` shows a button.
* **Handoff tokens** can be replayed for their 60 seconds, and travel in the query string. Accepted: a token opens one
  app for one already-approved person, and single use would need shared state at the edge.
* **No instant revocation.** The `sso` session lasts 14 days, but access is re-checked at every handoff, so removing
  someone bites within 8 hours. To cut everyone off at once, rotate the app's secret and redeploy its gate.
* **Secrets** are re-read from SSM every 5 minutes. A gate has its secret compiled in, so redeploy it after rotating.

## Layout

* `lambda/` — the auth service (Node 22, no dependencies). `lib.mjs` has the pure helpers.
* `gate/gate.js` — the CloudFront Function a gated site attaches. Terraform fills `__APP__`, `__AUTH_ORIGIN__`, `__SECRET__`.
* `terraform/` — Lambda, HTTP API, `auth.` domain, DynamoDB access table, SSM secrets. State `ctbus_site/auth.tfstate`.
* `test/` — `node --test "auth/test/*.test.mjs"`.

## One-time setup (GCP project `ctbus-auth`)

1. Console → APIs & Services → OAuth consent screen: External, app name `charliebushman.com`, scopes `openid` and `email`, publish to production.
2. Credentials → Create OAuth client ID → Web application. Authorised redirect URI: `https://auth.charliebushman.com/callback`.
3. Store the values (never in git):
   ```sh
   aws ssm put-parameter --name /ctbus-auth/google_client_id --type SecureString --value '...'
   aws ssm put-parameter --name /ctbus-auth/google_client_secret --type SecureString --value '...'
   ```
4. `cd auth/terraform && terraform init && terraform apply`.

## Managing access (the list is not in git: this repo is public)

```sh
aws dynamodb put-item --table-name ctbus-auth-access --item '{"email":{"S":"friend@example.com"},"apps":{"SS":["wh40k"]}}'
aws dynamodb delete-item --table-name ctbus-auth-access --key '{"email":{"S":"friend@example.com"}}'
```

Emails are stored lower-case. An entry of `"*"` in `apps` means every app.

## Adding an app

Add it to `apps` in `terraform/variables.tf` and apply, then in the app's own stack read
`/ctbus-auth/apps/<app>/secret` and render `gate/gate.js` into a CloudFront Function on the viewer-request of its distribution.
