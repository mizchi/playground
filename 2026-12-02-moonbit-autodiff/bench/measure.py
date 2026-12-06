#!/usr/bin/env python3
"""Run the bench executable in a fresh process per configuration and report
time per call (printed by the program) and the process's peak RSS."""
import resource
import subprocess
import sys

exe = sys.argv[1]
configs = [
    ("rosen", "primal", 1_000_000, 20),
    ("rosen", "fwd", 1_000_000, 20),
    ("rosen", "rev", 1_000_000, 20),
    ("rosen", "primal", 10_000_000, 3),
    ("rosen", "rev", 10_000_000, 3),
    ("layer", "primal", 1000, 20),
    ("layer", "rev", 1000, 20),
    ("layer", "primal", 3000, 3),
    ("layer", "rev", 3000, 3),
]
print(f"| func | mode | n | ms/call | peak RSS (MB) |")
print(f"|---|---|---|---|---|")
for which, mode, n, reps in configs:
    out = subprocess.run([exe, which, mode, str(n), str(reps)], capture_output=True, text=True).stdout
    # ru_maxrss of children is cumulative max; run each in its own python child
    rss = subprocess.run(
        [sys.executable, "-c",
         "import resource,subprocess,sys;subprocess.run(sys.argv[1:],capture_output=True);"
         "print(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss)",
         exe, which, mode, str(n), "1"],
        capture_output=True, text=True).stdout.strip()
    ms = out.split(": ")[1].split(" ms")[0]
    print(f"| {which} | {mode} | {n:,} | {float(ms):.1f} | {int(rss)/1024:.0f} |")
