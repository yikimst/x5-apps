# YouTube (`youtube_player`) 0.2.1

iPhone에서 보낸 YouTube 링크를 차에서 받아 재생하는 OAP 앱. 현재 상태는 **골격**입니다. 링크 수신(ntfy.sh SSE)과 직링크 추출까지 구현되어 있고, 재생 백엔드는 아직 없습니다.

## 동작

1. iPhone 단축어가 `https://ntfy.sh/<토픽>`에 YouTube 링크 한 줄을 POST합니다.
2. 차는 `https://ntfy.sh/<토픽>/sse`를 열어 두고 메시지를 기다립니다. 차가 밖으로 나가는 연결만 쓰므로 uplink의 인바운드 방화벽과 무관합니다.
3. 메시지가 오면 `bin/yt-dlp`로 직링크와 제목을 뽑습니다 (`-g --get-title`, H.264+AAC, 720p 이하 단일 스트림).
4. 기본값에서는 재생이 **주차 상태일 때만** 허용됩니다. 차속 신호(Vehicle2 `statusCarSpeed2`)가 3 km/h 이하이고 유효할 때만 허용입니다. 신호가 없거나 주행 중이면 영상은 막히고 화면에 그 이유가 표시됩니다. 이 게이트는 설정에서 끌 수 있습니다 (아래 "주차 게이트 설정").

## 설치 전 준비

- **토픽 파일**: 앱 데이터 폴더(`ctx.dataDir`)의 `ntfy.json`에 `{"topic": "..."}`를 둡니다. 토픽은 비밀번호와 같으므로 이 저장소에 넣지 않습니다. 추측하기 어려운 긴 임의 문자열을 씁니다.
- **`bin/yt-dlp`**: 독립 실행 파일을 직접 넣어야 합니다 (앱에 포함되지 않음). MGU는 Ubuntu 18.04(glibc 2.27)라 최신 빌드가 실행되지 않을 수 있습니다. 먼저 `ldd --version`과 `node --version`을 확인하세요.
- **yt-dlp JS 런타임**: 최신 yt-dlp는 YouTube 측 JS 챌린지를 풀기 위해 외부 JS 런타임을 요구할 수 있습니다. 0.2.0에서는 `--js-runtimes` 옵션을 뺐습니다. 차에서 실제 호출이 실패하면 버전을 맞추거나 옵션을 다시 넣습니다. 이 부분은 검증되지 않았습니다.
- **DNS**: 차의 기본 리졸버는 인터넷에 닿지 않습니다. `ntfy.sh` 연결은 uplink 임대(`dataDir/uplink.json` 또는 `/run/mgu-uplink/lease.json`)의 `dns` 서버로 주소를 풉니다. 임대가 없으면 구독을 시작하지 않고 재시도합니다.
- **고정 IP 방침**: 차가 iPhone 핫스팟에 붙을 때 쓰는 고정 주소(예: `172.20.10.14`, 마스크 `255.255.255.240`, 게이트웨이 `172.20.10.1`)는 ntfy 방식에서는 필요 없습니다. 이전 방식(8765 수신)용이었고, 핫스팟 대역은 PC의 `ipconfig`으로 확인하세요.

## 주차 게이트 설정

- 화면의 **Settings** 버튼에서 `Video only while parked`를 켜고 끌 수 있습니다 (기본값: 켜짐, `parkedGate`).
- **켜짐**: 위의 주차 조건으로 재생을 막습니다. 속도 신호가 없으면 막힙니다.
- **꺼짐**: 속도와 무관하게 영상을 허용합니다. 주행 중에도 영상이 나올 수 있습니다. 운전 중 영상 시청은 운전자 주의 분산 문제이며, 차량 밖 규정에 따라 허용되지 않을 수 있습니다. 이 설정은 사용자가 책임지고 끄는 것입니다.
- 설정을 바꾸면 즉시 반영됩니다. 켜는 순간 주행 중이면 재생이 멈춥니다.

## 구독 세부

- `GET /<토픽>/sse` (재연결 시 `?since=<마지막 메시지 id>`)로 연결합니다.
- `data:` 줄을 모아 빈 줄에서 한 이벤트로 처리합니다. `event`가 `message`인 것만 씁니다. `open`과 keepalive 이벤트는 무시합니다.
- 메시지 시각이 300초보다 오래되었으면 재생하지 않습니다. 앱 재시작 뒤 옛 링크가 튀어나오는 것을 막기 위해서입니다.
- 끊기면 2초에서 시작해 최대 60초까지 늘려 가며 재시도합니다.
- 받은 링크는 `isAllowedUrl`(https, YouTube 호스트)로 한 번 더 검사합니다.
- Node 8 문법만 씁니다 (`url.parse` 사용, 전역 `URL` 사용 안 함).

## 미정 사항 (재생 백엔드)

`main.js`의 `startPlayback` / `stopPlayback`은 아직 비어 있습니다.

