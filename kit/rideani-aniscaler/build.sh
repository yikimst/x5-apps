#!/bin/sh
# Builds build/rideani-aniscaler and copies it to ../rideani-d/build (always). Every previous output goes first: this folder's build/ and the MSDK stub libraries
# of ../rideani-anidec (build/target/stub, made again below). Usage: sh build.sh   (gcc, make, python3)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
anidec="$here/../rideani-anidec"
python3 -c 'import elftools' 2>/dev/null || { echo "build.sh: python3 needs pyelftools: pip install pyelftools  (or: sudo apt install python3-pyelftools)" >&2; exit 1; }
rm -rf "$here/build" "$anidec/build/target/stub"
make -C "$anidec" build/target/stub/libmfxhw64.so build/target/stub/libva.so.1 build/target/stub/libva-drm.so.1
make -C "$here" clean all
test -x "$here/build/rideani-aniscaler" || { echo "build.sh: no build/rideani-aniscaler" >&2; exit 1; }
mkdir -p "$here/../rideani-d/build"
cp -f "$here/build/rideani-aniscaler" "$here/../rideani-d/build/rideani-aniscaler"   # the daemon looks for it there (anid.js scalerArgs)
echo "built $here/build/rideani-aniscaler and copied to $here/../rideani-d/build/"
