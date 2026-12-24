#!/usr/bin/env bash
# Extract every external http(s) URL from the frontend source and check it.
# The site is a client-rendered SPA, so crawling the live site only sees the
# empty shell; the source is the only place the real links live.
set -uo pipefail

# Bot-hostile sites that answer 403/999 to non-browsers, plus URL templates.
IGNORE='linkedin\.com|marbleheadschools\.org|hpe\.com|chess\.com|projecteuler\.net|twitter\.com|x\.com|\$\{|\{\{|example\.com|localhost|w3\.org|schema\.org|12345abcde'

# Known-broken links tracked elsewhere; delete each entry when it is fixed.
#   jupyter.charliebushman.com  -> #268 (site not deployed)
#   minecraft_for_all, umdphysics.umd.edu faculty page -> #278 (dead links)
KNOWN_BROKEN='jupyter\.charliebushman\.com|Ulthran/minecraft_for_all|umdphysics\.umd\.edu/people'
IGNORE="$IGNORE|$KNOWN_BROKEN"

# A template literal such as `https://host${path}` is cut at the `{`, so the trailing `$` is stripped too.
urls=$(grep -rhoE "https?://[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]+" frontend/src games/src \
  --include='*.vue' --include='*.js' --include='*.html' 2>/dev/null \
  | sed -E "s/[.,;:)'\"$]+$//" | grep -Ev "$IGNORE" | sort -u)

fail=0
for u in $urls; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -L --max-time 20 --retry 2 --retry-delay 3 \
    -A 'Mozilla/5.0 (health-check)' "$u")
  case "$code" in
    2*|3*) ;;
    *) echo "BROKEN ($code): $u"; fail=1 ;;
  esac
done
echo "Checked $(echo "$urls" | wc -l) URLs"
exit $fail
