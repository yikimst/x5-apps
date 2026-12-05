// SPDX-License-Identifier: GPL-3.0-or-later
// va_probe: asks the VA-API driver on the unit's GPU (/dev/dri/renderD128) which H.264 decode profiles it has.
// Read only: it opens the render node, initializes VA, lists the profiles and entrypoints, and exits.
// The libva functions are loaded at run time (dlopen), so no libva headers are needed to build it.
#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>
#include <cstdio>

typedef void *VADisplay;
typedef int VAStatus;
typedef int VAProfile;
typedef int VAEntrypoint;

static const int kProfileH264Baseline = 5;
static const int kProfileH264Main = 6;
static const int kProfileH264High = 7;
static const int kProfileH264ConstrainedBaseline = 13;
static const int kEntrypointVLD = 1;   // decode
static const int kStatusOk = 0;

typedef VADisplay (*GetDisplayDrmFn)(int);
typedef VAStatus (*InitializeFn)(VADisplay, int *, int *);
typedef VAStatus (*TerminateFn)(VADisplay);
typedef VAStatus (*QueryProfilesFn)(VADisplay, VAProfile *, int *);
typedef VAStatus (*QueryEntrypointsFn)(VADisplay, VAProfile, VAEntrypoint *, int *);
typedef const char *(*ErrorStrFn)(VAStatus);

static const char *profile_name(int p) {
    switch (p) {
        case 5: return "H264Baseline";
        case 6: return "H264Main";
        case 7: return "H264High";
        case 13: return "H264ConstrainedBaseline";
        default: return "other";
    }
}

int main() {
    void *va = dlopen("libva.so.1", RTLD_NOW | RTLD_LOCAL);
    void *drm = dlopen("libva-drm.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!va || !drm) {
        std::printf("dlopen: %s\n", dlerror());
        return 1;
    }
    GetDisplayDrmFn get_display = (GetDisplayDrmFn)dlsym(drm, "vaGetDisplayDRM");
    InitializeFn initialize = (InitializeFn)dlsym(va, "vaInitialize");
    TerminateFn terminate = (TerminateFn)dlsym(va, "vaTerminate");
    QueryProfilesFn query_profiles = (QueryProfilesFn)dlsym(va, "vaQueryConfigProfiles");
    QueryEntrypointsFn query_entrypoints = (QueryEntrypointsFn)dlsym(va, "vaQueryConfigEntrypoints");
    ErrorStrFn error_str = (ErrorStrFn)dlsym(va, "vaErrorStr");
    if (!get_display || !initialize || !terminate || !query_profiles || !query_entrypoints || !error_str) {
        std::printf("libva lacks a function this probe needs\n");
        return 1;
    }

    const char *node = "/dev/dri/renderD128";
    int fd = open(node, O_RDWR);
    if (fd < 0) {
        std::printf("open %s: failed\n", node);
        return 1;
    }
    std::printf("open %s: ok\n", node);

    VADisplay dpy = get_display(fd);
    int major = 0, minor = 0;
    VAStatus st = initialize(dpy, &major, &minor);
    if (st != kStatusOk) {
        std::printf("vaInitialize: %s\n", error_str(st));
        close(fd);
        return 1;
    }
    std::printf("vaInitialize: ok, VA-API %d.%d\n", major, minor);

    int n = 0;
    VAProfile profiles[64];
    st = query_profiles(dpy, profiles, &n);
    if (st != kStatusOk) {
        std::printf("vaQueryConfigProfiles: %s\n", error_str(st));
    } else {
        std::printf("profiles: %d\n", n);
        for (int i = 0; i < n && i < 64; ++i) {
            int ne = 0;
            VAEntrypoint eps[16];
            VAStatus s2 = query_entrypoints(dpy, profiles[i], eps, &ne);
            bool vld = false;
            if (s2 == kStatusOk)
                for (int k = 0; k < ne && k < 16; ++k) vld = vld || eps[k] == kEntrypointVLD;
            if (profiles[i] == kProfileH264Baseline || profiles[i] == kProfileH264ConstrainedBaseline ||
                profiles[i] == kProfileH264Main || profiles[i] == kProfileH264High)
                std::printf("  %s (%d): decode %s\n", profile_name(profiles[i]), profiles[i], vld ? "yes" : "no");
        }
    }
    terminate(dpy);
    close(fd);
    return 0;
}
