[![CI/CD](https://github.com/Ulthran/ctbus_site/actions/workflows/health-checks.yml/badge.svg)](https://github.com/Ulthran/ctbus_site/actions/workflows/health-checks.yml)
[![Codacy Badge](https://app.codacy.com/project/badge/Grade/07edb64af1c544439190dff82571e7a5)](https://app.codacy.com/gh/Ulthran/ctbus_site/dashboard?utm_source=gh&utm_medium=referral&utm_content=&utm_campaign=Badge_grade)
[![Known Vulnerabilities](https://snyk.io/test/github/Ulthran/ctbus_site/badge.svg)](https://snyk.io/test/github/Ulthran/ctbus_site)

## About

This is a personal website for Charlie Bushman: <https://charliebushman.com>. It is a serverless set of small services on AWS, each with its own Terraform and its own GitHub Actions workflow.

| Service | Directory | What it is |
| --- | --- | --- |
| Frontend | `frontend/` | The Vue single-page site (S3 + CloudFront), built with Vite |
| Assets | `assets/` | Static images, documents and certificates (S3 + CloudFront) |
| Games | `games/` | A small React single-page app on its own subdomain |
| Jupyter | `jupyter/` | A JupyterLite site (notebooks run in the browser) |
| Auth | `auth/` | Google sign-in and per-app access for private sites; applied by hand, see `auth/README.md` |
| Spotify | `spotify/` | Lambda that serves the monthly playlists shown on `/music` |
| Notion | `notion/` | Lambda that automates a Notion task list |
| Shared Terraform | `modules/` | Modules used by several services (CloudFront security headers) |
| CI roles | `ci/iam/` | The policies behind the GitHub Actions deploy role (applied by hand) |

## Deployment

Merging to `master` deploys the changed services through GitHub Actions (AWS access via OIDC, no stored keys). Pull requests run lint, Terraform validate and unit tests; a frontend PR can also deploy a preview to the `dev` workspace after the `preview` environment is approved. The `ci-gate` check summarizes the lint jobs for the `master` ruleset.

To deploy by hand (for example the `auth` service):

- `git clone git@github.com:Ulthran/ctbus_site.git && cd ctbus_site`
- Move into the service directory and initialize: `cd frontend/terraform && terraform init`
- The frontend uses workspaces (`main` is production, `dev` is the preview): `terraform workspace select dev`
- Review the plan before applying: `terraform plan`, then `terraform apply`

NOTE: The frontend service requires a built `frontend/dist` and deployed versions of the assets and spotify services (pulled from the remote Terraform state files).

## Local development

Start the Vite dev server:

- `cd frontend && npm ci && npm run dev` (set `SPOTIFY_PLAYLISTS_URL` to try the Music page)

Then open the given address in your browser. `npm run build` writes the deployable site to `frontend/dist`; Terraform uploads that directory, so build before `terraform plan` or `apply` in `frontend/terraform`.

### Games SPA local development

Run the React single-page app locally with placeholder values filled for assets and environment:

- `npm run dev:games -- --port 4173`

The server injects `ASSETS_BASE_URL` (defaulting to `http://localhost:<port>/assets`) and `ENV_NAME` (defaulting to `local`).

## Tests

- `node --test "frontend/test/*.test.js"` (route rewrite, sitemap)
- `node --test "auth/test/*.test.mjs"`
- `node --test "spotify/test/*.test.js"`

## Security Vulnerabilities

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## License

This site is open-sourced software licensed under the [MIT license](LICENSE).
