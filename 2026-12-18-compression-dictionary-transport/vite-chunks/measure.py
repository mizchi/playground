#!/usr/bin/env python3
"""Build the Vite experiment and measure shared Brotli response bodies."""

from collections import defaultdict
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory

from cdt import HEADER_SIZE, QUALITY, compress, decode_dcb, decompress, encode_dcb


ROOT = Path(__file__).resolve().parent
APP = ROOT / "app"
OUT = ROOT / "out"
ROUTES = ("Dashboard", "Editor", "Charts", "Settings")
WINDOW = 64
STEP = 16
DICTIONARY_LIMIT = 128 * 1024
HASHED_STEM = re.compile(r"\.[A-Za-z0-9_-]{8}$")
VARIANTS = {
    "v2-route": (
        "src/routes/Dashboard.jsx",
        'title="Observation dashboard"',
        'title="Field observation dashboard"',
        "Dashboard",
    ),
    "v2-shared": (
        "src/shared/format.js",
        "const formatLocale = 'en-US'",
        "const formatLocale = 'en-GB'",
        "shared",
    ),
}


@dataclass(frozen=True)
class Asset:
    file: str
    body: bytes
    br: int

    @classmethod
    def read(cls, path, root):
        body = path.read_bytes()
        return cls(path.relative_to(root).as_posix(), body, len(compress(body)))

    def sizes(self):
        return {"file": self.file, "raw": len(self.body), "br": self.br}


def npm_environment():
    env = os.environ.copy()
    shims = Path.home() / ".local/share/mise/shims"
    if shims.is_dir():
        env["PATH"] = str(shims) + os.pathsep + env.get("PATH", os.defpath)
    return env


def build(app, env, version):
    print(f"\nBuilding {version}", flush=True)
    subprocess.run(["npm", "run", "build"], cwd=app, env=env, check=True)
    destination = OUT / version
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(app / "dist", destination)
    return destination


def build_variant(version, change, env):
    relative_file, before, after, _ = change
    with TemporaryDirectory(prefix=f"cdt-vite-{version}-") as temporary:
        app = Path(temporary) / "app"
        shutil.copytree(APP, app, ignore=shutil.ignore_patterns("node_modules", "dist", "dist-*"))
        (app / "node_modules").symlink_to(APP / "node_modules", target_is_directory=True)
        source_path = app / relative_file
        source = source_path.read_text(encoding="utf-8")
        if source.count(before) != 1 or before == after:
            raise ValueError(f"{version}: expected exactly one occurrence of {before!r} in {relative_file}")
        source_path.write_text(source.replace(before, after, 1), encoding="utf-8")
        return build(app, env, version)


def inventory(dist):
    assets = {}
    for path in sorted((dist / "assets").glob("*.js")):
        name = HASHED_STEM.sub("", path.stem)
        if name in assets:
            raise ValueError(f"Duplicate chunk name {name!r} in {dist}")
        assets[name] = Asset.read(path, dist)
    expected = {"index", "vendor", "shared", *ROUTES}
    if assets.keys() != expected:
        raise ValueError(f"Expected chunks {sorted(expected)}, found {sorted(assets)}")
    support = {"index.html": Asset.read(dist / "index.html", dist)}
    for path in sorted((dist / "assets").glob("*.css")):
        support[HASHED_STEM.sub("", path.stem) + ".css"] = Asset.read(path, dist)
    return assets, support


