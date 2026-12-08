#!/usr/bin/env bash
# Runs ncnn_bench on the car (MGU) with the sidecar's 320x160 INT8 model.
# Uploads the binary over ssh (no sftp needed), runs it once, then removes it from /tmp.
# Usage: bash car_bench.sh [iterations]        (default 200)
# Paths are relative to this script (tools/ -> idrive7 root), so it works from WSL (/mnt/c/...) or Git Bash.
# Override with env: KEY=... CAR=... BIN=... MODEL=...
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="${BIN:-$HERE/../ncnn_bench}"
KEY="${KEY:-$HERE/../../../../MGU-SSH-windows/MGU-SSH/data/enrollments/5UXCR4C03L9C37394/id_rsa}"
CAR="${CAR:-root@169.254.169.47}"
MODEL="${MODEL:-/var/opt/lane-camera-sidecar/current/models/yolo11n_320x160_int8_ncnn}"
ITER="${1:-200}"
REMOTE_BIN=/tmp/ncnn_bench

[ -f "$BIN" ] || { echo "missing binary: $BIN"; exit 1; }
[ -f "$KEY" ] || { echo "missing key: $KEY"; exit 1; }

# ssh refuses keys that are not private (mounted/Windows files often are not), so use a 600 copy.
TMPKEY="$(mktemp)"
trap 'rm -f "$TMPKEY"' EXIT
cp "$KEY" "$TMPKEY"
chmod 600 "$TMPKEY"
SSH=(ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -i "$TMPKEY")

echo "== upload $BIN -> $CAR:$REMOTE_BIN"
"${SSH[@]}" "$CAR" "cat > $REMOTE_BIN && chmod +x $REMOTE_BIN" < "$BIN"

echo "== model files on car"
"${SSH[@]}" "$CAR" "ls -l $MODEL"

echo "== run: $ITER iterations, 1 thread, 320x160"
"${SSH[@]}" "$CAR" "$REMOTE_BIN $MODEL $ITER 1 320 160; rm -f $REMOTE_BIN"
