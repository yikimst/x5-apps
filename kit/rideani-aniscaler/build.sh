#!/bin/sh
# Builds build/rideani-aniscaler in the car's toolchain image (docker/ of rideani-anidec: Ubuntu 18.04, glibc 2.27,
# libstdc++ static), the same one anidec's `make target` uses. Removes the previous outputs first (this folder's
# build/ and anidec's stub libraries), checks the glibc symbols, then copies the binary to ../rideani-d/build.
# Usage: sh build.sh   (needs docker: Docker Desktop with WSL integration, or dockerd)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
kit=$(cd "$here/.." && pwd)
anidec="$kit/rideani-anidec"
command -v docker >/dev/null 2>&1 || { echo "build.sh: docker is needed (the car's glibc 2.27 toolchain)" >&2; exit 1; }
rm -rf "$here/build" "$anidec/build/target/stub"
img="anidec-build:$(cksum < "$anidec/docker/Dockerfile" | cut -d' ' -f1)"
docker image inspect "$img" >/dev/null 2>&1 || docker build -q --platform linux/amd64 -t "$img" "$anidec/docker" >/dev/null
run() { docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" -v "$kit:/k" "$@"; }
run -w /k/rideani-anidec "$img" make -s build/target/stub/libmfxhw64.so build/target/stub/libva.so.1 build/target/stub/libva-drm.so.1
run -w /k/rideani-aniscaler "$img" make -s clean all
bin="$here/build/rideani-aniscaler"
test -x "$bin" || { echo "build.sh: no build/rideani-aniscaler" >&2; exit 1; }
# the car has glibc 2.27 (and an older libstdc++): no symbol newer than GLIBC_2.27 may be needed
run -w /k/rideani-aniscaler "$img" sh -c 'v=$(objdump -T build/rideani-aniscaler | grep -o "GLIBC_[0-9.]*" | sed "s/GLIBC_//" | sort -uV | tail -1); [ "$(printf "%s\n2.27\n" "$v" | sort -V | tail -1)" = 2.27 ] || { echo "glibc $v needed" >&2; exit 1; }'
mkdir -p "$kit/rideani-d/build"
cp -f "$bin" "$kit/rideani-d/build/rideani-aniscaler"
echo "built $bin and copied to $kit/rideani-d/build/"
