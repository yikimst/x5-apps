## 0.1.152: 로그 창 스크롤을 되살림

- 로그 창을 드래그하면 줄이 스크롤됩니다(아래로 끌면 오래된 줄). 0.1.29에서 데몬 로그 방식으로 바꾸면서 빠졌던 기능입니다.
- 로그 지우기는 스크롤 위치도 맨 위로 되돌립니다. 하단 문구에 보이는 줄 범위를 표시합니다.
- 확인: 개발 VM에서 드래그 계산을 점검합니다. 차에서는 아직 확인 안 됨.

## 0.1.151: 로그 창의 추론 색을 되살림

- 로그 창에서 분석 줄을 색으로 나눕니다: rear WARN은 노랑, side WARN과 그 밖의 WARN은 빨강, 나머지는 기본 글자색.
- 원인: 로그 창을 데몬 로그 방식으로 바꾸면서(0.1.29) 색 처리가 빠졌습니다. 0.1.130의 규칙을 다시 넣었습니다.
- 확인: 개발 VM에서 색 규칙을 정규식으로 확인하고 기존 테스트를 돌립니다. 차에서는 아직 확인 안 됨.

## 0.1.150: 데몬이 없을 때 개발자 로그에 데몬 파일 내용을 넣음

- 데몬이 떠 있지 않으면 데몬 섹션에 `/run/lane-camera-control/daemon.log`의 마지막 300줄을 넣습니다(예전에는 "no daemon log" 한 줄).
- 파일이 없으면 그 사실을 적습니다.
- 확인: 개발 VM에서 `tailLines`와 기존 테스트 통과. 차에서는 아직 확인 안 됨.

## 0.1.149: 개발자 로그가 "bad report server"로 실패하던 문제

- 원인: `dev_log.js`가 전역 `URL`을 썼습니다. 차 안의 앱 실행 환경에는 전역 `URL`이 없어서, 주소를 만드는 단계에서 예외가 나고 "bad report server"로 기록됐습니다. 서버는 응답하지 않았습니다.
- 고침: `require('url').URL`을 씁니다.
- 확인: 전역 `URL`을 지운 상태에서 `sim_report.js`를 돌려 통과를 확인합니다.

## 0.1.148: 데몬이 없어도 개발자 로그를 보냄

- "Send logs to the developer"를 켰을 때 데몬과 연결이 안 되어 있으면, 앱은 자기 로그(UI app log)만 보냅니다. 데몬 섹션에는 "daemon not connected"라고 적습니다. 예전에는 연결이 없으면 보내지 않고 "daemon not connected"만 남겼습니다.
- 서비스 이름은 "lane-camera-control (daemon not connected)"입니다.
- 버전 표기(app.json, main.js APP_VERSION)를 0.1.148로 올렸습니다.

## 0.1.147: 설정 항목 이름에서 괄호 설명을 뺌

- 설정 화면의 항목 이름에서 괄호 안 설명을 모두 뺐습니다. 예: "Send logs to the developer" (옛 이름은 "(On sends, then Off; the code shows on the Log page)"가 붙어 있었음).
- "Sidecar sampling rate"는 "Camera sampling rate"로 바꿨습니다(사이드카를 쓰지 않으므로).
- 동작은 바뀌지 않았습니다. 바꾼 것은 `app.json`의 label 문자열뿐이고 버전 표기(app.json, main.js APP_VERSION)를 0.1.147로 올렸습니다.

# Lane Change Alert (`lane_change_alert`) 0.1.71 - 진단용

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

차선 변경 경고 기능을 만들기 위한 진단 앱입니다. 차의 신호를 구독해 화면과 로그로 보여 주고, 주행 데이터를 파일로 남깁니다. `traffic_guidance`와 분리해 둔 이유는 이 앱의 오류가 내비게이션을 멈추지 않게 하기 위해서입니다.

## 차량 전제

- 2020 X5 (G05), iDrive 7 (MGU18).
- 드라이빙 어시스턴스 플러스 없음, 주차 보조 플러스 있음.
- 그래서 사각지대와 차선 변경 경고를 만드는 차량 쪽 신호(레이더 기반)는 이 차에서 나오지 않는 것으로 판단했습니다. 0.1.65에서 해당 구독을 모두 뺐습니다.

## 화면 (탭)

1. **Status**: 신호 구독 상태, 차선 경계와 차선 변경 정보 수신 횟수, 테스트 경고음 요청 결과, 차 경고음 상태.
2. **Log**: 지금 구독 중인 신호의 DG 줄만 표시합니다. 구독이 해제되었거나 기록하지 않는 신호(`lanesDet`, `bounds`)는 빠집니다.
3. **Lane Warning**: 방향지시등이 켜진 쪽 차선 위에 화살표를 그립니다. 빨간 화살표 = lane-camera-sidecar 상태 warn 1, 초록 화살표 = warn 0 (0.5 초마다 읽음). 방향지시등이 꺼져 있으면 화살표가 없습니다. (0.1.70)

테스트 버튼(CWA)은 차의 경고음을 한 번 요청하고 3초 뒤에 멈춥니다.

0.1.63~0.1.65에 있던 Live Data 페이지(융합 객체, 병합 객체, 객체 할당)는 0.1.66에서 신호 구독과 함께 제거했습니다.

## 사용하는 신호

| 신호 | 인터페이스 (serviceId) | 용도 |
|---|---|---|
| statusCarSpeed2 | Vehicle2 (46361) | 차속. 로그에 km/h로 기록 (km/h는 가정, 계기판과 대조 전) |
| IndicatorSteeringColumn | Light | 방향지시등 레버. 왼쪽 0x04/0x08, 오른쪽 0x01/0x02 (차에서 확인) |
| LanesDetection, LaneChange | Lanes (53252) | 차선 (Live Lane, Status) |
| LaneBoundaries, LaneChange | LaneBoundaries (53284) | 차선 경계 (Live Lane, Status) |
| laneChange | LaneChangeInformation (53512) | 차선 변경 정보 (Status) |
| LaneChangeFused | Road (53289) | 융합 차선 변경 정보 (Status) |
| requestGong, stopGong, gong status | IGPCommand (gong player) | 테스트 경고음과 차 경고음 상태 기록 |
| powerStateDetailed | Lifecycle | 전원 상태 변화 기록 |

FusedSensorDetectionData(objects), DAADataServer의 ObjectListMerged와 ObjectAssignment는 0.1.63~0.1.65에서 구독했지만, 2026-12-04 주행에서 신호가 잡히지 않아 0.1.66에서 구독을 뺐습니다. ObjectInformation1과 ObjectInformation2도 카탈로그에만 있고 구독하지 않습니다.

## 제거한 신호와 이유

- **LateralCollisionAvoidance** (53253): 블라인드스팟 경고 이벤트 `requestWarningSteeringWheelExteriorMirror`와 차선 변경 경고 필드 `lateralCollisionAvoidanceQualifiers`. 드라이빙 어시스턴스 플러스 기능이라 이 차에서 수신 0건이었습니다. 필드에는 getter가 없어서(카탈로그상 notifier만 있음) 읽기도 `Service unavailable`로 실패했습니다.
- **AssistedDrivingViewLateralCollisionAvoidance** (12355): 같은 이유로 제거.
- **SettingsDriverAssistanceFunctions**의 `settingSideCollisionWarning`: 측면 충돌 경고 설정이라 제거.
- **DisplayDriverAssistanceLateralCoordinated** (13577): 측면 지원 화면의 화살표와 차선 표시 값. 제거.
- **FASuS** (46350)의 측면 객체(`objectDataSide*`)와 측면 보호값(`statusDistanceSideProtection*`), **ParkingObjects** (12308): 주차 센서 데이터입니다. 희소하고 저속에서만 움직이며 같은 차를 추적하는 ID가 없어서 차선 변경 판단에 쓰지 않습니다 (0.1.62).
- **KeepDistanceObjectsLegacy** (30751): 선언만 있고 코드에서 쓰지 않아 제거 (0.1.65).
- **FusedSensorDetectionData, ObjectListMerged, ObjectAssignment** (DAADataServer 포함): 0.1.63~0.1.65에서 구독했으나 2026-12-04 주행에서 신호가 잡히지 않아 제거 (0.1.66). Live Data 페이지도 함께 제거했습니다.
- **블라인드스팟 경고음과 미러 점등 판정**: 위 LCA 신호에 의존하므로 함께 제거. 이 차에서 주행 중 울린 경고음은 주차 보조 쪽 경고음으로 판단합니다 (아래 확인된 사실 참고).

