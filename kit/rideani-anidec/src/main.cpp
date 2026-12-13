/* anidec: the video half of RideAni.
 *
 *   anidec --dir <folder> --rect <W>x<H> [--fill] [--no-upscale] [--log <file>]
 *
 * Reads <folder>/index.bin + video.h264 (yt/proxy), decodes on the GPU
 * (Intel Media SDK, decoder_msdk.cpp from waze-on-cluster), fits (or with
 * --fill crops) each picture into W x H (default 1280x720; --no-upscale: the
 * picture alone, at most at the source's size, for the renderer to scale) and writes it to
 * /dev/shm/mgu-video-rideani for mgu-render, paced by the audio clock from stdin.
 * stdin, one command a line: clock <elapsed_ms> <mono_ms> | pause | resume |
 * seek <ms> | video 0|1 | quit (EOF = quit). stdout: JSON lines, ready,
 * stats every 2 s, eof, error. player.h has the rules. Exit 4: the index's
 * codec (VP9) cannot be decoded here (Player::kCodecFailed).
 *
 * A core dump reboots the head unit: dumping is off before anything else,
 * and every fatal signal writes one log line and _exit(70)s. */
#include "decoder_msdk.h"
#include "mfx/mfxstructures.h"
#include "mgvf.h"
#include "player.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#ifdef __linux__
#include <sys/prctl.h>
#endif

#include <exception>
#include <string>

#ifndef ANIDEC_VERSION
#define ANIDEC_VERSION "dev"
#endif

