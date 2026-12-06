#!/bin/sh
# Adds a stub library for the three libva 2.x entry points the unit's libva 1.99 lacks (see vastub.c), and makes
# libavcodec and libavutil depend on it. Run in the ffmpeg image after build.sh.
set -eu
L=build/ffmpeg-root/lib
gcc -shared -fPIC -O2 -Wall -Wextra -Werror -Wl,-soname,libvastub.so.1 -o "$L/libvastub.so.1" ffmpeg/vastub.c
patchelf --add-needed libvastub.so.1 "$L/libavcodec.so.58.134.100"
patchelf --add-needed libvastub.so.1 "$L/libavutil.so.56.70.100"
ls -l "$L/libvastub.so.1"
