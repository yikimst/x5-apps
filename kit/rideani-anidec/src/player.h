/* The player: reads access units by the index from a (possibly growing)
 * Annex-B file, feeds a decoder, paces its frames against the audio clock
 * and writes them to the MGVF file. Single-threaded: main() calls command()
 * for each stdin line and step() whenever it returns; nothing blocks.
 *
 * Clock: `clock <elapsed_ms> <mono_ms>` says media position elapsed_ms was
 * true at CLOCK_MONOTONIC mono_ms; pos(now) = elapsed + (now - mono). Before
 * the first clock line, and while paused, the player shows one frame (the
 * first, or the one a seek landed on) and holds. A frame is shown once
 * pts <= pos + kLead, dropped when more than 2 frame durations late.
 *
 * Idle: the decoder's flush() ends its MSDK session (MFXClose), whose worker
 * thread otherwise wakes ~855 times/s with nothing to decode (car, 24/11:
 * ~4 % of a core for as long as a video sits paused). So the session is
 * flushed on `video 0`, and after kIdleMs of `pause` (closed_); at eof the
 * player's own flush has already ended it. The MGVF file and its last frame
 * stay, so the paused picture stays on screen, and the process stays (when
 * anidec exits, the app drops the video). `resume` while closed_ seeks to the
 * paused position first, which starts a new session at the keyframe before
 * it; `seek` and `video 1` seek anyway. */
#ifndef ANIDEC_PLAYER_H
#define ANIDEC_PLAYER_H

#include "decoder_msdk.h"
#include "index.h"
#include "mgvf.h"

#include <stdint.h>
#include <deque>
#include <functional>
#include <string>
#include <vector>

namespace anidec {

/* What the player needs from a decoder (MSDK on the car, a fake in tests). */
class VideoDecoder {
public:
    using Sink = woc::Decoder::FrameSink;
    virtual ~VideoDecoder() {}
    /* One whole access unit with its pts; picture false: frames out of this
     * call need no pixels (they are skipped). */
    virtual bool feed(const uint8_t *au, size_t len, int64_t pts_ms, bool picture, const Sink &cb, std::string *err) = 0;
    /* End of stream: every frame still held comes out; the next feed starts
     * a new stream at its first SPS. */
    virtual void flush(const Sink &cb) = 0;
    /* The index's codec (Index::codec), once, before the first feed; false
     * with *err: this decoder cannot play it. */
    virtual bool set_codec(uint32_t codec, std::string *err)
    {
        if (codec)
            *err = "codec not supported";
        return !codec;
    }
};

class Player {
public:
    using Emit = std::function<void(const std::string &json)>;
    using Log = std::function<void(const std::string &line)>;
    static const int kLead = 8;            /* ms a frame may be shown early */
    static const size_t kQueue = 3;        /* decoded frames held ahead */
    static const int kStatsMs = 2000;
    static const int kIdleMs = 60000;      /* paused this long: the decoder session closes */
    static const uint32_t kMaxAu = 32u << 20;   /* a record bigger than this is damaged: skipped */

    Player(const std::string &dir, VideoDecoder *dec, Mgvf *out, Emit emit, Log log,
           std::function<double()> cpu_pct);
    ~Player();

    /* One stdin line. Returns false for quit. */
    bool command(const std::string &line, int64_t now);
    /* Does what is due at now (ms, CLOCK_MONOTONIC); returns how long main
     * may wait for stdin before calling again. */
    int step(int64_t now);

    /* counters, for stats and tests */
    uint64_t decoded = 0, shown = 0, dropped = 0;
    /* 0.1.24: the sound chunks' ends as counts of picture records (the daemon's `chunk <rec_end>` lines, ascending).
     * A chunk ends when the picture passes the last of its records: once a shown frame is at or past the largest pts of
     * those records, `chunk_end` is reported once for it. No clock: the frames decide. */
    std::vector<uint32_t> rec_bounds_;
    std::vector<int64_t> bound_pts_;   /* the picture time of each resolved bound */
    size_t resolved_ = 0, pm_i_ = 0;   /* bounds resolved; records folded into pm_max_ */
    int64_t pm_max_ = -1;
    size_t bound_i_ = 0;               /* the next bound to report */
    bool resolve_bound(size_t i);
    int64_t last_shown_pts = -1;
    bool eof_sent = false;
    /* Non-zero: main exits with it. kCodecFailed: the index's codec is not
     * H.264 and the decoder refused it, failed before its first frame, or
     * put out none for kCodecProbe records (anid.js fetches the video again
     * as H.264). */
    static const int kCodecFailed = 4, kCodecProbe = 30;
    /* 5: video.h264 was replaced by another file (a new download): the caller restarts anidec on it. */
    static const int kVideoReplaced = 5;
    /* 6: a sound chunk's files (open) could not be read: the caller restarts anidec. */
    static const int kChunkFailed = 6;
    int fatal = 0;

private:
    struct Staged {
        int64_t pts;
        uint32_t w, h;   /* the decoder's frame size (--no-upscale: the stream's, not the rect) */
        std::vector<uint8_t> i420;
    };

    int64_t pos(int64_t now) const { return paused_ || !has_clock_ ? frozen_ : elapsed_ + (now - mono_); }
    bool running() const { return has_clock_ && !paused_; }
    void seek(int64_t ms, int64_t now);
    void on_frame(const woc::VideoFrame &f, int64_t now);
    void show(Staged &s, int64_t now);
    bool open_inputs(int64_t now);
    bool feed_one(int64_t now);
    void stats(int64_t now);
    void codec_failed(const std::string &msg);
    void close_idle(const char *why);
    void check_video(int64_t now);
    void open_chunk(int64_t id, const std::string &video, const std::string &index, int64_t now);

    std::string dir_;
    VideoDecoder *dec_;
    Mgvf *out_;
    Emit emit_;
    Log log_;
    std::function<double()> cpu_;

    Index idx_;
    int video_fd_ = -1;
    bool ready_ = false;
    int64_t dur_ = 33;               /* one frame, ms */
    size_t next_ = 0;                /* next record to feed */
    int64_t max_fed_ = -1;           /* largest pts fed since the last seek */
    int64_t target_ = -1;            /* seek: frames before it are skipped */
    int64_t last_out_pts_ = -1;      /* the decoder's last frame, for unknown timestamps */
    bool still_ = true;              /* show the next frame even while held */
    bool video_on_ = true;
    bool flushed_ = false;
    int64_t last_poll_ = -1000000;
    int64_t end_since_ = -1;         /* every known record fed since then */
    uint64_t fed_ = 0;               /* records fed in all */
    bool chunk_ = false;             /* the input is a sound chunk's own files (open): complete, ends with chunk_done */
    int64_t chunk_id_ = -1;
    bool announced_ = false;         /* ready was sent (once per process) */
    bool closed_ = false;            /* idle: decoder flushed while paused, a seek before the next feed */
    bool resync_ = false;            /* after a decode error or a damaged record: feed from the next keyframe only */
    std::string show_err_;           /* the last MGVF resize error, logged once */
    int64_t idle_since_ = -1;        /* paused (or a seek while paused) since */

    bool has_clock_ = false, paused_ = false;
    int64_t elapsed_ = 0, mono_ = 0, frozen_ = 0;

    std::deque<Staged> queue_;
    std::vector<std::vector<uint8_t>> pool_;   /* spare frame buffers */
    std::vector<uint8_t> au_;

    int64_t stats_at_ = -1;
    uint64_t s_shown_ = 0;
    double late_sum_ = 0;
    uint64_t late_n_ = 0;
    std::string last_err_;
};

}  // namespace anidec

#endif
