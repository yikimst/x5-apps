#!/bin/sh
# Builds ncnn for the head unit: CPU only, static library, installed into $INSTALL.
# Run inside the build image (Ubuntu 18.04: gcc 7.5, glibc 2.27) with cmake >= 3.20 (see README),
# with the ncnn source at $SRC:
#   SRC=/ncnn INSTALL=/w/build/ncnn-target OPENMP=OFF sh tools/build_ncnn.sh
# OpenMP stays off until the car's libgomp is checked (README, "작업 기록"); OPENMP=ON turns it on.
# AVX2 and AVX-512 kernels are off: the head unit (Atom x7-A3960) has SSE4.2 only, and gcc 7.5 cannot
# compile ncnn's AVX-512 files (missing _mm512_set_epi16). The SSE4.2 and AVX kernels stay on.
# Plain cmake and make only: no -S/-B and no "cmake --build/--install" (not all versions have them).
set -eu
SRC=${SRC:?set SRC to the ncnn source folder}
INSTALL=${INSTALL:?set INSTALL to the install prefix}
OPENMP=${OPENMP:-OFF}
BUILD="$INSTALL/../ncnn-build"

mkdir -p "$BUILD"
cd "$BUILD"
cmake "$SRC" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_INSTALL_PREFIX="$INSTALL" \
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DBUILD_SHARED_LIBS=OFF \
  -DNCNN_VULKAN=OFF \
  -DNCNN_OPENMP="$OPENMP" \
  -DNCNN_RUNTIME_CPU=ON \
  -DNCNN_AVX2=OFF \
  -DNCNN_AVXVNNI=OFF -DNCNN_AVXVNNIINT8=OFF -DNCNN_AVXVNNIINT16=OFF -DNCNN_AVXNECONVERT=OFF \
  -DNCNN_AVX512=OFF -DNCNN_AVX512VNNI=OFF -DNCNN_AVX512BF16=OFF -DNCNN_AVX512FP16=OFF \
  -DNCNN_BUILD_TOOLS=OFF \
  -DNCNN_BUILD_EXAMPLES=OFF \
  -DNCNN_BUILD_TESTS=OFF \
  -DNCNN_BUILD_BENCHMARK=OFF
make -j"$(nproc 2>/dev/null || echo 1)"
make install
