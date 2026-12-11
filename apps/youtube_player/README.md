# YouTube (`youtube_player`) 0.2.1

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

iPhone에서 보낸 YouTube 링크를 차에서 받아 재생하는 OAP 앱입니다. 링크 수신(ntfy.sh SSE), 직링크 추출(yt-dlp), 소프트웨어 디코딩(FFmpeg), 렌더러 VIDEO 연산으로 그리는 재생까지 구현되어 있습니다. **차에서는 아직 검증하지 않았습니다.** PC 문법 검사만 통과한 상태입니다.

## 전체 흐름

```
iPhone 단축어 ──POST──> ntfy.sh/<토픽>
                              │  (차가 연 SSE 연결, 아웃바운드 HTTPS)
차 main.js: 구독 ─메시지─> requestResolve(링크)
                              │
                 resolveStream: mgu-python + yt-dlp.wad  ──> 직링크(https) + 제목
                              │
                 applyGate: 주차 조건 충족 시 startPlayback
                              │
playback.js: https.request(직링크, DNS=uplink) ─> ffmpeg.wad (pipe:0, 영상만 디코딩)
                              │  ffmpeg pipe:1 = I420 854x480 30 fps
                              ▼
mgvf.js: /dev/shm/mgu-video-youtube_player (MGVF 프레임 파일)
                              │
main.js drawFrame ─> screen.js(screens.js 그리기) ─> renderd.js(RenderClient.frame)
                              ▼
렌더러(idrive7-renderd): VIDEO 연산 (id 1) 으로 화면 영역에 프레임 표시
```

텍스트(상태, 속도, 게이트 이유)는 앱 페이지(MAIN_GFX, `ctx.ui.image`)에 그립니다. 영상 화면은 렌더러에 따로 보내며, 영상이 재생 중일 때만 켭니다.

## 파일

| 파일 | 역할 |
|---|---|
| `app.json` | 매니페스트: 화면 MAIN (제목 "YouTube", 버튼 BTN_ACTION "Clear", BTN_SETTINGS "Settings"), 설정 `parkedGate`(기본 켜짐), 신호 Vehicle2 `statusCarSpeed2`(선택), `internet: true`, `requires` (idrive7-renderd 2.1.18, mgu-inputgate 1.1.0, mgu-python 1.0.3), `autostart: true` |
| `main.js` | 앱 본체: 구독, 링크 처리, 속도 게이트, 재생 제어, 페이지 그리기, 루프 |
| `playback.js` | 재생 파이프라인: HTTPS 다운로드 → ffmpeg → 프레임 파일 |
| `mgvf.js` | MGVF 프레임 파일 작성기 (헤더 64바이트 + 슬롯 3개) |
| `screens.js` | 영상 화면을 손으로 정의한 것 (1600×520 디자인, 영상 영역, 오른쪽 상태 줄) |
| `screen.js` | `screens.js`를 `record.js`로 그려 한 프레임을 만듭니다 (Recorder 재사용) |
| `renderd.js`, `record.js`, `canvas.js`, `fonts.js`, `LICENSE` | 렌더러 kit 사본 (VIDEO op 19 지원). `fonts.js`만 폰트 경로를 `kit/fonts`로 바꿨습니다 |
| `yt-dlp.wad` | yt-dlp zipapp. 차에서는 mgu-python으로 실행 (SHA-256 `72dc239e…b26d`) |
| `ffmpeg.wad` | 정적 ffmpeg 바이너리 (`kit/youtube-ffmpeg/build.sh`로 빌드, `--disable-network`) |
| `kit/youtube-ffmpeg/` (앱 밖) | ffmpeg 빌드 스크립트 `build.sh`, README, `.gitignore`(`build/`). 빌드 결과를 `apps/youtube_player/ffmpeg.wad`로 복사합니다. 앱 밖에 둔 이유: `build.py`가 앱 하위 폴더를 모두 `.pack`으로 묶기 때문입니다 |
| `icon.png` | 앱 아이콘 140×140 PNG (YouTube 로고, 원본 980×980 WebP를 축소). 빌드 스크립트가 `apps/<id>/icon.png`를 아이콘 원본으로 씁니다 |
| `data/ntfy.json` | 삭제됨. 토픽은 `main.js`의 `NTFY_TOPIC` 상수로 옮겼습니다 |