## 로그 파일 (앱 데이터 폴더)

- **lane_change_alert.log**: 앱 로그. 512 KB가 넘으면 `.1`로 옮깁니다. 객체 목록은 처음 몇 건과 그 뒤 50건마다 한 번만 기록합니다. `lanesDet`와 `bounds`는 기록하지 않습니다.
- **drive_log.txt**: 한 줄에 `시각 태그 kmh=속도 raw=원본속도 페이로드` 형식으로 기록합니다. 0.1.66 기준으로 기록 대상 신호가 없어서, 주행 기록은 시작 줄만 남습니다. 속도 기록 구조는 그대로 두었습니다. 10 MB가 넘으면 `.1`로 옮깁니다.
- **lane_detail.log**: 0.1.63부터 새로 쓰지 않습니다. 이전 파일은 남아 있을 수 있습니다.

## 확인된 사실 (주행과 주차 기록 기준)

- **측면 객체 (2026-12-04 주행, 0.1.61)**: 40~60 km/h에서는 측면 객체 감지가 낮은 속도(13~16건/분)보다 줄어든 약 5건/분이었고(교통 상황과 섞여 있음), 16 km/h 이하에서만 보호값이 움직였습니다. 객체 ID는 연속 도착 사이에서 반복되지 않아 같은 차를 추적할 수 없었습니다. 도착 간격의 중앙값은 2.5초입니다.
- **경고음**: 06:38~06:41 사이 차의 경고음이 여러 번 울렸는데, 앱은 경고음을 요청하지 않았습니다. 같은 시간에 좌측 보호값이 20대까지 떨어졌고, 사용자 확인으로 주차 경고음으로 판단합니다. 경고음 식별자는 134입니다.
- **객체 목록 (2026-12-04 주행, 0.1.64)**: FusedSensorDetectionData, ObjectListMerged, ObjectAssignment가 잡히지 않았습니다. 0.1.63 이후 빌드로 주행해 확인한 결과입니다.
- **블라인드스팟 이벤트**: 같은 주행에서 `LateralCollisionAvoidance` 이벤트와 차선 변경 경고 필드 수신은 0건입니다. 구독 성공 메시지도 로그에 없어서, 구독이 됐는지는 확인하지 못했습니다.
- **카탈로그**: `reference/someip-interfaces.json`은 차에서 복사한 것으로, 어제 차의 `/etc/oap/someip/someip-interfaces.json`과 같음을 확인했습니다.

## 알려진 한계와 미확인 사항

- 속도 단위(km/h)는 계기판과 대조하지 않았습니다.
- 객체 좌표(X, Y)와 할당 값의 단위, 원점, 무효 값 표현을 모릅니다.
- `ObjectListMerged`, `ObjectAssignment`, `FusedSensorDetectionData`는 차에서 신호가 잡히지 않아 구독을 뺐습니다. 원인(차의 설정, 신호 권한, 신호가 나오는 조건)은 확인하지 못했습니다.
- Lane Warning 페이지의 색은 lane-camera-sidecar의 warn 값만 따릅니다 (0.1.70). 이전 측면 객체 입력은 0.1.62에서 제거되어 더 이상 쓰지 않습니다.
- DG 줄의 긴 페이로드는 앱 로그에서 600자에서 잘립니다.

## 사이드카 연동 (0.1.67~0.1.71)

- 0.1.67: 명령 소켓 `/dev/shm/lane-camera-sidecar/cmd.sock`에 0.5 s마다 `set <receive> <side>`를 보냅니다. 속도가 설정 `speedThreshold`(10~40 km/h, 기본 25) 이상이면 receive 1, 깜박이 쪽이 side입니다. 아니면 `set 0 none`입니다. 속도는 km/h로 가정했습니다.
- 0.1.67: 상태 소켓 `/dev/shm/lane-camera-sidecar/ctl.sock`을 0.5 s마다 읽습니다. `warn 1`이면 설정 `warnSound`가 켜진 경우 CWA 경고음(INTERMITTENT)을 요청하고, `warn 0`이면 `stopGong`을 보냅니다. 경고음의 location과 identifier는 카탈로그에 없어서 0으로 두었고, 차에서 확인하지 않았습니다.
- 0.1.68: Status 화면에 sidecar 상태(state, receive, analyse, phase, mapped, score, warn)를 표시합니다.
- 0.1.69: Status 화면에 카메라 링크 줄(sidecar 상태 필드 10: off, err, wait, ok, lost)을 표시합니다.
- 0.1.70: Lane Warning 탭에서 깜박이 쪽 차선 위에 위쪽 화살표를 그립니다. sidecar `warn 1`이면 빨강, `warn 0`이면 초록입니다. 같은 색으로 그 쪽 차선 선과 강조 색도 바뀝니다. 깜박이가 꺼지면 화살표가 없습니다. 측면 객체 입력은 쓰지 않습니다.
- 0.1.71: Live Lane 탭을 제거했습니다. 탭은 Status, Log, Lane Warning입니다. 차선 구독(LanesDetection, LaneBoundaries)은 남겨 두었습니다. Lane Warning 탭이 차선 확률 값을 여기서 읽기 때문입니다.
- 차에서 확인하지 않은 것: sidecar 연결과 `warn` 색 변화의 실제 동작, 경고음 식별자와 location.

## 빌드와 설치

`idrive7-apps` 저장소에서 `python3 kit/tools/build.py lane_change_alert`로 빌드합니다. 버전은 `app.json`의 0.1.71입니다. 설치 후에는 Status 화면에서 구독 상태를 먼저 확인합니다.

## 다음 단계 (검토 중)

이 차에는 사각지대 센서가 없으므로, 측면 차량 감지는 카메라 영상으로 해야 합니다. 검토 중인 경로는 다음과 같습니다.

- 카메라 영상은 `oap-driverecorder-next` 앱의 녹화 수신기(`mgu-driverec-rx`)가 AVB 역할 `media_transport.avb_streaming.1`에서 받습니다. 전체 카메라 뷰(7)는 2x2 모자이크이고, 좌측 카메라는 레이아웃 5, 우측은 6입니다.
- 이 앱이 쓰는 `my-dr-daemon`은 사용하지 않습니다.
- 사이드카(네이티브)로 같은 역할에 두 번째 수신자를 붙일 수 있는지 먼저 확인합니다. `mgu-driverec-rx`에는 `--role`, `--dir`, `--ram-mb` 옵션이 있습니다.
- 디코딩과 크롭, 축소는 Intel MSDK VPP에 맡기고, 추론은 CPU에서 INT8 경량 모델로 1~2스레드만 씁니다.
- 디코딩, 변환, 추론 시간, 렌더러 fps, 녹화 수신기 상태를 함께 측정합니다.

이 기능은 양산 안전 기능이 아니므로 진단과 보조 용도로만 쓰고, 누락 비율은 실제 주행 데이터로 측정해야 합니다.

## 0.1.72: Status 페이지

- Status 페이지에서 `Lane boundaries` 줄과 LaneBoundaries 구독을 없앴습니다.
- `Sidecar` 줄 아래에 `Analysis` 줄을 넣었습니다. 사이드카의 마지막 분석 줄(상태 소켓 11번째 필드, 사이드카 0.1.14)을 줄여 쓰지 않고 보여 줍니다. 분석은 깜박이를 켠 때 0.3 s마다 나오므로, 화면에는 가장 최근 분석이 보이고 전체 기록은 사이드카 journal에 있습니다.
- 값 열을 x 280으로 옮기고 글자 크기를 22로 줄였으며, 자르는 길이를 100자로 늘렸습니다. 차 화면에서 줄 길이가 맞는지 확인해야 합니다.

## 0.1.73 (2026-12-06): Log 탭에 사이드카 로그 표시

- Log 탭은 이제 사이드카의 로그를 보여 줍니다. 1초마다 `ctl.sock`에 `log` 요청을 보내 사이드카의 최근 줄을 받습니다(사이드카 0.1.21 이상).
- 앱 로그(`lane_change_alert.log`)의 구독 신호 줄은 Log 탭에서 빠졌습니다. 앱 로그 파일 자체는 그대로 쌓입니다.
- 사이드카가 응답하지 않으면 제목에 "(no answer from the sidecar)"가 붙습니다. 0.1.21보다 오래된 사이드카는 `log` 요청에 상태 줄로 답하므로 그 줄이 그대로 보입니다.
- 스크롤(드래그)은 사이드카 줄 기준으로 동작합니다.

