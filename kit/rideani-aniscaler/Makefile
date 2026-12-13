# rideani-aniscaler: decode one chunk (Annex-B H.264, MSDK), scale to 480p, encode 800 kbit/s (MSDK). Phase 1.
# The MSDK runtime comes from anidec's stub libraries (../rideani-anidec/build/target/stub, made by its Makefile).
CXX ?= g++
CXXFLAGS = -std=c++17 -O2 -g -Wall -Wextra -Werror -pthread
ANIDEC = ../rideani-anidec
# FFmpeg 4.4.2 static (ffmpeg/build.sh): libavcodec/libavutil with h264_vaapi; libva 0.39.4 headers (third_party)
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
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -I$(LIBVA) -Isrc -c $< -o $@

# the scaler's own copy of anidec's decoder (pipelined, scale_decoder.h), built against anidec's MSDK header copy (abi/include)
$(T)/scale_decoder.o: src/scale_decoder.cpp src/scale_decoder.h | $(T)
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -I$(ANIDEC)/abi/include -Isrc -c $< -o $@

$(T)/nal_reader.o: $(ANIDEC)/src/nal_reader.cpp | $(T)
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -c $< -o $@

$(T)/rideani-aniscaler: $(T)/main.o $(T)/encoder.o $(T)/scale_decoder.o $(T)/nal_reader.o

	$(CXX) $(CXXFLAGS) -o $@ $(T)/main.o $(T)/encoder.o $(T)/scale_decoder.o $(T)/nal_reader.o \
		-static-libstdc++ -static-libgcc -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 $(STUBS)/libmfxhw64.so $(STUBS)/libva.so.1 $(STUBS)/libva-drm.so.1 -ldl \
		$(FFMPEG)/lib/libavcodec.a $(FFMPEG)/lib/libavutil.a -lm -lpthread

# syntax only, for a machine without the MSDK stubs (build.sh builds in the car's toolchain image)
check:
	$(CXX) $(CXXFLAGS) -I$(FFMPEG)/include -I$(LIBVA) -Isrc -fsyntax-only src/encoder.cpp
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -Isrc -fsyntax-only src/main.cpp
	$(CXX) $(CXXFLAGS) -I$(ANIDEC)/src -I$(ANIDEC)/abi/include -Isrc -fsyntax-only src/scale_decoder.cpp

clean:
	rm -rf $(T)

.PHONY: all check clean
