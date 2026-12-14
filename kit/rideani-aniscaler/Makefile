# rideani-aniscaler: decode one chunk (Annex-B H.264, FFmpeg h264_qsv), scale to 480p (vpp_qsv), encode 800 kbit/s (h264_qsv).
# The MSDK runtime comes from anidec's stub libraries (../rideani-anidec/build/target/stub, made by its Makefile).
CXX ?= g++
CXXFLAGS = -std=c++17 -O2 -g -Wall -Wextra -Werror -pthread
ANIDEC = ../rideani-anidec
# FFmpeg 4.4.2 static (ffmpeg/build.sh): libavcodec/libavfilter/libavutil with h264_qsv and vpp_qsv (libmfx)
FFMPEG = ffmpeg/build/ffmpeg-root
LIBVA = third_party/libva-1.7.3
STUBS = $(ANIDEC)/build/target/stub
T = build

all: $(T)/rideani-aniscaler

$(T):
	mkdir -p $(T)

$(T)/main.o: src/main.cpp src/encoder.h | $(T)
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -Isrc -c $< -o $@

$(T)/encoder.o: src/encoder.cpp src/encoder.h | $(T)
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -Isrc -c $< -o $@

# the scaler's own copy of anidec's decoder (pipelined, scale_decoder.h), built against anidec's MSDK header copy (abi/include)
$(T)/scale_decoder.o: src/scale_decoder.cpp src/scale_decoder.h | $(T)
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -I$(LIBVA) -Isrc -c $< -o $@

$(T)/nal_reader.o: $(ANIDEC)/src/nal_reader.cpp | $(T)
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -c $< -o $@

# 0.1.119: MFXVideoUSER_Load is referenced by FFmpeg's qsv.o but is not in the car's libmfx export list; see the file
$(T)/mfx_user_stub.o: src/mfx_user_stub.cpp | $(T)
	$(CXX) $(CXXFLAGS) -c $< -o $@

$(T)/rideani-aniscaler: $(T)/main.o $(T)/encoder.o $(T)/scale_decoder.o $(T)/nal_reader.o $(T)/mfx_user_stub.o

	$(CXX) $(CXXFLAGS) -o $@ $(T)/main.o $(T)/encoder.o $(T)/scale_decoder.o $(T)/nal_reader.o $(T)/mfx_user_stub.o \
		-static-libstdc++ -static-libgcc -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 -ldl \
		$(FFMPEG)/lib/libavfilter.a $(FFMPEG)/lib/libavcodec.a $(FFMPEG)/lib/libswscale.a $(FFMPEG)/lib/libavutil.a \
		$(STUBS)/libmfxhw64.so $(STUBS)/libva.so.1 $(STUBS)/libva-drm.so.1 -lm -lpthread

# syntax only, for a machine without the MSDK stubs (build.sh builds in the car's toolchain image)
check:
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -Isrc -fsyntax-only src/encoder.cpp
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -Isrc -fsyntax-only src/scale_decoder.cpp
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -Isrc -fsyntax-only src/main.cpp

clean:
	rm -rf $(T)

.PHONY: all check clean
