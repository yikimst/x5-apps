'use strict';
/**
 * MGVF frame file writer (kit/renderd/PROTOCOL.md, "Video").
 *
 * A player writes decoded I420 frames into /dev/shm/mgu-video-<name>; the renderer draws the newest one when the app
 * sends a VIDEO op. This module is the writer side: a 64-byte header, then nslot frames of w*h*3/2 bytes.
 *
 * Order matters for the reader: the frame goes into slot (slot + 1) % nslot, then the slot word is set, then seq + 1.
 * Node 8 syntax only.
 */
const fs = require('fs');

const MAGIC = 0x4656474d;   // "MGVF"
const VERSION = 1;
const HEADER_BYTES = 64;
const W_IDX = 2, H_IDX = 3, SEQ_IDX = 4, SLOT_IDX = 5, NSLOT_IDX = 6, MATRIX_IDX = 7, RANGE_IDX = 8;

function frameBytes(w, h) { return w * h * 3 / 2; }

// writeSync may write fewer bytes than asked: keep going until all are in the file
function writeAll(fd, buf, pos) {
    let off = 0;
    while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off, pos + off);
}

function checkSize(w, h) {
    if (w % 2 || h % 2 || w < 16 || h < 16 || w > 2048 || h > 2048) {
        throw new Error('MGVF size must be even and 16..2048: ' + w + 'x' + h);
    }
}

// name: letters, digits, '-', '_', '.'; not starting with '.'; up to 64 characters
function videoPath(name) {
    if (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name)) throw new Error('bad video name: ' + name);
    return '/dev/shm/mgu-video-' + name;
}

/**
 * Creates (or replaces) the frame file and writes its header. Returns a writer with write(i420Buffer).
 * opts: { w, h, nslot (1..4, default 3), matrix (0 BT.601, 1 BT.709), range (0 limited, 1 full), path }
 */
function open(opts) {
    const w = opts.w, h = opts.h;
    checkSize(w, h);
    const nslot = opts.nslot || 3;
    if (nslot < 1 || nslot > 4) throw new Error('nslot must be 1..4');
    const fsize = frameBytes(w, h);
    const fd = fs.openSync(opts.path, 'w+', 0o644);
    fs.ftruncateSync(fd, HEADER_BYTES + nslot * fsize);

    const head = Buffer.alloc(HEADER_BYTES);
    const words = [MAGIC, VERSION, w, h, 0, 0, nslot, opts.matrix || 0, opts.range || 0];
    words.forEach((v, i) => head.writeUInt32LE(v, i * 4));
    fs.writeSync(fd, head, 0, HEADER_BYTES, 0);

    let seq = 0, slot = 0;

    function setWord(idx, value) {
        const b = Buffer.alloc(4);
        b.writeUInt32LE(value, 0);
        fs.writeSync(fd, b, 0, 4, idx * 4);
    }

    return {
        path: opts.path,
        w: w,
        h: h,
        frameSize: fsize,
        /** Writes one I420 frame (Y, then U, then V, rows without padding). */
        write(i420) {
            if (i420.length !== fsize) throw new Error('frame is ' + i420.length + ' bytes, expected ' + fsize);
            const next = (slot + 1) % nslot;
            writeAll(fd, i420, HEADER_BYTES + next * fsize);
            slot = next;
            setWord(SLOT_IDX, slot);
            seq += 1;
            setWord(SEQ_IDX, seq);
        },
        close() { fs.closeSync(fd); },
        remove() { try { fs.closeSync(fd); } catch (e) { /* closed */ } try { fs.unlinkSync(opts.path); } catch (e) { /* gone */ } },
    };
}

/** Reads the header back: used by the self-test, and to check a file another player wrote. */
function readHeader(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const b = Buffer.alloc(HEADER_BYTES);
        fs.readSync(fd, b, 0, HEADER_BYTES, 0);
        const out = {};
        ['magic', 'version', 'w', 'h', 'seq', 'slot', 'nslot', 'matrix', 'range'].forEach((k, i) => {
            out[k] = b.readUInt32LE(i * 4);
        });
        return out;
    } finally {
        fs.closeSync(fd);
    }
}

module.exports = { open, videoPath, readHeader, frameBytes, MAGIC, HEADER_BYTES };
