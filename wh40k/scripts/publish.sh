#!/usr/bin/env bash
# Build the static site and publish it. Usage: publish.sh [--mine]
#   ALWAYS pass --mine for the live site: without it `s3 sync --delete` removes the published games and rosters.
#   (no flag)  Wahapedia library only, no rosters or games
#   --mine     also publish rosters/ and games/ (personal data)
set -euo pipefail
cd "$(dirname "$0")"
# Build output lives with the private data ($WH40K_HOME, default ~/warhammer), not in the checkout.
HOME_DIR="${WH40K_HOME:-$HOME/warhammer}"
OUT="${WH40K_BUILD:-$HOME_DIR/publish-build}"
case "$OUT" in "$HOME_DIR"/*) ;; *) echo "publish.sh: refusing to build into $OUT (outside $HOME_DIR)" >&2; exit 1 ;; esac
python3 ../app/build_static.py "$OUT" "$@"
BUCKET=$(cd ../terraform && terraform output -raw bucket)
DIST=$(cd ../terraform && terraform output -raw distribution_id)
aws s3 sync "$OUT" "s3://$BUCKET" --delete --only-show-errors
aws cloudfront create-invalidation --distribution-id "$DIST" --paths '/*' --query 'Invalidation.Id' --output text
