#!/usr/bin/env python3
"""Serve the Pattern B-vendor demo over HTTP."""

import argparse
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from mimetypes import guess_type
import os
from pathlib import Path

from cdt import encode_dcb
from server import accepts_dcb, parse_dictionary_hash


DIST = Path(__file__).resolve().parent / "app" / "dist"
HOST = "127.0.0.1"
VENDOR = "/assets/vendor.js"
DICTIONARY_ID = '"vendor"'
USE_AS_DICTIONARY = 'match="/assets/*", match-dest=("script"), id="vendor"'
CACHE_CONTROL = "public, max-age=31536000, immutable"
VARY = "Accept-Encoding, Available-Dictionary, Dictionary-ID"
JAVASCRIPT = "text/javascript; charset=utf-8"


class Site:
    def __init__(self, dist=DIST):
        self.index = (dist / "index.html").read_bytes()
        self.dictionary = (dist / VENDOR.lstrip("/")).read_bytes()
        self.digest = sha256(self.dictionary).digest()
        self.assets = {}
        self.variants = {}
        for asset in sorted((dist / "assets").rglob("*")):
            if not asset.is_file():
                continue
            url = "/" + asset.relative_to(dist).as_posix()
            if url != VENDOR:
                plain = asset.read_bytes()
                self.assets[url] = plain
                self.variants[url] = encode_dcb(plain, self.dictionary)


class Handler(BaseHTTPRequestHandler):
    def can_serve_dcb(self):
        ids = [value.strip(" \t") for value in self.headers.get_all("Dictionary-ID", [])]
        if ids != [DICTIONARY_ID]:
            return False
        if not accepts_dcb(self.headers.get_all("Accept-Encoding", [])):
            return False
        try:
            return parse_dictionary_hash(self.headers.get_all("Available-Dictionary", [])) == self.server.site.digest
        except ValueError:
            return False

    def send_body(self, body, content_type, headers=None):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.partition("?")[0]
        site = self.server.site
        if path == "/":
            self.send_body(site.index, "text/html; charset=utf-8")
        elif path == VENDOR:
            self.send_body(site.dictionary, JAVASCRIPT, {
                "Use-As-Dictionary": USE_AS_DICTIONARY,
                "Cache-Control": CACHE_CONTROL,
            })
        elif path not in site.assets:
            self.send_error(404)
        elif path.endswith(".js"):
            headers = {"Vary": VARY}
            if self.can_serve_dcb():
                headers["Content-Encoding"] = "dcb"
                self.send_body(site.variants[path], JAVASCRIPT, headers)
            else:
                self.send_body(site.assets[path], JAVASCRIPT, headers)
        else:
            self.send_body(site.assets[path], guess_type(path)[0] or "application/octet-stream")


class Server(ThreadingHTTPServer):
    def __init__(self, port, site, handler=Handler):
        self.site = site
        super().__init__((HOST, port), handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, default=os.environ.get("PORT", "8378"))
    parser.add_argument("--dist", type=Path, default=DIST)
    args = parser.parse_args()
    try:
        with Server(args.port, Site(args.dist)) as server:
            print(f"Serving http://localhost:{server.server_port}", flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