- 영상 (결정): 소프트웨어 디코딩 + 렌더러 VIDEO. 이 킷은 HTML `<video>`가 없어서 쓰지 않습니다. 플레이어 프로세스가 FFmpeg로 디코딩해 `/dev/shm/mgu-video-<name>`에 I420 프레임을 쓰고, 앱은 VIDEO 연산으로 그립니다 (`kit/renderd/PROTOCOL.md`).
  - 해상도 목표: 854×480, 30fps (짝수, 16~2048 조건 충족).
  - 디코딩 시간 근거: 사이드카 실측 16~18 ms(1280×480 I 프레임 한 장). 854×480은 선형 추정 약 11~12 ms. 실제 YouTube 스트림은 차에서 측정해야 합니다.
  - 아직 빌드에 없는 것: MP4 디멀서, HTTP 입력, AAC 디코더(소리용). 현재 사이드카 ffmpeg 빌드는 H.264 디코더와 파서만 있습니다.
- 소리: 오디오 포커스는 `DynamicMediaPlayer` 인터페이스로 요청합니다 (아래 "오디오 포커스"). 포커스는 소스 선택만 정하므로, 실제 PCM을 스피커로 보내는 경로는 아직 정하지 못했습니다.

## 오디오 포커스

차 서비스 카탈로그(`reference/someip-interfaces.json`)의 `DynamicMediaPlayer` 인스턴스 세 가지를 후보로 기록합니다.

| 인스턴스 | ID | 용도(카탈로그 이름 기준, 차에서 확인 전) | 상태 |
|---|---|---|---|
| `DynamicMediaPlayerMedia` | 1 | 메인 미디어 재생 | **선택** |
| `Overlay` (`DynamicMediaPlayerOverlay`) | 6 | 다른 소스 위에 얹히는 재생 | 후보, 미검증 |
| `Interrupt` (`DynamicMediaPlayerInterrupt`) | 5 | 가장 높은 우선순위의 끼어들기 | 후보, 미검증 |

선택 이유: 영상 재생의 기본 소스이므로 Media가 맞다고 판단했습니다. 이름에서 나온 판단이라 차에서 검증하지 않았습니다. 카플레이가 재생 중일 때 Media 포커스가 밀려나는지, Overlay와 Interrupt와 비교해 어떻게 다른지는 탐색 앱으로 확인해야 합니다.

포커스 API: `getAudioFocus`(method 23, 입력 `clientId`, `clientName`, `timeOutHeartBeatTimer`)와 `releaseAudioFocus`(method 24, 입력 `token`). 상태는 `currentAudioFocus` 필드로 구독하며, 값은 `HAS_FOCUS`, `LOST_FOCUS`, `PENDING`, `NO_FOCUS`입니다.

확인할 것: 포커스 획득 시 `HAS_FOCUS`인지, 카플레이 재생 중 `LOST_FOCUS`로 바뀌는지, heartbeat를 멈추면 포커스가 풀리는지, 포커스가 있을 때 실제 소리가 나는지.
- 주행 중 전환: 재생 중 차가 움직이면 `stopPlayback`이 호출되도록 연결되어 있습니다 (`applyGate`).

## 차에서 확인할 것 (아직 받지 못함)

- `mgu-uplink status`
- `cat /run/mgu-uplink/lease.json`
- `cat /run/mgu-uplink/status.json`
- `ip -br link` (wlan1 존재 여부)
- `node -v`
- SSE 연결이 uplink 경로로 오래 유지되는지, `since=` 재연결이 놓친 메시지를 주는지

## 주의

- yt-dlp로 YouTube 스트림 직링크를 얻는 방식은 YouTube 이용약관에 저촉될 수 있습니다. 직링크는 발급 IP와 User-Agent에 묶여 있고 몇 시간 뒤 만료됩니다.
- ntfy.sh는 토픽 이름으로 메시지를 처리하는 제3자 서비스입니다. 재생 URL이 그 서비스를 거치는 것을 알고 쓰는 것으로 정합니다. 계정 토큰(Bearer)을 쓰면 접근을 더 엄격히 제한할 수 있지만, 토큰 사용은 나중에 정합니다.
- 설계안의 "화면 가림 토글"만으로는 주행 중 영상 시청을 막을 수 없습니다. 이 앱은 속도 신호로 막습니다.

## 파일

- `app.json`: 매니페스트 (화면 MAIN, 버튼 BTN_ACTION "Clear"와 BTN_SETTINGS "Settings", 설정 `parkedGate`, 신호 Vehicle2, `internet: true`)
- `main.js`: ntfy SSE 구독, yt-dlp 호출, 속도 게이트(설정 `parkedGate`), 화면
- `ntfy.json` (앱 데이터 폴더, 저장소에 없음): `{"topic": "..."}`
- `bin/yt-dlp` (직접 배치, 저장소에 없음)
