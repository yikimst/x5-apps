# Build image for the sidecar's FFmpeg: Ubuntu 18.04 (glibc 2.27), the same as the unit's build image.
FROM ubuntu:18.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      gcc g++ make pkg-config yasm nasm wget xz-utils ca-certificates libc6-dev \
      libva-dev libdrm-dev patchelf \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /w
