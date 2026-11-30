# Lane Change Alert (`lane_change_alert`) 0.1.2 - diagnostic stage

Separate from `traffic_guidance` on purpose: a fault in this app must never stop the navigation or the traffic route.

## What it does now
* Subscribes to `LateralCollisionAvoidance` event `requestWarningSteeringWheelExteriorMirror` (the blind-spot warning that lights the exterior mirror) and logs every payload (first 5 in full, then every 20th).
* Sound: off. The setting "Warning sound" (off / CWA gong / WA gong) only takes effect once the payload is decoded: `isWarningActive()` returns `null` until then, so nothing plays.
* The gong is BMW's own warning gong player (`IGPCommand.requestGong` / `stopGong`), GongType CWA = 1, WA = 2.
* Screen: one page with subscription state, event count, last payload, gong calls and status events. Redrawn once a second while shown.

## Log file
* Every line also goes to `lane_change_alert.log` in the app's data folder (the same folder as `tomtom.key` would be for traffic_guidance), with an ISO timestamp.
* Every warning payload is written in full (up to 600 characters), so the payload layout can be read from the file.
* When the file passes 512 KB it is moved to `lane_change_alert.log.1` (one old file kept).
* The status page shows the log file path and the app's data folder path at the bottom.
* To read it on the PC, copy the file off the car.

## Open items (check on the car)
1. Does the event arrive from a third-party app at all? STATUS shows "subscribed" or "NOT subscribed" with the error.
2. Payload layout: read the `LCA event #` lines in the app log, then fill in `isWarningActive()`.
3. Signal flags `"s"` for the event and `"_instances": "Main_Instance"` for both interfaces are guesses from the catalog. Fix them from the car's error messages.
4. Gong location and identifier (both 0 here) are not in the catalog. Find the values that play the CWA/WA gong, or confirm 0 works.
5. Duplicate sound: the car may already chime for the same event. Listen for double gongs before leaving the sound on.
6. Icon is a copy of the ETA icon for now.

## Build
`python3 kit/tools/build.py lane_change_alert` from `idrive7-apps` (writes `dist/lane_change_alert@0.1.0.mgu`). Deploy it as its own app, not together with a change to traffic_guidance.
