#!/usr/bin/env bash
# calib_roi160_ov.sh: OpenVINO 2022.3 IR, FP32 and INT8, for the current sidecar input (rows 160-480, 2x, RGB, /255).
# Run in WSL (Ubuntu 22.04) from kit/lane-camera-sidecar/tools.
#   bash calib_roi160_ov.sh [CALIB_DIR]
# Output: ../models/yolo11n_320x160_fp32_ov/ and ../models/yolo11n_320x160_int8roi160_ov/ (xml + bin)
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SIDECAR="$(cd "$HERE/.." && pwd)"
CALIB="${1:-/mnt/c/Projects/idrive7/_calib_roi160}"
WORK="$HOME/ov-calib-roi160"
VENV="$HOME/ov-calib-venv"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -d "$CALIB/png" ] || die "calibration images not found at $CALIB/png"

# 1. Python env with OpenVINO 2022.3 tools (mo, POT) and Ultralytics 8.4.227 for the ONNX export.
if [ ! -x "$VENV/bin/python" ]; then
    python3 -m venv "$VENV"
fi
if ! "$VENV/bin/python" -c "import openvino.tools.pot, ultralytics, cv2" >/dev/null 2>&1; then
    "$VENV/bin/pip" install --upgrade pip
    "$VENV/bin/pip" install "openvino-dev==2022.3.0" "ultralytics==8.4.227" opencv-python-headless
fi
mkdir -p "$WORK"
cd "$WORK"

# 2. ONNX (160x320 input, same as the ncnn export), then FP32 IR.
if [ ! -f yolo11n.onnx ]; then
    "$VENV/bin/python" - <<'PY'
from ultralytics import YOLO
m = YOLO("yolo11n.pt")
m.export(format="onnx", imgsz=(160, 320), opset=12, dynamic=False, simplify=False)
PY
fi
[ -f yolo11n.onnx ] || die "ONNX export failed"
if [ ! -f fp32/yolo11n_320x160.xml ]; then
    "$VENV/bin/mo" --input_model yolo11n.onnx --input_shape "[1,3,160,320]" --data_type FP32 \
        --output_dir fp32 --model_name yolo11n_320x160
fi

# 3. INT8 with POT (DefaultQuantization), calibration = the same PNGs as the ncnn run.
find "$CALIB/png" -name '*.png' | sort > calib_list.txt
N=$(wc -l < calib_list.txt)
echo "calibration images: $N"
[ "$N" -ge 100 ] || die "too few calibration images ($N)"
cat > pot_int8.py <<'PY'
import sys
import numpy as np
import cv2
from openvino.tools.pot import DataLoader, IEEngine, load_model, save_model, create_pipeline, compress_model_weights

files = [l.strip() for l in open("calib_list.txt") if l.strip()]

class Calib(DataLoader):
    def __init__(self, paths):
        super().__init__({})
        self.paths = paths
    def __len__(self):
        return len(self.paths)
    def __getitem__(self, index):
        img = cv2.cvtColor(cv2.imread(self.paths[index]), cv2.COLOR_BGR2RGB)     # 160x320x3, RGB
        x = img.astype(np.float32).transpose(2, 0, 1)[None] / 255.0              # 1x3x160x320 in [0, 1]
        return x, index          # POT order: (input, annotation)

model_cfg = {"model_name": "yolo11n_320x160", "model": "fp32/yolo11n_320x160.xml", "weights": "fp32/yolo11n_320x160.bin"}
engine = IEEngine(config={"device": "CPU"}, data_loader=Calib(files), metric=None)
algorithms = [{"name": "MinMaxQuantization",   # no fast bias correction (POT 2022.3 crashes in that stage)
               
               "params": {"target_device": "CPU", "preset": "performance", "stat_subset_size": min(300, len(files))}}]
model = load_model(model_config=model_cfg)
pipeline = create_pipeline(algorithms, engine)
compressed = pipeline.run(model)
compress_model_weights(compressed)
save_model(model=compressed, save_path="int8", model_name="yolo11n_320x160")
print("INT8 saved to int8/")
PY
"$VENV/bin/python" pot_int8.py

# 4. Copy to the sidecar models folder (the sidecar reads .xml/.bin when the engine is OpenVINO).
mkdir -p "$SIDECAR/models/yolo11n_320x160_fp32_ov" "$SIDECAR/models/yolo11n_320x160_int8roi160_ov"
cp fp32/yolo11n_320x160.xml fp32/yolo11n_320x160.bin "$SIDECAR/models/yolo11n_320x160_fp32_ov/"
cp int8/yolo11n_320x160.xml int8/yolo11n_320x160.bin "$SIDECAR/models/yolo11n_320x160_int8roi160_ov/"
echo "OK: models written under $SIDECAR/models/"
