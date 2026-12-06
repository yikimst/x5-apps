// SPDX-License-Identifier: MIT
// The VA-API types the frame allocator uses, copied unchanged from libva 2.20 (va/va.h, Intel, MIT/Expat):
// VAImageFormat and VAImage, the ids, and the few constants. The functions are looked up with dlsym at run time
// (tools/va_probe.cpp, src/h264_decoder.cpp), so the build needs only these definitions.
#pragma once

#include <stdint.h>

typedef void *VADisplay;
typedef int VAStatus;
typedef unsigned int VAGenericID;
typedef VAGenericID VASurfaceID;
typedef VAGenericID VABufferID;
typedef VAGenericID VAImageID;

#define VA_STATUS_SUCCESS 0x00000000
#define VA_PADDING_LOW 4
#define VA_RT_FORMAT_YUV420 0x00000001
#define VA_FOURCC_NV12 0x3231564E

typedef struct _VAImageFormat {
    uint32_t fourcc;
    uint32_t byte_order;
    uint32_t bits_per_pixel;
    uint32_t depth;
    uint32_t red_mask;
    uint32_t green_mask;
    uint32_t blue_mask;
    uint32_t alpha_mask;
    uint32_t va_reserved[VA_PADDING_LOW];
} VAImageFormat;

typedef struct _VAImage {
    VAImageID image_id;
    VAImageFormat format;
    VABufferID buf;
    uint16_t width;
    uint16_t height;
    uint32_t data_size;
    uint32_t num_planes;
    uint32_t pitches[3];
    uint32_t offsets[3];
    int32_t num_palette_entries;
    int32_t entry_bytes;
    int8_t component_order[4];
    uint32_t va_reserved[VA_PADDING_LOW];
} VAImage;
