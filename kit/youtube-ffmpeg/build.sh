#!/bin/sh
# youtube_player: builds the ffmpeg command-line tool for the unit (static, LGPL-only: no --enable-gpl, no --enable-nonfree).
# Run inside the image of kit/lane-camera-sidecar/ffmpeg/Dockerfile (Ubuntu 18.04, glibc 2.27, the unit's own glibc):
# a build on a newer system does not run on the unit. Result: build/ffmpeg-bin/ffmpeg.
#
# The app's player (Node, main.js) pipes a stream in (pipe:0, the HTTPS download is Node's) and reads I420 frames out
# (-f rawvideo, pipe:1), which it writes into the renderer's frame file (mgvf.js). Audio is off for now (-an), so the
# AAC decoder is in the build for the sound step only.
set -eu
VER=4.4.2
mkdir -p build
cd build
[ -f ffmpeg-$VER.tar.xz ] || wget -q https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz
rm -rf ffmpeg-$VER
tar xf ffmpeg-$VER.tar.xz
cd ffmpeg-$VER
./configure --prefix="$PWD/../ffmpeg-root" \
  --enable-static --disable-shared --disable-debug --disable-doc \
  --disable-network --disable-autodetect --disable-everything \
  --enable-ffmpeg --disable-ffprobe --disable-ffplay \
  --enable-avcodec --enable-avformat --enable-avutil --enable-swresample --enable-swscale --enable-avfilter \
  --enable-decoder=h264,aac --enable-parser=h264,aac \
  --enable-demuxer=mov --enable-muxer=rawvideo --enable-protocol=pipe,file \
  --enable-filter=scale,fps,format,buffer,buffersink,null,anull \
  --enable-asm --cpu=silvermont \
  --disable-avx --disable-fma3 --disable-fma4 --disable-avx2 --disable-avx512
make -j"$(nproc)"
mkdir -p ../ffmpeg-bin && cp ffmpeg ../ffmpeg-bin/ffmpeg && cd ..
# the features the player needs must be there, or the build is wrong
B=./ffmpeg-bin/ffmpeg
$B -hide_banner -decoders | grep -q ' h264 ' || { echo "missing: h264 decoder"; exit 1; }
$B -hide_banner -demuxers | grep -q ' mov,' || { echo "missing: mov demuxer"; exit 1; }
$B -hide_banner -muxers | grep -q 'rawvideo' || { echo "missing: rawvideo muxer"; exit 1; }
$B -hide_banner -filters | grep -q ' scale ' || { echo "missing: scale filter"; exit 1; }
$B -hide_banner -filters | grep -q ' fps ' || { echo "missing: fps filter"; exit 1; }
echo "ok: $B"
