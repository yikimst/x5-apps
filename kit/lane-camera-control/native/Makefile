# lane-camera-control native addon. Build on the dev VM with the Node install's headers (node_api.h).
# The default core is the STUB (simulation only). The car build replaces core_stub.cc with the real core.
NODE_BIN := $(shell command -v node >/dev/null 2>&1 && readlink -f "$$(command -v node)")
NODE_INC ?= $(dir $(NODE_BIN))../include/node
CXXFLAGS ?= -std=c++17 -O2 -fPIC -Wall -Wextra
CORE ?= core_stub.cc

build/lane_native.node: lane_native.cc core.h camera_link.h camera_link.cc $(CORE) src/log_tap.cpp src/log_tap.h src/shutdown_stop.h
	mkdir -p build
	$(CXX) $(CXXFLAGS) -shared -I$(NODE_INC) -Isrc -o $@ lane_native.cc $(CORE) camera_link.cc src/log_tap.cpp -lpthread   # 0.1.51: log_tap for onLog

# The REAL core (core_real.cc) with the camera, decode and detector sources it uses (all of src/ except main.cpp, the old sidecar process).
# Host build on the dev VM: the decoders and detectors that are not built (LCS_MSDK, LCS_FFMPEG, LCS_NCNN unset) are
# left out, so no picture is decoded and nothing is found; the AVB bridge is missing here, so the camera link stays err.
SIDECAR_SRC_DIR := src
# the same list as the sidecar's host build (no MSDK, FFmpeg, ncnn, ONNX or OpenVINO sources)
SIDECAR_SRC := $(addprefix $(SIDECAR_SRC_DIR)/,status.cpp status_server.cpp log_tap.cpp input_state.cpp lane_logic.cpp avb_source.cpp au_stream.cpp sei.cpp rtp_h264.cpp sps.cpp au_prep.cpp au_frame_num.cpp yolo_worker.cpp runtime_detector.cpp detect_inferencer.cpp nv12.cpp yolo_decode.cpp)

build/lane_native_real.node: lane_native.cc core.h core_real.cc camera_link.h camera_link.cc $(SIDECAR_SRC)
	mkdir -p build
	$(CXX) $(CXXFLAGS) -shared -I$(NODE_INC) -I$(SIDECAR_SRC_DIR) -o $@ lane_native.cc core_real.cc camera_link.cc $(SIDECAR_SRC) -pthread -ldl

# The CAR-flavored real core: the Intel Media SDK decoder (GPU, loaded at run time with dlopen, headers in the sidecar's
# third_party/mfx) and ncnn (detector, static), as the sidecar's unit build. No FFmpeg: the car build has no software
# decoder (0.1.17 decision). The car must build it in the sidecar's Ubuntu 18.04 image (glibc 2.27).
NCNN_INSTALL ?= third_party/ncnn-target
DET_SRC := $(SIDECAR_SRC_DIR)/ncnn_detector.cpp
MSDK_SRC := $(SIDECAR_SRC_DIR)/msdk_decoder.cpp

build/lane_native_car.node: lane_native.cc core.h core_real.cc camera_link.h camera_link.cc $(SIDECAR_SRC) $(DET_SRC) $(MSDK_SRC)
	mkdir -p build
	$(CXX) $(CXXFLAGS) -shared -DLCS_MSDK -DLCS_NCNN -DLCS_OPENVINO -I$(NODE_INC) -I$(SIDECAR_SRC_DIR) -Ithird_party -isystem third_party/openvino/runtime/include -I$(NCNN_INSTALL)/include/ncnn -o $@ lane_native.cc core_real.cc camera_link.cc $(SIDECAR_SRC) $(DET_SRC) $(MSDK_SRC) src/ov_detector.cpp $(NCNN_INSTALL)/lib/libncnn.a -Lthird_party/openvino/runtime/lib/intel64 -lopenvino -Wl,-rpath,'$$ORIGIN/../lib' -static-libstdc++ -static-libgcc -pthread -ldl

# The car flavor built in the car's toolchain image, like the sidecar's `make target`: the renderer's Ubuntu 18.04 image
# (glibc 2.27, gcc 7.5, from ./docker (copied from kit/renderd/docker)), so the .node runs on the head unit. Docker is needed (not on the dev VM).
# The N-API headers come from NAPI_INC on this machine (node_api.h and js_native_api*.h only; the addon uses no Node
# internals). The car's Node must have N-API threadsafe functions (Node 10.6+): check.sh loads the addon there.
CR ?= .
LCS_IMAGE = lane-camera-control-car:$(shell cksum < $(CR)/docker/Dockerfile | cut -d' ' -f1)
NAPI_INC ?= $(NODE_INC)

car-target:
	docker image inspect $(LCS_IMAGE) >/dev/null 2>&1 || docker build --platform linux/amd64 -t $(LCS_IMAGE) $(CR)/docker
	docker run --rm --platform linux/amd64 --user "$$(id -u):$$(id -g)" \
		-v "$(abspath $(CURDIR)/../..):/w" -v "$(abspath $(NAPI_INC)):/napi" -w /w/lane-camera-control/native \
		$(LCS_IMAGE) make -s NODE_INC=/napi build/lane_native_car.node

clean:
	rm -rf build

.PHONY: clean real car car-target