## 0.1.74 (2026-12-06): 차량 속도를 사이드카로 전달

- 목적: 사이드카 0.1.22의 속도 적응형 검사가 기대 이동량을 쓰려면 차량 속도가 필요합니다. 기존 `set` 줄과 같은 주기(0.5 s)로 명령 소켓에 한 줄씩 보냅니다.
- 전송: `speed\t<km/h, 소수 한 자리 | na>\n`. 속도는 기존 `speedKmh`(Vehicle2 `statusCarSpeed2`, `speedVehicleCentreOfGravity`)입니다. 속도를 모르면 `na`를 보냅니다.
- 구조: `sendSidecarLine()`이 한 줄을 한 연결로 보내고, `sendSidecar()`가 `set`과 `speed` 두 줄을 보냅니다. 기존 `set` 줄의 내용과 주기는 바뀌지 않았습니다.
- CPU: 0.5 s마다 연결 두 개를 여는 비용뿐입니다. 차에서 부하는 아직 측정하지 않았습니다.
- 호환: 0.1.22보다 오래된 사이드카는 `speed` 줄에 `err`로 답하지만 앱은 이를 쓰지 않습니다.
- 버전: `app.json`과 `main.js` 0.1.74. 설치 후 Log 탭에서 사이드카 `analysis` 줄의 `speed` 값이 앱 속도와 맞는지 확인합니다. 빌드는 `python3 kit/tools/build.py lane_change_alert`입니다. 커밋과 푸시는 하지 않았습니다.

## 0.1.75: 속도 단위를 km/h로 통일

- 차량 속도 신호는 km/h라는 전제로 둡니다. 앱의 설정(`speedThreshold`, 10~40 km/h), 드라이브 로그(`kmh=`), 사이드카로 보내는 `speed\t<km/h|na>` 줄이 모두 km/h입니다.
- 원시값을 km/h로 바꾸는 배율은 `CAR_SPEED_KMH_PER_RAW`(0.015625) 상수 하나로 모았습니다. 단위 변환 코드는 추가하지 않았고 동작은 0.1.74와 같습니다.
- 확인할 점: 이 전제가 틀리면(차량 신호가 mph이면) 사이드카의 샘플링 구간과 기대 이동 계산이 모두 어긋납니다. 정속 주행 중 계기판 값과 드라이브 로그의 `kmh=` 값을 비교해 검증해야 합니다.

## 0.1.76: Status 줄을 한 줄에 맞춤

- Status 페이지의 Sidecar 줄을 줄였습니다: `state X, recv 1, analyse left, phase P, map 1, score S, warn W`. 이전 `receive`, `mapped`는 줄이 길어 잘렸습니다.
- Analysis 줄은 사이드카 0.1.27의 짧은 분석 줄(`#N clear, share, skip, km/h, fps, decode ms, check ms`)을 그대로 보여 줍니다.
- 줄 길이를 넘는 값은 여전히 `...`로 줄입니다(100자). 잘리는 줄이 있으면 화면 사진을 보내 주세요.
- Log 페이지는 앱 코드를 바꾸지 않았습니다. 사이드카 0.1.27이 패킷 줄을 로그에 남기지 않으므로 디코드와 추론 줄만 보입니다.

## 0.1.77: Log 페이지에서 줄을 자르지 않음

- 사이드카 로그 줄이 화면 오른쪽에서 잘리던 문제를 고쳤습니다(이전에는 150자에서 `...`로 줄였습니다).
- 긴 줄은 다음 행에 이어서 보입니다(이어지는 행은 4칸 들여쓰기). 한 행은 146자입니다.
- 스크롤은 행 단위로 동작합니다. 위로 끌면 오래된 행이 보입니다.

## 0.1.78: Log 페이지 글자 2배

- Log 페이지의 줄 글자 크기를 16 px에서 32 px로 키웠습니다. 제목 줄(20 px)은 그대로입니다.
- 화면 높이(520 px)에 맞추려고 한 화면에 9행, 한 행 88자로 바꿨습니다. 행 간격은 38 px입니다.
- 긴 줄은 여전히 다음 행으로 이어집니다.

## 0.1.79: 사이드카와 주기 통신 없음 (푸시)

- 사이드카 상태와 로그를 0.5 s / 1 s마다 읽던 것(폴링)을 없앴습니다. 앱은 사이드카의 이벤트 소켓(`/dev/shm/lane-camera-sidecar/event.sock`)에 한 번 연결해 두고, 사이드카가 밀어 주는 상태 줄과 로그 줄을 받습니다. 연결이 끊기면(사이드카가 없을 때) 1 s 뒤에 다시 연결합니다.
- 제어(`set`)와 속도(`speed`)는 차 신호가 바뀔 때 보냅니다(속도 신호 콜백, 레버 신호 콜백). 0.5 s 타이머는 없습니다.
- 경고는 사이드카가 분석 끝에 상태를 바꾸는 순간 받습니다. 경고음(gong)은 그 순간 켜고 끕니다.
- Status 페이지에 `Input` 행을 추가했습니다: 사이드카가 받은 제어와 속도, 그리고 받은 시각입니다(사이드카 0.1.31 상태 필드 12). 행 간격은 34 px입니다.
- 사이드카가 0.1.31 미만이면 `Input` 행은 `sidecar too old (no input field)`로 나옵니다.

## 0.1.80: traffic_guidance 스타일

- `traffic_guidance` (0.6.84)의 화면 구성에 맞췄습니다. 페이지 내용은 탭 아래에서 시작하는 둥근 카드(`panel`) 위에 그립니다.
- Status: 항목을 카드 하나에 담고, 항목 사이에 구분선을 넣었습니다. 항목 이름은 20 px 흐린 글씨, 값은 22 px 글씨입니다.
- Log, Lane Warning: 각 페이지 내용도 카드 안에 넣었습니다.
- 색과 탭은 그대로입니다 (Drive Recorder 색, 아래 밑줄 탭). 데이터와 신호 처리는 바뀌지 않았습니다.
- 기준 소스: `x5-apps/apps/traffic_guidance/main.js` (0.6.84). 이 소스의 `DR_STYLE`, `shifted`, `panel` 을 따랐습니다.

## 0.1.81: Lane Warning 하단 글자 겹침 수정

- 하단 세 줄(빨간 화살표 설명, 차선 확률, Sidecar 상태)이 500 px와 504 px에 겹쳐 있어서 478, 506, 532 px로 나눴습니다.

## 0.1.82 (2026-12-08)

- Lane Warning 화살표를 왼쪽(깜박이 쪽 차선) 방향으로 그립니다. 이전 위쪽 화살표는 오목 다각형이라 GPU 경로에서 귀 자르기(ear clipping)로 쪼개질 때 삼각형이 겹치거나 빠졌습니다(호스트에서 확인: 면적 합 4888 ≠ 실제 4128). 새 화살표는 몸통 사각형(4점)과 머리 삼각형(3점) 두 조각으로 그리고, 두 조각의 면적 합이 실제 면적과 같음을 호스트에서 확인했습니다(2688 + 1440 = 4128 형태의 분할과 같은 방식). 차에서 화면이 바르게 나오는지는 확인해야 합니다.
- 설정 "Gong sound (warning and Test gong)"(choice, 기본 CWA) 추가: CWA, WA, IWA, SAMPLE_GONG 중 고릅니다. 경고 중 자동 장음(INTERMITTENT)과 버튼 시험음(SINGLE) 모두 이 설정을 씁니다. 설정 "Warning sound"는 기존처럼 켜고 끄기만 합니다.
- 버튼 라벨 "Test CWA"를 "Test gong"으로 바꿨습니다. 누르면 선택된 종류로 SINGLE 한 번 울리고 3 s 뒤 stopGong을 보냅니다.
- 차에서 확인할 것: 각 종류가 실제로 다른 소리를 내는지, 소리가 나지 않는 종류가 있는지(gong status 줄과 로그에서 REFUSED 여부 확인), 화살표가 왼쪽으로 온전히 그려지는지.
- 주의: 식별자(identifier)와 handle은 여전히 0과 1로 가정한 값입니다(README 이전 기록 참고).

## 0.1.90 (2026-12-08)

