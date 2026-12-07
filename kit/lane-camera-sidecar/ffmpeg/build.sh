#!/bin/sh
# Builds FFmpeg's H.264 software decoder as static libraries (libavcodec.a, libavutil.a) into build/ffmpeg-root,
# inside the ffmpeg image. The sidecar decodes on the CPU (no VA-API: it does not map on the unit), so no libva or
# libdrm is needed on the unit, and the decoder is linked into the sidecar binary.
set -eu
VER=4.4.2
mkdir -p build
cd build
[ -f ffmpeg-$VER.tar.xz ] || wget -q https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz
rm -rf ffmpeg-$VER
tar xf ffmpeg-$VER.tar.xz
cd ffmpeg-$VER
./configure --prefix="$PWD/../ffmpeg-root" \
  --enable-static --disable-shared --enable-pic \
  --disable-programs --disable-doc --disable-debug --disable-network --disable-autodetect \
  --disable-everything --enable-avcodec --enable-avutil \
  --enable-decoder=h264 --enable-parser=h264 \
  --enable-gray --enable-asm --cpu=silvermont \
  --disable-avx --disable-fma3 --disable-fma4 --disable-avx2 --disable-avx512
# 0.1.23: --enable-asm (nasm/yasm are installed in the image) keeps the SSE x86 routines; --cpu=silvermont (gcc 7.5 has no
# goldmont; silvermont is its predecessor, SSE4.2 and no AVX, like the car's Atom x7-A3960); the AVX/FMA switches keep
# those routines out of the build as well.
make -j"$(nproc)"
make install
ls -l ../ffmpeg-root/lib
