#!/usr/bin/env bash
# Benchmarks the sidecar's real detection path on the car, on the live rolling stream (AVB, 1.5 s ring).
# Uploads the 0.1.44+ sidecar binary, stops the sidecar service, runs `--bench-live N` (N samples per pair,
# both pairs at once, as in real use), then starts the service again.
# Usage: bash car_live_bench.sh [samples_per_pair]      (default 200)
# Env: KEY, CAR, BIN, MODEL, SERVICE (check the unit name on the car: systemctl list-units | grep -i lane)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="${BIN:-$HERE/../build/target/lane-camera-sidecar}"
KEY="${KEY:-$HERE/../../../../MGU-SSH-windows/MGU-SSH/data/enrollments/5UXCR4C03L9C37394/id_rsa}"
CAR="${CAR:-root@169.254.169.47}"
MODEL="${MODEL:-/var/opt/lane-camera-sidecar/current/models/yolo11n_320x160_int8_ncnn}"
SERVICE="${SERVICE:-lane-camera-sidecar}"
N="${1:-200}"
REMOTE_BIN=/tmp/lane-camera-sidecar-bench

[ -f "$BIN" ] || { echo "missing binary: $BIN (run make target first)"; exit 1; }
[ -f "$KEY" ] || { echo "missing key: $KEY"; exit 1; }

TMPKEY="$(mktemp)"
trap 'rm -f "$TMPKEY"' EXIT
cp "$KEY" "$TMPKEY"
chmod 600 "$TMPKEY"
SSH=(ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -i "$TMPKEY")

echo "== upload $BIN -> $CAR:$REMOTE_BIN"
"${SSH[@]}" "$CAR" "cat > $REMOTE_BIN && chmod +x $REMOTE_BIN" < "$BIN"

echo "== stop $SERVICE, run $N samples per pair on the live stream, restart $SERVICE"
# the service is restarted even when the run fails; if the ssh session drops, start it by hand:
#   systemctl start $SERVICE
"${SSH[@]}" "$CAR" "systemctl stop $SERVICE; $REMOTE_BIN --model $MODEL --bench-live $N; rc=\$?; rm -f $REMOTE_BIN; systemctl start $SERVICE; exit \$rc"