- Status 화면의 Camera 행에 드라이브 레코더 수신 데몬(`mgu-driverec-rx`, `/var/opt/iteriodev-drplay/recd.sock`)의 상태를 함께 씁니다: RECORDING, WAITING, down, no answer.
- 3초마다 `hello`와 `status`만 보내고 연결을 바로 닫습니다(연결을 붙들지 않음). Status 화면이 보일 때만 읽고, `save`는 보내지 않습니다.
- 사이드카의 카메라 링크(Camera 행 앞부분)는 그대로이고, 수신 데몬은 DR 앱이 관리합니다. 차에서 소켓 접근 권한과 동시 연결 여부를 확인해야 합니다.

## 0.1.89 (2026-12-08)

- 깜박이 쪽 옆 차선이 맞은편 방향 차선(LanesDetection `laneType` = ONCOMING, 값 3, 타입 확률 0.5 이상)이면 그쪽 감지 요청을 보내지 않습니다.
- 경고 탭: 그 차선이 깜박이 쪽이면 상태 문구는 `Oncoming lane on the LEFT: not checked`이고 노란색으로 표시합니다. 반대쪽 차선이 맞은편이면 그 차선 경계선을 노란색으로 표시합니다.
- 중앙선(LaneBoundaries의 DOUBLE_LINE/노란색)은 아직 판단에 쓰지 않습니다. 실차에서 값을 확인한 뒤 정합니다.

## 0.1.88 (2026-12-08)

- 시각은 차량 시계(AutoTime `current`, 서머타임 포함)의 UTC 차이를 씁니다. 차 값이 없으면 미국 태평양 규칙입니다.
- 같은 값을 사이드카에 `tz\t<분>` 줄로 보내고, 사이드카가 TZ를 맞춥니다(10 s마다 다시 보냄).

## 0.1.87 (2026-12-08)

- 로그 시각을 미국 태평양 시간(PST/PDT)으로 씁니다.

## 0.1.86 (2026-12-08)

- 깜박이 쪽에 인접 차선이 없으면(코너, 도로 가장자리) 사이드카에 그 쪽 감지 요청(side)을 보내지 않습니다. 차선 존재 확률(`lane_existence_probability`)이 0.5 미만이면 없다고 봅니다. 차선 데이터가 아직 없으면 기존처럼 보냅니다. 기준값은 `ADJ_LANE_MIN`입니다.
- 차선 확률은 200 ms마다 확인하고, 바뀌면 바로 보냅니다.

## 0.1.85 (2026-12-08)

- Settings: "Sidecar sampling rate" 5, 4, 3, 2 fps per camera pair (default 5). The app sends `fps\t<n>` on the command socket when it changes and every 10 s.
- Default 3 fps (the sidecar also uses 3 fps when no saved value exists).
- The sidecar keeps the rate in `/var/opt/public/oap/oap_12234/data/lane_camera_sidecar.conf` (`fps=N`) and loads it at start; it is written only when the value changes.

## 0.1.84 (2026-12-08)

- The turn side sent to the sidecar is held for 3 s after a short lever blink (0x04 left, 0x01 right: 5 blinks, then off).
  A new lever side takes over at once; a continuous signal (0x08 / 0x02) ends at once. The lever is read every 200 ms
  inside the app (no sidecar polling).
- The drive log (drive_log.txt) and its 500 ms timer are off (DRIVE_LOG_ON = false in main.js).
- The default speedThreshold is 15 km/h (was 25).

## 0.1.83 (2026-12-08)

- 설정 "Gong sound"의 목록을 카탈로그(`someip-interfaces.json`, `GongPlayerTypes.GongType`)의 값 48개 전부로 늘렸습니다. 이전 4개(CWA, WA, IWA, SAMPLE_GONG)는 그 일부였습니다. 기본값은 CWA입니다.
- 값마다 소리가 다르고, 일부는 이 차에서 울리지 않거나 거부될 수 있습니다(주차, 차선 이탈 등 다른 기능용 음일 수 있음). TEST 버튼으로 하나씩 확인하고, 상태 줄과 로그의 REFUSED 여부를 기록해 주세요.

## 0.1.92: 사이드카 샘플링 4 fps 설정이 보이도록 버전 올림

- 설정 "Sidecar sampling rate"의 목록은 `[5, 4, 3, 2]`로 소스에 들어 있었지만, 차에 설치된 앱이 0.1.91이라 4가 보이지 않았습니다. 설치 도구가 같은 버전은 다시 설치하지 않을 수 있어서 버전을 올렸습니다.
- 차에 반영하려면 `python3 kit/tools/build.py lane_change_alert`로 빌드하고 생긴 `dist/lane_change_alert@<버전>.mgu`를 설치합니다.

## 0.1.93: 설정 "Lane and speed check" (정차 테스트용)

- 새 설정 `gateLane`(기본 On). 값은 설정 화면에서 On/Off입니다.
- On(기존 동작): 속도가 `speedThreshold` 이상일 때만 receive 1을 보내고, 깜박이 쪽 인접 차선이 있을 때만 그 쪽을 `side`로 보냅니다.
- Off: 속도와 차선 조건을 무시합니다. 깜박이가 켜져 있으면 그 쪽을 `side`로 보내고, 꺼져 있으면 `side`는 `none`입니다. 깜박이 조건은 그대로 둡니다.
- 사이드카는 속도로 판독을 막지 않으므로 사이드카 쪽 변경은 없습니다.
- 정차 테스트 방법: Off로 두고 깜박이를 켠 상태에서 사이드카의 decode와 infer 값을 봅니다.

## 0.1.94: 설정 "H/W GPU decoder" (GPU 또는 소프트웨어 디코더 선택)

- 새 설정 `hwDecoder`(기본 On). On이면 사이드카가 Intel Media SDK(GPU)로 디코드하고, Off이면 FFmpeg(소프트웨어)로 디코드합니다.
- 앱은 값이 바뀔 때와 10 s마다 사이드카에 `decoder\t1` 또는 `decoder\t0`을 보냅니다(`sendDecoderMode`).
- 사이드카 쪽 동작(GPU 실패 시 그 픽처만 소프트웨어로, 다음 픽처에서 GPU 재시도 등)은 사이드카 README의 0.1.55 항목에 있습니다.
- 차에서 확인: Off로 바꾸면 사이드카 로그에 `decoder: software (FFmpeg) requested`가 찍히는지, 다시 On으로 바꾸면 `decoder: GPU (Intel Media SDK) requested`가 찍히는지 봅니다.

## 0.1.95: 설정 "Detection model" (INT8 / FP16 / FP32)

- 새 설정 `detectModel`(기본 INT8, 선택지 INT8, FP16, FP32). 앱은 값이 바뀔 때와 10 s마다 사이드카에 `model\tint8|fp16|fp32`를 보냅니다(`sendDetectModel`).
- 사이드카는 각 워커가 샘플 사이에 자기 검출기의 모델을 바꿉니다. 모델 폴더는 사이드카 실행 파일 옆 `models/`의 `yolo11n_320x160_int8_ncnn`, `yolo11n_320x160_fp16_ncnn`, `yolo11n_320x160_ncnn`(FP32)입니다.
- 버전을 올렸으므로 설치 도구로 다시 설치해야 설정 목록에 보입니다(0.1.92와 같은 이유).
- 차에서 확인: 설정을 바꾸면 사이드카 로그에 `model: <int8|fp16|fp32> requested`와 `worker rear/side: model .../yolo11n_320x160_...`가 찍히는지, 그 뒤 추론 시간(infer)이 어떻게 바뀌는지 봅니다. 모델 파일을 못 읽으면 `model not changed`가 찍히고 이전 모델을 계속 씁니다.

## 0.1.96: 상태 화면에 디코더와 모델 (사이드카가 보낸 값)

- 상태 화면의 새 행 "Decoder, model": 사이드카 상태 줄의 13번(디코더)과 14번(모델) 필드를 보여 줍니다. 예: `asked GPU, in use GPU/GPU, GPU ok, FFmpeg ok  |  asked fp16, loaded fp16/fp16`.
- 행이 11개가 되어서 행 간격을 28 px로 줄였습니다(10개 이하면 30 px 그대로).
- 사이드카 0.1.61 이상이 필요합니다. 이전 사이드카에서는 "sidecar too old"가 나옵니다.


## 0.1.97: 로그 페이지 색 구분

- 사이드카 로그 줄을 색으로 나눕니다. `WARN,`이 있는 줄은 빨간색(`#ff3b30`), 소프트웨어(FFmpeg) 디코더의 분석 줄(`FFmpeg analysis`)은 노란색(`#ffd60a`), 그 밖의 줄은 기존 글자색입니다.
- WARN 줄이 FFmpeg 줄이면 빨간색이 우선합니다.
- 줄이 길어 여러 행으로 나뉘면 모든 행이 같은 색입니다.
- 색 기준은 `logColor()`에 있습니다. 사이드카 로그 형식을 바꾸면 이 함수도 같이 봐야 합니다.

