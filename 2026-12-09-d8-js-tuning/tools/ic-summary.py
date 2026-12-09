#!/usr/bin/env python3
"""Summarize the IC events of a V8 log written with --log-ic.

usage: python3 tools/ic-summary.py ic.log [--key NAME] [--all]

One line per access site (line:column of the property access, and the key):
  misses  how many times the IC went to the runtime (each miss is one log line)
  maps    how many different receiver maps the IC saw
  states  the state path, e.g. 0 -> 1 -> P -> N

IC states (src/ic/ic.cc, IC::TransitionMarkFromState):
  X no feedback (no feedback vector yet), 0 uninitialized, 1 monomorphic,
  ^ recompute handler, P polymorphic, H homomorphic (many maps, same handler),
  N megamorphic, G generic

By default only sites whose last state is not monomorphic are shown; --all
shows every site.
"""
import argparse
import collections
import csv

IC_KINDS = {
    "LoadIC", "KeyedLoadIC", "LoadGlobalIC", "StoreIC", "KeyedStoreIC",
    "StoreGlobalIC", "StoreInArrayLiteralIC", "DefineNamedOwnIC",
    "DefineKeyedOwnIC",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("log")
    ap.add_argument("--key", help="only this property name")
    ap.add_argument("--all", action="store_true", help="also show monomorphic sites")
    args = ap.parse_args()

    sites = collections.OrderedDict()
    with open(args.log, newline="") as f:
        for row in csv.reader(f):
            if not row or row[0] not in IC_KINDS or len(row) < 9:
                continue
            kind, _pc, _time, line, col, old, new, map_addr, key = row[:9]
            if args.key and key != args.key:
                continue
            site = sites.setdefault((kind, int(line), int(col), key),
                                    {"misses": 0, "maps": set(), "states": []})
            site["misses"] += 1
            site["maps"].add(map_addr)
            if not site["states"]:
                site["states"].append(old)
            if site["states"][-1] != new:
                site["states"].append(new)

    print(f"{'site':<12}{'kind':<14}{'key':<14}{'misses':>7}{'maps':>6}  states")
    for (kind, line, col, key), s in sites.items():
        if not args.all and s["states"][-1] in ("1", "0", "X"):
            continue
        print(f"{f'{line}:{col}':<12}{kind:<14}{key[:13]:<14}{s['misses']:>7}"
              f"{len(s['maps']):>6}  {' -> '.join(s['states'])}")


if __name__ == "__main__":
    main()
