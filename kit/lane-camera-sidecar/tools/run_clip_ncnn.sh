#!/usr/bin/env bash
# run_clip_ncnn.sh: builds yolo_clip_test with the ncnn backend only and runs one clip, inside the same Ubuntu 18.04
# image as run_clip_ov.sh (glibc 2.27). Diagnosis helper; run it in WSL from kit/lane-camera-sidecar/tools.
#   LCS_NCNN_DEBUG=1 bash run_clip_ncnn.sh CLIP.ts MODEL_DIR left|right [r0-r1]
# MODEL_DIR: a folder under ../models with an ncnn model (no "_ov"), e.g. yolo11n_320x160_ncnn.
# Needs: build/ffmpeg-root, build/ncnn-target (make ffmpeg, make target), and the cluster-ov-build:2022.3 image.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
CLIP="${1:?clip .ts path}"
MODEL="${2:?model dir name under models/}"
SIDE="${3:-left}"
ROI="${4:-160-480}"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$CLIP" ] || die "clip not found: $CLIP"
[[ "$MODEL" != *_ov* ]] || die "use run_clip_ov.sh for _ov models"
ls "$SIDECAR/models/$MODEL"/*.param >/dev/null 2>&1 || die "no ncnn .param in models/$MODEL"
[ -d "$SIDECAR/build/ffmpeg-root/lib" ] || die "run 'make ffmpeg' first"
[ -f "$SIDECAR/build/ncnn-target/lib/libncnn.a" ] || die "run 'make target' first (builds ncnn)"

IMAGE="cluster-ov-build:2022.3"
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE missing: run build_openvino_2022.3_wsl.sh first"

CLIP_DIR="$(cd "$(dirname "$CLIP")" && pwd)"
CLIP_NAME="$(basename "$CLIP")"

docker run --rm --platform linux/amd64 \
    -e SIDE="$SIDE" -e ROI="$ROI" -e MODEL="$MODEL" -e CLIP_NAME="$CLIP_NAME" \
    ${LCS_NCNN_DEBUG:+-e LCS_NCNN_DEBUG=1} \
    -v "$SIDECAR":/s \
    -v "$CLIP_DIR":/clips:ro \
    "$IMAGE" bash -c '
set -e
cd /s
mkdir -p build/host
g++ -std=c++14 -O2 -DLCS_NCNN -DLCS_FFMPEG -Isrc -Ithird_party \
    -Ibuild/ncnn-target/include/ncnn -Ibuild/ffmpeg-root/include \
    -o build/host/yolo_clip_test_ncnn tools/yolo_clip_test.cpp src/pipeline.cpp src/lane_logic.cpp \
    src/ts_demux.cpp src/ff_frame_decoder.cpp src/ff_h264.cpp src/detect_inferencer.cpp src/nv12.cpp \
    src/yolo_decode.cpp src/ncnn_detector.cpp src/motion_flow.cpp src/sei.cpp \
    src/sps.cpp src/au_prep.cpp src/au_frame_num.cpp src/rtp_h264.cpp src/au_stream.cpp \
    build/ffmpeg-root/lib/libavcodec.a build/ffmpeg-root/lib/libavutil.a \
    build/ncnn-target/lib/libncnn.a -lm -pthread -ldl -fopenmp
echo "built build/host/yolo_clip_test_ncnn"
build/host/yolo_clip_test_ncnn /clips/"$CLIP_NAME" models/"$MODEL" 320x160 "$SIDE" "$ROI"
'
