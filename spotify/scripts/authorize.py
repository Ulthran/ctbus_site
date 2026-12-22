"""One-time (and renewal) Spotify sign-in for the playlists Lambda.

Run this as the playlist owner whenever the Lambda starts returning 502 (the weekly health check will
fail too): it opens Spotify's consent page, receives the callback on 127.0.0.1:8888, and stores the new
refresh token in SSM as a SecureString. Nothing secret is printed or written to disk.

Requirements: the AWS CLI signed in with a role that can read /ctbus-site/spotify/client_* and write
/ctbus-site/spotify/refresh_token (AWS_PROFILE, default ctbus-user), and the redirect URI below
registered in the Spotify app's settings.
"""

import base64
import http.server
import json
import os
import secrets
import subprocess  # nosec B404 - runs the AWS CLI with fixed arguments
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

REDIRECT = "http://127.0.0.1:8888/callback"
SCOPES = "playlist-read-private playlist-read-collaborative"
ENV = {**os.environ, "AWS_PROFILE": os.environ.get("AWS_PROFILE", "ctbus-user")}


def ssm_get():
    out = subprocess.check_output(  # nosec B603 - fixed arguments, no user input
        [
            "aws",
            "ssm",
            "get-parameters",
            "--with-decryption",
            "--output",
            "json",
            "--names",
            "/ctbus-site/spotify/client_id",
            "/ctbus-site/spotify/client_secret",
        ],
        env=ENV,
    )
    return {
        p["Name"].rsplit("/", 1)[1]: p["Value"] for p in json.loads(out)["Parameters"]
    }


def main():
    creds = ssm_get()
    state = secrets.token_urlsafe(16)
    got = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            got.update(
                {
                    k: v[0]
                    for k, v in urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query
                    ).items()
                }
            )
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"Done. You can close this tab.")

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 8888), Handler)
    url = "https://accounts.spotify.com/authorize?" + urllib.parse.urlencode(
        {
            "client_id": creds["client_id"],
            "response_type": "code",
            "redirect_uri": REDIRECT,
            "scope": SCOPES,
            "state": state,
        }
    )
    print("Opening Spotify consent page; approve it as the playlist owner...")
    webbrowser.open(url)
    while "code" not in got and "error" not in got:
        server.handle_request()
    if got.get("state") != state or "code" not in got:
        sys.exit(f"Authorization failed: {got.get('error', 'state mismatch')}")

    basic = base64.b64encode(
        f"{creds['client_id']}:{creds['client_secret']}".encode()
    ).decode()
    body = urllib.parse.urlencode(
        {
            "grant_type": "authorization_code",
            "code": got["code"],
            "redirect_uri": REDIRECT,
        }
    ).encode()
    req = urllib.request.Request(
        "https://accounts.spotify.com/api/token",
        data=body,
        headers={"Authorization": f"Basic {basic}"},
    )
    try:
        # nosec B310 - the URL is a fixed https endpoint
        resp = urllib.request.urlopen(req)  # nosec B310
        token = json.load(resp)
    except urllib.error.HTTPError as e:
        sys.exit(f"Token exchange failed: HTTP {e.code}")

    with tempfile.NamedTemporaryFile("w", delete=False) as f:
        os.chmod(f.name, 0o600)
        f.write(token["refresh_token"])
    try:
        subprocess.check_call(  # nosec B603 - fixed arguments, no user input
            [
                "aws",
                "ssm",
                "put-parameter",
                "--name",
                "/ctbus-site/spotify/refresh_token",
                "--type",
                "SecureString",
                "--overwrite",
                "--value",
                f"file://{f.name}",
                "--query",
                "Version",
                "--output",
                "text",
            ],
            env=ENV,
        )
    finally:
        os.remove(f.name)
    print("Stored the new refresh token. The Lambda picks it up within 5 minutes.")


if __name__ == "__main__":
    main()
