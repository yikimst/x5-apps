"""animp4 0.1.193: the AAC frames of an MP4 audio track (a chunk audio/NNNNNN.m4a or a whole file) as one ADTS stream.

Each frame gets a 7-byte ADTS header (no CRC) built from the track's AudioSpecificConfig. ADTS frames are self-describing,
so the streams of several chunks can be concatenated into one long stream that a decoder reads without a gap
(an MP4 cannot be concatenated that way). Only the sample table is read; the frame bytes are copied as they are.

Python 3.10+ (the car runs 3.12). No third-party packages. Usage: python3 adts.py <file.m4a> > out.aac
"""

import os
import sys

if __package__ in (None, ''):
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from animp4 import mp4

AAC_FRAME = 1024   # samples per AAC-LC frame


class AdtsError(Exception):
    pass


def adts_header(frame_len, aot, sfi, channels):
    """the 7-byte ADTS header for a raw AAC frame of frame_len bytes (header included).
    aot: the audio object type (2 = AAC-LC); profile = aot - 1."""
    if not 0 <= sfi <= 12:
        raise AdtsError('sampling index %d not usable in ADTS' % sfi)
    if not 1 <= channels <= 7:
        raise AdtsError('channel configuration %d not usable in ADTS' % channels)
    if frame_len >= 1 << 13:
        raise AdtsError('frame of %d bytes is too big for ADTS' % frame_len)
    profile = (aot - 1) & 3
    return bytes([
        0xFF,
        0xF1,                                           # sync, MPEG-4, layer 0, no CRC
        (profile << 6) | (sfi << 2) | ((channels >> 2) & 1),
        ((channels & 3) << 6) | ((frame_len >> 11) & 3),
        (frame_len >> 3) & 0xFF,
        ((frame_len & 7) << 5) | 0x1F,                  # buffer fullness 0x7FF (VBR)
        0xFC,                                           # one raw data block per frame
    ])


def asc_fields(asc):
    """(audio object type, sampling frequency index, channel configuration) of an AudioSpecificConfig"""
    if len(asc) < 2:
        raise AdtsError('AudioSpecificConfig too short')
    aot = asc[0] >> 3
    if aot == 31:
        raise AdtsError('extended audio object type not supported')
    sfi = ((asc[0] & 7) << 1) | (asc[1] >> 7)
    if sfi == 15:
        raise AdtsError('explicit sampling frequency not supported')
    chan = (asc[1] >> 3) & 0x0F
    return aot, sfi, chan


def track_info(path):
    """the AAC track of the file: {aot, sfi, channels, rate, samples: [(offset, size), ...]} (no frame bytes read)"""
    f = open(path, 'rb')
    try:
        total = os.fstat(f.fileno()).st_size

        def read_at(off, n):
            f.seek(off)
            return f.read(n)
        moov_start, moov_end = mp4.find_moov(read_at, total)
        track = mp4.parse_audio_track(read_at, moov_start, moov_end)
    finally:
        f.close()
    aot, sfi, chan = asc_fields(track['desc']['asc'])
    return {'aot': aot, 'sfi': sfi, 'channels': chan, 'rate': track['desc']['rate'],
            'samples': [(s['offset'], s['size']) for s in track['samples']]}


def write_adts(src, out):
    """copy the AAC frames of the track of src to the binary stream out as ADTS. Returns (frames, bytes written)."""
    info = track_info(src)
    frames = nbytes = 0
    with open(src, 'rb') as f:
        for off, size in info['samples']:
            f.seek(off)
            data = f.read(size)
            if len(data) != size:
                raise AdtsError('sample at %d: short read' % off)
            out.write(adts_header(size + 7, info['aot'], info['sfi'], info['channels']))
            out.write(data)
            frames += 1
            nbytes += size + 7
    return frames, nbytes


def main(argv):
    if len(argv) != 2:
        sys.stderr.write('usage: adts.py <file.m4a>  (ADTS to stdout)\n')
        return 2
    out = sys.stdout.buffer
    frames, nbytes = write_adts(argv[1], out)
    out.flush()
    sys.stderr.write('adts: %d frames, %d bytes\n' % (frames, nbytes))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
