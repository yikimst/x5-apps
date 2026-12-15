# Recorded sessions

## 버전 규칙 (매 커밋)

- 소스를 고치면 버전을 올립니다. 소스 쪽 버전 표기(예: `anid.js`의 VERSION, `source.py` 독스트링)와 `component.json`(또는 `app.json`, `VERSION`)의 version을 **같은 값으로 같이** 올립니다. 하나만 올리면 안 됩니다.
- README 맨 아래에 새 버전 절을 씁니다(왜 올렸는지, 바뀐 것, 확인 안 된 것).
- 커밋 메시지에 버전을 적습니다.
- **빌드 요청이 오면** 먼저 이 README의 "필독: 배포 방식"을 다시 읽습니다. 빌드 결과물(예: `build/anidec`, `build/anidlp.pyz`)은 `build/`에 복사해서 Git에 같이 커밋합니다. 빌드 절차(`build_wsl.sh`, `tools/build_pyz.sh`, `tools/rebuild_ov.sh` 등)는 필독 항목과 해당 README에 적힌 대로 따릅니다.

## 필독: 배포 방식 (GitHub → MGU Store → 차)

- GitHub에 올리면 MGU Store가 소스를 내려받아 **차에서 빌드하고 설치**합니다.
- 그래서 저장소에 있는 소스가 곧 배포 내용입니다. 버전(`component.json`, `VERSION`)과 README 기록을 맞춰서 올립니다.
- 네이티브 바이너리(`kit/rideani-d/build/anidec`, `build/anidlp.pyz`)를 새로 빌드했다면 `build/`에 복사하고 **Git에 커밋**합니다. 두 파일은 Git에 추적되는 파일입니다. `anidec`은 WSL에서 `kit/rideani-anidec/build_wsl.sh`로 빌드하고, `anidlp.pyz`는 `kit/rideani-d/tools/build_pyz.sh`로 빌드합니다.
- `build/anidec`과 `build/anidlp.pyz`는 Git에 추적되는 빌드 결과입니다. 바꿨으면 함께 커밋해야 Store가 같은 바이너리를 받습니다.

## 작업 규칙 (모든 작업 전에 먼저 읽기)

- 코드(.cpp, .h, .js, .py, 설정 JSON)를 하나라도 고치면 **무조건 버전을 올린다**. 이 파일(README)의 맨 아래에 새 절을 쓰고 `component.json`(또는 `app.json`)의 `version`을 같이 올린다.
- 바이너리를 바꿨다면 `tools/rebuild_ov.sh`로 다시 만들고, 패키지 루트 `lane-camera-sidecar`에 복사한 뒤 `cmp`로 같은 파일인지 확인한다.
- 커밋 전에 `git status`로 바뀐 파일을 모두 확인한다. 커밋 메시지에는 버전과 변경 내용을 쓴다.
- 대화 기록이 없어도 이 규칙은 그대로 따른다. 작업을 시작하기 전에 이 README를 다시 읽는다.

Client-to-daemon message streams (u32 type, u32 length, payload), gzipped, as each kit's
`RenderClient` file sink writes them. `test/replay.sh` replays them through the original daemon
of their dialect and through mgu-render.

| File | Kit | How |
|---|---|---|
| `upstream/car_vitals.bin.gz` | idrive7-apps 7829757, car_vitals 2.12.2 | `kit/tools/build.py car_vitals`, then `node kit/tools/preview.js dist/car_vitals out frames=60 --gpu car_vitals.bin` (62 frames: fonts, ramps, layers) |
| `upstream/gforce.bin.gz` | same, gforce 1.4.1 | as above (62 frames) |
| `upstream/doom.bin.gz` | same, doom 1.4.1 on Freedoom 0.13 E1M1 | `preview.js dist/doom out BTN_PLAY wait=1 frames=8 --set detail=low --gpu doom.bin`, with preview's ctx given mgu.js's controller object so GRAB reaches the stream: 8 frames, IMAGE (9) ×11, GRAB (10) ×7 |
| `iterio/scene.bin.gz`, `bad-*.bin.gz`, `over-count.bin.gz` | IterioDev hmi-ui-builder | `node test_images.js --streams DIR`: pictures, malformed IMAGE messages, 65 pictures |
| `iterio/screen-car-data-sketches-A_dash.bin.gz` | IterioDev hmi-ui-builder `screenapp.js` + kit `renderd.js` | the builder's car-data-sketches project, screen A_dash, view id7, 60 frames, with one generated picture: CLAIM (9), IMAGE (10) |
| `iterio/screen-drag-timer-home.bin.gz` | same | drag-timer project, screen home, 30 frames: CLAIM |
| `iterio/screen-appmanager2-{store,app,settings}.bin.gz` | IterioDev App Manager 2.0.2 `renderer/` (`screenapp.js`, `store-widgets.js`, kit `renderd.js`) | its `screens.json` screens store (grid with two generated icons via `setImage`: IMAGE ×2), app, settings, view id7: CLAIM, ATLAS, FRAME |
| `iterio/screen-appmanager203-store-fps30.bin.gz` | IterioDev App Manager 2.0.3 `renderer/` | the store screen as above with `maxFps: 30`: FPS (12) |
| `iterio/video.bin.gz`, `refused-path.bin.gz`, `refused-dotdot.bin.gz` | IterioDev hmi-ui-builder kit `renderd.js` (renderer protocol 4) | `node test_video.js --streams DIR`: video, video-badpath, video-dotdot; VIDEO (13) of `/dev/shm/mgu-video-test` (its `frame.bin`, the same bytes as `test/gen_sessions.js`'s `mgu-video-replay-a`), a VIDEO op fitted into a wider box; the other two name `/etc/passwd` and `/dev/shm/mgu-video-../../etc/passwd` |

The builder's and the App Manager's streams use the upstream kit's Ubuntu font atlases (in place of their
`kit/fonts/*.json`, with no `icon.json`); none carries data baked from the HMI's fonts or icons.
