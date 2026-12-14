#!/bin/sh
# Builds FFmpeg 4.4.2 as static libraries (libavcodec.a, libavfilter.a, libavutil.a) with H.264 QSV (libmfx) for rideani-aniscaler only.
# The lane sidecar keeps its software-only build (kit/lane-camera-sidecar/ffmpeg/build.sh); nothing here touches it.
# The libva headers are the 0.39.4 (libva 1.7.x) set in ../third_party/libva-1.7.3 (the car's libva is 1.9900, so the scaler must be
# tested on the unit). Linked against the anidec stub libva (rideani-anidec/build/target/stub) for configure only; the
# real libva.so.1 of the car is used when the scaler runs. Output: build/ffmpeg-root (inside this folder).
# Usage: sh build.sh   (needs docker, the same anidec-build image as rideani-aniscaler/build.sh)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
kit=$(cd "$here/../.." && pwd)
anidec="$kit/rideani-anidec"
scaler="$kit/rideani-aniscaler"
command -v docker >/dev/null 2>&1 || { echo "build.sh: docker is needed (the car's glibc 2.27 toolchain)" >&2; exit 1; }
test -f "$scaler/third_party/libva-1.7.3/va/va.h" || { echo "build.sh: libva headers missing in third_party/libva-1.7.3" >&2; exit 1; }
img="anidec-build:$(cksum < "$anidec/docker/Dockerfile" | cut -d' ' -f1)"
echo "[1/7] base toolchain image: $img"
if docker image inspect "$img" >/dev/null 2>&1; then echo "      cached, reusing it"; else echo "      not cached, building it"; docker build --platform linux/amd64 -t "$img" "$anidec/docker"; fi
# anidec's make makes the stub libva.so.1 that the scaler links against; configure needs a libva.so name too
run() { docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" -v "$kit:/k" "$@"; }
mkdir -p "$here/build" "$here/src"
echo "[2/7] libva stub for configure"
run -w /k/rideani-anidec "$img" make build/target/stub/libva.so.1
run -w /k/rideani-aniscaler/ffmpeg "$img" sh -c 'mkdir -p build/linkstub && ln -sf /k/rideani-anidec/build/target/stub/libva.so.1 build/linkstub/libva.so && ln -sf /k/rideani-anidec/build/target/stub/libmfxhw64.so build/linkstub/libmfxhw64.so'
cat > "$here/build/linkstub/libmfx.pc" <<'PC'
Name: libmfx
Description: Intel Media SDK (car runtime libmfxhw64, API 1.24)
Version: 1.24
Cflags: -I/k/rideani-aniscaler/include
Libs: -L/k/rideani-aniscaler/ffmpeg/build/linkstub -lmfxhw64
PC
cat > "$here/build/linkstub/libva.pc" <<'PC'
Name: libva
Description: libva headers 1.8.3 and the anidec stub, for configure only
Version: 0.39.4
Cflags: -I/k/rideani-aniscaler/third_party/libva-1.7.3
Libs: -L/k/rideani-aniscaler/ffmpeg/build/linkstub -lva
PC
# configure needs nasm for the x86 asm (the anidec image has none): a derived image adds it, same base as the scaler
fimg="rideani-ffmpeg-build:$(printf '%s+nasm+pkgconfig' "$img" | cksum | cut -d' ' -f1)"
echo "[3/7] build image with nasm: $fimg"
if docker image inspect "$fimg" >/dev/null 2>&1; then echo "      cached, reusing it"; else echo "      not cached, building it"; printf 'FROM %s\nRUN apt-get update -qq && apt-get install -y -qq --no-install-recommends nasm pkg-config && rm -rf /var/lib/apt/lists/*\n' "$img" | docker build --platform linux/amd64 -t "$fimg" -; fi
VER=4.4.2
# the source is fetched on the host (the image has no wget); the container only unpacks and builds it
echo "[4/7] ffmpeg-$VER source"
if [ ! -f "$here/ffmpeg-$VER.tar.xz" ]; then
  if command -v curl >/dev/null 2>&1; then curl -fsSL -o "$here/ffmpeg-$VER.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz"
  else wget -q -O "$here/ffmpeg-$VER.tar.xz" "https://ffmpeg.org/releases/ffmpeg-$VER.tar.xz"; fi
fi
# the image has no xz either: unpack on the host (python3 lzma), the container builds from the unpacked tree
echo "[5/7] unpack ffmpeg-$VER (skipped when src/ffmpeg-$VER already exists)"
if [ ! -d "$here/src/ffmpeg-$VER" ]; then
  python3 -c "import tarfile,sys; tarfile.open(sys.argv[1], 'r:xz').extractall(sys.argv[2])" "$here/ffmpeg-$VER.tar.xz" "$here/src" || { echo "build.sh: cannot unpack ffmpeg-$VER.tar.xz (python3 with lzma needed)" >&2; exit 1; }
fi
echo "[6/7] configure + make + install (long: 10-30 min on a PC)"
run -w /k/rideani-aniscaler/ffmpeg "$fimg" sh -c "
  set -eu
  export PKG_CONFIG_PATH=/k/rideani-aniscaler/ffmpeg/build/linkstub
  cd /k/rideani-aniscaler/ffmpeg/src/ffmpeg-$VER
  # 0.1.119: a tree configured by an older run keeps its old config; clean it so the flags below take effect
  if [ -f config.mak ]; then make distclean; fi
  ./configure --prefix=/k/rideani-aniscaler/ffmpeg/build/ffmpeg-root \
    --enable-static --disable-shared --enable-pic \
    --disable-programs --disable-doc --disable-debug --disable-network --disable-autodetect \
    --disable-everything --enable-avcodec --enable-avutil \
    --enable-decoder=h264 --enable-parser=h264 \
    --enable-vaapi --enable-libmfx --enable-avfilter \
    --enable-decoder=h264_qsv --enable-encoder=h264_qsv \
    --enable-filter=buffer --enable-filter=buffersink --enable-filter=vpp_qsv \
    --disable-vdpau --disable-vulkan --disable-libdrm \
    --extra-cflags='-I/k/rideani-aniscaler/third_party/libva-1.7.3' \
    --extra-ldflags='-L/k/rideani-aniscaler/ffmpeg/build/linkstub' \
    --enable-gray --enable-asm --cpu=silvermont \
    --disable-avx --disable-fma3 --disable-fma4 --disable-avx2 --disable-avx512
  make -j\$(nproc)
  make install
"
echo "[7/7] check output"
test -f "$here/build/ffmpeg-root/lib/libavfilter.a" || { echo "build.sh: no libavfilter.a" >&2; exit 1; }
# 0.1.119: the 0.1.118 car build linked an FFmpeg with no QSV code (CONFIG_QSV 0); fail here instead of at run time
L="$here/build/ffmpeg-root/lib"
for pair in "libavutil.a:ff_hwcontext_type_qsv" "libavcodec.a:ff_h264_qsv_encoder" "libavfilter.a:ff_vf_vpp_qsv"; do
  f=${pair%%:*}; sym=${pair#*:}
  grep -a -q "$sym" "$L/$f" || { echo "build.sh: $f has no $sym (QSV missing from this FFmpeg build)" >&2; exit 1; }
done
echo "      QSV symbols present in libavutil.a, libavcodec.a, libavfilter.a"
echo "built $here/build/ffmpeg-root (static libavcodec/libavfilter/libavutil with h264_qsv and vpp_qsv)"
