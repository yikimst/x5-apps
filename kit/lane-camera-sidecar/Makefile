# SPDX-License-Identifier: GPL-3.0-or-later
# lane-camera-sidecar: skeleton.
#
#   make host     quick build on this machine (WSL Ubuntu 22.04 is fine for this)
#   make target   head-unit build inside the Ubuntu 18.04 image that
#                 waze-on-cluster and cluster-render use (gcc 7.5, glibc 2.27),
#                 then tools/check_unit_abi.py. Needs Docker in WSL.
#   make check BIN=path   the unit ABI check alone

CXX      ?= c++
CXXFLAGS  = -std=c++14 -O2 -Wall -Wextra -Werror
# 0.1.23: the unit's own code (the target build only; the host build and the tools keep CXXFLAGS).
# -march=silvermont: the Atom x7-A3960 is Goldmont Plus; gcc 7.5 (the unit's build image) does not know goldmont,
# silvermont is its predecessor (SSE4.2, no AVX) and is accepted. -O3: vectorises; -flto: link-time optimisation.
TARGET_OPT = -march=silvermont -O3 -flto
BUILD    ?= build
CR       ?= ../renderd
PYTHON   ?= python3
JOBS     ?= $(shell nproc 2>/dev/null || echo 1)

# 0.1.36: the run path is the YOLO path (two pair workers, src/yolo_worker.cpp). The motion check (pipeline.cpp,
# motion_flow.cpp) is not built any more; its sources stay in src/.
SRC = src/main.cpp src/status.cpp src/status_server.cpp src/log_tap.cpp src/input_state.cpp src/lane_logic.cpp src/avb_source.cpp src/au_stream.cpp src/sei.cpp src/rtp_h264.cpp src/sps.cpp src/au_prep.cpp src/au_frame_num.cpp src/yolo_worker.cpp src/runtime_detector.cpp src/detect_inferencer.cpp src/nv12.cpp src/yolo_decode.cpp

# The unit's toolchain image: the renderer's Ubuntu 18.04 build image (glibc 2.27, gcc 7.5).
IMAGE = cluster-render-build:$(shell cksum < $(CR)/docker/Dockerfile | cut -d' ' -f1)
DOCKER_IMAGE = docker image inspect $(IMAGE) >/dev/null 2>&1 || \
	docker build --platform linux/amd64 -t $(IMAGE) $(CR)/docker

host: $(BUILD)/host/lane-camera-sidecar

$(BUILD)/host/lane-camera-sidecar: $(SRC)
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ $(SRC) -pthread -ldl

# 0.1.80: `make target` builds the car binary WITH OpenVINO (OV=1, the default): tools/build_sidecar_ov.sh writes
# build/ov/target/lane-camera-sidecar and build/ov/lib (the package's lib/). OV=0 gives the ncnn-only build in
# $(BUILD)/target/ (no OpenVINO; the car then refuses the OpenVINO runtime).
OV ?= 1
ifeq ($(OV),1)
TARGET_BIN = build/ov/target/lane-camera-sidecar
else
TARGET_BIN = $(BUILD)/target/lane-camera-sidecar
endif

target:
ifeq ($(OV),1)
	bash tools/build_sidecar_ov.sh
else
	$(DOCKER_IMAGE)
	docker run --rm --platform linux/amd64 --user "$$(id -u):$$(id -g)" \
		-v "$(CURDIR):/w" -v "$(abspath $(CR)):/cr" -w /w $(IMAGE) \
		make -s -j$(JOBS) BUILD=$(BUILD) CR=/cr EXTRA_CXXFLAGS='$(EXTRA_CXXFLAGS)' target-in-docker
endif
	# the ABI check runs on the host: the renderer image has no python3
	$(PYTHON) tools/check_unit_abi.py $(TARGET_BIN)

target-in-docker: $(BUILD)/target/lane-camera-sidecar $(BUILD)/target/ff_test

$(BUILD)/target/ff_test: tools/ff_test.cpp src/ff_h264.cpp src/ff_h264.h
	@mkdir -p $(dir $@)
	g++ $(CXXFLAGS) $(FF_CXX) -Isrc -Ithird_party -Wl,--dynamic-linker=$(INTERP) -o $@ tools/ff_test.cpp src/ff_h264.cpp $(FF_LD) -pthread -ldl

# The unit build: FFmpeg (software H.264) only. 0.1.25: ncnn and the YOLO detector are no longer in the run path
# (motion check, 0.1.22); their sources stay in src/ and the ncnn bench target below, but the unit build does not
# compile or link them, so it needs no ncnn library. Needs the FFmpeg libraries (make ffmpeg).
NCNN_INSTALL ?= $(BUILD)/ncnn-target
DET_SRC = src/ncnn_detector.cpp

