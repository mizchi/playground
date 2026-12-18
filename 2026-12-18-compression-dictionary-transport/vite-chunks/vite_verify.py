#!/usr/bin/env python3
"""Exercise Pattern B negotiation using the real handler and HTTP client parser."""

import argparse
from base64 import b64encode
from contextlib import contextmanager
from functools import partial
from hashlib import sha256
from http.client import HTTPConnection, HTTPResponse
from io import BytesIO
from pathlib import Path
from threading import Thread
from types import SimpleNamespace

from cdt import decode_dcb
from vite_server import DIST, HOST, VENDOR, Handler, Server, Site


class QuietHandler(Handler):
    def log_message(self, format, *args):
        pass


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
    lines.extend(f"{key}: {value}" for key, value in (headers or {}).items())
    socket = MemorySocket(("\r\n".join(lines) + "\r\n\r\n").encode("ascii"))
    QuietHandler(socket, (HOST, 0), SimpleNamespace(site=site))
    with HTTPResponse(MemorySocket(socket.output.getvalue())) as response:
        response.begin()
        return response.status, response.headers, response.read()


@contextmanager
def tcp_client(site):
    with Server(0, site, QuietHandler) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            def request(path, headers=None):
                connection = HTTPConnection(HOST, server.server_port, timeout=5)
                try:
                    connection.request("GET", path, headers=headers or {})
                    with connection.getresponse() as response:
                        return response.status, response.headers, response.read()
                finally:
                    connection.close()

            yield request
        finally:
            server.shutdown()
            thread.join()


def structured_hash(digest):
    return ":" + b64encode(digest).decode("ascii") + ":"


def verify(request, dist):
    passed = failed = 0
    vary = "Accept-Encoding, Available-Dictionary, Dictionary-ID"

    def check(name, outcome):
        nonlocal passed, failed
        print(f"{'PASS' if outcome else 'FAIL'} {name}")
        passed += bool(outcome)
        failed += not outcome

    status, headers, dictionary = request(VENDOR)
    check("vendor advertises the dictionary and returns the original bytes", (
        status == 200 and dictionary == (dist / VENDOR.lstrip("/")).read_bytes()
        and headers["Use-As-Dictionary"] == 'match="/assets/*", match-dest=("script"), id="vendor"'
        and headers["Cache-Control"] == "public, max-age=31536000, immutable"
        and headers["Content-Encoding"] is None
    ))
    digest = sha256(dictionary).digest()
    negotiation = {
        "Accept-Encoding": "gzip, br, dcb;q=0.8",
        "Available-Dictionary": structured_hash(digest),
        "Dictionary-ID": '"vendor"',
    }
    index_status, index_headers, index = request("/", negotiation)
    check("index HTML is served as plain bytes", (
        index_status == 200 and index_headers["Content-Encoding"] is None
        and index == (dist / "index.html").read_bytes()
    ))

    def is_plain(response, original):
        status, headers, body = response
        return status == 200 and headers["Content-Encoding"] is None and headers["Vary"] == vary and body == original

    def is_dcb(response, original):
        status, headers, body = response
        if status != 200 or headers["Content-Encoding"] != "dcb" or headers["Vary"] != vary:
            return False
        try:
            return decode_dcb(body, len(original), dictionary) == original
        except ValueError:
            return False

    for name in ("Charts", "Dashboard", "Editor", "Settings"):
        files = sorted((dist / "assets").glob(f"{name}.*.js"))
        check(f"exactly one built {name} route", len(files) == 1)
        if len(files) != 1:
            continue
        file = files[0]
        path = "/" + file.relative_to(dist).as_posix()
        original = file.read_bytes()
        check(f"{name}: plain route without dictionary headers", is_plain(request(path), original))
        check(f"{name}: valid dcb response and byte-identical round-trip", is_dcb(request(path, negotiation), original))

    fallback = next(iter(sorted((dist / "assets").glob("Dashboard.*.js"))), None)
    if fallback is not None:
        path = "/" + fallback.relative_to(dist).as_posix()
        original = fallback.read_bytes()
        wrong = structured_hash(bytes([digest[0] ^ 1]) + digest[1:])
        for label, header, value in (
            ("wrong hash", "Available-Dictionary", wrong),
            ("malformed hash", "Available-Dictionary", ":invalid:"),
            ("wrong Dictionary-ID", "Dictionary-ID", '"other"'),
            ("dcb;q=0", "Accept-Encoding", "br, dcb;q=0.000"),
            ("dcb token absent", "Accept-Encoding", "br, x-dcb"),
        ):
            check(f"plain fallback with {label}", is_plain(request(path, negotiation | {header: value}), original))
        missing_id = {key: value for key, value in negotiation.items() if key != "Dictionary-ID"}
        check("plain fallback with missing Dictionary-ID", is_plain(request(path, missing_id), original))
    css = next(iter(sorted((dist / "assets").glob("*.css"))), None)
    if css is not None:
        status, headers, body = request("/" + css.relative_to(dist).as_posix(), negotiation)
        check("stylesheet is served as plain bytes", status == 200 and headers["Content-Encoding"] is None and body == css.read_bytes())
    print(f"{passed} PASS / {failed} FAIL")
    return bool(failed)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    transport = parser.add_mutually_exclusive_group()
    transport.add_argument("--in-memory", action="store_true", help="use HTTP in memory (default)")
    transport.add_argument("--tcp", action="store_true", help="use a real loopback TCP socket")
    parser.add_argument("--dist", type=Path, default=DIST)
    args = parser.parse_args()
    try:
        site = Site(args.dist)
        if args.tcp:
            print("Transport: loopback TCP")
            with tcp_client(site) as request:
                return verify(request, args.dist)
        print("Transport: in-memory HTTP")
        return verify(partial(memory_request, site), args.dist)
    except (OSError, ValueError) as error:
        print(f"FAIL verification could not finish: {error}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
