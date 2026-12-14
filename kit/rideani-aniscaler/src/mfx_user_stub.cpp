// rideani-aniscaler: MFXVideoUSER_Load for FFmpeg's libavcodec/qsv.o.
// FFmpeg references it from qsv_load_plugins(), which runs only when a "load_plugins" option is set (never here).
// The car's libmfxhw64 export list (anidec abi/libmfx.symbols) has no MFXVideoUSER_Load, so the link failed
// (0.1.119 build). This definition lives in the executable, so the link resolves to it and it never needs the
// car's library. If it were ever called it reports MFX_ERR_UNSUPPORTED (-3) and FFmpeg logs the failure.
extern "C" int MFXVideoUSER_Load(void *session, const void *uid, unsigned int version) {
    (void)session;
    (void)uid;
    (void)version;
    return -3;
}