namespace {

int g_log = 2;   /* log fd; stderr until --log opens */
std::string g_logpath;   /* --log's file; empty: stderr */
int g_log_writes = 0;
const off_t kLogMax = 1 << 20;   /* the log is moved to <file>.1 when it passes this (anidec.log grows per seek) */
const size_t kOutMax = 1u << 20; /* stdout backlog (a full pipe): lines beyond this are dropped, logged */
std::string g_out;               /* stdout lines not written yet (the pipe to anid.js is non-blocking) */

const char kShmPath[] = "/dev/shm/mgu-video-rideani";

int64_t mono_ms()
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

/* The log file, opened for append; one over kLogMax is moved to <file>.1 first (one old copy is kept). */
int open_log(const std::string &p)
{
    struct stat st;
    if (stat(p.c_str(), &st) == 0 && st.st_size > kLogMax)
        rename(p.c_str(), (p + ".1").c_str());
    return open(p.c_str(), O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0644);
}

void maybe_rotate()
{
    struct stat st;
    if (g_logpath.empty() || fstat(g_log, &st) != 0 || st.st_size <= kLogMax)
        return;
    rename(g_logpath.c_str(), (g_logpath + ".1").c_str());
    const int fd = open_log(g_logpath);
    if (fd >= 0) {
        close(g_log);
        g_log = fd;
    }
}

void log_line(const std::string &msg)
{
    char ts[40];
    struct timespec t;
    clock_gettime(CLOCK_REALTIME, &t);
    struct tm tm;
    // 0.1.97: Los Angeles time (US Pacific, the US DST rule), whatever the unit's zone is
    static bool tz_set = false;
    if (!tz_set) {
        setenv("TZ", "PST8PDT,M3.2.0,M11.1.0", 1);
        tzset();
        tz_set = true;
    }
    localtime_r(&t.tv_sec, &tm);
    size_t n = strftime(ts, sizeof ts, "%Y-%m-%d %H:%M:%S", &tm);
    snprintf(ts + n, sizeof ts - n, ".%03ld ", t.tv_nsec / 1000000);
    std::string l = ts + msg + "\n";
    if (write(g_log, l.data(), l.size()) < 0) {
    }
    if (++g_log_writes % 256 == 0)
        maybe_rotate();
}

/* Writes what stdout takes now; the rest waits for poll (POLLOUT). A full pipe never blocks the decoder loop
 * (the clock and the stdin commands are served meanwhile). false: stdout is gone. */
bool flush_out()
{
    while (!g_out.empty()) {
        const ssize_t n = write(1, g_out.data(), g_out.size());
        if (n < 0) {
            if (errno == EINTR)
                continue;
            if (errno == EAGAIN)
                return true;
            if (errno == EPIPE)
                _exit(0);
            return false;
        }
        g_out.erase(0, (size_t)n);
    }
    return true;
}

void emit(const std::string &json)
{
    /* stdout is a pipe to anid.js: one line per event, written as soon as the pipe takes it */
    if (g_out.size() + json.size() + 1 <= kOutMax) {
        g_out += json;
        g_out += '\n';
    } else {
        log_line("stdout backlog full: event dropped");
    }
    flush_out();
}

/* Before exit: the last events (an error line, the eof) get a short chance to reach the pipe. */
void drain_out()
{
    for (int i = 0; i < 50 && !g_out.empty(); i++) {
        if (!flush_out())
            return;
        if (!g_out.empty())
            usleep(10000);
    }
}

/* async-signal-safe: one line, then out, never a core */
void on_fatal(int sig)
{
    char b[64] = "anidec: fatal signal ";
    size_t n = strlen(b);
    if (sig >= 10) b[n++] = (char)('0' + sig / 10);
    b[n++] = (char)('0' + sig % 10);
    b[n++] = '\n';
    if (write(g_log, b, n) < 0) {
    }
    if (g_log != 2 && write(2, b, n) < 0) {
    }
    _exit(70);
}

void crash_hygiene()
{
#ifdef __linux__
    prctl(PR_SET_DUMPABLE, 0);
#endif
    struct rlimit no_core = {0, 0};
    setrlimit(RLIMIT_CORE, &no_core);
    static char altstack[64 * 1024];
    stack_t ss;
    memset(&ss, 0, sizeof ss);
    ss.ss_sp = altstack;
    ss.ss_size = sizeof altstack;
    sigaltstack(&ss, nullptr);
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_fatal;
    sa.sa_flags = SA_ONSTACK | SA_RESETHAND;
    sigemptyset(&sa.sa_mask);
    const int sigs[] = {SIGSEGV, SIGBUS, SIGFPE, SIGILL, SIGABRT, SIGQUIT, SIGTRAP, SIGSYS};
    for (int s : sigs)
        sigaction(s, &sa, nullptr);
    std::set_terminate([] {
        static const char m[] = "anidec: std::terminate\n";
        if (write(g_log, m, sizeof m - 1) < 0) {
        }
        _exit(70);
    });
    signal(SIGPIPE, SIG_IGN);
}

class MsdkDecoder : public anidec::VideoDecoder {
public:
    woc::Decoder d;
    bool feed(const uint8_t *au, size_t len, int64_t pts_ms, bool picture, const Sink &cb, std::string *err) override
    {
        return d.feed(au, len, cb, err, true, picture, pts_ms);
    }
    void flush(const Sink &cb) override { d.flush(cb); }
    bool set_codec(uint32_t codec, std::string *err) override
    {
        if (codec == MFX_CODEC_VP9)
            return d.use_vp9(err);
        return VideoDecoder::set_codec(codec, err);
    }
};

/* this process's CPU since the last call, % of one core */
double cpu_pct()
{
    static int64_t last_wall = 0;
    static double last_cpu = 0;
    struct rusage ru;
    getrusage(RUSAGE_SELF, &ru);
    const double cpu = ru.ru_utime.tv_sec + ru.ru_utime.tv_usec / 1e6 + ru.ru_stime.tv_sec + ru.ru_stime.tv_usec / 1e6;
    const int64_t wall = mono_ms();
    double pct = last_wall && wall > last_wall ? 100.0 * (cpu - last_cpu) * 1000.0 / (wall - last_wall) : 0.0;
    last_wall = wall, last_cpu = cpu;
    return pct;
}

int fail(const std::string &msg, int code)
{
    std::string m = msg;
    for (auto &c : m)
        if (c == '"' || c == '\\') c = '\'';
    emit("{\"ev\":\"error\",\"msg\":\"" + m + "\"}");
    log_line("error: " + msg);
    drain_out();
    return code;
}

int run(int argc, char **argv)
{
    // 0.1.34: the build's version (git describe, the commit hash) for the daemon and the settings screen
    if (argc == 2 && std::string(argv[1]) == "--version") {
        printf("%s\n", ANIDEC_VERSION);
        return 0;
    }
    std::string dir, logpath;
    unsigned w = 1280, h = 720;
    bool fill = false, no_upscale = false;
    for (int i = 1; i < argc; i++) {
        std::string a = argv[i];
        if (a == "--dir" && i + 1 < argc)
            dir = argv[++i];
        else if (a == "--rect" && i + 1 < argc) {
            if (sscanf(argv[++i], "%ux%u", &w, &h) != 2)
                return fail("--rect wants WxH", 2);
        } else if (a == "--fill")
            fill = true;
        else if (a == "--no-upscale")
            no_upscale = true;
        else if (a == "--log" && i + 1 < argc)
            logpath = argv[++i];
        else
            return fail("usage: anidec --dir <folder> --rect <W>x<H> [--fill] [--no-upscale] [--log <file>]", 2);
    }
    if (dir.empty())
        return fail("usage: anidec --dir <folder> --rect <W>x<H> [--fill] [--no-upscale] [--log <file>]", 2);
    if (!logpath.empty()) {
        const int fd = open_log(logpath);
        if (fd >= 0) {
            g_log = fd;
            g_logpath = logpath;
        }
    }
    log_line(std::string("anidec ") + ANIDEC_VERSION + " dir=" + dir + " rect=" + std::to_string(w) + "x" +
             std::to_string(h) + (fill ? " fill" : " fit") + (no_upscale ? " no-upscale" : ""));

    anidec::Mgvf out;
    std::string err, warn;
    if (!out.open(kShmPath, w, h, 3, &err, &warn))
        return fail(err, 2);
    if (!warn.empty())
        log_line(warn);

    MsdkDecoder dec;
    if (!dec.d.init("/dev/dri/renderD128", w, h, fill, no_upscale, &err))
        return fail("decoder: " + err, 1);

    anidec::Player player(dir, &dec, &out, emit, log_line, cpu_pct);
    cpu_pct();
    fcntl(0, F_SETFL, fcntl(0, F_GETFL) | O_NONBLOCK);
    fcntl(1, F_SETFL, fcntl(1, F_GETFL) | O_NONBLOCK);
    std::string inbuf;
    for (;;) {
        const int wait = player.step(mono_ms());
        if (player.fatal) {
            drain_out();
            return player.fatal;   /* the error event and log line are out */
        }
        struct pollfd p[2] = {{0, POLLIN, 0}, {1, POLLOUT, 0}};
        const nfds_t np = g_out.empty() ? 1 : 2;
        if (poll(p, np, wait) < 0 && errno != EINTR)
            return fail(std::string("poll: ") + strerror(errno), 1);
        if (np == 2 && (p[1].revents & (POLLOUT | POLLERR | POLLHUP)) && !flush_out())
            break;
        if (!(p[0].revents & (POLLIN | POLLHUP | POLLERR)))
            continue;
        char b[4096];
        const ssize_t n = read(0, b, sizeof b);
        if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR)) {
            log_line("stdin closed: quit");
            break;
        }
        if (n < 0)
            continue;
        inbuf.append(b, (size_t)n);
        size_t nl;
        bool quit = false;
        while (!quit && (nl = inbuf.find('\n')) != std::string::npos) {
            std::string line = inbuf.substr(0, nl);
            inbuf.erase(0, nl + 1);
            if (!line.empty() && line.back() == '\r')
                line.pop_back();
            quit = !player.command(line, mono_ms());
        }
        if (quit) {
            log_line("quit");
            break;
        }
        if (inbuf.size() > 65536)
            inbuf.clear();   /* no newline in 64 KiB: not ours */
    }
    drain_out();
    out.close();
    dec.d.shutdown();
    return 0;
}

}  // namespace

int main(int argc, char **argv)
{
    crash_hygiene();
    try {
        return run(argc, argv);
    } catch (const std::exception &e) {
        log_line(std::string("exception: ") + e.what());
    } catch (...) {
        log_line("unknown exception");
    }
    _exit(70);
}