## 0.1.98: (차에 올리지 않은 시험판, 0.1.99에서 되돌림)

- 차가 `NOT_PLAYING`을 보내면 경고가 아직 1일 때 경고음을 다시 요청하던 동작을 넣었지만, 원인이 아니었습니다. 0.1.99에서 제거했습니다.

## 0.1.99: 경고음 정지를 경고 0이 1초 이어질 때만

- 원인: 사이드카의 `warn`은 검출 뒤 1초(`kHitHoldS`)만 1로 유지됩니다. 검출이 끊기는 간격이 1초를 넘으면 `warn`이 0이 되고, 앱은 바로 `stopGong`을 보냈습니다. 다음 검출에서 다시 `requestGong`이 나갔습니다. 그래서 깜박이를 켜면 "요청, 정지, 요청, 정지"가 반복되었습니다.
- 고침: 경고가 1이 되면 바로 울리고(`requestGong`), 0이 되면 `GONG_STOP_HOLD_MS`(1000 ms) 뒤에 `stopGong`을 보냅니다. 그 안에 경고가 다시 1이 되면 정지 예약을 취소하고 계속 울립니다. 소켓이 끊기면 바로 정지합니다.
- 확인할 것(차): 깜박이를 켠 동안 `requestGong`과 `stopGong`이 짧게 반복되지 않는지, 경고가 실제로 끝났을 때 1초 뒤에 멈추는지.

## 0.1.100: 사이드카 이벤트 소켓이 끊겨도 경고음을 바로 끄지 않음

- 원인: 사이드카는 이벤트 클라이언트가 느려서 보내기가 밀리면 그 소켓을 끊습니다(`event_send`). 앱은 소켓이 끊기면 `sidecarWarn`을 0으로 보고 바로 `stopGong`을 보냈습니다. 그래서 경고 중에도 소리가 멈췄습니다.
- 고침: 소켓이 끊겨도 경고음은 유지합니다. 재접속해서 받은 상태 줄이 판단합니다. 상태 줄이 3초(`SOCKET_LOST_STOP_MS`) 동안 오지 않을 때만 정지합니다.
- 앱 로그 파일에 `sidecar event socket connected`, `sidecar event socket closed (warn N)`, `no sidecar status for 3000 ms: gong stopped`가 남습니다.
- 확인할 것(차): 끊김 로그가 찍힐 때 경고음이 이어지는지, 재접속 뒤 상태가 맞게 돌아오는지. 끊김이 잦으면 사이드카 쪽(클라이언트를 끊는 기준)도 봐야 합니다.

## 0.1.101: 로그를 별도 소켓(log.sock)으로 받음

- 원인: 상태와 로그가 같은 이벤트 소켓(event.sock)으로 나갔습니다. 로그가 많이 쌓이면 소켓이 밀리고, 사이드카가 그 클라이언트를 끊었습니다(0.1.100 참고). 그러면 상태 수신도 같이 끊겼습니다.
- 고침: 사이드카 0.1.71에서 채널을 둘로 나눴습니다. event.sock은 상태 줄만, log.sock은 로그 줄만 보냅니다. 각 채널은 클라이언트 목록과 잠금을 따로 가집니다.
- 앱: 상태는 event.sock, 로그는 log.sock(`connectLog`)에서 받습니다. 로그 소켓이 끊겨도 상태와 경고음에는 영향이 없습니다.
- 사이드카 쪽 변경: `lane-camera-sidecar.socket`에 `log.sock`이 추가되었습니다. systemd 소켓 파일이 바뀌므로 설치 때 함께 올라가야 합니다.
- 사이드카는 클라이언트를 끊을 때 이유를 stderr에 남깁니다(`event channel N: client dropped (...)`). 끊김이 어느 채널에서 나는지 차에서 확인할 수 있습니다.

## 0.1.102: 로그 소켓에 다시 연결할 때 로그가 두 번 쌓이지 않음

- log.sock에 연결할 때마다 사이드카가 최근 200줄을 보낸다. 전에는 목록을 비우지 않아서, 다시 연결할 때마다 같은 줄이 또 쌓였다. 이제 연결 시점에 목록을 비운다.
- Log 페이지 주석을 실제 동작(log.sock 푸시)에 맞게 고쳤다.
- 검증: main.js 문법 검사 (node). 차에서는 log.sock을 끊었다 다시 붙였을 때 Log 페이지 줄이 중복되지 않는지 본다.

## 0.1.103: 워밍이 꺼지면 스탑 공을 항상 보냄

- 워밍 0이 GONG_STOP_HOLD_MS(1초) 이어지면 gongPlaying 플래그와 관계없이 stopGong을 보낸다. 플래그가 true로 남아 있으면 이후 워밍에도 requestGong이 나가지 않았다 (차 화면: 마지막 요청이 requestGong, 스탑 없음, 이후 소리 없음).
- 로그에 "warning off: stopGong sent"를 남긴다.
- 검증: main.js 문법 검사 (node). 차에서 워밍 후 스탑이 나가는지, 다음 워밍에 소리가 나는지 본다. 깜박이가 켜진 동안 차가 소리를 억제하는지는 별도 확인이 필요하다.

## 0.1.104: 경고 플래그와 1초 풀링으로 경고음을 낸다 (사용자 로직)

- 전역 warnFlag (시작 0). 사이드카 상태의 warn 1이면 플래그를 1로 세팅하고 requestGong을 보낸 뒤 1초 풀링(gongPoll)을 올린다. 풀링은 플래그가 1인 동안 requestGong을 계속 보낸다. 플래그가 0이 되어도 풀링은 멈추지 않는다.
- 블라인드 스팟 요청(사이드카 set 줄의 side)이 none에서 방향으로 바뀌면 플래그를 0으로 초기화한다. 사이드카 상태는 바뀔 때만 오므로, 요청이 있을 때마다 초기화하면 warn 1이 이어져도 플래그가 0에 머문다.
- 요청이 none인 상태가 BLIND_STOP_MS(3초) 이어지면 풀링을 멈추고 stopGong을 무조건 보내고 플래그를 0으로 바꾼다. 사이드카 warn이 멈춰 1로 남아도 깜박이를 끄면 이 경로로 경고음이 멈춘다.
- 0.1.99 ~ 0.1.103의 정지 유예(GONG_STOP_HOLD_MS), 소켓 끊김 정지(SOCKET_LOST_STOP_MS), gongPlaying 플래그는 없앴다. 소켓이 끊겨도 플래그는 그대로이고, 정지는 블라인드 스팟 요청이 끊길 때만 나간다.
- 확인할 것: 차에서 requestGong을 1초마다 보내면 소리가 끊기거나 다시 시작되는지. 차 로그 "blind spot request off for 3000 ms: stopGong sent"가 나오는지.
- 검증: main.js 문법 검사 (node --check).

## 0.1.105: 모든 requestGong을 주행 로그에 남긴다

- gongRequest마다 "requestGong #N CWA INTERMITTENT (warn flag 1)"을 주행 로그(fileLog)에 쓴다. 풀링 재요청이 차에서 소리를 재시작시키는지 로그의 시각 간격으로 확인한다.
- 번호(gongReqN)는 앱이 켜진 뒤 누적된다.
- 검증: main.js 문법 검사 (node --check).

## 0.1.106: 깜박이를 끄면 즉시 스탑 공과 플래그 초기화

- 블라인드 스팟 요청이 방향에서 none으로 바뀌면(깜박이 꺼짐) 바로 blindSpotStopped를 부른다: 풀링을 멈추고, stopGong을 보내고, warnFlag를 0으로 한다. 3초 타이머(BLIND_STOP_MS)는 없앴다.
- 짧은 깜박이는 사이드카 요청을 3초(TURN_HOLD_MS) 유지한 뒤 none이 되므로, 그 시점이 깜박이 꺼짐이다.
- 앱이 켜진 직후에는 요청이 없었으므로 stopGong을 보내지 않는다.
- 검증: main.js 문법 검사 (node --check).

## 0.1.107: 깜박이가 꺼진 뒤의 늦은 warn 1은 무시한다

