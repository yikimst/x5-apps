#!/bin/sh
# Packs dist/rideani-d@<version>.tgz: anidlp.pyz from the pinned yt-dlp release (tools/build_pyz.sh),
# the jpeg-js decoder (tools/vendor_jpeg.sh, if missing), the tests, anidec, then the MGU Store's packer.
# Usage: MGU_STORE=<a clone of the MGU Store> ./build.sh [path/to/anidec]   (default ../rideani-anidec/build/target/anidec)
# Needs curl, openssl, shasum or sha256sum, Node 22+, Python 3.12 (PYTHON=...), ffmpeg for the fetcher tests.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
anidec=${1:-$here/../rideani-anidec/build/target/anidec}
: "${MGU_STORE:?set MGU_STORE to a clone of github.com/robertnisipeanu/mgu-store (its deploy/hu packs the tool kit)}"
py=${PYTHON:-python3.12}
file "$anidec" | grep -q 'ELF 64-bit.*x86-64' || { echo "build.sh: $anidec is not an x86-64 ELF (cd ../rideani-anidec && make target)" >&2; exit 1; }
SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH:-$(git -C "$here" log -1 --format=%ct 2>/dev/null || echo 0)}
export SOURCE_DATE_EPOCH   # anidlp.pyz entries and the tool kit share one timestamp
sh "$here/tools/build_pyz.sh" "$py"
[ -f "$here/vendor/jpeg-js/decoder.js" ] || sh "$here/tools/vendor_jpeg.sh"
node "$here/test/test_thumb.js" >/dev/null
"$py" -I "$here/test/test_anifetch.py"
cp "$anidec" "$here/build/anidec"
scaler=$here/../rideani-aniscaler/build/rideani-aniscaler   # 0.1.53: packed too (the car runs it from build/, anid.js scalerArgs)
test -x "$scaler" || { echo "build.sh: $scaler missing (cd ../rideani-aniscaler && sh build.sh)" >&2; exit 1; }
file "$scaler" | grep -q 'ELF 64-bit.*x86-64' || { echo "build.sh: $scaler is not an x86-64 ELF" >&2; exit 1; }
cp "$scaler" "$here/build/rideani-aniscaler"
node "$MGU_STORE/deploy/hu" artifact "$here" --out "$here/dist"
