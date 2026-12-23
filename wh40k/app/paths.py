"""Where the private data lives. Code is in the repo; data is not (it holds Wahapedia and Games Workshop text and the
players' game logs), so it sits in a separate directory: $WH40K_HOME, default ~/warhammer.

    $WH40K_HOME/wahapedia-data/   the downloaded export, the SQLite DB, the rules KB, store.json
    $WH40K_HOME/rosters/          seed roster JSON files
    $WH40K_HOME/<game dir>/       one directory per played game (game-state.json and the roster files)
"""
import os
from pathlib import Path

HOME = Path(os.environ.get("WH40K_HOME") or Path.home() / "warhammer").expanduser().resolve()
DATA = HOME / "wahapedia-data"
ROSTERS = HOME / "rosters"
GAMES = HOME
