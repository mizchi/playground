#!/bin/sh
# Pre-build hook: run the adgen transformer (sibling module) on $1, write $2.
# Build logs are silenced; adgen's own error messages go to stderr.
set -e
here="$(cd "$(dirname "$0")" && pwd)"
abs() { echo "$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; }
in="$(abs "$1")"
out="$(abs "$2")"
moon -C "$here/../adgen" run --target native cmd/main -- "$in" "$out" 1>&2
