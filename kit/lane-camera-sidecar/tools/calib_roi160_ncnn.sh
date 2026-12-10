#!/usr/bin/env bash
# calib_roi160_ncnn.sh: INT8 for the current sidecar input (0.1.79: rows 160-480 at 2x, RGB, /255).
# Run in WSL (Ubuntu 22.04) from kit/lane-camera-sidecar/tools. Builds the ncnn quantize tools on the host.
#   bash calib_roi160_ncnn.sh [NCNN_SRC] [CALIB_DIR]
# Defaults: NCNN_SRC=/mnt/c/Projects/idrive7/ncnn, CALIB_DIR=/mnt/c/Projects/idrive7/_calib_roi160
# Output: ../models/yolo11n_320x160_int8roi160_ncnn/ (model.ncnn.param, model.ncnn.bin)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
NCNN_SRC="${1:-/mnt/c/Projects/idrive7/ncnn}"
CALIB="${2:-/mnt/c/Projects/idrive7/_calib_roi160}"
MODEL_SRC="$SIDECAR/models/yolo11n_320x160_ncnn"          # FP32 base model
OUT="$SIDECAR/models/yolo11n_320x160_int8roi160_ncnn"
TOOLS="$HOME/ncnn-tools"
WORK="$HOME/ncnn-calib-roi160"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$NCNN_SRC/tools/quantize/ncnn2table.cpp" ] || die "ncnn source not found at $NCNN_SRC"
[ -f "$MODEL_SRC/model.ncnn.param" ] || die "FP32 base model not found at $MODEL_SRC"
[ -d "$CALIB/png" ] || die "calibration images not found at $CALIB/png"

# 1. Tools (host build, not for the car).
if ! command -v cmake >/dev/null || ! pkg-config --exists opencv4; then
    sudo apt-get update
    sudo apt-get install -y cmake g++ libopencv-dev
fi
cmake -S "$NCNN_SRC" -B "$TOOLS/build" -DCMAKE_BUILD_TYPE=Release -DNCNN_BUILD_TOOLS=ON \
    -DNCNN_VULKAN=OFF -DNCNN_BUILD_EXAMPLES=OFF -DNCNN_BUILD_BENCHMARK=OFF -DNCNN_BUILD_TESTS=OFF -DNCNN_PYTHON=OFF
cmake --build "$TOOLS/build" -j"$(nproc)" --target ncnn2table ncnn2int8
NCNN2TABLE="$(find "$TOOLS/build" -name ncnn2table -type f | head -1)"
NCNN2INT8="$(find "$TOOLS/build" -name ncnn2int8 -type f | head -1)"
[ -x "$NCNN2TABLE" ] && [ -x "$NCNN2INT8" ] || die "tools not built"

# 2. Calibration list (paths as seen from WSL).
mkdir -p "$WORK"
cd "$WORK"
find "$CALIB/png" -name '*.png' | sort > calib_list.txt
N=$(wc -l < calib_list.txt)
echo "calibration images: $N"
[ "$N" -ge 100 ] || die "too few calibration images ($N)"

# 3. Table (KL, same options as the earlier ncnn INT8 runs; OMP_NUM_THREADS=1 avoids the ncnn2table crash).
OMP_NUM_THREADS=1 "$NCNN2TABLE" "$MODEL_SRC/model.ncnn.param" "$MODEL_SRC/model.ncnn.bin" calib_list.txt \
    calib_table.txt shape=[320,160,3] pixel=RGB method=kl type=0 mean=[0,0,0] norm=[0.00392157,0.00392157,0.00392157] thread=1

# 4. INT8 model.
mkdir -p "$OUT"
"$NCNN2INT8" "$MODEL_SRC/model.ncnn.param" "$MODEL_SRC/model.ncnn.bin" \
    "$OUT/model.ncnn.param" "$OUT/model.ncnn.bin" calib_table.txt
cp "$MODEL_SRC/metadata.yaml" "$OUT/" 2>/dev/null || true
cp calib_table.txt "$OUT/calib_table.txt"
echo "OK: $OUT"
