/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Stand-ins for three libva 2.x entry points that the unit's libva 1.99 lacks. FFmpeg's VA-API code uses them only for
 * error and info logging and for exporting a surface as a DRM handle, which the sidecar's decode path does not use. */
void *vaSetErrorCallback(void *dpy, void *callback, void *user_context) {
    (void)dpy;
    (void)callback;
    (void)user_context;
    return 0;
}

void *vaSetInfoCallback(void *dpy, void *callback, void *user_context) {
    (void)dpy;
    (void)callback;
    (void)user_context;
    return 0;
}

int vaExportSurfaceHandle(void *dpy, unsigned int surface, unsigned int mem_type, unsigned int flags,
                          void *descriptor) {
    (void)dpy;
    (void)surface;
    (void)mem_type;
    (void)flags;
    (void)descriptor;
    return 1;   /* VA_STATUS_ERROR_OPERATION_FAILED: not available on this unit */
}