`build.py`는 앱 루트의 `.js`, `.wasm`, `.wad`, `LICENSE`, `NOTICE`를 그대로 복사하고, 하위 폴더는 JSON 전용 `.pack`으로 묶습니다. 그래서 kit 사본과 `.wad`를 모두 앱 루트에 둡니다. 알려진 문제는 아래 "알려진 문제"를 보세요.

## main.js 상세

### 상수

| 이름 | 값 | 의미 |
|---|---|---|
| `NTFY_HOST` / `NTFY_TOPIC` | `ntfy.sh` / `94efa01c` | 구독 주소. 토픽은 비밀번호와 같습니다 |
| `MSG_MAX_AGE_S` | 300 | 서버 시각 기준 5분보다 오래된 링크는 무시 |
| `RETRY_MIN_MS` / `RETRY_MAX_MS` | 2000 / 60000 | 재연결 백오프 (2배씩 증가) |
| `NTFY_IDLE_MS` | 120000 | 데이터(keepalive 포함)가 2분간 없으면 죽은 연결로 보고 재연결 |
| `NTFY_STABLE_MS` | 30000 | 30초 이상 유지된 연결이 있어야 백오프를 2초로 되돌림 |
| `RESOLVE_TIMEOUT_MS` | 60000 | yt-dlp가 1분 안에 끝나지 않으면 종료 |
| `STREAM_MAX_AGE_MS` | 1800000 | 30분 넘은 직링크는 다시 추출 (YouTube가 만료시킴) |
| `FRAME_STALL_MS` | 100 | 렌더러가 틱을 보내지 않을 때 다음 프레임을 기다리는 최대 시간 |
| `TEXT_MS` | 250 | 텍스트 페이지는 250 ms마다 다시 그림 |
| `DRIVING_KMH` | 3 | 이 값 이하만 주차로 봄 |
| `CAR_SPEED_KMH_PER_RAW` / `SPEED_INVALID_RAW` | 0.015625 / 65535 | 속도 raw → km/h, 무효 값 |
| `YTDLP` / `MGU_PYTHON` | `yt-dlp.wad` / `/var/opt/mgu-python/current/bin/python3` | 추출 실행 경로 |
| `LEASE_FILE` | `/run/mgu-uplink/lease.json` | uplink DNS 임대 (`dataDir/uplink.json`이 먼저) |
| `ALLOWED_HOSTS` | youtube.com, www., m., youtu.be | 링크 호스트 허용 목록 (https만) |

### 상태 `st`

- `phase`: `IDLE` → `RESOLVING` → `READY` → (재생 끝나면 `READY` 유지) / `ERROR`.
- `sub`: `starting`, `no dns`, `connecting`, `subscribed`, `retrying`. 페이지의 "link feed" 줄에 나옵니다.
- `speedKmh`: `null`이면 신호가 없거나 무효입니다.
- `parked`: 영상 허용 여부. 게이트 꺼짐, 속도 구독 실패, 또는 속도가 3 km/h 이하일 때 참입니다.
- `gateOn`: 설정 `parkedGate` (기본 참).
- `speedFailed`: 속도 구독이 실패했을 때 참. 이때 영상은 기본적으로 허용합니다.
- `playing`: 재생 중인지 (화면 영상 표시 여부를 정합니다).
- `title`, `streamUrl`, `resolvedAt`, `lastLink`, `lastError`, `lastMessageAt`, `subCount`: 표시 및 재사용용.

### ntfy 구독 (`startSubscription`)

