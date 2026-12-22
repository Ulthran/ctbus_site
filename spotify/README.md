# spotify

Lambda (function URL) that lists the owner's monthly playlists for `/music`.

- Credentials live in SSM Parameter Store as SecureStrings, put by hand (never in Terraform or the Lambda
  environment): `/ctbus-site/spotify/client_id`, `/client_secret`, `/refresh_token`.
- It uses `GET /me/playlists` with the owner's refresh token. The older `GET /users/{id}/playlists` (client
  credentials) stopped returning playlists created after Oct 2025.
- **If the refresh token is revoked or expires** the endpoint returns 502 (after 30 s of stale data), `/music`
  shows its error state, and the weekly `periodic-health-checks` job fails. Fix: sign in as
  `ctbus-user`/`ctbus-admin` (`awslogin user`) and run `python3 spotify/scripts/authorize.py`, then approve the
  Spotify consent page as the playlist owner. The redirect URI `http://127.0.0.1:8888/callback` must be
  registered in the Spotify app settings.
- Spotify Development Mode ("Personal" tier) rules apply: non-commercial, owner has Premium, up to five users.