# 0.1.80: EXTRA_SRC and EXTRA_LDFLAGS are for the OpenVINO build (tools/build_sidecar_ov.sh); the car build leaves them empty.
$(BUILD)/target/lane-camera-sidecar: $(SRC) $(DET_SRC) $(EXTRA_SRC) src/msdk_decoder.cpp src/msdk_decoder.h $(NCNN_INSTALL)/lib/libncnn.a
	@mkdir -p $(dir $@)
	g++ $(CXXFLAGS) $(TARGET_OPT) $(EXTRA_CXXFLAGS) $(MSDK_CXX) $(FF_FLAGS) -DLCS_NCNN -I$(NCNN_INSTALL)/include/ncnn -Isrc -Ithird_party -Wl,--dynamic-linker=$(INTERP) -o $@ $(SRC) $(DET_SRC) $(EXTRA_SRC) src/msdk_decoder.cpp $(FF_SRCS) $(NCNN_INSTALL)/lib/libncnn.a $(FF_LINK) $(EXTRA_LDFLAGS) -pthread -ldl
	strip $@

# ncnn (CPU, the head unit's SSE4.2 path). The library is built once by tools/build_ncnn.sh into
# $(NCNN_INSTALL); see README "작업 기록". Static link, so the unit needs no ncnn file at run time.
NCNN_INSTALL ?= $(BUILD)/ncnn-target

# Runs the bench build inside the same Ubuntu 18.04 image as `make target` (libncnn.a needs glibc 2.27).
ncnn-bench:
	$(DOCKER_IMAGE)
	docker run --rm --platform linux/amd64 --user "$$(id -u):$$(id -g)" \
		-v "$(CURDIR):/w" -v "$(abspath $(CR)):/cr" -w /w $(IMAGE) \
		make -s BUILD=$(BUILD) CR=/cr ncnn-bench-target

# Needs the ncnn library first (tools/build_ncnn.sh into $(NCNN_INSTALL)); run it through `make ncnn-bench`.
ncnn-bench-target:
	@mkdir -p $(BUILD)/target
	g++ -std=c++14 -O2 -Wall -Wextra -Werror -I$(NCNN_INSTALL)/include/ncnn -Isrc -Wl,--dynamic-linker=$(INTERP) -o $(BUILD)/target/ncnn_bench tools/ncnn_bench.cpp src/ncnn_detector.cpp src/yolo_decode.cpp $(NCNN_INSTALL)/lib/libncnn.a -pthread -ldl
	strip $(BUILD)/target/ncnn_bench

check:
	$(PYTHON) tools/check_unit_abi.py $(BIN)

clean:
	rm -rf $(BUILD)

# 0.1.80: the OpenVINO build (tools/build_sidecar_ov.sh runs it with OV=1; the OpenVINO headers and libraries are in /ov).
ifeq ($(OV),1)
EXTRA_CXXFLAGS += -DLCS_OPENVINO -isystem /ov/runtime/include
EXTRA_SRC = src/ov_detector.cpp
EXTRA_LDFLAGS = -L/ov/runtime/lib/intel64 -lopenvino -Wl,-rpath,\$$ORIGIN/lib
endif
INTERP = /lib/ld-linux-x86-64.so.2

# FFmpeg for the unit (make ffmpeg): static libavcodec and libavutil, linked into the binary (software decode)
FFMPEG_ROOT ?= build/ffmpeg-root
FF_CXX = -DLCS_FFMPEG -I$(FFMPEG_ROOT)/include
# 0.1.50: the unit build decodes with the Intel Media SDK (src/msdk_decoder.cpp), not ffmpeg
MSDK_CXX = -DLCS_MSDK
FF_LD = -L$(FFMPEG_ROOT)/lib -Wl,-Bstatic -lavcodec -lavutil -Wl,-Bdynamic -lm -lpthread
# 0.1.57: when the FFmpeg libraries are built (make ffmpeg), the unit binary also has the software decoder; the UI's
# H/W GPU decoder setting picks between the two. Without them the binary has the Intel Media SDK decoder only.
FF_ON = $(wildcard $(FFMPEG_ROOT)/lib/libavcodec.a)
FF_FLAGS = $(if $(FF_ON),$(FF_CXX),)
FF_SRCS = $(if $(FF_ON),src/ff_frame_decoder.cpp src/ff_h264.cpp,)
FF_LINK = $(if $(FF_ON),$(FF_LD),)

# Host-only offline tool: splits a recorder clip into pictures, reads the SEI tags.
tool: $(BUILD)/host/clip_inspect