- 연결: `https://ntfy.sh/<토픽>/sse`에 `Accept: text/event-stream`으로 GET. 재연결 때는 `?since=<마지막 메시지 id>`를 붙여 놓친 메시지를 받습니다.
- DNS: `readDnsServers`가 uplink 임대의 `dns` 목록을 읽고, `makeLookup`이 `dns.Resolver`로 `resolve4`한 첫 주소를 씁니다. 임대가 없으면 구독을 시작하지 않고 `no dns` 상태로 재시도합니다.
- 파싱: `data:` 줄을 모아 빈 줄에서 한 이벤트로 처리합니다. `event`가 `message`인 것만 씁니다. `open`은 서버 시각(`time`)을 기록하는 데만 쓰고, keepalive 등 나머지는 무시합니다.
- 시계: 메시지 나이는 서버 시각 기준입니다. `open`의 `time`에 로컬 시각 차이를 더해 서버 시각을 추정합니다. `open`이 없으면 차의 시계를 씁니다.
- 세대 번호(`gen`): 연결 시도마다 번호를 올립니다. 예전 시도의 이벤트나 오류는 무시하므로 재연결 타이머가 중복되지 않습니다.
- 재연결 조건: HTTP 200이 아닌 응답, 스트림 종료, 스트림·요청 오류, 120초 무데이터, DNS 없음. 모두 `scheduleRetry`로 모읍니다. 이 함수는 진행 중인 요청을 `destroy`하고 백오프 타이머를 겁니다.

### 링크 처리 (`requestResolve`)

- 메시지의 첫 단어만 링크로 씁니다. 뒤에 메모가 붙어도 재생합니다.
- 첫 단어가 `https://`로 시작하지 않으면 건너뜁니다. 상태는 바뀌지 않고 오류도 없으며 로그만 남깁니다 (예: `triggered`).
- `isAllowedUrl`에서 https와 허용 호스트를 확인합니다. https지만 YouTube가 아니면 `ERROR`.
- 새 링크는 `linkId`를 올리고, 진행 중인 yt-dlp를 죽이고, 재생도 멈춥니다. 나중에 끝난 결과는 `linkId`가 다르면 버립니다 (최신 링크가 이깁니다).
- 추출 결과(`resolveStream`)는 `-g --get-title --no-playlist -f 'best[ext=mp4][vcodec^=avc1][acodec^=mp4a][height=480]'`로 얻습니다. 480p H.264+AAC MP4만 받고, 다른 해상도로 대체하지 않습니다. 480p가 없는 영상은 추출이 실패하고 `ERROR`로 표시됩니다. 출력의 `https://` 줄을 직링크, 나머지 첫 줄을 제목으로 씁니다. 480p로 받는 이유는 차의 디코딩 부하를 줄이기 위해서입니다 (원본 해상도가 출력 854×480과 같아서 `scale`이 필요 없습니다).
- 결과가 나오면 `READY`로 두고, 주차 상태이면 바로 재생합니다.

### 속도 게이트 (`applyGate`)

- 호출 시점: 속도 신호 수신, 설정 변경, 속도 구독 실패.
- `parked = !gateOn || speedFailed || (speedKmh !== null && speedKmh <= 3)`.
- 허용 → 차단으로 바뀌면 재생을 멈춥니다 (`stopPlayback`).
- 차단 → 허용으로 바뀌면서 `READY`에 재생 전 링크가 있으면: 직링크가 30분 넘었으면 다시 추출, 아니면 바로 재생합니다.
- 설정을 켜는 순간 주행 중이면 재생이 멈춥니다.
- 속도 구독 실패 시 `speedFailed = true`로 두고 영상을 기본 허용합니다. 화면에 "no speed signal: video allowed"가 나옵니다.

### 재생 제어 (`startPlayback`, `stopPlayback`, `pausePlayback`, `resumePlayback`)

- `startPlayback`: `ffmpeg.wad` 존재와 uplink DNS를 확인한 뒤 `playback.start`를 부릅니다. 실패하면 `ERROR`. 성공하면 `play`에 저장하고 `gpu.video(1, 프레임 파일)`과 `gpu.show(true)`를 호출합니다. MAIN이 보이지 않으면 바로 일시 정지합니다.
- `onEnd`: 같은 재생(`play === handle`)일 때만 멈춥니다. "ffmpeg ended"는 정상 종료로 보고 `READY`를 유지합니다. 그 밖의 원인은 `ERROR`로 보여 줍니다.
- `stopPlayback`: 재생을 멈추고, 영상 연결을 끊고(`gpu.video(1, null)`), 화면을 끕니다.
- 일시 정지: `pausePlayback`이 `play.pause()`와 `gpu.show(false)`를 부릅니다. 재생 쪽은 ffmpeg 출력을 읽지 않으므로 파이프가 막히고, 그 압력이 다운로드까지 올라가 멈춥니다. 재개: `play.resume()`과 `gpu.show(true)`.
- 페이지 이동: `ctx.ui.onVisible`에서 MAIN을 떠나면 일시 정지, 돌아오면 재개합니다.
- Clear(`BTN_ACTION`): 진행 중인 추출을 죽이고 `linkId`를 올린 뒤 상태를 `IDLE`로 되돌리고 재생을 멈춥니다.

