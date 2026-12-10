#!/usr/bin/env bash
# build_sidecar_ov.sh: builds the sidecar WITH the OpenVINO engine (LCS_OPENVINO) into build/ov/, inside the same
# Ubuntu 18.04 image as `make target` (glibc 2.27, gcc 7.5). Run it in WSL from kit/lane-camera-sidecar.
#   bash tools/build_sidecar_ov.sh
# Needs: build/openvino/openvino_2022.3.0 (build_openvino_2022.3_wsl.sh), build/ffmpeg-root (make ffmpeg),
# build/ncnn-target (make target), and the cluster-ov-build:2022.3 image.
# The result (build/ov/lane-camera-sidecar) finds its OpenVINO libraries in build/ov/lib (RPATH $ORIGIN/lib).
# Not the car binary: the car bundle does not carry these libraries yet (see README 0.1.80).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
OV="$SIDECAR/build/openvino/openvino_2022.3.0"
IMAGE="cluster-ov-build:2022.3"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$OV/runtime/lib/intel64/libopenvino.so" ] || die "OpenVINO build not found: $OV"
[ -d "$SIDECAR/build/ffmpeg-root/lib" ] || die "run 'make ffmpeg' first"
[ -f "$SIDECAR/build/ncnn-target/lib/libncnn.a" ] || die "run 'make target' first (builds ncnn)"
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE missing: run build_openvino_2022.3_wsl.sh first"

docker run --rm --platform linux/amd64 \
    -v "$SIDECAR":/s \
    -v "$OV":/ov:ro \
    "$IMAGE" bash -c '
set -e
cd /s
mkdir -p build/ov/lib
# the OpenVINO libraries and the TBB runtime next to the binary (RPATH $ORIGIN/lib), under the names the binary asks
# for (SONAME): libopenvino.so.2230, the IR reader, the CPU plugin (loaded by plugins.xml), and libtbb.so.2
cp -L /ov/runtime/lib/intel64/libopenvino.so.2230 build/ov/lib/
cp -L /ov/runtime/lib/intel64/libopenvino_ir_frontend.so.2230 build/ov/lib/
cp -L /ov/runtime/lib/intel64/libopenvino_intel_cpu_plugin.so build/ov/lib/
cp -f /ov/runtime/lib/intel64/plugins.xml build/ov/lib/
cp -L /usr/lib/x86_64-linux-gnu/libtbb.so.2 build/ov/lib/
# the libraries look for each other next to themselves (RUNPATH $ORIGIN); without it libopenvino cannot find libtbb.so.2
apt-get update -qq && apt-get install -y -qq patchelf >/dev/null
for f in build/ov/lib/libopenvino.so.2230 build/ov/lib/libopenvino_ir_frontend.so.2230 build/ov/lib/libopenvino_intel_cpu_plugin.so build/ov/lib/libtbb.so.2; do
    patchelf --set-rpath "\$ORIGIN" "$f"
done
make -s -j"$(nproc)" BUILD=build/ov NCNN_INSTALL=build/ncnn-target FFMPEG_ROOT=build/ffmpeg-root OV=1 \
    target-in-docker
echo "built build/ov/target/lane-camera-sidecar"
'
