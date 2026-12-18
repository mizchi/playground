import argparse
import base64
from contextlib import contextmanager
from functools import partial
from hashlib import sha256
from http.client import HTTPConnection, HTTPResponse
from io import BytesIO
from threading import Thread
from types import SimpleNamespace

from brotli_codec import decompress
from build import DIST, print_sizes
from samples import sample_pages
from server import HOST, Handler, Server, Site


class QuietHandler(Handler):
    def log_message(self, format, *args):
        pass


@contextmanager
def loopback_client(site):
    with Server(0, site, QuietHandler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            def request(path, headers=None):
                conn = HTTPConnection(HOST, server.server_port, timeout=5)
                try:
                    conn.request("GET", path, headers=headers or {})
                    with conn.getresponse() as response:
                        return response.status, response.headers, response.read()
                finally:
                    conn.close()

            yield request
        finally:
            server.shutdown()
            thread.join()


class MemorySocket:
    def __init__(self, data):
        self.input = BytesIO(data)
        self.output = BytesIO()

    def makefile(self, mode, *args):
        return self.input

    def sendall(self, data):
        self.output.write(data)


def memory_request(site, path, headers=None):
    lines = [f"GET {path} HTTP/1.1", "Host: localhost"]
    lines.extend(f"{name}: {value}" for name, value in (headers or {}).items())
    sock = MemorySocket(("\r\n".join(lines) + "\r\n\r\n").encode("ascii"))
    QuietHandler(sock, (HOST, 0), SimpleNamespace(site=site))
    sock.output.seek(0)
    with HTTPResponse(MemorySocket(sock.output.read())) as response:
        response.begin()
        return response.status, response.headers, response.read()


def available_dictionary(digest):
    return f":{base64.b64encode(digest).decode('ascii')}:"


def verify(request):
    passed = failed = 0

    def check(name, condition):
        nonlocal passed, failed
        print(f"{'PASS' if condition else 'FAIL'} {name}")
        passed += bool(condition)
        failed += not condition

    pages = {f"/entries/{name}": body for name, body in sorted(sample_pages().items())}
    first, original = next(iter(pages.items()))
    link = '</dictionary.dict>; rel="compression-dictionary"'
    vary = "Accept-Encoding, Available-Dictionary, Dictionary-ID"
    index, first_visit = request("/"), request(first)
    check("dictionary Link on / and the first entry", all(
        status == 200 and headers["Link"] == link for status, headers, _ in (index, first_visit)
    ))

    status, headers, dictionary = request("/dictionary.dict")
    check("dictionary bytes, Use-As-Dictionary, content type, and cache lifetime", (
        status == 200
        and headers["Use-As-Dictionary"] == 'match="/entries/*", match-dest=("document"), id="entries"'
        and headers["Content-Type"] == "application/octet-stream"
        and headers["Cache-Control"] == "public, max-age=31536000, immutable"
        and dictionary == (DIST / "dictionary.dict").read_bytes()
    ))

    def is_plain(result, expected):
        status, headers, body = result
        return (status == 200 and headers["Content-Encoding"] is None
                and headers["Content-Type"] == "text/html; charset=utf-8"
                and headers["Vary"] == vary and body == expected)

    check("plain HTML without dictionary headers, with Vary", is_plain(first_visit, original))
    digest = sha256(dictionary).digest()
    negotiation = {
        "Accept-Encoding": "gzip, br, dcb",
        "Available-Dictionary": available_dictionary(digest),
        "Dictionary-ID": '"entries"',
    }

    def is_dcb(result, expected):
        status, headers, body = result
        if (status != 200 or headers["Content-Encoding"] != "dcb" or headers["Vary"] != vary
                or headers["Link"] != link or body[:36] != b"\xffDCB" + digest):
            return False
        try:
            return decompress(body[36:], len(expected), dictionary) == expected
        except ValueError:
            return False

    for path, expected in pages.items():
        check(f"dcb header and byte-identical round-trip for {path}",
              is_dcb(request(path, negotiation), expected))

    wrong_hash = available_dictionary(bytes([digest[0] ^ 1]) + digest[1:])
    for label, key, value in (
        ("wrong dictionary hash", "Available-Dictionary", wrong_hash),
        ("malformed dictionary hash", "Available-Dictionary", ":%%%:"),
        ("wrong Dictionary-ID", "Dictionary-ID", '"other"'),
        ("dcb;q=0", "Accept-Encoding", "br, dcb;q=0.000"),
        ("a different encoding token", "Accept-Encoding", "x-dcb"),
    ):
        check(f"plain fallback with {label}",
              is_plain(request(first, negotiation | {key: value}), original))

    without_id = {key: value for key, value in negotiation.items() if key != "Dictionary-ID"}
    check("dcb with the correct hash and no Dictionary-ID", is_dcb(request(first, without_id), original))
    check("no dcb on / with dictionary headers", request("/", negotiation)[1]["Content-Encoding"] is None)
    print(f"{passed} passed, {failed} failed\n")
    print_sizes()
    return bool(failed)


def main():
    parser = argparse.ArgumentParser(description="Verify the CDT trial after running build.py.")
    parser.add_argument("--in-memory", action="store_true",
                        help="exercise the HTTP handler and parser without opening a TCP socket")
    args = parser.parse_args()
    try:
        site = Site()
        if args.in_memory:
            print("Transport: in-memory HTTP (no TCP socket)")
            return verify(partial(memory_request, site))
        print("Transport: loopback TCP (ephemeral port)")
        with loopback_client(site) as request:
            return verify(request)
    except (OSError, ValueError) as error:
        print(f"FAIL verification could not finish: {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