### 그리기와 루프

- `ctx.loop('MAIN', playback.FPS, tick)`: 둘째 인자는 초당 프레임 수입니다 (밀리초가 아닙니다). 30 fps로 `tick`을 부릅니다.
- `tick`: 매번 `drawFrame()`, 250 ms마다 `render()`.
- `drawFrame`: 재생 중이고, 일시 정지가 아니고, 렌더러가 준비됐을 때만 보냅니다. 렌더러가 아직 이전 프레임의 틱을 기다리는 중(`gpu.waiting`)이면 100 ms 안에서는 프레임을 건너뜁니다. 그래서 소켓에 프레임이 쌓이지 않습니다.
- `render()`: 앱 페이지의 텍스트를 그립니다 (제목 줄 없음, 아래 "화면 배치").

### 화면 배치 (제목 줄 없음)

`lane_change_alert`처럼 제목 줄을 그리지 않습니다. 화면 제목은 `app.json`의 `title`이 맡습니다. 페이지 줄은 y=54(링크 피드), 100(속도), 150(게이트), 200(상태), 240(제목), 280(오류)입니다. 줄 간격과 위치는 `lane_change_alert`의 `shifted()` 방식과 다르게 손으로 옮긴 값입니다. 차에서 여백을 확인해야 합니다.

## playback.js 상세

- `ffmpegArgs()`: `-hide_banner -loglevel error -re -i pipe:0 -an -vf scale=854:480,fps=30 -pix_fmt yuv420p -f rawvideo pipe:1`.
  - `-re`: 입력을 실시간 속도로 읽습니다. 일시 정지 뒤 따라잡기가 빨라질 수 있다는 점은 검증하지 않았습니다.
- `start(opts)`:
  1. `mgvf.open`으로 프레임 파일을 만듭니다 (`/dev/shm/mgu-video-youtube_player`, 854×480, 슬롯 3).
  2. ffmpeg를 실행합니다. stderr는 마지막 2000자만 보관합니다.
  3. ffmpeg의 stdout을 모아 `FRAME_BYTES`(614880 바이트)씩 잘라 `writer.write`로 씁니다.
  4. `https.request`로 직링크를 받고, 200이면 응답을 ffmpeg stdin에 파이프로 연결합니다. 다른 상태 코드(302 포함)는 실패로 끝납니다.
  5. 설정 중 예외가 나면 `stop()`으로 ffmpeg와 프레임 파일을 정리한 뒤 다시 던집니다.
- `stop()`: 여러 번 불러도 안전합니다. 요청을 끊고, stdin을 닫고, ffmpeg를 죽이고, 프레임 파일을 지웁니다.
- `finish(reason)`: `onEnd`를 한 번만 부릅니다. 요청 오류, 프레임 쓰기 오류, ffmpeg 종료가 모두 여기로 옵니다.
- `pause()` / `resume()`: `ff.stdout`과 `stream`의 일시 정지와 재개입니다.

## mgvf.js 상세 (프레임 파일)

- 헤더(64바이트, little-endian 32비트 워드): `magic 0x4656474d`("MGVF"), `version 1`, `w`, `h`, `seq`, `slot`, `nslot`, `matrix`, `range`.
- `write(i420)`: 다음 슬롯(`(slot+1) % nslot`)에 프레임을 쓴 뒤 `slot` 워드를 바꾸고, 마지막에 `seq`를 올립니다. 이 순서가 렌더러의 읽기 순서와 맞아야 합니다 (`kit/renderd/PROTOCOL.md`).
- `writeAll`: `writeSync`가 일부만 쓰면 나머지를 이어서 씁니다.
- `videoPath(name)`: 이름 규칙을 검사합니다 (영문, 숫자, `-`, `_`, `.`, 64자 이하).
- 크기 검사: 짝수, 16~2048.

## screens.js / screen.js 상세

