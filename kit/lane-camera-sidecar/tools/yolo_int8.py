#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Host-only experiment: YOLO11n -> ONNX (640) -> INT8 static quantization with the detection
# head kept in float (quantizing the head gave all-zero or missing scores).
# Calibration: the mosaic halves (640x480 each, resized to 640x640) of the sample frames.
#
#   yolo_int8.py HALVES_DIR OUT_DIR
# Needs: pip install ultralytics onnx onnxruntime
import glob, os, sys
import numpy as np
from PIL import Image
import onnx
import onnxruntime as ort
from onnxruntime.quantization import (CalibrationDataReader, CalibrationMethod, QuantFormat, QuantType,
                                     quantize_static)
from ultralytics import YOLO

halves_dir, out_dir = sys.argv[1], sys.argv[2]
os.makedirs(out_dir, exist_ok=True)
imgs = sorted(glob.glob(os.path.join(halves_dir, '*.jpg')))

def prep(p):
    a = np.asarray(Image.open(p).convert('RGB').resize((640, 640)), dtype=np.float32) / 255.0
    return a.transpose(2, 0, 1)[None]

class Reader(CalibrationDataReader):
    def __init__(self):
        self.it = iter([{'images': prep(p)} for p in imgs])
    def get_next(self):
        return next(self.it, None)

fp32 = os.path.join(out_dir, 'yolo11n.onnx')
YOLO('yolo11n.pt').export(format='onnx', imgsz=640, opset=17, simplify=False, dynamic=False)
os.replace('yolo11n.onnx', fp32)

head = [n.name for n in onnx.load(fp32).graph.node if '/model.23/' in n.name]
int8 = os.path.join(out_dir, 'yolo11n_int8_nohead.onnx')
quantize_static(fp32, int8, Reader(), calibrate_method=CalibrationMethod.MinMax, quant_format=QuantFormat.QDQ,
                activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, per_channel=True,
                nodes_to_exclude=head)
print('wrote', fp32, int8)