- 사이드카 warn은 마지막 분석 뒤 1초 동안 1로 남는다. 깜박이를 끈 직후 그 1초 안에 warn 1 줄이 오면 플래그가 다시 1이 되어 풀링이 다음 깜박이까지 계속 돌았다.
- 고침: 상태 줄의 warn은 블라인드 스팟 요청(sentSide)이 none이 아니고 null도 아닐 때만 반영한다.
- 검증: main.js 문법 검사 (node --check).

## 0.1.108: 추론 엔진 설정 (inferenceEngine)

- 설정 "Inference engine"(기본 ncnn, 선택지 ncnn / OpenVINO)을 추가했다. 값이 바뀌거나 10초마다 사이드카에 `engine <값>` 줄을 보낸다(sendInferenceEngine, 1초 간격 타이머에서 호출).
- OpenVINO를 고르면 사이드카가 거부한다(0.1.77 사이드카는 OpenVINO가 없다). 거부된 명령은 사이드카 로그에만 남는다. 앱은 응답을 읽지 않는다.
- 검증: main.js 문법 검사(node --check), app.json 파싱 확인.

## 0.1.109: 시작이 안 되던 문제 (0.1.104 편집에서 빠진 것)

- 0.1.104 편집 때 화면 글자 함수 다섯 개(sidecarText, cameraText, analysisText, decModelText, sidecarInputText)와 LOG_KEEP 상수가 같이 지워졌다. 화면을 그릴 때마다 ReferenceError가 나서 앱 화면이 비었고, 사이드카 로그 줄이 올 때마다 예외가 났다.
- 고침: 다섯 함수와 LOG_KEEP(400)을 0.1.102에서 그대로 되살렸다. 필요 없어진 gong 정지 함수(updateGong, cancelGongStop)는 되살리지 않았다.
- warnFlag와 gongPoll 선언을 sendSidecar() 앞으로 옮겼다.
- 검증: eslint 8 (no-undef, no-use-before-define)로 0.1.109 파일에서 문제 0건. 0.1.102에서는 이 규칙으로 4건(의도한 정리에 따른 것)이 있었다. 사이드카 모의 소켓(상태 줄, 로그 줄)을 8초 붙여 실행했을 때 예외 없이 돌았다.
- 확인 안 됨: 깜박이가 켜진 상태의 gong 경로(모의 실행에서는 깜박이 요청이 없어 0.1.107 필터에 막힘), 차에서의 실제 화면.

## 0.1.110: 깜박이가 켜져 있는 동안 경고음이 계속 나게 함

- 원인(0.1.104~0.1.109): 풀링이 warnFlag가 1일 때만 requestGong을 보냈다. 사이드카 warn은 검출이 끊기면 0이 되므로, 차에서 경고음은 마지막 요청 뒤 몇 초만 울리고 멈췄다. 모의 실행에서 warn이 5~7초, 8초 이후 0인 동안 요청이 없었고, 깜박이는 20초까지 켜져 있었다.
- 고침: warn이 0에서 1로 올라갈 때 gongLatched를 1로 둔다. 풀링은 gongLatched가 1인 동안 1초마다 requestGong을 보낸다. warn이 0이 되어도 멈추지 않는다. 정지(깜박이가 꺼짐, blindSpotStopped)에서만 gongLatched를 0으로 하고 stopGong을 보낸다.
- 검증: eslint(no-undef, no-use-before-define), 모의 실행(sim3: 깜박이 1~20초, warn 2~5초와 7~8초에만 1).


## 0.1.111: 검출 런타임 선택 (ncnn INT8 / OpenVINO FP32 / OpenVINO INT8)

- 설정 `detectRuntime` 하나로 엔진과 모델을 고른다: `ncnn-int8`(기본), `ov-fp32`, `ov-int8`. 바뀌면 바로 보내고, 10초마다 한 번 더 보낸다. 예전 설정 `detectModel`과 `inferenceEngine`은 없앴다.
- 사이드카(0.1.80)가 OpenVINO를 지원하지 않는 빌드면 OpenVINO 선택은 거절되고, 상태 줄 "Decoder, model"에 요청과 실제 로드 상태가 보인다.
- 확인 안 됨: 차에서의 실제 전환, OpenVINO 빌드가 차에 실린 뒤의 동작.

## 0.1.112: 경고음은 sidecar warn이 1일 때만 요청한다
- 원인: 0.1.110에서 깜박이가 켜져 있는 동안 warn이 0이어도 1초마다 requestGong을 보내도록(래치) 했다. 그래서 warn이 0인데도 경고음이 계속 났다.
- 고침: 1초 주기 확인은 그대로 두고, warn 플래그가 1일 때만 requestGong을 보낸다. warn이 0이면 아무것도 보내지 않는다. gongLatched 변수는 없앴다. 깜박이를 끄면 기존처럼 stopGong을 보낸다.
- 확인 안 됨: 차에서의 경고음 동작(warn이 잠깐 0이 될 때 소리가 끊기는 모양), 0.1.110에서 고치려던 "몇 초만 울리고 멈춤" 문제가 다시 생기는지.

## 0.1.113: 런타임은 바뀔 때만 보낸다 (10초 재전송 제거)
- 변경: sendDetectRuntime()은 detectRuntime 값이 지난번 보낸 값과 다를 때만 `runtime\t<key>`를 보낸다. 10초마다 다시 보내던 것을 없앴다.
- 이유: 사이드카가 받은 선택을 로컬 파일(lane_camera_sidecar_runtime.conf)에 저장해 두므로, 재시작 때 UI가 다시 보낼 필요가 없다.
- 사이드카(0.1.81): set_runtime_choice가 성공하면 `runtime=<key>`를 임시 파일 → fsync → rename으로 저장하고, 시작할 때 workers가 돌기 전에 복원한다. `--runtime-file`로 경로를 바꿀 수 있다.
- 확인 안 됨: 차에서 UI 재시작 후 사이드카가 저장된 런타임을 그대로 쓰는지.

## 0.1.114: 설정에 모델 초기화(clearModel) 추가
- 추가: 설정 "Clear the saved detection model". 켜면 detectRuntime을 ncnn INT8로 되돌리고, 사이드카에 `runtime_clear`를 보내 저장된 런타임 파일을 지운다. 설정은 켜진 뒤 바로 꺼진다(resetStatus와 같은 방식).
- 확인 안 됨: 차에서 초기화 후 사이드카가 ncnn INT8로 시작하는지.
- 알려진 문제(원인 미확인): 깜박이가 켜져 있는데 경고음이 약 5초만 울리고 멈춘다는 보고가 있다. 이 버전에서 경고 로직은 바꾸지 않았다. drive_log.txt의 requestGong 기록과 사이드카 warn 값을 확인해야 한다.

## 0.1.115: 경고음 호출마다 시간 로그
- 변경: sendGong이 모든 gong 호출(requestGong, stopGong, 테스트 포함)을 drive_log.txt에 시각(ms)과 함께 `gong SEND <method> (<label>) at <시각>`으로 찍고, 결과를 `gong ACCEPTED` 또는 `gong REFUSED`와 응답까지 걸린 ms로 찍는다.
- 목적: 차에서 소리가 5초쯤 뒤에 멈추는 원인을 호출 시각과 응답으로 맞춰 보기 위함.
- 상태 화면: `Last gong` 줄에 마지막 호출 시각, 종류, 결과와 응답까지 걸린 ms를 함께 보인다.

## 0.1.116: 경고음은 깜박이를 따른다 (차선 검사로 끊기지 않음)
- 원인: sidecarSide()는 인접 차선 확률이 ADJ_LANE_MIN(0.4) 아래이거나 대향 차선이면 'none'을 돌려준다. 깜박이가 켜져 있어도 'none'이 되면 sendSidecar가 blindSpotStopped()를 불러 stopGong을 보내고 warnFlag를 0으로 만들었다. 그래서 사이드카 warn 1이 계속 와도 경고음이 약 5초 뒤 멈추고, 요청 시각도 더 이상 바뀌지 않았다.
- 고침: onSidecarLine의 warn 조건은 깜박이(turnShown)만 본다. blindSpotStopped는 깜박이가 꺼졌을 때만 부른다. 사이드카로 보내는 side 값(차선 검사 결과)은 그대로다.
- 확인 안 됨: 차에서 깜박이가 켜진 동안 warn 1이 이어질 때 소리가 계속 나는지.

