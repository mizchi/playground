# Summarize LoadIC state transitions of the `.a` load per case from a V8 --log-ic file.
# States: 0 = uninitialized, 1 = monomorphic, P = polymorphic, N = megamorphic.
import csv, sys, collections
names = open(sys.argv[2]).read().split("\n") if len(sys.argv) > 2 else None
by_line = collections.OrderedDict()
for row in csv.reader(open(sys.argv[1])):
    if row and row[0] == "LoadIC" and len(row) > 8 and row[8] == "a":
        line = int(row[3])
        rec = by_line.setdefault(line, {"states": [], "misses": 0})
        rec["misses"] += 1
        for s in (row[5], row[6]):
            if s not in rec["states"]:
                rec["states"].append(s)
for line, rec in sorted(by_line.items()):
    label = names[line - 3] if names and 0 <= line - 3 < len(names) else f"line {line}"
    print(f"{label:34s} {' -> '.join(rec['states']):14s} IC misses: {rec['misses']} (60 loads, 20 objects)")
