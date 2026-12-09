'use strict';
/**
 * Draws the screen (screens.js) for one state into a recording (record.js). Node 8 syntax only.
 * draw(st) -> Recorder; the caller sends it with RenderClient.frame(rec).
 */
const { Recorder } = require('./record');
const { DESIGN, COMPONENTS } = require('./screens');

// One recording, reused: reset() empties it, and gpu.frame copies the words, so the next frame may reuse it.
// Returns the same object each call: send it at once, do not keep it.
let rec = null;

function draw(st) {
    if (!rec) rec = new Recorder(DESIGN.w, DESIGN.h);
    rec.reset();
    rec.clear([0, 0, 0, 255]);
    COMPONENTS.forEach((c) => {
        if (c.when && !c.when(st)) return;
        if (c.kind === 'rect') {
            rec.fillRect(c.x, c.y, c.w, c.h, c.color);
        } else if (c.kind === 'text') {
            rec.text(c.text(st), c.x, c.y, c.size, c.color, { font: c.font || 'label', align: c.align });
        } else if (c.kind === 'video') {
            rec.video(c.id, c.x, c.y, c.w, c.h, 0);
        }
    });
    return rec;
}

module.exports = { draw };