- `DESIGN` 1600×520. 영상 영역 `VIDEO` = id 1, (48, 20), 854×480.
- 구성 순서: 검은 배경 → 검은 영상 받침 사각형 → 영상(`when: st.playing`) → 오른쪽 줄(x=940): 링크 피드, 속도, 게이트 이유, 상태, 제목(36자), 오류(40자).
- `screen.draw(st)`: `Recorder`를 한 번 만들고 `reset()`으로 재사용합니다. 반환 객체는 매번 같습니다. 호출한 쪽은 즉시 `gpu.frame`에 넘겨야 합니다 (`msg()`가 복사합니다).

## renderd.js 상세

- `RenderClient(name)`: 소켓은 기본 `/run/mgu-renderd/renderd.sock` (`MGU_RENDERD_SOCKET`으로 바꿈). 프로토콜 4 (VIDEO 지원).
- `place(PLACE)`: 앱 면의 위치와 배율. 지금은 원점, 1배 (미확인).
- `maxFps(FPS)`: 렌더러의 최대 프레임 속도를 30으로 요청합니다.
- `frame(rec)`: 프레임을 보내고 `waiting = true`로 둡니다. 렌더러의 TICK이 `waiting`을 풉니다.
- `video(id, file)`: 프레임 파일을 등록하고, `null`이면 해제합니다.
- `show(bool)`: 렌더러 면을 켜거나 끕니다.

## 오디오 포커스

차 서비스 카탈로그의 `DynamicMediaPlayer` 인스턴스 세 가지를 후보로 기록합니다.

| 인스턴스 | ID | 상태 |
|---|---|---|
| `DynamicMediaPlayerMedia` | 1 | **선택** (메인 미디어. 이름에서 나온 판단이며 차에서 확인하지 않음) |
| `Overlay` (`DynamicMediaPlayerOverlay`) | 6 | 후보, 미검증 |
| `Interrupt` (`DynamicMediaPlayerInterrupt`) | 5 | 후보, 미검증 |

포커스 API: `getAudioFocus`(method 23, `clientId`, `clientName`, `timeOutHeartBeatTimer`), `releaseAudioFocus`(method 24, `token`), 상태 `currentAudioFocus`(`HAS_FOCUS`, `LOST_FOCUS`, `PENDING`, `NO_FOCUS`).

**아직 구현하지 않은 것**: `main.js`는 포커스를 요청하지 않습니다. 포커스 획득과 heartbeat, 해제는 다음 단계입니다. 실제 PCM을 스피커로 보내는 경로도 정하지 않았습니다. 영상은 있어도 소리가 나지 않을 수 있습니다.

## 설정과 주차 게이트

- Settings의 `Video only while parked` (기본 켜짐, `parkedGate`).
- 켜짐: 주차 조건을 만족할 때만 재생합니다. 속도 신호가 없으면 (구독 실패) 재생합니다. 신호는 있는데 값이 무효이거나 아직 못 받았으면 막습니다.
- 꺼짐: 속도와 무관하게 재생합니다. 운전 중 영상 시청은 주의 분산 문제이며 법규에 따라 금지될 수 있습니다. 끄는 것은 사용자의 책임입니다.

## 설치 전 준비

- **토픽**: `NTFY_TOPIC` 상수에 있습니다 (현재 `94efa01c`). 이 값은 커밋 `b408966`의 기록에 이미 들어 있습니다. 토픽을 바꾸려면 상수와 iPhone 단축어 주소를 함께 바꿉니다. 바꿀지는 아직 정하지 않았습니다.
- **`yt-dlp.wad`**: 차의 Python 3.12(mgu-python 1.0.3)로 실행합니다. yt-dlp는 3.11 이상이 필요합니다. WSL의 Python 3.10에서는 실행되지 않는 것이 정상입니다.
- **yt-dlp JS 런타임**: 최신 yt-dlp는 YouTube의 JS 챌린지에 외부 JS 런타임을 요구할 수 있습니다. 실제 추출이 실패하면 yt-dlp 버전을 맞추거나 런타임 옵션을 다시 넣어야 합니다. 검증하지 않았습니다.
- **DNS**: 차의 기본 리졸버는 인터넷에 닿지 않습니다. uplink 임대의 `dns`를 써야 합니다. 임대가 없으면 구독과 재생을 시작하지 않습니다.
- **고정 IP**: 예전 8765 수신 방식용이었습니다. 이 앱은 쓰지 않습니다.

