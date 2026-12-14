/*
 * va_drm.h: DRM display entry point for the libva 1.7.x headers in this tree.
 * FFmpeg's libavcodec/qsv_internal.h includes <va/va_drm.h>; the vendored copy did not have it.
 * Declares vaGetDisplayDRM() only, so it matches the scaler's own declaration (void *).
 */
#ifndef VA_DRM_H
#define VA_DRM_H

#include <va/va.h>

#ifdef __cplusplus
extern "C" {
#endif

VADisplay vaGetDisplayDRM(int fd);

#ifdef __cplusplus
}
#endif

#endif /* VA_DRM_H */
