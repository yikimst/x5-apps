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
# the QSV FFmpeg (ffmpeg/build.sh) is built first when it is missing, so this script is the only step
# 0.1.119: also rebuild when the existing FFmpeg has no QSV code (a stale build from before the QSV configure)
qsv_ok() { L="$here/ffmpeg/build/ffmpeg-root/lib"; grep -a -q ff_hwcontext_type_qsv "$L/libavutil.a" 2>/dev/null && grep -a -q ff_h264_qsv_encoder "$L/libavcodec.a" 2>/dev/null && grep -a -q ff_vf_vpp_qsv "$L/libavfilter.a" 2>/dev/null; }
if [ ! -f "$here/ffmpeg/build/ffmpeg-root/lib/libavfilter.a" ] || ! qsv_ok; then
  echo "build.sh: ffmpeg-root missing, building it first (ffmpeg/build.sh)"
  sh "$here/ffmpeg/build.sh"
fi
rm -rf "$here/build" "$anidec/build/target/stub"
img="anidec-build:$(cksum < "$anidec/docker/Dockerfile" | cut -d' ' -f1)"
echo "[1/5] toolchain image $img"
if docker image inspect "$img" >/dev/null 2>&1; then echo "      cached, reusing it"; else echo "      not cached, building it"; docker build --platform linux/amd64 -t "$img" "$anidec/docker"; fi
run() { docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" -v "$kit:/k" "$@"; }
echo "[2/5] anidec stub libraries"
run -w /k/rideani-anidec "$img" make build/target/stub/libmfxhw64.so build/target/stub/libva.so.1 build/target/stub/libva-drm.so.1
echo "[3/5] rideani-aniscaler (compile + link)"
run -w /k/rideani-aniscaler "$img" make clean all
bin="$here/build/rideani-aniscaler"
test -x "$bin" || { echo "build.sh: no build/rideani-aniscaler" >&2; exit 1; }
echo "[4/5] glibc check (car has glibc 2.27)"
# the car has glibc 2.27 (and an older libstdc++): no symbol newer than GLIBC_2.27 may be needed
run -w /k/rideani-aniscaler "$img" sh -c 'v=$(objdump -T build/rideani-aniscaler | grep -o "GLIBC_[0-9.]*" | sed "s/GLIBC_//" | sort -uV | tail -1); [ "$(printf "%s\n2.27\n" "$v" | sort -V | tail -1)" = 2.27 ] || { echo "glibc $v needed" >&2; exit 1; }'
mkdir -p "$kit/rideani-d/build"
cp -f "$bin" "$kit/rideani-d/build/rideani-aniscaler"
echo "[5/5] copy"
echo "built $bin and copied to $kit/rideani-d/build/"