## 차에서 확인할 것 (아직 받지 못함)

- `mgu-uplink status`, `cat /run/mgu-uplink/lease.json`, `cat /run/mgu-uplink/status.json`, `ip -br link` (wlan1 존재 여부), `node -v`.
- SSE가 uplink 경로로 오래 유지되는지, `since=` 재연결이 놓친 메시지를 주는지, `open` 이벤트에 `time` 필드가 있는지, keepalive 간격.
- yt-dlp가 mgu-python에서 실행되는지, JS 챌린지 통과 여부, 직링크 추출 시간.
- ffmpeg.wad에 실행 권한이 있는지 (설치 후).
- 렌더러 소켓 이름과 프로토콜 버전, `PLACE` 값, MAIN_GFX와 영상 면이 겹치는 방식.
- MP4 moov가 파일 앞에 있는지 (파이프 입력은 앞쪽 인덱스가 필요합니다). 아니면 재생이 시작되지 않습니다.
- 30 fps 디코딩이 차의 CPU에서 따라오는지, 일시 정지 후 `-re`에 따른 빠른 따라잡기가 있는지.
- 302 리다이렉트가 오는지 (지금은 실패로 처리합니다).
- 오디오 포커스: 카플레이 재생 중 `LOST_FOCUS`로 바뀌는지, Media 대신 다른 인스턴스가 맞는지.

## 알려진 문제

1. **재생 중 멈춤 감시가 없습니다.** 네트워크가 멈추면 ffmpeg가 입력을 기다리며 계속 남아 있습니다. 재생 시간 초과 감시를 넣어야 합니다.
2. **직링크 만료는 30분 재추출로만 막습니다.** 만료된 URL로 HTTP 403이 오면 `ERROR`로 끝납니다 (자동 재추출은 없습니다).
3. **302 리다이렉트를 따르지 않습니다.** 응답이 200이 아니면 실패로 끝납니다.
4. **`NTFY_TOPIC`은 저장소에 있습니다.** 토픽이 알려지면 누구나 링크를 보낼 수 있습니다.
5. **오디오 포커스와 PCM 출력은 구현되지 않았습니다.**
6. **화면 배치(PLACE)와 제목 줄 제거의 여백**은 차에서 확인하지 않았습니다.
7. **480p 강제**: 480p MP4가 없는 영상은 재생되지 않습니다. 720p 등으로 대체하지 않으므로, 실패율은 차에서 확인해야 합니다. fps 제한(30 이하)은 아직 넣지 않았습니다. 60 fps 원본이 오면 디코딩 부하가 두 배가 됩니다.
8. 속도 단위가 km/h라는 가정(`lane_change_alert`와 같은 전제)은 차에서 확인하지 않았습니다.

## 빌드와 배포

- 빌드: WSL 또는 PC에서 `kit/tools/build.py`를 씁니다 (`mgu-repo.json`). 배포는 GitHub로 합니다 (`dist/`로 배포하지 않습니다).
- ffmpeg 바이너리는 `kit/youtube-ffmpeg/README.md`대로 Docker에서 빌드한 뒤 `ffmpeg.wad`로 복사합니다.
- 커밋은 요청이 있을 때만 합니다. 푸시는 사용자가 직접 합니다.

## 변경 이력

- 0.2.1: ntfy.sh SSE 링크 수신, 속도 게이트 설정(`parkedGate`), 주행 중 일시 정지, 속도 구독 실패 시 기본 재생, 제목 줄 제거, 앱 아이콘(YouTube 로고).
- 0.2.0: ntfy.sh 방식으로 전환 (인바운드 수신 폐기), yt-dlp로 직링크 추출, 재생 파이프라인 (FFmpeg 소프트웨어 디코딩, MGVF 프레임 파일, VIDEO 연산).
- 이전: 8765 수신 방식 (uplink 방화벽에 막힘).

## 0.2.3

- 공용 런타임 변경(0.6.89 등)을 되돌렸습니다. 내용은 0.6.88과 같고, 스토어가 이미 올라간 버전을 업그레이드로 받도록 버전만 올렸습니다.
