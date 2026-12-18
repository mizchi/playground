import argparse
import base64
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re


DIST = Path(__file__).resolve().parent / "dist"
HOST = "127.0.0.1"
LINK = '</dictionary.dict>; rel="compression-dictionary"'
DICTIONARY_ID = '"entries"'
USE_AS_DICTIONARY = f'match="/entries/*", match-dest=("document"), id={DICTIONARY_ID}'
VARY = "Accept-Encoding, Available-Dictionary, Dictionary-ID"


class Site:
    def __init__(self, dist=DIST):
        self.dictionary = (dist / "dictionary.dict").read_bytes()
        self.digest = sha256(self.dictionary).digest()
        self.index = (dist / "index.html").read_bytes()
        self.entries = {}
        for page in sorted((dist / "entries").glob("*.html")):
            dcb = Path(f"{page}.dcb").read_bytes()
            if not dcb.startswith(b"\xffDCB" + self.digest):
                raise ValueError(f"{page.name}.dcb has the wrong dictionary header. Run build.py.")
            self.entries[f"/entries/{page.name}"] = (page.read_bytes(), dcb)
        if not self.entries:
            raise ValueError("No entries in dist/. Run build.py.")


def accepts_dcb(values):
    for value in values:
        for coding in value.split(","):
            name, separator, parameters = coding.partition(";")
            if name.strip().lower() != "dcb":
                continue
            if not separator:
                return True
            weight = re.fullmatch(r"q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)",
                                  parameters.strip(), re.IGNORECASE)
            if weight and float(weight[1]) > 0:
                return True
    return False


def parse_dictionary_hash(values):
    # A 32-byte SHA-256 encodes as 43 base64 characters plus one padding character.
    if len(values) != 1:
        raise ValueError("expected a single dictionary hash")
    digest = re.fullmatch(r":([A-Za-z0-9+/]{43})=?:", values[0].strip(" \t"))
    if not digest:
        raise ValueError("expected a structured-field byte sequence containing a SHA-256 hash")
    return base64.b64decode(digest[1] + "=", validate=True)


class Handler(BaseHTTPRequestHandler):
    def can_serve_dcb(self):
        if not accepts_dcb(self.headers.get_all("Accept-Encoding", [])):
            return False

        available = self.headers.get_all("Available-Dictionary", [])
        if not available:
            return False
        try:
            digest = parse_dictionary_hash(available)
        except ValueError:
            self.log_error("Ignoring malformed Available-Dictionary")
            return False

        ids = [value.strip(" \t") for value in self.headers.get_all("Dictionary-ID", [])]
        return digest == self.server.site.digest and (not ids or ids == [DICTIONARY_ID])

    def send_body(self, body, content_type, headers):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.partition("?")[0]
        site = self.server.site
        html = "text/html; charset=utf-8"
        if path == "/":
            self.send_body(site.index, html, {"Link": LINK})
        elif path == "/dictionary.dict":
            self.send_body(site.dictionary, "application/octet-stream", {
                "Use-As-Dictionary": USE_AS_DICTIONARY,
                "Cache-Control": "public, max-age=31536000, immutable",
            })
        elif path in site.entries:
            plain, dcb = site.entries[path]
            headers = {"Link": LINK, "Vary": VARY}
            if self.can_serve_dcb():
                headers["Content-Encoding"] = "dcb"
                self.send_body(dcb, html, headers)
            else:
                self.send_body(plain, html, headers)
        else:
            self.send_error(404)


class Server(ThreadingHTTPServer):
    def __init__(self, port, site, handler=Handler):
        self.site = site
        # Real browsers require a secure context. Loopback is for local testing.
        super().__init__((HOST, port), handler)


def main():
    parser = argparse.ArgumentParser(description="Serve the CDT trial over loopback.")
    parser.add_argument("port", type=int, nargs="?", default=os.environ.get("PORT", "8377"))
    args = parser.parse_args()
    try:
        site = Site()
    except FileNotFoundError as error:
        parser.exit(1, f"Missing build artifacts. Run build.py first ({error.filename}).\n")
    except ValueError as error:
        parser.exit(1, f"{error}\n")

    with Server(args.port, site) as server:
        print(f"Serving http://localhost:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