## 0.1.117: 1초 재요청 타이머가 warnFlag 초기화로 멈추지 않게
- 원인(코드 검토): sendSidecar가 차선 검사 결과가 none에서 side로 바뀔 때 warnFlag를 0으로 만든다. 이때 1초 타이머(gongPoll)는 그대로 돈다. 그러나 onSidecarLine은 warn 0→1 전이에서만 타이머를 시작했고, 사이드카 warn이 계속 1이면 전이가 없어서 gongTick이 warnFlag 0을 보고 재요청을 멈춘 채 복구되지 않았다.
- 고침: warn 1이 오면 warnFlag가 0이면 1로 올리고 requestGong을 보내며, 타이머가 없으면 시작한다. 타이머가 살아 있으면 그대로 둔다.
- 확인 안 됨: 실차 동작. 이 수정은 코드 검토로 찾은 경로이며, 실차 로그로는 아직 확인하지 않았다.

## 0.1.118: 경고음 규칙을 한 줄로 단순화
- 규칙: 깜박이가 켜져 있으면 1초마다 사이드카 warn을 본다. warn 1이면 requestGong, 아니면 stopGong(한 번). 깜박이가 꺼지면 stopGong(한 번)을 보내고 끝.
- 구현: 1초 타이머 하나(gongOn 플래그로 stopGong을 중복 없이 보냄). warnFlag, gongPoll, gongTick, blindSpotStopped, 0→1 전이 처리는 없앴다. 0.1.104~0.1.117의 복잡한 경로가 모두 사라진다.
- 확인 안 됨: 실차 동작. 로그는 `gong off: blinker ..., warn ..., stopGong sent`와 0.1.115의 `gong SEND`로 확인한다.

## 0.1.119: 경고음 조건을 검출 신호로 통일
- 검출 신호 = sidecarSide()가 'none'이 아닌 것. 깜박이, 차선(설정으로 켜졌을 때), 속도(설정으로 켜졌을 때) 조건을 모두 반영한 값이다. 차선/속도 검사를 끄면 깜박이만 본다.
- 규칙: 검출 신호가 켜져 있으면 1초마다 warn을 본다. warn 1이면 requestGong, 아니면 stopGong. 검출 신호가 꺼지면 stopGong(한 번).
- 화면 Lane Warning의 warn 표시도 같은 기준이다.

## 0.1.120: 로그 지우기 버튼
- 추가: 하단 버튼 "Clear log"(BTN_CLEAR_LOG). 화면의 로그(사이드카 로그 줄과 이벤트 목록)를 비우고 스크롤을 맨 위로 돌린다. 파일 로그(drive_log.txt, lane_change_alert.log)는 지우지 않는다.
- 확인 안 됨: 차 화면에서 버튼 3개가 한 줄에 들어가는지(레이아웃).

## 0.1.121: 경고음 규칙의 입력을 로그에 남김 (진단)
- 추가: 1초 규칙의 입력(검출 신호, warn, warnSound 설정, 깜박이, 사이드카 상태 수신 여부)이 바뀔 때마다 drive_log.txt에 `gong rule: ...`을 찍는다.
- 목적: requestGong이 안 나갈 때 어느 조건이 빠졌는지 확인하기 위함.


## 0.1.122: 경고음 판단과 상태를 로그에 전부 남김 (진단)

- 1초마다의 경고음 판단을 한 줄씩 기록 (`gong tick: request|stop|idle | 규칙 입력 | gongOn | 차선 확률 L/R | 속도 | 사이드카 상태 나이`).
- 경고음 규칙 입력이 바뀔 때만 `gong rule:` 기록 (0.1.121과 같음).
- 깜박이 변화 `blinker A -> B`, 사이드카 설정 `sidecar set 1 left (turn ..., speed ..., gate ...)` (바뀔 때만).
- 사이드카 상태 줄은 상태, 수신, 단계, 경고 값이 바뀔 때 전체 줄을 기록 (`sidecar status: ...`).
- 이벤트 소켓과 로그 소켓의 오류를 기록 (`socket error: ...`).
- `warnSound` 꺼짐으로 requestGong을 건너뛸 때 `requestGong skipped: warnSound is off` 기록.
- 기존 기록 (`requestGong #N`, `gong SEND/ACCEPTED/REFUSED`, `gong status`, `gong off`) 유지.
- 로그 파일 512 KB 회전 기준: 1초 판단 줄 때문에 약 1시간분이 현재 파일과 .1에 남는다.

## 0.1.123: 워닝 1은 길이와 상관없이 1초 동안 울림 (래치)

- 사이드카 상태 줄의 warn이 1로 들어오면 1초 래치를 건다 (`warnLatchUntil`, `WARN_LATCH_MS` = 1000). 펄스가 0.1초든 0.3초든 한 번 들어오면 최소 1초 울린다.
- 1초마다의 판단: 검출 신호가 켜져 있고 (현재 warn 1 또는 래치 안)이면 requestGong, 아니면 stopGong.
- 래치는 검출 신호가 꺼진 틱에서 지운다. 검출이 꺼진 상태의 warn 1은 요청하지 않는다.
- 검출 신호는 기존 `detectionOn()` (차선, 속도, 깜박이 조건을 설정대로 합친 값)을 그대로 쓴다.
- `gong tick` 줄 끝에 `latch N ms`를 추가해 래치가 남은 시간을 로그로 본다.
- 시뮬레이션은 1초 단위 입력만 검증한다. 0.3초 펄스는 차에서 로그(`latch`, `requestGong`)로 확인한다.

## 0.1.124: 모든 이벤트를 /tmp 트레이스 파일에 기록

- 새 파일 `/tmp/lane_change_alert_trace.log` (차 안 /tmp, 8 MB에서 `.1`로 회전). 기존 `lane_change_alert.log`와 별도.
- 기록하는 것: 모든 `fileLog` 줄(`LOG`), 사이드카 두 소켓의 모든 줄(`SIDE`, 상태와 로그), 사이드카로 보낸 모든 명령(`CMD`), 레버 원시값과 판독(`LEVER`, 200 ms마다), 차선 존재 확률 판독(`LANE`), 속도 원시 이벤트(`SPEED`), 설정 변경(`SETTING`), 버튼 누름(`CLICK`).
- 각 줄은 `시각(UTC) 태그 내용` 형식이다.
- `/tmp`는 차 재부팅 시 지워질 수 있다. 로그를 받은 뒤 확인한다.

## 0.1.126: 사이드카 명령 연결을 하나로 유지 (주기 재전송 없음)

- 원인: 명령마다 새 연결을 열었다. 새 방식의 사이드카는 연결이 끝나면 앱이 떠난 것으로 보므로 명령마다 연결하면 안 된다.
- 변경: `cmd.sock` 연결을 하나 열어 유지한다. 값이 바뀔 때만 `set`, `speed`를 보낸다. 주기적으로 다시 보내지 않는다.
- 변경: `set`, `speed`, `fps`, `tz`, `decoder`, `runtime`은 마지막 값을 기억했다가 재연결 때 다시 보낸다. `runtime_clear`는 기억하지 않는다.
- 변경: 연결이 끊기면 1초마다 재연결만 시도한다. 끊긴 동안 보낸 줄은 최대 50개까지 대기한다.
- 트레이스: 연결과 끊김은 `CMD connected` / `CMD disconnected` 줄로 남는다.
- 사이드카 0.1.85와 함께 써야 한다.

## 0.1.127: fps/decoder는 바뀔 때만 전송, 기본 런타임 OV INT8

- 변경: `fps`, `decoder`를 10초마다 다시 보내지 않고 값이 바뀔 때만 보낸다. 재연결 때는 마지막 값이 자동으로 다시 나간다.
- 변경: 설정 기본값 `detectRuntime`을 `ov-int8`로 바꿨다(`app.json`). 런타임 fallback과 모델 초기화 때도 `ov-int8`을 쓴다.

## 0.1.128: 버전 올림 (사이드카 0.1.91과 함께 배포)

- 변경 없음(앱 코드는 0.1.127과 같다). 사이드카 0.1.91의 상태 줄 갱신과 맞춰 올렸다.

## 0.1.129: 검출 쪽이 바뀌면 경보 래치를 푼다

- 원인: 오른쪽 경보를 끄고 바로 왼쪽을 켜면, 오른쪽에서 받은 warn 래치(1초)가 남아 왼쪽 검출이 없어도 울렸다.
- 변경: 검출 쪽(`sidecarSide()`)이 바뀌면 래치를 지운다(`main.js`). 사이드카 0.1.94와 함께 쓴다.

## 0.1.136: 버전 올림 (코드 변경 없음)

- d8689b4 소스를 그대로 되돌린 뒤 버전만 올렸습니다. 소스 동작은 0.1.135와 같습니다.
- `app.json` version 0.1.136.
- 차에서 확인하지 않았습니다. 커밋은 아직 하지 않았습니다.

