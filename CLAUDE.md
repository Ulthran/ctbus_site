# CLAUDE.md — ctbus_site

Personal portfolio site for Charlie Bushman (charliebushman.com). Monorepo of microservices deployed via AWS.

## Repo Structure

```
ctbus_site/
├── frontend/           # Main Vue.js SPA (S3/CloudFront), built with Vite (`npm run build` in `frontend/`, output `frontend/dist`)
│   ├── src/src/
│   │   ├── main.js         # Router definitions (add new routes here)
│   │   ├── App.vue         # Top-level layout, nav links, social icons, footer
│   │   ├── views/          # One file per page/route
│   │   ├── components/     # Shared components (Hero, Timeline, etc.)
│   │   ├── data/           # posts.js and projects.js (metadata for /blog and /projects)
│   │   ├── posts/          # One .vue per blog post
│   │   └── projects/       # One .vue per project page
│   ├── terraform/          # AWS infra (workspaces: main = production, dev = preview)
│   └── test/               # node --test: SPA route rewrite, sitemap, agent files
├── games/              # React games SPA (S3/CloudFront)
├── assets/             # Static files (images, PDFs, certs) with own terraform
├── jupyter/            # JupyterLite site
├── auth/               # Google sign-in service + CloudFront gate (applied by hand, see auth/README.md)
├── spotify/            # Lambda behind /music (credentials in SSM)
├── wh40k/              # Private Warhammer 40k reference + roster builder (app/, lambda/, terraform/; behind the auth gate; applied and published by hand, see wh40k/README.md)
├── notion/             # Lambda automating a Notion task list (token in SSM)
├── modules/            # Shared Terraform modules (security-headers)
├── ci/iam/             # Policies of the GitHub Actions deploy role (applied by hand)
└── .github/workflows/  # CI per service area, plus ci-gate
```

`ASSETS_BASE_URL` in frontend source is replaced at build time (see `frontend/vite.config.mjs`; Terraform asserts it matches the assets stack). The environment name and playlists URL are read at runtime from `window.__SITE__`, set by `/config.js`, which Terraform writes. Run the site locally with `cd frontend && npm ci && npm run dev` (`SPOTIFY_PLAYLISTS_URL=... npm run dev` to try the Music page). The build also writes, per page, a prerendered `<path>/index.html` (own title, canonical, Open Graph tags, JSON-LD and the page text), Markdown copies of every post and project, `llms.txt` and `prerendered.json` (see `frontend/scripts/agent-files.js`); CloudFront serves a page's own file only if it is listed in `prerendered.json`. Dependencies are pinned exactly and resolved with `npm install --before=<date three weeks ago>`; keep the lockfile in sync.

## Frontend

### Key Pages (frontend/src/src/views/)

| File | Route | Purpose |
|------|-------|---------|
| `Home.vue` | `/` | Landing page — nav buttons, certs, contact |
| `About.vue` | `/about` | Career timeline |
| `WHOOP.vue` | `/whoop` | Current job (Software Engineer, HAX Team) |
| `PCMP.vue` | `/pcmp` | Previous job (Penn-CHOP Microbiome Program) |
| `PastWork.vue` | `/past-work` | Internships and older roles |
| `Resume.vue` | `/resume` | Resume viewer/download |
| `ProjectsList.vue`, `ProjectDetail.vue` | `/projects`, `/projects/:slug` | Personal projects (data in `data/projects.js`) |
| `BlogList.vue`, `BlogPost.vue` | `/blog`, `/blog/:slug` | Blog (data in `data/posts.js`; `published: false` hides a post on the main site) |
| `Certifications.vue` | `/certifications` | AWS and other certs |
| `Education.vue` | `/education` | Carleton College, Marblehead HS |
| `Music.vue` | `/music` | Monthly playlists (from the spotify Lambda) |
| `Sports.vue`, `FavoriteNumber.vue`, `Jupyter.vue` | `/sports`, `/favorite-number`, `/jupyter` | Misc pages (`/jupyter` redirects to the Jupyter site) |
| `Privacy.vue`, `TermsOfService.vue` | `/privacy`, `/terms-of-service` | Legal pages (linked from the footer) |
| `SessionInfo.vue` | `/session` | View/delete data the site keeps in `localStorage` |
| `NotFound.vue` | anything else | Client-side not-found page |

