#!/usr/bin/env python3
"""Fast live-update publish for one game: python3 publish_game.py [GAME_DIR] [--dry-run]

Regenerates only data/games.json and data/games/<dir>.json from the local game-state.json,
uploads those two files to S3 and invalidates just those two CloudFront paths.
(Full library/site rebuilds still go through publish.sh --mine.)
"""
import json, subprocess, sys, tempfile  # nosec B404 - runs this repo's own scripts and the aws/terraform CLIs
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "app"))
import api  # same code build_static.py uses

args = [a for a in sys.argv[1:] if not a.startswith("--")]
dry = "--dry-run" in sys.argv
gdir = args[0] if args else "tau-necrons-world-eaters-12-19-26"

state = api.GAMES_ROOT / gdir / "game-state.json"
json.loads(state.read_text())  # refuse to publish a malformed tracker
payload = api.game(gdir)
index = api.games()

def tf(name): return subprocess.check_output(["terraform", "output", "-raw", name], cwd=HERE.parent / "terraform", text=True).strip()  # nosec B603 B607 - fixed terraform arguments
bucket, dist = tf("bucket"), tf("distribution_id")

files = {"data/games.json": index, f"data/games/{gdir}.json": payload}
with tempfile.TemporaryDirectory() as td:
    for key, obj in files.items():
        f = Path(td) / key.replace("/", "_")
        f.write_text(json.dumps(obj, separators=(",", ":")))
        cmd = ["aws", "s3", "cp", str(f), f"s3://{bucket}/{key}", "--content-type", "application/json", "--only-show-errors"]
        print(("DRY " if dry else "") + " ".join(cmd[:3]), "->", key)
        if not dry: subprocess.check_call(cmd)  # nosec B603 - aws CLI with fixed arguments
paths = ["/" + k for k in files]
if dry: print("DRY invalidate", paths); sys.exit()
print("invalidation", subprocess.check_output(["aws", "cloudfront", "create-invalidation", "--distribution-id", dist, "--paths", *paths, "--query", "Invalidation.Id", "--output", "text"], text=True).strip())  # nosec B603 B607 - aws CLI with fixed arguments
r = payload["game"]["state"]; print(f"published {gdir}: round {r['round']} ({r.get('round_status')}), VP {r['vp']}, CP {r['cp']}")
