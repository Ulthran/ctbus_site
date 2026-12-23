# wh40k.charliebushman.com

A private Warhammer 40,000 reference and game-tracking site: datasheets, stratagems, a rules library with search,
an editable army/roster builder with legality checks, and a ledger for played games. Sign-in goes through the
[auth service](../auth/README.md); only people on its access list can open the site.

## Layout

```
wh40k/
├── app/         # Python tools + the single-page UI
│   ├── fetch.py, build_db.py        download the Wahapedia export, load it into SQLite
│   ├── kb_fetch.py, kb_build.py     rules knowledge base (GW core rules, army rules, detachments)
│   ├── api.py                       FastAPI app for local use (also the source of every /api/... payload)
│   ├── store.py                     validation + optimistic-locking store for armies, rosters and games
│   ├── game.py, new_game.py         in-game tracker CLI and game scaffolding
│   ├── build_static.py              turns the local API into the static files that get published
│   ├── paths.py                     where the private data lives (see below)
│   └── static/                      index.html, builder.js (roster UI), rostercalc.js (pure maths), shim.js
├── lambda/      # handler.py: the /w/* write API (Python 3.12 behind a function URL), zipped with app/store.py
├── terraform/   # S3 + CloudFront (with the auth gate), the Lambda, DynamoDB table `wh40k-store`, DNS
├── scripts/     # publish.sh (build + upload), publish_game.py (fast single-game update)
└── test/        # python3 -m unittest, node --test
```

## Data stays out of the repo

The repo is public; the data is not. The Wahapedia export, the rules text from Games Workshop's rules site, the SQLite
database, the played-game logs and the seed rosters all live in a separate directory, **`$WH40K_HOME`** (default
`~/warhammer`):

```
$WH40K_HOME/wahapedia-data/   export, wahapedia.db, rules/, store.json (local store), archive/<edition>-<date>/
$WH40K_HOME/rosters/          seed roster JSON
$WH40K_HOME/<game dir>/       game-state.json + the roster files for each played game
$WH40K_HOME/publish-build/    output of publish.sh
```

Armies, rosters and games edited on the site live in DynamoDB (`wh40k-store`), not in files.

## Running it locally

```sh
pip install -r wh40k/app/requirements.txt
cd wh40k/app
python3 fetch.py && python3 build_db.py          # needs network; archives the previous export
python3 kb_fetch.py && python3 kb_build.py       # rules knowledge base
python3 -m uvicorn api:app --port 8040           # http://127.0.0.1:8040 (roster edits go to a local JSON store)
```

`fetch.py` uses Wahapedia's `wh40k11ed` export. Points come from it and match the Munitorum Field Manual; core rules come
from the Games Workshop rules site. Keep the "powered by Wahapedia" credit.

## Deploying (by hand)

CI only lints and tests (`.github/workflows/wh40k.yml`). It cannot deploy: the build needs the private data, and the
stack reads the gate secret `/ctbus-auth/apps/wh40k/secret`, which only `ctbus-admin` may read.

```sh
# infrastructure (and the write Lambda: store.py + lambda/handler.py): ctbus-admin
awslogin admin
cd wh40k/terraform && terraform init && terraform plan && terraform apply
awslogin logout admin

# the static site: ctbus-user is enough
awslogin user
wh40k/scripts/publish.sh --mine
```

**Always pass `--mine`.** Without it `aws s3 sync --delete` removes the published games from the live site. `build_static.py`
refuses to build when the database is missing or `--mine` finds no games. If you change `store.py`'s validation, apply
Terraform too: the Lambda silently drops fields its copy of the validator doesn't know.

`scripts/publish_game.py <game dir>` republishes just one game's files after the tracker changes.

## How the pieces fit

* **Editions and versions.** Every list is either *live* (priced from the current data) or *locked* (a snapshot of points,
  stats, weapons and abilities with the edition, Munitorum revision and data date it was priced under). A roster locks
  itself once its game has been played, so old battles keep the points they were played with.
* **Armies and rosters.** An *army* is a player's collection (the models they own). A *roster* is what they bring to one
  game, drawn from an army.
* **Pricing** follows the Field Manual: per-size tiers, later copies of a unit that cost more, and Upgrades. Bigger units
  take the earlier copy numbers, so list order never changes a total.
* **Gate.** `terraform/gate.js` is the auth gate plus a `401` for `/w/*` requests, so a page can keep a user's draft when
  their session has expired. It differs from `auth/gate/gate.js` only by that branch.
* **Tests.** `test/test_store.py` covers validation, versioning and snapshots; `test/rostercalc.test.js` covers the roster maths.
  Both use invented units, no real data.
