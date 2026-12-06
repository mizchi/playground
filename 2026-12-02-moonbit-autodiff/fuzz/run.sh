#!/bin/sh
# Differential fuzzing of adgen: random programs vs finite differences.
# Usage: fuzz/run.sh [seed] [count] [ext|full]
set -e
here="$(cd "$(dirname "$0")" && pwd)"
seed="${1:-1}"
count="${2:-50}"
mode="${3:-}"
work="${FUZZ_WORK:-$here/work}"
mkdir -p "$work"
cat > "$work/moon.mod" <<'MOD'
name = "mizchi/adgen_fuzz"

version = "0.1.0"

preferred_target = "native"
MOD
printf 'import {\n  "moonbitlang/core/math",\n  "moonbitlang/core/cmp",\n}\n\nwarnings = "-unused_value-unused_mut"\n' > "$work/moon.pkg"
python3 "$here/gen.py" "$work" "$seed" "$count" $mode
moon -C "$here/../adgen" run --target native cmd/main -- "$work/cases.mbt" "$work/cases.g.mbt" 1>&2
cd "$work" && moon test 2>&1 | grep -E "FAILED|Total|Error" -A6