**Adding a new page:** create the `.vue` file in `views/`, add its title and description to `src/src/data/pages.js` and a route object in `main.js` (`component: () => import("./views/X.vue")`, `meta: pages["/x"]`), add its first path segment to `SPA_ROUTES` in `frontend/terraform/spa-redirect.js` (unknown paths get a real 404; `frontend/test` fails if you forget), regenerate the sitemap with `node frontend/scripts/gen-sitemap.js`, and add a nav button in `Home.vue` if appropriate.

## Development Workflow

### 1. Branch
```bash
git checkout -b <descriptive-branch-name>
```

### 2. Lint (before committing)
```bash
npx prettier --config .prettierrc.json --write "frontend/**/*.{js,vue,css,html}" "spotify/lambda/**/*.js"
python -m black example.py another_example.py
terraform fmt -recursive
```

### 3. Commit
Keep messages short and descriptive (one line is fine for small changes):
```bash
git add <specific files>
git commit -m "Short description of what changed"
```

### 4. Push & PR
```bash
git push -u origin <branch-name>
gh pr create --title "..." --body "..."
```

Use `/watch-ci` after pushing to monitor GitHub Actions results.

## CI / GitHub Actions

Workflows run per service area on push/PR to `master` (they are path-filtered; `main`/`dev` are also listed in some triggers for the old branch names). Pushes to `master` deploy through OIDC (no stored AWS keys); the `master` ruleset requires a PR and the `ci-gate` check. See `ci/iam/README.md` before adding a service: the deploy role names its resources.

| Workflow | Triggers on changes to | Checks |
|----------|------------------------|--------|
| `frontend.yml` | `frontend/`, `modules/` | Build, unit tests, Prettier, Terraform fmt/validate, HTML tidy; deploys `main`; PR preview to `dev` needs approval of the `preview` environment |
| `assets.yml` | `assets/`, `modules/` | Terraform fmt/validate; deploy |
| `games.yml` | `games/`, `modules/` | Prettier, Terraform fmt/validate; deploy |
| `jupyter.yml` | `jupyter/`, `modules/` | Terraform fmt/validate; build and deploy the site |
| `auth.yml` | `auth/` | Unit tests, Prettier, Terraform fmt/validate. **No deploy**: apply by hand |
| `spotify.yml` | `spotify/` | Unit tests, Prettier, Terraform fmt/validate; deploy |
| `wh40k.yml` | `wh40k/` | Python and Node tests, Prettier, Terraform fmt/validate. **No deploy**: the site is built from private data and applied by hand |
| `notion.yml` | `notion/` | Terraform fmt/validate, Python checks; deploy |
| `ci-gate.yml` | Every PR | Waits for the other lint/check jobs on the commit; the required check for `master` |
| `health-checks.yml` | Scheduled weekly | Broken links, critical docs |

## Dependencies (supply-chain policy)

- **Pin exact versions.** No `^`, `~`, `>=` or floating tags: npm (`package.json`), pip (`requirements.txt`: `==`), Terraform providers (committed `.terraform.lock.hcl`; use `= x.y.z` when a constraint is declared), CDN `<script>`/`<link>` URLs (full version + SRI hash), tool installs in workflows (`prettier@x.y.z`, `black==x.y.z`), and GitHub Actions (full commit SHA with a `# vX.Y.Z` comment).
- **Minimum age of 21 days.** Don't adopt a package/action/provider version released less than three weeks ago. Dependabot enforces this with `cooldown: default-days: 21`; do the same by hand for anything Dependabot can't see (CDN libs, Lambda runtimes, tool installs). Check the release date before bumping. Security fixes may bypass this, deliberately.
- Update through PRs; never `latest`.