$(BUILD)/host/clip_inspect: tools/clip_inspect.cpp src/ts_demux.cpp src/ts_demux.h src/sei.cpp src/sei.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/clip_inspect.cpp src/ts_demux.cpp src/sei.cpp

# Trigger logic: scripted drives through LaneLogic (host only).
logic-test: $(BUILD)/host/logic_test

$(BUILD)/host/logic_test: tools/logic_test.cpp src/lane_logic.cpp src/lane_logic.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/logic_test.cpp src/lane_logic.cpp
	$@

# Host decoder test: decodes the pictures written by clip_inspect --dump (needs ffmpeg).
decode-test: $(BUILD)/host/decode_test

$(BUILD)/host/decode_test: tools/decode_test.cpp src/frame_decoder.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/decode_test.cpp

# Recovery point SEI for intra pictures, checked by decoding the dumped pictures (needs ffmpeg).
au-prep-test: $(BUILD)/host/au_prep_test

$(BUILD)/host/au_prep_test: tools/au_prep_test.cpp src/au_prep.cpp src/au_prep.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/au_prep_test.cpp src/au_prep.cpp

# Pipeline check on dumped pictures: LaneLogic -> picks -> prepare_picture -> ffmpeg (host only).
pipeline-test: $(BUILD)/host/pipeline_test

$(BUILD)/host/pipeline_test: tools/pipeline_test.cpp src/pipeline.cpp src/pipeline.h src/ts_demux.cpp src/ts_demux.h src/sei.cpp src/sei.h src/au_prep.cpp src/lane_logic.cpp src/motion_inferencer.cpp src/motion_flow.cpp src/motion_flow.h src/au_prep.h src/lane_logic.h src/frame_decoder.h src/inferencer.h src/motion_inferencer.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/pipeline_test.cpp src/pipeline.cpp src/ts_demux.cpp src/sei.cpp src/au_prep.cpp src/lane_logic.cpp src/motion_inferencer.cpp src/motion_flow.cpp

# Status line format check (host only).
status-test: $(BUILD)/host/status_test

$(BUILD)/host/status_test: tools/status_test.cpp src/status.cpp src/status.h src/input_state.cpp src/input_state.h src/lane_logic.cpp src/lane_logic.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/status_test.cpp src/status.cpp src/input_state.cpp src/lane_logic.cpp
	$@

# Detect wiring and postprocess checks (host only); reference tensors are in build/ref (see README).
detect-test: $(BUILD)/host/detect_test $(BUILD)/host/yolo_decode_test

$(BUILD)/host/detect_test: tools/detect_test.cpp src/detect_inferencer.cpp src/detect_inferencer.h src/detector.h src/nv12.cpp src/nv12.h src/yolo_decode.cpp src/yolo_decode.h src/inferencer.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/detect_test.cpp src/detect_inferencer.cpp src/nv12.cpp src/yolo_decode.cpp
	$@ build/ref/f_015_L_out.bin build/ref/f_015_R_out.bin

$(BUILD)/host/yolo_decode_test: tools/yolo_decode_test.cpp src/yolo_decode.cpp src/yolo_decode.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/yolo_decode_test.cpp src/yolo_decode.cpp
	$@ build/ref/f_015_L_out.bin 2100 build/ref/f_015_L_expect.txt
	$@ build/ref/f_015_R_out.bin 2100 build/ref/f_015_R_expect.txt

# Live stream splitter: synthetic pictures, fed in pieces of every size (host only).
stream-test: $(BUILD)/host/stream_test

$(BUILD)/host/stream_test: tools/stream_test.cpp src/au_stream.cpp src/au_stream.h src/sei.cpp src/sei.h src/rtp_h264.cpp src/rtp_h264.h src/sps.cpp src/sps.h
	@mkdir -p $(dir $@)
	$(CXX) $(CXXFLAGS) -o $@ tools/stream_test.cpp src/au_stream.cpp src/sei.cpp src/rtp_h264.cpp src/sps.cpp
	$@

.PHONY: host target target-in-docker ncnn-bench ncnn-bench-target check clean tool logic-test decode-test au-prep-test pipeline-test status-test detect-test stream-test ffmpeg

# FFmpeg (libavcodec H.264, software) for the unit, built in ffmpeg/Dockerfile's Ubuntu 18.04 image.
ffmpeg:
	docker build --platform linux/amd64 -t lane-camera-ffmpeg ffmpeg
	docker run --rm --platform linux/amd64 --user "$$(id -u):$$(id -g)" -v "$(CURDIR):/w" -w /w lane-camera-ffmpeg sh ffmpeg/build.sh

