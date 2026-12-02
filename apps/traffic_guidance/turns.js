'use strict';
/**
 * The car's turn list (de.bmw.infotainment.navigation.guiding.GuidanceEventList, queryContent), the same call
 * apps/redline/navlog.js makes on the car. The reply lists the events ahead from the car's position; the first one
 * is the next turn. When its uid changes, the car has passed a turn: traffic_guidance asks TomTom again from there.
 * Pure functions only (no signals here), so the tests can feed replies in.
 */

const VIEW_MAX = 2;   // the first two events ahead are enough for the first one's uid

/** The request: one view from the car's position, the next turns and destinations. */
function eventQuery() {
    return { viewConfigs: [{
        viewport: { startPoint: { anchorPoint: { standardReferencePoint: 'CCP' }, offsets: [] }, maxElementCount: VIEW_MAX, endPoints: [],
            includedTypes: ['INCLUDE_ACTIVE_MANEUVERS', 'INCLUDE_DESTINATIONS'] },
        options: [], minimumUpdateIntervalMs: 1000, segmentItemRasterLength: 100,
    }] };
}

/** uid of the first event listed in a queryContent reply: null when there is none, on an error or an unknown shape. */
function headUid(reply) {
    if (!reply || typeof reply !== 'object') return null;
    if (reply.GuidanceEventListError && reply.GuidanceEventListError !== 'NO_ERROR') return null;
    const v = Array.isArray(reply.viewContent) ? reply.viewContent[0] : null;
    const ev = v && Array.isArray(v.eventsInView) ? v.eventsInView[0] : null;
    if (!ev || typeof ev !== 'object') return null;
    if (ev.uid !== undefined) return finiteOrNull(ev.uid);
    // the event is a union: its uid sits in the member that is set (intersection, branch, destinationManeuver, ...)
    const keys = Object.keys(ev);
    for (let i = 0; i < keys.length; i++) {
        const b = ev[keys[i]];
        if (b && typeof b === 'object' && b.uid !== undefined) return finiteOrNull(b.uid);
    }
    return null;
}

function finiteOrNull(x) {
    const n = Number(x);
    return isFinite(n) ? n : null;
}

/** Follows the first listed turn from one reply to the next. */
class TurnWatch {
    constructor() { this.head = null; }

    reset() { this.head = null; }

    /** Feeds one reply. Returns { from, to } when the next turn changed from a known one (a turn was passed), else null. */
    feed(reply) {
        const u = headUid(reply);
        if (u === null) return null;   // no answer: the last known turn stays
        const prev = this.head;
        this.head = u;
        if (prev === null || prev === u) return null;
        return { from: prev, to: u };
    }
}

module.exports = { VIEW_MAX, eventQuery, headUid, TurnWatch };
