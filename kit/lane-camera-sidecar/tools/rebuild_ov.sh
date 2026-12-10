#!/usr/bin/env bash
# rebuild_ov.sh: deletes the old OV sidecar binary, then builds it with `make target` (OV is 1 by default in the Makefile),
# and checks that the new binary is newer than the sources it was built from.
#   bash tools/rebuild_ov.sh        (from kit/lane-camera-sidecar, in WSL)
set -uo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
cd "$SIDECAR" || exit 1

BIN="build/ov/target/lane-camera-sidecar"

echo "== remove the old binary: $BIN"
rm -f "$BIN"

echo "== make target"
if ! make target; then
    echo "BUILD FAILED"
    exit 1
fi

echo "== check"
if [ ! -f "$BIN" ]; then
    echo "NO BINARY: $BIN was not made"
    exit 1
fi
# newest source file the binary depends on
NEWEST_SRC="$(ls -t src/*.cpp src/*.h 2>/dev/null | head -1)"
if [ "$BIN" -nt "$NEWEST_SRC" ]; then
    echo "OK: $BIN is newer than the newest source ($NEWEST_SRC)"
else
    echo "WARNING: $BIN is older than $NEWEST_SRC"
    exit 1
fi
ls -l --time-style=+%F_%T "$BIN"
