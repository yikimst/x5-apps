#include "player.h"

#include <algorithm>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include <limits>

namespace anidec {

Player::Player(const std::string &dir, VideoDecoder *dec, Mgvf *out, Emit emit, Log log,
               std::function<double()> cpu_pct)
    : dir_(dir), dec_(dec), out_(out), emit_(emit), log_(log), cpu_(cpu_pct)
{
}

Player::~Player()
{
    if (video_fd_ >= 0)
        close(video_fd_);
}

bool Player::open_inputs(int64_t now)
{
    if (ready_)
        return true;
    if (!idx_.is_open()) {
        std::string err;
        if (!idx_.open(dir_ + "/index.bin", &err)) {
            if (!err.empty() && err != last_err_) {
                emit_("{\"ev\":\"error\",\"msg\":\"" + err + "\"}");
                last_err_ = err;
            }
            return false;
        }
    }
    if (video_fd_ < 0) {
        /* The fetcher writes video.h264.part and renames it when complete: the
         * inode, and this descriptor, stay the same. */
        video_fd_ = open((dir_ + "/video.h264").c_str(), O_RDONLY | O_CLOEXEC);
        if (video_fd_ < 0)
            video_fd_ = open((dir_ + "/video.h264.part").c_str(), O_RDONLY | O_CLOEXEC);
        if (video_fd_ < 0)
            return false;
    }
    {
        std::string err;
        if (!dec_->set_codec(idx_.codec, &err)) {
            codec_failed(err);
            return false;
        }
    }
    if (idx_.fps_num && idx_.fps_den)
        dur_ = (int64_t)(1000.0 * idx_.fps_den / idx_.fps_num + 0.5);
    char b[200];
    snprintf(b, sizeof b, "{\"ev\":\"ready\",\"w\":%u,\"h\":%u,\"fps\":%.3f,\"src_w\":%u,\"src_h\":%u}", out_->w(),
             out_->h(), idx_.fps_den ? (double)idx_.fps_num / idx_.fps_den : 0.0, idx_.w, idx_.h);
    if (!announced_) {
        emit_(b);
        log_(std::string("ready: ") + b);
        announced_ = true;
    }
    ready_ = true;
    idle_since_ = now;   /* paused before the files came: its first frame is still to show */
    if (target_ >= 0)
        seek(target_, now);   /* a seek that came before the files */
    return true;
}

void Player::codec_failed(const std::string &msg)
{
    char c[5] = {(char)idx_.codec, (char)(idx_.codec >> 8), (char)(idx_.codec >> 16), (char)(idx_.codec >> 24), 0};
    std::string m = std::string("codec '") + c + "': " + msg;
    for (auto &ch : m)
        if (ch == '"' || ch == '\\' || (unsigned char)ch < 0x20) ch = '\'';
    emit_("{\"ev\":\"error\",\"msg\":\"" + m + "\"}");
    log_(m);
    fatal = kCodecFailed;
}

/* The decoder's flush ends its MSDK session; the next feed after a seek
 * starts a new one. Frames still held are dropped: a seek follows. */
void Player::close_idle(const char *why)
{
    dec_->flush([](const woc::VideoFrame &) {});
    for (auto &s : queue_)
        pool_.push_back(std::move(s.i420));
    queue_.clear();
    log_(std::string("idle: decoder closed (") + why + ")");
}

/* the picture time of bound i: the largest pts of the records before it (a bound is known once its records are indexed) */
bool Player::resolve_bound(size_t i)
{
    while (resolved_ <= i) {
        const size_t want = rec_bounds_[resolved_];
        if (want > idx_.recs.size())
            return false;   /* not indexed yet: fed later */
        while (pm_i_ < want) {
            pm_max_ = std::max<int64_t>(pm_max_, idx_.recs[pm_i_].pts_ms);
            pm_i_++;
        }
        bound_pts_.push_back(pm_max_);
        resolved_++;
    }
    return true;
}

void Player::seek(int64_t ms, int64_t now)
{
    if (ms < 0)
        ms = 0;
    frozen_ = ms;
    if (paused_)
        idle_since_ = now;   /* the frame it shows needs the decoder: idle again from now */
    if (has_clock_)
        elapsed_ = ms, mono_ = now;   /* until the next clock line: the audio jumps there too */
    target_ = ms;
    if (!ready_)
        return;
    dec_->flush([](const woc::VideoFrame &) {});
    for (auto &s : queue_)
        pool_.push_back(std::move(s.i420));
    queue_.clear();
    next_ = idx_.seek_point((uint32_t)ms, video_fd_);
    closed_ = false;
    max_fed_ = -1;
    last_out_pts_ = -1;
    still_ = true;
    flushed_ = false;
    eof_sent = false;
    end_since_ = -1;
    /* chunk ends the seek has passed are not reported again */
    bound_i_ = 0;
    while (bound_i_ < rec_bounds_.size() && resolve_bound(bound_i_) && bound_pts_[bound_i_] <= ms)
        bound_i_++;
    char b[96];
    snprintf(b, sizeof b, "seek %lld: from record %zu (pts %u)", (long long)ms, next_,
             idx_.recs.empty() ? 0u : idx_.recs[next_].pts_ms);
    log_(b);
}

void Player::on_frame(const woc::VideoFrame &f, int64_t now)
{
    decoded++;
    const int64_t pts = f.pts_ms >= 0 ? f.pts_ms : last_out_pts_ + dur_;
    last_out_pts_ = pts;
    if (target_ >= 0) {
        if (pts < target_)
            return;   /* before the seek target: not shown, not a drop */
        target_ = -1;
    }
    if (!f.y || !video_on_ || (running() && !still_ && pts < pos(now) - 2 * dur_)) {
        dropped++;
        return;
    }
    Staged s;
    s.pts = pts;
    s.w = f.w, s.h = f.h;
    if (!pool_.empty()) {
        s.i420 = std::move(pool_.back());
        pool_.pop_back();
    }
    s.i420.resize((size_t)f.w * f.h * 3 / 2);
    nv12_to_i420(f.y, f.uv, f.pitch, f.w, f.h, s.i420.data());
    queue_.push_back(std::move(s));
}

void Player::show(Staged &s, int64_t now)
{
    /* The MGVF frame follows the decoder's (--no-upscale: the stream's size, a new SPS may change it). Here, not in
     * on_frame: frames of the old size may still be queued. */
    if (!out_->is_open() || s.w != out_->w() || s.h != out_->h()) {
        std::string err;
        if (!out_->resize(s.w, s.h, &err)) {
            /* not fatal: this frame is dropped (the picture stays where it was), and the next one tries again */
            if (err != show_err_) {
                emit_("{\"ev\":\"error\",\"msg\":\"mgvf: " + err + "\"}");
                log_("mgvf: " + err);
                show_err_ = err;
            }
            pool_.push_back(std::move(s.i420));
            return;
        }
        show_err_.clear();
        log_("frame " + std::to_string(s.w) + "x" + std::to_string(s.h) + ": the MGVF file follows");
    }
    memcpy(out_->begin(), s.i420.data(), s.i420.size());
    out_->commit();
    shown++;
    last_shown_pts = s.pts;
    while (bound_i_ < rec_bounds_.size() && resolve_bound(bound_i_) && s.pts >= bound_pts_[bound_i_]) {
        char b[96];
        snprintf(b, sizeof b, "{\"ev\":\"chunk_end\",\"rec_end\":%u,\"pts\":%lld}", (unsigned)rec_bounds_[bound_i_],
                 (long long)s.pts);
        emit_(b);
        bound_i_++;
    }
    if (running()) {
        late_sum_ += (double)(pos(now) - s.pts);
        late_n_++;
    }
    pool_.push_back(std::move(s.i420));
}

/* A sound chunk's own files (the daemon's `open`): the video and index switch to them, the decoder is flushed and
 * everything read so far is dropped. The chunk is complete (written before it is named), so nothing waits for a
 * growing file. A seek follows (the daemon sends it), or the chunk plays from its first record. */
void Player::open_chunk(int64_t id, const std::string &video, const std::string &index, int64_t now)
{
    dec_->flush([](const woc::VideoFrame &) {});
    for (auto &s : queue_)
        pool_.push_back(std::move(s.i420));
    queue_.clear();
    if (video_fd_ >= 0) {
        close(video_fd_);
        video_fd_ = -1;
    }
    idx_.reset();
    video_fd_ = open(video.c_str(), O_RDONLY | O_CLOEXEC);
    std::string err;
    if (video_fd_ < 0)
        err = "open " + video + ": " + strerror(errno);
    else if (!idx_.open(index, &err) && err.empty())
        err = index + ": not written";
    if (video_fd_ >= 0 && !err.empty()) {
        close(video_fd_);
        video_fd_ = -1;
    }
    if (!err.empty()) {
        std::string m = "chunk " + std::to_string((long long)id) + ": " + err;
        for (auto &ch : m)
            if (ch == '"' || ch == '\\' || (unsigned char)ch < 0x20) ch = '\'';
        emit_("{\"ev\":\"error\",\"msg\":\"" + m + "\"}");
        log_(m);
        fatal = kChunkFailed;
        return;
    }
    if (!dec_->set_codec(idx_.codec, &err)) {
        codec_failed(err);
        return;
    }
    if (idx_.fps_num && idx_.fps_den)
        dur_ = (int64_t)(1000.0 * idx_.fps_den / idx_.fps_num + 0.5);
    if (!announced_) {
        char b[200];
        snprintf(b, sizeof b, "{\"ev\":\"ready\",\"w\":%u,\"h\":%u,\"fps\":%.3f,\"src_w\":%u,\"src_h\":%u}", out_->w(),
                 out_->h(), idx_.fps_den ? (double)idx_.fps_num / idx_.fps_den : 0.0, idx_.w, idx_.h);
        emit_(b);
        log_(std::string("ready: ") + b);
        announced_ = true;
    }
    chunk_ = true;
    chunk_id_ = id;
    ready_ = true;
    idle_since_ = now;
    next_ = 0;
    max_fed_ = -1;
    last_out_pts_ = -1;
    still_ = true;
    flushed_ = false;
    eof_sent = false;
    end_since_ = -1;
    resync_ = false;
    closed_ = false;
    target_ = -1;
    log_("chunk " + std::to_string((long long)id) + ": " + video);
}

/* The video file is the one the index was read for. The fetcher renames video.h264.part in place (same inode, the
 * descriptor stays good); another inode means a new download replaced it: this process would read the old one's
 * descriptor forever, so it exits (kVideoReplaced) and anid.js starts it again. */
void Player::check_video(int64_t now)
{
    (void)now;
    if (chunk_)
        return;   /* a chunk's files are never replaced */
    struct stat fst, pst;
    if (video_fd_ < 0 || fstat(video_fd_, &fst) != 0)
        return;
    const std::string fin = dir_ + "/video.h264", part = dir_ + "/video.h264.part";
    const std::string &p = stat(fin.c_str(), &pst) == 0 ? fin : part;
    if (stat(p.c_str(), &pst) != 0)
        return;
    if (pst.st_dev == fst.st_dev && pst.st_ino == fst.st_ino)
        return;
    const std::string m = "video file replaced: restarting";
    emit_("{\"ev\":\"error\",\"msg\":\"" + m + "\"}");
    log_(m);
    fatal = kVideoReplaced;
}

bool Player::feed_one(int64_t now)
{
    if (next_ >= idx_.recs.size()) {
        if (end_since_ < 0 || now - last_poll_ >= 250) {
            last_poll_ = now;
            idx_.refresh();
            check_video(now);
        }
        if (next_ >= idx_.recs.size()) {
            if (end_since_ < 0)
                end_since_ = now;
            return false;
        }
    }
    end_since_ = -1;
    if (fatal)
        return false;
    const IndexRec &r = idx_.recs[next_];
    if (r.size > kMaxAu) {
        /* a damaged record: its bytes are not read (au_ would be that big); the next keyframe resyncs */
        log_("record " + std::to_string(next_) + ": " + std::to_string(r.size) + " bytes, over the limit: skipped");
        resync_ = true;
        next_++;
        return true;
    }
    if (resync_) {
        /* after a decode error the references are gone: nothing but a keyframe goes to the decoder */
        if (!r.key) {
            next_++;
            return true;
        }
        resync_ = false;
    }
    struct stat st;
    if (fstat(video_fd_, &st) != 0 || (uint64_t)st.st_size < r.pos + r.size)
        return false;   /* the index has it, the video is still coming */
    au_.resize(r.size);
    if (pread(video_fd_, au_.data(), r.size, (off_t)r.pos) != (ssize_t)r.size)
        return false;
    const int64_t pts = r.pts_ms;
    max_fed_ = pts > max_fed_ ? pts : max_fed_;
    /* Every frame this feed can put out has pts <= max_fed_ (display order),
     * so when that is already before the target or too late, skip VPP. */
    int64_t limit = std::numeric_limits<int64_t>::min();
    if (target_ >= 0)
        limit = target_;
    else if (running() && !still_)
        limit = pos(now) - 2 * dur_;
    const bool picture = max_fed_ >= limit;
    next_++;
    fed_++;
    std::string err;
    if (!dec_->feed(au_.data(), au_.size(), pts, picture, [&](const woc::VideoFrame &f) { on_frame(f, now); },
                    &err)) {
        resync_ = true;   /* the next keyframe, not the frames that refer to this one */
        if (err != last_err_)
            log_("decode: record " + std::to_string(next_ - 1) + ": " + err);
        last_err_ = err;
        if (idx_.codec && !decoded)
            codec_failed("first frame: " + err);
    } else if (idx_.codec && !decoded && fed_ >= (uint64_t)kCodecProbe) {
        codec_failed("no frame out of " + std::to_string(fed_) + " records");
    }
    return true;
}

void Player::stats(int64_t now)
{
    const double secs = (now - stats_at_) / 1000.0;
    char b[256];
    snprintf(b, sizeof b,
             "{\"ev\":\"stats\",\"decoded\":%llu,\"shown\":%llu,\"dropped\":%llu,\"late_ms\":%.1f,\"cpu_pct\":%.1f,"
             "\"fps\":%.1f,\"pos_ms\":%lld}",
             (unsigned long long)decoded, (unsigned long long)shown, (unsigned long long)dropped,
             late_n_ ? late_sum_ / late_n_ : 0.0, cpu_ ? cpu_() : 0.0, secs > 0 ? (shown - s_shown_) / secs : 0.0,
             (long long)pos(now));
    emit_(b);
    stats_at_ = now;
    s_shown_ = shown;
    late_sum_ = 0, late_n_ = 0;
}

int Player::step(int64_t now)
{
    if (stats_at_ < 0)
        stats_at_ = now;
    if (now - stats_at_ >= kStatsMs)
        stats(now);
    if (fatal)
        return 100;   /* main exits */
    if (!open_inputs(now))
        return 100;
    /* not while a frame is still owed (still_): the paused picture must come first */
    if (paused_ && video_on_ && !closed_ && !flushed_ && !still_ && now - idle_since_ >= kIdleMs) {
        close_idle("paused");
        closed_ = true;
    }
    if (!video_on_ || closed_)
        return -1;   /* 0.1.98: nothing to do until a command comes (stdin wakes the poll); no 10 Hz idle wake */

    while (!queue_.empty()) {
        Staged &s = queue_.front();
        if (running()) {
            const int64_t p = pos(now);
            if (!still_ && s.pts < p - 2 * dur_) {
                dropped++;
                pool_.push_back(std::move(s.i420));
            } else if (still_ || s.pts <= p + kLead) {
                show(s, now);
                still_ = false;
            } else {
                break;
            }
        } else {
            if (!still_)
                break;
            show(s, now);
            still_ = false;
        }
        queue_.pop_front();
    }

    const bool fed = queue_.size() < kQueue && feed_one(now);
    if (!fed && end_since_ >= 0 && next_ >= idx_.recs.size()) {
        /* No end marker: video.h264 under its final name (renamed from .part)
         * is the end. A .part that stops growing is a stall, never the end. */
        const bool complete = chunk_ || access((dir_ + "/video.h264").c_str(), F_OK) == 0;
        if (complete && !flushed_) {
            dec_->flush([&](const woc::VideoFrame &f) { on_frame(f, now); });
            flushed_ = true;
        }
        if (flushed_ && queue_.empty() && !eof_sent) {
            if (chunk_) {
                char b[80];
                snprintf(b, sizeof b, "{\"ev\":\"chunk_done\",\"id\":%lld}", (long long)chunk_id_);
                emit_(b);
                log_(std::string("chunk ") + std::to_string((long long)chunk_id_) + " done");
            } else {
                emit_("{\"ev\":\"eof\"}");
                log_("eof");
            }
            eof_sent = true;
        }
    }
    if (fed)
        return 0;
    if (!queue_.empty() && running()) {
        const int64_t w = queue_.front().pts - kLead - pos(now);
        return w < 1 ? 1 : w > 20 ? 20 : (int)w;
    }
    return queue_.empty() && !flushed_ ? 20 : 100;
}

bool Player::command(const std::string &line, int64_t now)
{
    long long a = 0, b = 0;
    char word[16] = {0};
    if (sscanf(line.c_str(), "%15s", word) != 1)
        return true;
    const std::string cmd = word;
    if (cmd == "clock" && sscanf(line.c_str(), "%*s %lld %lld", &a, &b) == 2) {
        has_clock_ = true;
        elapsed_ = a, mono_ = b;
        if (paused_)
            frozen_ = a;
    } else if (cmd == "pause") {
        frozen_ = pos(now);
        if (!paused_)
            idle_since_ = now;
        paused_ = true;
    } else if (cmd == "resume") {
        if (paused_) {
            if (closed_)
                seek(frozen_, now);   /* a new decoder session from the keyframe before it */
            paused_ = false;
            elapsed_ = frozen_, mono_ = now;
        }
    } else if (cmd == "chunk" && sscanf(line.c_str(), "%*s %lld", &a) == 1) {
        if (a > 0 && (rec_bounds_.empty() || (uint64_t)a > rec_bounds_.back()))   /* in order; a repeat is ignored */
            rec_bounds_.push_back((uint32_t)a);
    } else if (cmd == "open" && sscanf(line.c_str(), "%*s %lld", &a) == 1) {
        /* open <id> <video> <index>: the paths have no spaces (the last space splits the two) */
        const size_t s1 = line.find(' ');
        const size_t s2 = s1 == std::string::npos ? std::string::npos : line.find(' ', s1 + 1);
        const size_t s3 = s2 == std::string::npos ? std::string::npos : line.rfind(' ');
        if (s3 == std::string::npos || s3 <= s2 + 1)
            log_("open: bad line: " + line);
        else
            open_chunk(a, line.substr(s2 + 1, s3 - s2 - 1), line.substr(s3 + 1), now);
    } else if (cmd == "seek" && sscanf(line.c_str(), "%*s %lld", &a) == 1) {
        seek(a, now);
    } else if (cmd == "video" && sscanf(line.c_str(), "%*s %lld", &a) == 1) {
        if (!a && video_on_) {
            video_on_ = false;
            close_idle("video 0");   /* video 1 seeks */
        } else if (a && !video_on_) {
            video_on_ = true;
            seek(has_clock_ ? pos(now) : last_shown_pts >= 0 ? last_shown_pts : frozen_, now);
        }
    } else if (cmd == "quit") {
        return false;
    } else {
        log_("unknown command: " + line);
    }
    return true;
}

}  // namespace anidec
