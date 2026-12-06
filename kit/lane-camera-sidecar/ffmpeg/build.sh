#!/bin/sh
# Builds FFmpeg's H.264 decoder with VA-API hardware acceleration (h264_vaapi) into build/ffmpeg-root, inside the
# ffmpeg image. Only libavutil and libavcodec are built: the sidecar gets its frames from the decoder directly.
# Their RUNPATH is $ORIGIN, so the libraries load from the directory they sit in on the unit.
set -eu
VER=4.4.2
mkdir -p build
cd build
[ -f ffmpeg-$VER.tar.xz ] || wget -q https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz
rm -rf ffmpeg-$VER
tar xf ffmpeg-$VER.tar.xz
cd ffmpeg-$VER
./configure --prefix="$PWD/../ffmpeg-root" \
  --enable-shared --disable-static \
  --disable-programs --disable-doc --disable-debug --disable-network --disable-autodetect \
  --disable-everything --enable-avcodec --enable-avutil \
  --enable-decoder=h264 --enable-hwaccel=h264_vaapi --enable-parser=h264 \
  --enable-vaapi --enable-libdrm
make -j"$(nproc)"
make install
cd ../ffmpeg-root/lib
# The unit has libva 1.99 (libva.so.1, libva-drm.so.1), not the build image's libva 2 (.so.2): point the libraries at it.
patchelf --replace-needed libva.so.2 libva.so.1 --set-rpath '$ORIGIN' libavcodec.so.58.134.100
patchelf --replace-needed libva.so.2 libva.so.1 --replace-needed libva-drm.so.2 libva-drm.so.1 \
  --set-rpath '$ORIGIN' libavutil.so.56.70.100
ls -l ../lib
