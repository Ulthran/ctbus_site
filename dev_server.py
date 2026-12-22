#!/usr/bin/env python3
"""Development server for ctbus_site.

Serves files from the frontend/src directory and falls back to index.html for
routes without a file extension. Like the Terraform deploy, it fills in the
placeholders (ASSETS_BASE_URL, SPOTIFY_PLAYLISTS_URL, ENV_NAME) in html/js/vue
files, so images and the environment banner work locally.
"""

import argparse
import http.server
import os
import socketserver

KNOWN_EXTENSIONS = {".html", ".css", ".js", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".svg", ".json", ".vue", ".txt", ".xml"}
SUBSTITUTED_EXTENSIONS = {".html", ".js", ".vue"}


class SPARequestHandler(http.server.SimpleHTTPRequestHandler):
    """Serve index.html for any path without a file extension; fill in placeholders."""

    replacements: dict = {}

    def do_GET(self):
        url_path = self.path.split("?", 1)[0]
        fs_path = self.translate_path(url_path)
        ext = os.path.splitext(url_path)[1]
        if not os.path.exists(fs_path) and ext not in KNOWN_EXTENSIONS:
            url_path, ext = "/index.html", ".html"
            fs_path = self.translate_path(url_path)
        if ext in SUBSTITUTED_EXTENSIONS and os.path.isfile(fs_path):
            with open(fs_path, encoding="utf-8") as f:
                text = f.read()
            for placeholder, value in self.replacements.items():
                text = text.replace(placeholder, value)
            data = text.encode("utf-8")
            content_type = "text/html" if ext == ".html" else "text/javascript" if ext == ".js" else "text/plain"
            self.send_response(200)
            self.send_header("Content-Type", f"{content_type}; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        self.path = url_path
        super().do_GET()


def run(port: int, directory: str, replacements: dict) -> None:
    SPARequestHandler.replacements = replacements
    handler = lambda *args, **kwargs: SPARequestHandler(*args, directory=directory, **kwargs)
    with socketserver.TCPServer(("", port), handler) as httpd:
        print(f"Serving {directory} at http://localhost:{port}")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopping server...")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run local dev server.")
    parser.add_argument("--port", "-p", type=int, default=8000)
    parser.add_argument(
        "--dir",
        "-d",
        default="frontend/src",
        help="Directory to serve",
    )
    parser.add_argument("--assets-base-url", default="https://assets.charliebushman.com")
    parser.add_argument(
        "--playlists-url",
        default="",
        help="Spotify playlists endpoint (empty: the Music page shows its error state)",
    )
    parser.add_argument("--env-name", default="local")
    args = parser.parse_args()
    run(
        args.port,
        args.dir,
        {
            "ASSETS_BASE_URL": args.assets_base_url,
            "SPOTIFY_PLAYLISTS_URL": args.playlists_url,
            "ENV_NAME": args.env_name,
        },
    )
