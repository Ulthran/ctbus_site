#!/bin/sh
# Refresh data (if upstream changed), rebuild db, serve on :8040
cd "$(dirname "$0")" && python3 fetch.py && python3 build_db.py && exec python3 -m uvicorn api:app --port 8040