## 0.1.130: 로그 색 변경

- 변경: 좌/우(side) WARN 줄은 빨간색, 후방(rear) WARN 줄은 노란색으로 표시한다(`main.js` `logColor`).
- 변경: FFmpeg 분석 줄은 노란색이 아니라 기본 글자색(흰색)으로 표시한다.

## 0.1.131: 로그 색이 안 나오는 원인 확인, 버전 올림

- 확인: `logColor()`는 샘플 줄(rear WARN 노랑, side WARN 빨강, FFmpeg 기본색)로 맞게 동작한다. 0.1.130이 차에 적용되지 않으면 색이 보이지 않으므로, 차에서 앱 버전을 확인한다.
- 변경: 버전만 올렸다(사이드카 0.1.95와 함께 커밋).


## 0.1.133

- 공용 런타임 변경(0.6.89 등)을 되돌렸습니다. 내용은 0.6.88과 같고, 스토어가 이미 올라간 버전을 업그레이드로 받도록 버전만 올렸습니다.

## 0.1.134

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.1.135

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.1.145: 설정 항목 이름을 라이드에니와 맞춤

- 설정의 "개발자에게 로그 보내기" 항목 이름을 "Send logs to the developer (On sends, then Off; the code shows on the Log page)"로 바꿨습니다 (라이드에니의 버튼 이름과 같은 말).
- 앱 `APP_VERSION`은 0.1.145입니다.

## 0.1.144: 개발자 로그를 UI 앱이 보냅니다 (인터넷과 DNS는 라이드에니 방식)

- `app.json`에 `"internet": true`를 넣었습니다. 빌드가 `mguInternet`을 넣고, 설치 도구가 앱을 uplink 허용 목록에 넣습니다 (`traffic_guidance`와 같은 방식).
- `dev_log.js`: 보고서 만들기, 가리기, `POST {서버}/v1/report` (헤더 `X-Api-Token`), 응답 해석. 라이드에니와 같은 요청과 같은 응답(200+id, 410 closed, 429 busy, 그 밖 failed)입니다.
- DNS: uplink 임대 파일 `/run/mgu-uplink/lease.json`의 `dns` 서버로 조회합니다 (`traffic_guidance`의 `httpsGet`과 같은 방식, 라이드에니 데몬의 `uplinkLookup`과 같은 파일). 임대가 없으면 시스템 리졸버입니다.
- 흐름: 설정의 "Send the log to the developer"를 On으로 바꾸면 데몬에 요청하고, 데몬이 최근 로그를 돌려주면 이 앱이 Log 줄과 함께 보고서를 보냅니다. 응답 코드 또는 이유(closed, busy, failed, offline)를 Log 페이지에 씁니다.
- 서버와 토큰: `main.js`의 `LOG_SERVER`, `LOG_TOKEN` (라이드에니 `library.js`의 BUILT_IN과 같은 값). 토큰이 앱 코드에 들어갑니다.
- 시뮬레이션 `test/sim_report.js` (21개 점검, 가짜 릴레이 상대).

## 0.1.143: 개발자 로그 보내기

- 설정에 "Send the log to the developer" 원샷 항목을 추가했습니다. On으로 바꾸면 데몬에 보내고 Off로 되돌립니다 (`clearModel`과 같은 방식).
- 데몬이 최근 로그와 사이드카 상태를 가리고(토큰, 쿠키, 이메일, URL은 호스트만), 라이드에니와 같은 서버로 `POST /v1/report`를 보냅니다. 응답의 코드를 Log 페이지에 보여줍니다. 실패하면 이유(closed, busy, failed, offline, off)를 보여줍니다.
- 보고서에는 이 앱의 최근 로그(화면 Log 페이지의 줄, 최대 400줄)가 함께 갑니다. 앱의 `APP_VERSION`은 0.1.143입니다.

## 0.1.142: 데몬 설정 우선

- 연결할 때 보내는 스냅샷으로 데몬의 저장된 설정을 덮어쓰지 않습니다. 데몬이 돌려보내는 `settings`를 받아 화면에 반영하고, 그 반영은 다시 데몬으로 보내지 않습니다.
- 설정 변경은 `set`으로 한 항목씩 보냅니다.
- 종단 점검 `test/sim_ui_daemon_e2e.js`에 재연결 후 데몬 설정이 유지되는 점검을 추가했습니다.

## 0.1.141: 디코더 선택 설정 제거 (H/W GPU만 사용)

- 설정 "H/W GPU decoder (Off: software FFmpeg)"를 없앴습니다. `app.json`의 설정 목록과 `main.js`의 설정 키(`hwDecoder`)에서 뺐습니다.
- 디코더는 항상 GPU(Intel Media SDK)입니다. 데몬(`lane-control` 0.1.23)과 사이드카(0.1.109)의 기본값도 GPU입니다.
- 테스트 스모크에서도 `hwDecoder`를 뺐습니다.

## 0.1.140: 킷 버전 맞춤 (lane-control 0.1.22, lane-camera-sidecar 0.1.108)

- 이 앱이 쓰는 킷이 바뀌었습니다. 앱 코드는 그대로입니다.
  - `kit/lane-control`: 데몬을 jap-node22(Node 22)로 실행하고, 차량용 addon을 Docker에서 빌드하는 `build.sh`를 만들었습니다. 0.1.22.
  - `kit/lane-camera-sidecar`: `YoloPairWorker::request_stop()`(워커 정지 요청)을 추가했습니다. 사이드카의 동작은 그대로입니다. 0.1.108.
- 차량용 addon(`build/lane_native.node`)은 WSL에서 `build.sh`로 만들어 커밋해야 합니다. 이 절의 버전은 그 빌드를 기다리지 않고 올렸습니다.

## 0.1.139: 데몬 소켓 경로를 /run/lane-control/ui.sock으로
- 데몬의 UI 소켓이 `/run/lane-control/ui.sock`입니다 (rideani-d와 같은 RuntimeDirectory 방식). 코드 다른 변경 없음.

## 0.1.138: 차량 신호를 읽지 않고 데몬 상태를 그림
- UI 앱은 차량 신호를 구독하지 않고, 사이드카 소켓에 직접 연결하지도 않습니다. 데몬 (kit/lane-control)과의 유닉스 소켓 (`/dev/shm/lane-control/ui.sock`, `daemon_link.js`) 하나만 씁니다.
- 연결되면 설정 전체를 `snapshot`으로 보내고, 설정이 바뀔 때마다 `set`으로 한 항목씩 보냅니다. 소켓이 끊기면 재시도하고, 끊긴 동안에는 보내지 않습니다 (복귀 때 snapshot이 전부 다시 보냄).
- Status 화면: 데몬 연결, 검사 (receive), 턴 방향, 속도, 사이드카 상태, 분석, 디코더와 모델, AVI link (상태와 오류), gong 통계와 사유, 자동차 gong 상태.
- Log 화면: 데몬의 log 줄 (최대 400줄, 최신이 위). Clear log는 화면의 줄만 지웁니다.
- Lane Warning 화면: 데몬 상태의 `lever`와 `lanes`로 그림.
- 빠진 것: Test gong 버튼, 드라이브 로그, Live 페이지들, 진단 신호 목록, 사이드카 직접 제어 (데몬이 함).
- `app.json`: signals는 비움. 버튼은 Clear log, Settings.
- 테스트: `test/sim_daemon_link.js` (소켓 연결 끊김, 재시도, 송신 제한). 스모크 테스트 (`test/smoke_ui.js`, 가짜 MGU 모듈과 가짜 데몬 소켓)에서 상태 표시, snapshot과 set 전송, Log와 Lane Warning 그리기를 확인. 통과.
- 확인되지 않음: MGU 런타임에서의 실제 화면 (렌더러 API는 기존 코드 그대로 씀), `daemon_link.js`가 앱 패키지에 들어가는지, 데몬을 `/dev/shm/lane-control/ui.sock`로 띄우는 시작 방법 (systemd는 건드리지 않기로 해서 미정).

## 0.1.137
- 상태 화면의 카메라 행을 AVI 연결 상태로 바꿨습니다 (na, err, wait, ok, lost).
- 드라이브 레코더 (mgu-driverec-rx) 상태 읽기 (`pollDrRx`)를 뺐습니다.
- 아직 UI는 사이드카에서 값을 읽습니다. 데몬의 `camera` 값으로 바꾸는 것은 UI 정리 때 합니다.
