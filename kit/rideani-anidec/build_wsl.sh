#!/bin/bash
# RideAni anidec: build the car's ELF in WSL (Ubuntu) with Docker, then copy it where rideani-d expects it.
#
#   bash build_wsl.sh          (run from WSL, in this folder or with its path)
#
# Needs Docker reachable from WSL (Docker Desktop with "WSL integration" on, or dockerd in WSL) and
# internet for the Docker image (Ubuntu 18.04, gcc 7.5, glibc 2.27: the car's libc).
# Output: build/target/anidec (built) and ../rideani-d/build/anidec (copied for the daemon package).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"

if ! command -v docker >/dev/null 2>&1; then
    echo "build_wsl.sh: docker is not installed in WSL (install Docker Desktop with WSL integration, or dockerd)" >&2
    exit 1
fi
if ! docker info >/dev/null 2>&1; then
    echo "build_wsl.sh: the Docker daemon is not running (start Docker Desktop, or: sudo service docker start)" >&2
    exit 1
fi

make target   # the Dockerfile's image, then the build inside it

out="$here/build/target/anidec"
file "$out" | grep -q 'ELF 64-bit.*x86-64' || { echo "build_wsl.sh: $out is not an x86-64 ELF" >&2; exit 1; }

dest="$here/../rideani-d/build"
mkdir -p "$dest"
cp "$out" "$dest/anidec"
chmod 755 "$dest/anidec" 2>/dev/null || true

echo "built:  $out"
echo "copied: $dest/anidec"
sha256sum "$dest/anidec"
