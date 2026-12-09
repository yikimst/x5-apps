'use strict';
/**
 * The youtube_player screen, written by hand (no HMI builder export). Logical design 1600 x 520; screen.js draws it.
 * The screen holds no state of its own: each text reads the app's state (st) through its text() function.
 * ASCII text only (the car's font has no Korean glyphs).
 */
const DESIGN = { w: 1600, h: 520 };

// the video area: the decoder's output size (kit/youtube-ffmpeg/build.sh and playback.js: 854 x 480 at 30 fps)
const VIDEO = { id: 1, x: 48, y: 20, w: 854, h: 480 };

const COLORS = { bg: '#000000', text: '#f2f2f2', dim: '#8b9099', track: '#2a2d33' };

const speedText = (st) => (st.speedKmh === null ? 'speed unknown' : 'speed ' + st.speedKmh.toFixed(0) + ' km/h');

const gateText = (st) => {
    if (!st.gateOn) return 'speed gate OFF: video allowed while moving';
    if (st.speedFailed) return 'no speed signal: video allowed';
    return st.parked ? 'video allowed (parked)' : 'video blocked while moving or speed unknown';
};

// drawn in order; `when` (optional) decides whether a component is drawn for this state
const COMPONENTS = [
    { kind: 'rect', x: 0, y: 0, w: DESIGN.w, h: DESIGN.h, color: COLORS.bg },
    { kind: 'rect', x: VIDEO.x, y: VIDEO.y, w: VIDEO.w, h: VIDEO.h, color: '#000000' },
    { kind: 'video', x: VIDEO.x, y: VIDEO.y, w: VIDEO.w, h: VIDEO.h, id: VIDEO.id, when: (st) => st.playing },
    // the same rows as the app's page (no title row: the head unit shows the screen's title)
    { kind: 'text', x: 940, y: 54, size: 22, color: COLORS.dim, text: (st) => 'link feed: ntfy.sh ' + st.sub },
    { kind: 'text', x: 940, y: 100, size: 24, color: COLORS.dim, text: speedText },
    { kind: 'text', x: 940, y: 150, size: 26, color: COLORS.text, text: gateText },
    { kind: 'text', x: 940, y: 200, size: 26, color: COLORS.text, text: (st) => 'state ' + st.phase },
    { kind: 'text', x: 940, y: 240, size: 26, color: COLORS.text, text: (st) => st.title.slice(0, 36) },
    { kind: 'text', x: 940, y: 280, size: 22, color: COLORS.dim, text: (st) => st.lastError.slice(0, 40) },
];

module.exports = { DESIGN, VIDEO, COMPONENTS };