def repeated_dictionary(chunks):
    matches = defaultdict(set)
    for name, chunk in chunks.items():
        for offset in range(0, len(chunk.body) - WINDOW + 1, STEP):
            block = chunk.body[offset:offset + WINDOW]
            matches[sha256(block).digest(), block].add(name)
    repeated = [block for (_, block), names in matches.items() if len(names) >= 2]
    # Every selected block has an independent source for every target chunk.
    selected = repeated[:DICTIONARY_LIMIT // WINDOW]
    return b"".join(selected), len(repeated), len(selected)


def measure_chunk(chunk, dictionary):
    encoded = encode_dcb(chunk.body, dictionary)
    try:
        valid = decode_dcb(encoded, len(chunk.body), dictionary) == chunk.body
    except ValueError:
        valid = False
    return chunk.sizes() | {
        "dcb": len(encoded),
        "saving_vs_br": chunk.br - len(encoded),
        "roundtrip_pass": valid,
    }


def roundtrips(rows):
    passed = sum(row["roundtrip_pass"] for row in rows.values())
    return {"pass": passed, "fail": len(rows) - passed}


def dcb_totals(rows):
    totals = {field: sum(row[field] for row in rows.values()) for field in ("raw", "br", "dcb")}
    return totals | {"saving_vs_br": totals["br"] - totals["dcb"]}


def measure_routes(chunks, dictionary):
    rows = {name: measure_chunk(chunks[name], dictionary) for name in ROUTES}
    return {"routes": rows, "totals": dcb_totals(rows), "roundtrips": roundtrips(rows)}


def measure_a(chunks):
    dictionary, repeated_count, selected_count = repeated_dictionary(chunks)
    compressed = compress(dictionary)
    if decompress(compressed, len(dictionary)) != dictionary:
        raise ValueError("Separate dictionary did not survive plain Brotli round-trip")
    OUT.joinpath("dictionary.bin").write_bytes(dictionary)
    OUT.joinpath("dictionary.bin.br").write_bytes(compressed)
    pattern = measure_routes(chunks, dictionary)
    saving = pattern["totals"]["saving_vs_br"]
    return pattern | {
        "dictionary": {
            "raw": len(dictionary), "br": len(compressed), "window": WINDOW, "step": STEP,
            "cap": DICTIONARY_LIMIT, "repeated_windows": repeated_count, "selected_windows": selected_count,
        },
        "break_even_visits": (len(compressed) + saving - 1) // saving if saving > 0 else None,
    }


def measure_b(chunks, name):
    if name in ROUTES:
        raise ValueError("A route cannot serve as its own dictionary")
    dictionary = chunks[name]
    return measure_routes(chunks, dictionary.body) | {
        "dictionary": dictionary.sizes() | {"extra_transfer": 0},
    }


def measure_update(old, old_support, version, change, env):
    new, new_support = inventory(build_variant(version, change, env))
    if new_support.keys() != old_support.keys():
        raise ValueError(f"{version} changed the set of non-JavaScript assets")
    unchanged = []
    rows = {}
    for name, chunk in new.items():
        previous = old[name]
        # A new URL also needs fetching when the cached bytes only exist at the old URL.
        if chunk == previous:
            unchanged.append(name)
            continue
        row = chunk.sizes() | {"previous_file": previous.file}
        if chunk.body != previous.body:
            row |= measure_chunk(chunk, previous.body)
        rows[name] = row
    if change[3] not in rows or "dcb" not in rows[change[3]]:
        raise ValueError(f"{version} did not change the contents of {change[3]}")
    delta = {name: row for name, row in rows.items() if "dcb" in row}
    support = {name: new_support[name].sizes() for name in new_support if new_support[name] != old_support[name]}
    totals = dcb_totals(delta)
    other_br = sum(row["br"] for row in support.values()) + sum(row["br"] for name, row in rows.items() if name not in delta)
    return {
        "edit": {"file": change[0], "before": change[1], "after": change[2]},
        "changed_chunks": delta,
        "renamed_chunks": {name: row for name, row in rows.items() if name not in delta},
        "unchanged_chunks": unchanged,
        "changed_non_js": support,
        "totals": totals,
        "transfer": {"unchanged_cached": 0, "other_br": other_br, "br": totals["br"] + other_br,
                     "dcb_plus_br": totals["dcb"] + other_br, "saving_vs_br": totals["saving_vs_br"]},
        "roundtrips": roundtrips(delta),
    }


def transfer_scenarios(chunks, support, separate, vendor, shared):
    shell = sum(chunks[name].br for name in ("index", "vendor", "shared")) + sum(asset.br for asset in support.values())
    route_br = separate["totals"]["br"]
    scenarios = {
        "br": (0, route_br),
        "a": (separate["dictionary"]["br"], separate["totals"]["dcb"]),
        "b_vendor": (vendor["dictionary"]["extra_transfer"], vendor["totals"]["dcb"]),
        "b_shared": (shared["dictionary"]["extra_transfer"], shared["totals"]["dcb"]),
        "c": (0, route_br),
    }
    return {
        name: {"shell_br": shell, "dictionary_br": fee, "first_visit": shell + fee,
               "lazy_all_routes": routes, "first_visit_and_all_routes": shell + fee + routes,
               "saving_vs_br_combined": route_br - fee - routes}
        for name, (fee, routes) in scenarios.items()
    }


def versions(env):
    tools = {"node": subprocess.check_output(["node", "--version"], env=env, text=True).strip()}
    for name in ("vite", "react", "react-dom", "@vitejs/plugin-react", "marked", "rollup", "esbuild"):
        tools[name] = json.loads((APP / "node_modules" / name / "package.json").read_text())["version"]
    return tools


def print_rows(title, rows):
    print(f"\n{title}")
    print(f"{'Chunk':<16} {'Raw':>9} {'BR':>9} {'DCB':>9} {'Saved':>9}")
    for name, row in rows.items():
        dcb, saving = (f"{row[key]:,}" if key in row else "—" for key in ("dcb", "saving_vs_br"))
        print(f"{name:<16} {row['raw']:>9,} {row['br']:>9,} {dcb:>9} {saving:>9}")


def print_results(results):
    print_rows("v1 JavaScript (bytes)", results["inventory"] | {"Total": results["inventory_total"]})
    for name, pattern in results["patterns"].items():
        cases = pattern.items() if name == "c" else [(name, pattern)]
        for label, case in cases:
            rows = case.get("routes", case.get("changed_chunks"))
            counts = case["roundtrips"]
            print_rows(label, rows | {"Total": case["totals"]})
            print(f"Round-trips: {counts['pass']} PASS / {counts['fail']} FAIL")
            if name == "a":
                dictionary = case["dictionary"]
                visits = case["break_even_visits"] or "never (saving <= 0)"
                print(f"Dictionary: {dictionary['raw']:,} raw B, {dictionary['br']:,} BR B. Break-even: {visits}.")
            elif name in ("b_vendor", "b_shared"):
                print("Dictionary transfer: 0 B. The initial shell already includes it.")
            else:
                cached = ", ".join(case["unchanged_chunks"]) or "none"
                transfer = case["transfer"]
                print(f"Cached unchanged chunks: {cached} (0 B).")
                print(f"Update incl. other assets: {transfer['br']:,} BR B / {transfer['dcb_plus_br']:,} DCB + BR B.")
    print("\nFirst visit and subsequent lazy loads (bytes)")
    print(f"{'Pattern':<16} {'First visit':>12} {'Dictionary*':>12} {'Lazy routes':>12} {'Combined':>12}")
    for name, row in results["transfer"].items():
        print(f"{name:<16} {row['first_visit']:>12,} {row['dictionary_br']:>12,} "
              f"{row['lazy_all_routes']:>12,} {row['first_visit_and_all_routes']:>12,}")
    print("* Dictionary transfer is included in the first visit.")


def main():
    env = npm_environment()
    if not (APP / "node_modules").is_dir():
        raise SystemExit("Install the app dependencies with npm install in app/ first.")
    chunks, support = inventory(build(APP, env, "v1"))
    separate = measure_a(chunks)
    vendor, shared = (measure_b(chunks, name) for name in ("vendor", "shared"))
    updates = {version: measure_update(chunks, support, version, change, env) for version, change in VARIANTS.items()}
    cases = [separate, vendor, shared, *updates.values()]
    counts = {key: sum(case["roundtrips"][key] for case in cases) for key in ("pass", "fail")}
    results = {
        "versions": versions(env),
        "brotli_quality": QUALITY,
        "dcb_header_bytes": HEADER_SIZE,
        "inventory": {name: chunk.sizes() for name, chunk in chunks.items()},
        "inventory_total": {"raw": sum(len(chunk.body) for chunk in chunks.values()),
                            "br": sum(chunk.br for chunk in chunks.values())},
        "non_js": {name: asset.sizes() for name, asset in support.items()},
        "patterns": {"a": separate, "b_vendor": vendor, "b_shared": shared, "c": updates},
        "roundtrips": counts,
        "transfer": transfer_scenarios(chunks, support, separate, vendor, shared),
    }
    (ROOT / "results.json").write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    print_results(results)
    print(f"\nTotal round-trips: {counts['pass']} PASS / {counts['fail']} FAIL")
    return bool(counts["fail"])


if __name__ == "__main__":
    raise SystemExit(main())
