#!/usr/bin/env bash
# run_clip_ov.sh: builds yolo_clip_test with the OpenVINO backend and runs one clip, inside the sidecar's
# Ubuntu 18.04 image (glibc 2.27, gcc 7.5) that `make target` uses. Run it in WSL from kit/lane-camera-sidecar/tools.
#   bash run_clip_ov.sh CLIP.ts MODEL_DIR left|right [r0-r1]
# MODEL_DIR: a folder under ../models whose name contains "_ov" (OpenVINO IR), e.g. yolo11n_320x160_int8roi160_ov.
# Needs: build/openvino/openvino_2022.3.0 (build_openvino_2022.3_wsl.sh), build/ffmpeg-root, build/ncnn-target
# (make ffmpeg, make target), and the cluster-ov-build:2022.3 image.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
CR="$SIDECAR/../renderd"
CLIP="${1:?clip .ts path}"
MODEL="${2:?model dir name under models/, containing _ov}"
SIDE="${3:-left}"
ROI="${4:-160-480}"
OV="$SIDECAR/build/openvino/openvino_2022.3.0"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$CLIP" ] || die "clip not found: $CLIP"
[[ "$MODEL" == *_ov* ]] || die "model name must contain _ov"
ls "$SIDECAR/models/$MODEL"/*.xml >/dev/null 2>&1 || die "no IR in models/$MODEL"
[ -f "$OV/runtime/lib/intel64/libopenvino.so" ] || die "OpenVINO build not found: $OV"
[ -d "$SIDECAR/build/ffmpeg-root/lib" ] || die "run 'make ffmpeg' first"
[ -f "$SIDECAR/build/ncnn-target/lib/libncnn.a" ] || die "run 'make target' first (builds ncnn)"

# The OpenVINO build image: the sidecar image plus libtbb-dev (built by build_openvino_2022.3_wsl.sh).
IMAGE="cluster-ov-build:2022.3"
docker image inspect "$IMAGE" >/dev/null 2>&1 || die "image $IMAGE missing: run build_openvino_2022.3_wsl.sh first"

CLIP_DIR="$(cd "$(dirname "$CLIP")" && pwd)"
CLIP_NAME="$(basename "$CLIP")"

docker run --rm --platform linux/amd64 \
    -e SIDE="$SIDE" -e ROI="$ROI" -e MODEL="$MODEL" -e CLIP_NAME="$CLIP_NAME" \
    ${LCS_OV_DEBUG:+-e LCS_OV_DEBUG=1} \
    ${LCS_OV_THREADS:+-e LCS_OV_THREADS=$LCS_OV_THREADS} ${LCS_OV_HINT:+-e LCS_OV_HINT=$LCS_OV_HINT} \
    ${ONEDNN_MAX_CPU_ISA:+-e ONEDNN_MAX_CPU_ISA=$ONEDNN_MAX_CPU_ISA} \
    -v "$SIDECAR":/s \
    -v "$OV":/ov:ro \
    -v "$CLIP_DIR":/clips:ro \
    "$IMAGE" bash -c '
set -e
cd /s
mkdir -p build/host
g++ -std=c++14 -O2 -DLCS_OPENVINO -DLCS_NCNN -DLCS_FFMPEG -Isrc -Ithird_party \
    -isystem /ov/runtime/include -Ibuild/ncnn-target/include/ncnn -Ibuild/ffmpeg-root/include \
    -o build/host/yolo_clip_test_ov tools/yolo_clip_test.cpp src/pipeline.cpp src/lane_logic.cpp \
    src/ts_demux.cpp src/ff_frame_decoder.cpp src/ff_h264.cpp src/detect_inferencer.cpp src/nv12.cpp \
    src/yolo_decode.cpp src/ncnn_detector.cpp src/ov_detector.cpp src/motion_flow.cpp src/sei.cpp \
    src/sps.cpp src/au_prep.cpp src/au_frame_num.cpp src/rtp_h264.cpp src/au_stream.cpp \
    -L/ov/runtime/lib/intel64 -lopenvino build/ffmpeg-root/lib/libavcodec.a build/ffmpeg-root/lib/libavutil.a \
    build/ncnn-target/lib/libncnn.a -lm -pthread -ldl -fopenmp
echo "built build/host/yolo_clip_test_ov"
export LD_LIBRARY_PATH=/ov/runtime/lib/intel64
build/host/yolo_clip_test_ov /clips/"$CLIP_NAME" models/"$MODEL" 320x160 "$SIDE" "$ROI"
'
