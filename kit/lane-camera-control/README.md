# lane-camera-control

버전: 0.1.31
BUILT: 2026-12-18

## 목적
차량 통신과 경고음 판단을 Node 데몬으로 옮깁니다. 카메라 입력, 디코딩, 추론은 `lane-camera-sidecar`(C++)가 그대로 맡습니다.

## 0.1.0 (이번 단계)
- `gong_rule.js`: 경고음 규칙만 있는 순수 로직. 앱 `lane_change_alert`의 규칙(턴 홀드 3 s, 차선 0.4, 속도/차선 게이트, 경고 래치 1 s, 1 s 주기)과 같은 결정을 냅니다.
- `config.json`: `GONG_LOCATION`, `GONG_IDENTIFIER`, `GONG_HANDLE`. 차에서 설정하는 값이며 현재 0, 0, 1입니다.
- `test/sim_gong_rule.js`: 9개 시나리오(A~I), 시각별 requestGong/stopGong 기대값을 규칙에서 직접 계산해 비교합니다.
- `lane_control.js` (0.1.1): 차 신호 구독과 판단 조립. `signals`와 `sidecar`를 밖에서 받습니다.
  - 구독: Vehicle2 `statusCarSpeed2`, Light `IndicatorSteeringColumn`, Lanes `LanesDetection`, 경고음 `IGPCommand`
  - 사이드카: `set\t<0|1>\t<side>`는 바뀔 때만, `speed\t<km/h>`는 0.5 s마다 보냅니다.
  - 사이드카 `status` 줄의 8번 필드(warn)로 경고 래치를 겁니다.
  - 경고음: `requestGong`(INTERMITTENT), `stopGong`을 같은 인자로 보냅니다.
- 아직 없음: 실제 SOME/IP 연결(`someip` 애드온 경로), 실제 사이드카 소켓 클라이언트(cmd.sock/event.sock), 프로세스 시작(systemd). 다음 버전에서 추가합니다.

## 0.1.2: 신호가 바뀔 때만 처리 (주기 폴링 없음)
- 200 ms 주기 루프를 없앴습니다. 차가 가만히 있으면 아무것도 깨어나지 않습니다 (idle 60 s, 깨어남 0회).
- 타이머는 필요할 때만 겁니다: 경고음 on 동안 1 s 반복, 래치 끝, 턴 홀드 끝, 속도 0.5 s 제한.
- 경고음 정지: 깜박이가 꺼지면 앱처럼 다음 1 s 틱을 기다리지 않고 바로 `stopGong`을 보냅니다.
- 경고 시작(0→1)은 바로 `requestGong`을 보냅니다.
- 속도는 바뀔 때 보내고, 0.5 s 안에 여러 번 바뀌면 마지막 값을 0.5 s 뒤에 한 번 보냅니다.
- 시뮬레이션 `test/sim_lane_control.js`: 시나리오 8개와 디코딩 5개, 깨어남 횟수 확인. 모두 통과.

## 0.1.3: 신호 목록은 앱 매니페스트에서 가져옴
- `app.json`: `apps/lane_change_alert/app.json`의 `signals` 중 네 개를 그대로 복사했습니다. Vehicle2(statusCarSpeed2), Light(IndicatorSteeringColumn), Lanes(LanesDetection), IGPCommand(requestGong, stopGong).
- 나머지 항목(AutoTime, Lifecycle, 진단용 LaneChange, Road, LaneBoundaries)은 가져오지 않았습니다. lane-control이 쓰지 않습니다.
- `test/sim_manifest.js`: 복사본이 원본과 같은지, 코드가 구독하는 신호가 모두 있는지 확인합니다. 통과.

## 0.1.4: N-API 애드온 (native/) 과 진입점 (index.js)
- `native/lane_native.cc`: N-API (C API). 내보내는 함수: `init({modelDir, engine})`, `setCheck(receive, side)`, `setSpeed(kmh|null)`, `setModel(dir, engine)`, `onWarn(fn)`, `stop()`.
- 워커 스레드의 warn은 스레드 안전 함수로 Node 메인 스레드에 전달됩니다. Node 메인 스레드는 기다리지 않습니다.
- `native/core.h`: 애드온이 호출하는 코어의 인터페이스. 모델은 `init`과 `setModel`에서만 로드합니다.
- `native/core_stub.cc`: 시뮬레이션용 스텁입니다. 차 빌드에는 쓰지 않습니다. 실제 코어(AVB 입력, 디코딩, 추론)는 `lane-camera-sidecar/src`의 코드를 옮겨서 같은 인터페이스로 구현합니다.
- 빌드: `native/`에서 `make` (dev VM의 Node 헤더 사용). 출력 `native/build/lane_native.node`는 저장소에 넣지 않습니다.
- `index.js`: 신호, 애드온, LaneControl을 잇습니다. 경로는 호출자가 넘깁니다.
- 시뮬레이션: `test/sim_native.js` (애드온 13개 확인), `test/sim_integration.js` (신호에서 경고음까지 전체 경로 4개 확인). 모두 통과.

## 0.1.5: UI 앱의 설정을 그대로 적용
- `settings.js`: 앱 `main.js`가 설정을 읽는 방식 그대로 (speedThreshold 단계 10~40, 아니면 15; gateLane 기본 켜짐; sampleFps 5/4/3/2, 아니면 3; hwDecoder 기본 켜짐; detectRuntime, 아니면 ov-int8; warnSound는 `=== true`; gongSound 비면 CWA). 하드코딩한 값은 없습니다.
- `index.js start({ settings, modelRoot })`: UI 앱의 설정 스냅샷이 없으면 시작하지 않습니다. 각 변경은 `change(key, raw)`로 들어와 바로 적용합니다.
  - speedThreshold, gateLane, warnSound, gongSound: 판단 규칙에 바로 반영
  - sampleFps, hwDecoder: 네이티브 `setOptions`
  - detectRuntime: 모델 로드 (`setModel`). 모델 경로는 `modelRoot` + `config.runtimes`
  - clearModel: 한 번만 기본 모델(ov-int8)로
  - resetStatus: 수락만 함 (상태 카운터는 UI 앱에 있음)
- 네이티브 `setOptions`와 코어 `set_options` 추가.
- `test/sim_settings.js`: 읽기 규칙 10개, 적용 13개 확인. 통과.
- 시뮬레이션 `sim_integration.js`, `sim_lane_control.js`, `sim_gong_rule.js`, `sim_native.js`, `sim_manifest.js`, `sim_signals_adapter.js` 모두 통과.
- `modelRoot`는 lane-camera-sidecar 구성요소의 설치 루트입니다. 근거 (소스):
  - `kit/lane-camera-sidecar/lane-camera-sidecar.service`: `ExecStart=/var/opt/lane-camera-sidecar/current/lane-camera-sidecar`. 설치 루트는 `/var/opt/lane-camera-sidecar/current`.
  - `src/main.cpp` (기본 모델 경로): 실행 파일 폴더 + `models/yolo11n_320x160_int8roi160_ncnn`. 그래서 모델은 `<루트>/models/<폴더>`에 있습니다.
  - `component.json` `files`: 모델 파일 경로가 `models/...`로 루트 기준입니다.
  - `src/yolo_worker.cpp` `set_model_root`: 모델 폴더 앞에 붙이는 경로가 `<루트>/models/`입니다. 런타임 폴더 이름은 `ov-int8` → `yolo11n_320x160_int8roi160_ov`, `ov-fp32` → `yolo11n_320x160_fp32_ov`.
- 그래서 `config.runtimes`의 `dir`은 `models/<폴더>`이고, `modelRoot`는 `/var/opt/lane-camera-sidecar/current`여야 합니다. 코드에는 이 경로를 넣지 않고 호출자가 넘깁니다.
- 남은 확인: UI 앱이 설정을 데몬에 넘기는 소켓 프로토콜 (아직 없음).

## 0.1.6: UI 앱과의 소켓 (차량 데이터는 데몬만 받음)
- UI 앱은 차량 신호를 받지 않습니다. 화면에 뿌릴 값은 데몬이 소켓으로 보냅니다. 데몬은 설정을 UI 앱에서 받습니다.
- `ui_link.js`: 유닉스 소켓, 한 줄에 JSON 하나.
  - 데몬 → UI: `{"t":"state","receive","side","speed","warn","gongOn"}` (바뀔 때만), `{"t":"log","text"}`, `{"t":"ack","what","ok","key"}`, `{"t":"error","text"}`
  - UI → 데몬: `{"t":"snapshot","settings":{...}}` (처음 한 번, 설정 전체), `{"t":"set","key","value"}` (바뀔 때마다)
  - 나중에 연결한 UI는 마지막 state를 먼저 받습니다.
- `daemon.js`: 소켓을 먼저 열고, UI의 설정 스냅샷을 받은 뒤에 판단과 네이티브를 시작합니다. 그 전의 변경은 거부합니다 (`ack ok:false`).
- 소켓 경로는 호출자가 넘깁니다 (코드에 경로를 넣지 않음).
- `test/sim_daemon.js`: 소켓으로 설정 전달, 상태와 로그 수신, 임계값 변경 반영, 변경 때만 상태 전송, 늦게 붙은 UI의 상태 수신 확인. 통과.
- 다음: `lane_change_alert` 앱에서 차량 신호 구독과 판단 로직을 빼고, 이 소켓 메시지로 화면만 그리도록 바꿉니다. 앱의 버전을 올려야 하고, 이 작업은 아직 하지 않았습니다.

## 0.1.7: 상태 화면의 데이터를 데몬이 받아서 처리하고 소켓으로 보냄
- 데몬이 받는 차량 신호 (`app.json`, 앱 매니페스트에서 복사): Vehicle2 속도, Light 방향지시등, Lanes (LaneChange, LanesDetection), IGPCommand (requestGong, stopGong, 상태 이벤트), Lifecycle 전원, LaneChangeInformation (laneChange), Road (LaneChangeFused), LaneBoundaries (LaneChange).
- `state` 메시지 (바뀔 때): `receive, side, speed, warn, gongOn` + `car` (신호 개수, 전원 텍스트, 마지막 gong 상태 이벤트) + `gong` (보냄/수락/거부 개수, 마지막 결과, 거부 사유, 걸린 ms) + `sidecar` (네이티브 상태 JSON).
- 네이티브: `onStatus(fn(jsonText))` 추가. 코어는 상태가 바뀔 때 JSON 텍스트를 넘깁니다. 스텁은 state, warn, recv, side, camera, analysis, decoder, model 키를 넣습니다 (camera, decoder, model 값은 스텁이라 실제가 아님).
- `gong` 호출은 즉시 보내고, 결과는 응답이 오면 상태에 반영합니다.
- 소켓 쪽 (`ui_link.js`): 백그라운드 UI가 읽지 않아도 데몬은 막히지 않습니다. 상태는 최신 것만, 로그는 500줄까지 (넘치면 가장 오래된 것부터 버리고 개수를 알림), 쓰기는 소켓이 받을 때만. UI를 끊지 않습니다.
- 테스트: `sim_status.js` (신호 개수, 전원, gong 통계와 거부 사유, 네이티브 상태 전달) 통과. `sim_backpressure.js` 통과 (읽지 않는 UI에서 4만 줄 전송, 힙 증가 60 MB 미만, 전달 + 버린 개수 = 보낸 개수).
- 아직 없음:
  - 실제 코어의 카메라, 디코더, 모델, 분석 값: 코어 구현 때 채움.
  - UI 앱: 차량 신호 구독과 판단 로직을 빼고, 이 소켓 상태로 화면만 그리기. 앱 버전 올림. 다음 작업.

## 0.1.63: 잠자는 동안 차량 구독을 해제하고, 깨면 다시 구독
- 잠자기(`sleep`, 또는 PrepareForSleep)가 오면 차량 구독(속도 폴링, 스태크, 차선, 차선 경계, 차선 변경 정보, 도로, 경고음 프록시)을 모두 해제합니다. 전원 모드 구독만 남습니다. 속도 폴링(2초마다 `getValue`)도 이때 멈춥니다.
- 해제 순서: 이벤트 콜백을 먼저 끊고(`signals_bridge.js`의 `release`가 콜백과 재전송 등록을 바로 지움), 그다음 감시(`watch`)의 `shutdown`과 프록시의 `shutdown`을 자식 프로세스(`signals_child.js`의 `release`)에서 부릅니다.
- 깨어나면(`on`, 또는 PrepareForSleep false) 차량 구독을 다시 만든 뒤 활성화합니다. 깨어나는 도중 다시 잠들면 만든 구독을 그 자리에서 해제합니다.
- 해제가 끝나지 않으면(바인딩에 `shutdown`이 없거나 실패) 그 핸들을 보관했다가 다음 구독 때 먼저 다시 해제를 시도하고, 로그에 남깁니다.
- 경고음 프록시(`gongP`)가 없는 동안의 경고음 요청은 보내지 않고 `REFUSED`로 기록합니다.
- `signals_child.js`는 `watch`의 결과(`res`)를 보관하고 `sid`를 돌려줍니다. 라이브러리 `res.shutdown()`은 내부에서 프록시 `shutdown`의 오류를 삼키므로, 실패는 `p.shutdown`이 없을 때만 보고됩니다.
- 해제가 끝나지 않은 핸들은 잠자기 때도 다시 해제를 시도합니다(구독 때만 하던 것을 넓혔습니다).
- `test/sim_release_cases.js` 신규: LaneControl 42개 확인 항목(잠자기와 깨우기 순서 10회 반복, 깨우는 도중 잠들기, 시작 도중 잠들기, 해제 실패와 예외의 재시도, 경고음 거절과 재개)과 실제 브리지 16개 확인 항목(콜백 즉시 차단, 자식의 shutdown, 재시작 뒤 재전송 없음, shutdown이 없는 바인딩의 실패 보고)을 확인합니다.
- `test/sim_car_release.js` 신규: 잠자기 시 해제, 전원 구독 유지, 해제 전 콜백 차단, 잠자는 중 경고음 거절, 구독 도중 잠들면 정리, 실패한 해제 재시도, 실제 브리지(자식 프로세스)의 핸들과 해제 동작을 확인합니다.
- 기존 시뮬레이션 기대값을 고쳤습니다: `sim_sleep`, `sim_sleep_cases`는 깨어날 때마다 차량 구독(속도, 스태크 두 개)이 다시 만들어지는 것을 기대합니다.
- 차에서 확인할 것: `p.shutdown`이 바인딩에 있는지(로그의 `binding has no shutdown`), 해제 뒤 차량의 SOME/IP 트래픽(구독 갱신, 폴링)이 실제로 줄고 절전으로 들어가는지.

## 0.1.62: 헤드유닛 전원 상태로 잠자기와 깨어남을 맞춤
- `lane_camera_control.js`: `powerStateDetailed`의 값을 `idrive7-apps`의 `kit/runtime/condition.js`와 같은 표로 나눕니다. `sleep`(9, 0, 7, 34, 47)이면 데몬의 잠자기(`onSleep`)를, `on`(60, 80, 90, 92, 99, 100)이면 깨어남(`onWake`)을 부릅니다. 8, 15, 50, 70은 무시합니다.
- 이 구독은 잠자기 상태에서도 막히지 않습니다(`active` 검사 없음). 깨어남 값이 통과해야 하기 때문입니다.
- `index.js`, `daemon.js`: `onPower` 콜백을 잇습니다. 잠자기 중복 호출은 기존 `asleep` 가드가 막습니다.
- 차에서 실제로 오는 값 순서(9 → 0 등)는 아직 확인하지 않았습니다. 로그의 `power` 값으로 확인이 필요합니다.

## 0.1.61: check 로그 줄을 없앰
- `lane_camera_control.js`: receive나 side가 바뀔 때 남기던 `check: receive on/off, side ..., speed ...` 줄을 지웠습니다. 실제 `setCheck` 호출은 그대로입니다.
- `test/sim_daemon.js`: 그 로그 줄을 기대하던 확인 항목을 지웠습니다.

## 0.1.60: 차선 종류가 1(갓길)이거나 4(내 방향 차선)일 때만 검사
- `lane_camera_control.js`: `decodeLane`이 `laneType`이 1 또는 4인지 `usable`로 돌려줍니다. 0, 2, 3, 255(무효)는 검사하지 않습니다.
- `gong_rule.js`: `setLanes`가 양쪽 `usable`을 받고, 쓸 수 없는 쪽은 검사하지 않습니다(`side()`가 `none`).
- 시뮬레이션: `laneType` 1, 4는 쓸 수 있고 0, 2, 3, 255는 쓸 수 없는지 확인하는 항목을 추가했습니다.

## 0.1.59: 검출 확률 기준을 0.25에서 0.5로 올림
- `native/core_real.cc`: 검출기 `conf`를 0.25에서 0.5로 바꿨습니다 (`open`, `open_shared`, `RuntimeDetector`, `DetectInferencer` 생성부 4곳). 검출 개수가 줄어 오판은 줄고 놓치는 차량은 늘 수 있습니다.
- 네이티브 변경이므로 WSL에서 `build.sh`로 다시 빌드해야 `lane_native.node`에 반영됩니다.

## 0.1.58: 검출이 멈추거나 쪽이 바뀌면 이전 경고를 쓰지 않음

- 증상: 오른쪽 깜박이로 경고가 울리는 중에 깜박이를 끄고 왼쪽을 켜면, 왼쪽에 차가 없어도 경고음이 계속 울렸습니다. 네이티브 경고(`Judge`)는 쌍(pair) 단위로 1초간 유지되고 쪽을 구분하지 않아서, 검출이 바뀌어도 경고가 꺼지지 않았습니다.
- 수정(`gong_rule.js`): 쪽이 바뀌면(깜박이 끔, 속도 부족으로 검출 중지, 반대쪽 깜박이) 경고를 끄고 래치도 지웁니다. 그때 네이티브 경고가 켜져 있었다면 그 경고는 다음 추론에 쓰지 않습니다. 네이티브 경고가 꺼진 뒤에 올라오는 새 경고부터 다시 씁니다.
- 잠자기 중 리셋(`resetWarn`)은 네이티브 경고 상태도 지웁니다.
- 네이티브 코드는 바꾸지 않았습니다. `lane_native.node`는 다시 빌드하지 않아도 됩니다.
- 한계: 쪽이 바뀐 뒤 네이티브 경고가 최대 1초 남아 있으면, 그동안 같은 쪽에서 새로 생긴 경고도 그 1초가 끝날 때까지 울리지 않습니다. 네이티브 `Judge`를 쪽별로 나누면 이 한계도 없어집니다.
- 시뮬레이션 `test/sim_warn_cases.js`, `test/sim_detection_off.js`의 기대값을 이 규칙에 맞췄습니다(5, 10, 11, 15, 19번). 20, 21, 22번을 추가했습니다.

## 0.1.57: 후방 추론, 후방 프레임 수신, 후방 디코더와 탐지기 끔

- 후방 추론이 의도대로 동작하지 않아서 후방 쪽 전부를 끕니다. `native/core_real.cc`에서 후방 화면(태그 9)은 받지 않고 건너뜁니다.
- 후방 엔진, 후방 워커, 후방 워커 스레드, 후방 디코더(`hw[0]`, `sw[0]`), 후방 탐지기(`detector[0]`)는 모두 주석 처리했습니다.
- 측면(태그 10) 디코더, 탐지기, 워커와 판단 로직은 그대로입니다. 측면 탐지기가 모델을 직접 읽습니다.
- 네이티브 소스가 바뀌었으므로 `build.sh`로 `lane_native.node`를 다시 빌드해 같은 커밋에 넣어야 합니다.

## 0.1.56: build.sh가 이전 빌드 결과를 먼저 지움

- `build.sh`에 `[0/4]` 단계를 추가했습니다. `make clean`으로 `native/build`를 비우고 `build/lane_native.node`를 지운 뒤에 빌드합니다. 예전 결과가 남아서 새 빌드처럼 보이는 일을 막습니다.
- 소스와 데몬 동작은 바뀌지 않았습니다.

## 0.1.55: 옛 사이드카 main.cpp 삭제

- `native/src/main.cpp`(옛 사이드카 프로세스의 `main()`)를 지웠습니다. `lane_native.node`는 이 파일을 원래 컴파일하지 않았으므로 빌드 결과에는 변화가 없습니다.
- 사이드카는 차에서 제거되었고 더 이상 쓰지 않습니다.
- 네이티브 코드가 바뀌었으므로 `build.sh`로 `lane_native.node`를 다시 빌드해 같은 커밋에 넣어야 합니다.

## 0.1.54: 차선 확률 로그 제거

- `lane_camera_control.js`의 `onLanes()`에서 `lanes: left …, right …` 로그 줄을 지웠습니다. 차선 확률이 바뀔 때마다 찍혀서 로그가 너무 많았습니다.
- 판단 로직은 그대로입니다. `setLanes()`에 넘기는 값과 경고 결정에는 변화가 없습니다.
- 네이티브 소스는 바뀌지 않았으므로 `lane_native.node`는 다시 빌드하지 않아도 됩니다.

## 0.1.53: 리어 존을 깜박이 방향과 반대로 적용

리어 카메라 화면은 운전석에서 보는 방향과 좌우가 뒤집혀 있다. 그래서 왼쪽 깜박이는 화면 오른쪽 존(`zone_right`)을,
오른쪽 깜박이는 화면 왼쪽 존(`zone_left`)을 검사한다. 측면 쌍의 존(`side_zone_*`)은 바뀌지 않았다.

네이티브(`detect_inferencer.cpp`)를 고쳤으므로 `build.sh`로 `build/lane_native.node`를 다시 빌드해서 같이 커밋한다.

## 0.1.52: 종료 시간을 재는 테스트와 종료 경로 보강

- 전원 관리 워치독은 3초 안에 멈추지 않는 서비스를 절전 실패로 봅니다. 데몬 종료(SIGTERM)는 네이티브 정지를 최대 800 ms만 기다리고 0.5초 뒤 끝나므로 약 1.3초입니다.
- `close()`: 각 단계(슬립 감시 정지, 네이티브 정지, UI 소켓 닫기)를 따로 감쌉니다. 앞 단계가 예외를 던져도 UI 소켓은 닫힙니다.
- 테스트: `sim_shutdown_time.js`가 실제 `daemon_main.js`를 스텁 빌드와 함께 띄우고 SIGTERM 뒤 종료 시간을 잽니다(정지 0 / 800 ms / 3000 ms). `sim_sleep_cases.js`의 C11은 정지 예외 뒤에도 UI 소켓이 닫히는지 봅니다.
- 확인: 개발 VM에서만 검증. 차에서 systemd 정지 시간은 아직 확인 안 됨.

## 0.1.51: 슬립 중 정지가 데몬을 멈추지 않게

- 원인: 네이티브 정지(`stop`)가 코어 스레드와 AVB 패킷 콜백을 제한 없이 기다렸습니다. 슬립 신호는 메인 스레드에서 처리되므로 그 동안 데몬 전체가 멈췄고, 정지가 예외를 던지면 슬립 콜백까지 전파됐습니다.
- 고침 1: 네이티브 `stop`은 최대 800 ms만 기다립니다. 그 안에 끝나지 않으면 코어를 지우지 않고 콜백도 해제하지 않은 채 남깁니다(스레드가 아직 쓸 수 있기 때문).
- 고침 2: JS `sleep()`은 정지 예외를 잡아 기록하고 데몬을 유지합니다.
- 테스트: `sim_native_stop.js`(느린 스텁 정지, N1~N6), `sim_sleep_cases.js`(슬립/웨이크 케이스 C1~C10). 키트 시뮬레이션 24개 전부 통과.
- 빌드 참고: 스텁 빌드 규칙에 `log_tap.cpp`를 추가했습니다(0.1.48의 `onLog`가 스텁 빌드에서 빠져 있었음).
- 네이티브 변경: `native/lane_native.cc`, `native/core_stub.cc`, `native/Makefile`(스텁 규칙). 차에 올릴 바이너리는 `build.sh`로 다시 빌드해야 합니다.
- 확인: 개발 VM 스텁 빌드와 시뮬레이션만 통과. 차에서는 아직 확인 안 됨.

## 0.1.50: 데몬 시작 때 모델이 안 올라가던 문제

- 원인: 코어의 시작 경로가 데몬이 넘긴 엔진(`openvino`)과 모델 폴더를 워커에 전달하지 않았습니다. 워커는 UI가 `setModel`을 보낼 때까지 아무것도 로드하지 않아서, 데몬을 올린 뒤에는 UI에서 모델을 한 번 고쳐야 했습니다.
- 고침: 시작할 때 엔진과 폴더로 런타임 이름(예: `ov-int8`)을 정해 워커에 요청합니다. `setModel`과 같은 규칙을 씁니다.
- 확인: 개발 VM에서 `core_real.cc` 문법 검사만 했습니다. 네이티브 빌드(`build.sh`)와 차 확인은 아직 안 됨.
- 네이티브 변경: `native/core_real.cc`. 빌드한 `lane_native.node`를 같은 커밋에 넣어야 합니다.

## 0.1.49: 차선 데이터를 로그에

- 깜박이가 켜져 있는 동안에만, LanesDetection 값이 바뀔 때마다 `lanes: left <확률>[ oncoming], right <확률>[ oncoming]`을 남깁니다. 확률은 소수점 한 자리로 줄여서 같은 줄이 자주 반복되지 않게 합니다.
- 목적: 차에서 차선 데이터가 데몬까지 오는지, 그리고 0.4 기준으로 측면 검사가 켜지고 꺼지는지 확인합니다.

## 0.1.48: 사이드카 로그를 키트에서도

- 네이티브 코어가 stderr로 쓰는 줄(디코더, 모델, 카메라, 검출기, 워커 상태)을 `onLog`로 데몬 로그와 UI 로그에 넘깁니다. 이전에는 이 줄이 데몬 로그에 가지 않았습니다.
- 분석 줄(`<디코더> analysis N: WARN/clear, rear/side hit, score, decode, infer, side`)을 사이드카와 같은 규칙으로 남깁니다(경고 요청 시 hit, 경고 변화, 1초마다).
- AVB 연결 줄(`avb: joined` / `avb: not receiving`)을 상태가 바뀔 때만 남깁니다.
- 경고(gong) 요청은 성공해도 더 이상 남기지 않습니다(거부된 요청만 남깁니다).
- 네이티브 변경: `lane_native.cc`, `core_real.cc`. 차에 올리려면 `build.sh`로 `lane_native.node`를 다시 빌드해야 합니다.

## 0.1.47: 상태 변화를 로그에

- 카메라 상태 변화(`camera: ok`, `camera: lost (...)`)를 남깁니다.
- 수신과 측면 판단이 바뀔 때마다 `check: receive on/off, side ..., speed ...`를 남깁니다.
- 한계: 네이티브 stderr(모델 열기 실패 이유 등)는 아직 데몬 로그에 없습니다. systemd의 stderr 전달은 차의 systemd 버전 확인이 필요해서 넣지 않았습니다.

## 0.1.46: 모델 로드와 코어 시작을 로그에

- 모델을 바꿔도 성공은 로그에 남지 않았습니다(실패만 기록). 이제 `runtime <이름> loaded: <폴더> (<엔진>)`을 남깁니다.
- 시작 때도 `core started: runtime <이름> (<폴더>, <엔진>)`을 남깁니다.
- 한계: 네이티브가 모델을 실제로 열었는지(실패 이유 포함)는 여전히 로그에 없습니다. 그건 네이티브 변경이 필요합니다.

## 0.1.45: 상태 줄에서 FFmpeg 항목 제거

- 디코더 상태 줄(`decoder: asked ..., in use ..., GPU ok/NOT open, FFmpeg ...`)에서 `FFmpeg` 항목을 뺐습니다. 차 빌드에는 FFmpeg가 없어서 항상 `NOT open`으로 나왔습니다.
- 차에서는 `build.sh`로 addon을 다시 빌드해야 이 변경이 들어갑니다.

## 0.1.44: 0.1.42와 0.1.43을 함께 커밋

- 0.1.42(속도 2초 재읽기)와 0.1.43(EPIPE, UI 큐 상한, dbus-monitor stderr)은 커밋되지 않은 채 쌓여 있었고, 이 버전에서 한꺼번에 커밋합니다. 코드 변경은 0.1.42, 0.1.43 절을 보세요.

## 0.1.43: 끊김과 누수 점검으로 고친 것

- EPIPE: 죽은 자식에 쓰면 stdin에서 EPIPE가 나고, 리스너가 없어서 처리되지 않은 에러가 되어 데몬이 `uncaughtException`으로 종료됐습니다(재현함). 자식의 stdin, stdout, stderr에 에러 핸들러를 달았습니다.
- UI 큐: `hb`와 `ack` 같은 메시지가 상한 없이 쌓였습니다(UI가 안 읽으면 계속 증가). 모든 메시지를 `MAX_PENDING_LOGS`로 제한하고, 넘치면 오래된 것부터 버립니다(수는 `dropped`에 남김).
- dbus-monitor의 stderr를 읽도록 했습니다. 읽지 않으면 파이프가 차서 모니터가 멈출 수 있습니다.
- 확인: `sim_robust.js`(죽은 자식에 연속 쓰기, 없는 node 바이너리). 수정 전에는 EPIPE가 재현되고 수정 후에는 없습니다. 모든 kit 테스트와 앱 테스트 통과.
- 점검했지만 고치지 않은 것: 데몬의 `uncaughtException`은 종료 후 systemd가 다시 띄우는 설계입니다. 스냅샷마다 `someipInterfaces`를 다시 만드는 것은 시작이 실패했을 때만 일어나고 누수는 아닙니다. UI 큐 상한은 코드 변경이고 전용 시뮬레이션은 없습니다.

## 0.1.42: 차 속도를 2초마다 다시 읽음, 처음 속도를 로그에

- 원인: 카메라 `recv: 0`은 `wantReceive()`가 거짓이라는 뜻입니다(게이트가 켜져 있고 속도가 기준보다 낮거나 모름). 속도 신호(`statusCarSpeed2`)는 변화가 있을 때만 와서, 일정한 속도로 달리면 값이 갱신되지 않고 `null`로 남을 수 있습니다. `kit/runtime/parked.js`는 이를 막으려고 `pollMs: 2000`을 쓰는데, 우리 코드는 쓰지 않았습니다.
- 고침: 속도 구독에 `pollMs: 2000`을 넘깁니다(어댑터, 브리지, 자식, 신호 라이브러리까지). 처음 받은 속도는 `car speed: first value N km/h`로 로그에 한 번 남깁니다.
- 확인: 시뮬레이션. 차에서는 로그의 `car speed: first value`로 속도가 들어오는지 보고, 주행 중 `recv`가 1로 바뀌는지 확인합니다.

## 0.1.41: 시작 때 구독이 자식을 기다림

- 차 로그(0.1.40): `signal child ready: native true`로 자식은 차에서 정상 시작. 그런데 데몬 시작 때 자식이 준비되기 전에 proxy/on이 나가서 `signal child is down`이 여러 번 찍혔습니다(재전송으로 구독은 살아났지만 로그가 실패처럼 보임).
- 고침: 구독(watch, proxy, on)은 자식이 준비될 때까지 기다리고, 준비되면 보냅니다. 자식이 죽었다 다시 뜨면 만든 순서대로 하나씩 다시 보냅니다. 10초 안에 답이 없으면 로그에 남기고 호출자에게 에러 값을 줍니다. 호출(call)은 지금처럼 자식이 없으면 바로 실패합니다.
- 확인: 시뮬레이션. 차에서는 시작 로그에 `signal child is down`이 없어야 합니다.

## 0.1.40: 브리지 테스트 추가 (슬립, 소켓)

- 코드 동작은 0.1.39와 같습니다. 테스트만 추가했습니다.
- `test/sim_signals_bridge.js`: 호출 왕복, 이벤트, 자식 종료 뒤 구독 재전송.
- `test/sim_sleep_bridge.js`: 슬립 중 자식 유지, 슬립 중 자식 종료와 재시작, 깨어난 뒤 호출.
- `test/sim_socket_bridge.js`: UI 소켓과 자식 파이프를 함께. 스냅샷, 설정 변경, 자식 종료 뒤 UI 연결과 상태 유지, 새 UI 클라이언트.
- 차에서는 여전히 미확인: `/usr/bin/node`로 자식 실행, `someip.node` 로드, 실제 슬립 신호.

## 0.1.39: 신호 라이브러리를 차의 /usr/bin/node 자식 프로세스로

- 원인: 0.1.38 차 로그 `someip load failed: /usr/lib/someip.node: undefined symbol: _ZN2v82V813DisposeGlobalEPPNS_8internal6ObjectE`. `someip.node`는 옛 V8(Node 8~10 계열)용이라 jap-node22에서는 로드되지 않습니다. 라이드에니도 이 모듈을 시스템 `/usr/bin/node`에서 불러옵니다.
- 고침: 신호 라이브러리는 `signals_child.js`가 `/usr/bin/node`에서 돌고(`LANE_CAMERA_CONTROL_SIGNAL_NODE`로 바꿀 수 있음), 데몬은 `signals_bridge.js`로 JSON 줄 프로토콜을 주고받습니다. 데몬 쪽 인터페이스(watch, proxy, on, call)는 그대로입니다.
- 자식이 죽으면 2초 뒤 다시 띄우고, 구독(watch, proxy, on)을 만든 순서대로 하나씩 다시 보냅니다. 재시작 중 호출은 실패하고 로그에 남습니다.
- 자식 코드는 Node 8 문법으로 씁니다(차의 /usr/bin/node가 v8이므로).
- 확인: `sim_signals_bridge.js`가 호출 왕복, 이벤트, 자식 종료 뒤 재구독을 확인합니다(가짜 라이브러리로). 차에서 `/usr/bin/node`로 `someip.node`가 로드되는지, 실제 신호가 오는지는 아직 확인 전입니다.

## 0.1.38: someip 로드 실패 이유를 로그에

- 0.1.37 차 로그: `someip configs: 8 written`은 성공. 그 뒤 `start failed: someip native module not available`. 로드 에러를 버리고 있어서 원인을 알 수 없었습니다.
- 고침: `runtime/signals.js`가 로드 에러 메시지를 남기고, 어댑터가 시작할 때 `someip load failed: ...`로 로그에 씁니다. 원인이 ABI(`Module did not self-register`, `was compiled against a different Node.js version`)인지, 경로인지, 다른 라이브러리인지 로그로 구분합니다.
- 자식 프로세스 방식은 이 로그를 보고 결정합니다.

## 0.1.37: 신호 설정(someipInterfaces)을 카탈로그에서 생성

- 라이드에니 데몬과 같은 방식: 시작할 때 `/etc/oap/someip/someip-interfaces.json`(`LANE_CAMERA_CONTROL_CATALOG`로 덮어쓸 수 있음)에서 `someip_gen.js`가 앱 `app.json`의 `signals`를 읽어 인터페이스별 설정을 만듭니다. 규칙은 `kit/tools/build.py`의 `manifest_for()`와 같습니다. 생성기는 `oapgen.js`(라이드에니와 같은 파일)가 펌웨어에서 `IFConfigGenerator`를 불러옵니다.
- 생성 위치: 신호 라이브러리가 보는 `APP_ROOT/someipInterfaces`(라이브러리 파일에서 세 단계 위). 생성이 실패해도 데몬은 시작을 계속하고 로그에 이유를 남깁니다.
- `component.json`: `someip_gen.js`, `oapgen.js` 추가. 버전 0.1.37.
- 확인: 시뮬레이션(`sim_someip_gen.js`)은 생성 규칙과 파일 이름을 확인합니다. 차의 카탈로그와 펌웨어 생성기로 실제 생성되는지는 차에서 확인 전입니다.

## 0.1.36: 차에서 확인된 두 문제

- `someip` 모듈 없음: 차에서 "someip native module not available"로 시작이 실패했습니다. 라이드에니 데몬과 같이 `/usr/lib/someip.node`를 fallback으로 불러옵니다(`LANE_CAMERA_CONTROL_SOMEIP`로 덮어쓸 수 있음).
- `init: already started` 반복 재시작: 시작이 실패하면 native 코어가 살아 남아 다음 스냅샷의 시작이 터졌습니다. 초기화 전에 `native.stop()`을 호출합니다.
- 아직 남은 것: SOME/IP 설정(someipInterfaces)을 kit이 만들지 않아서 신호 구독이 실패할 수 있습니다. 라이드에니 데몬처럼 설정을 생성하는 단계가 필요합니다. 차에서 확인 전입니다.

## 0.1.35: 신호 라이브러리를 kit 안으로 (라이드에니와 같은 배치)

- 원인: 데몬이 `/var/opt/mgu-runtime/current/signals.js`를 고정 경로로 불러와서, 차에 그 파일이 없으면 시작하자마자 죽었습니다(재시작 반복).
- 고침: 라이드에니의 `runtime/signals.js` 사본을 `runtime/signals.js`로 넣었습니다. `app.json`과 같은 폴더라서 라이드에니와 상대 위치가 같습니다. 데몬은 `path.join(__dirname, 'runtime', 'signals.js')`를 씁니다(`LANE_CAMERA_CONTROL_SIGNALS`로 덮어쓸 수 있음).
- `component.json`: `runtime/signals.js`를 설치 파일에 추가했습니다.
- 확인: 아래 시뮬레이션 결과. 차에서 데몬이 계속 살아 있는지와 SOME/IP 구독은 아직 확인하지 못했습니다.

## 0.1.34: UI 소켓을 사이드카처럼 systemd 소켓 활성화로 받음

- 원인: 데몬(root)이 소켓을 직접 만들면 소켓 그룹이 root입니다. UI 앱(tm_oap_app)이 연결하지 못했습니다. 사이드카는 `lane-camera-sidecar.socket`의 `SocketGroup=tm_oap_app`으로 systemd가 소켓을 만들어 넘겼습니다.
- 고침: `systemd/lane-camera-control.socket`을 추가했습니다(`ListenStream=/run/lane-camera-control/ui.sock`, `SocketMode=0660`, `SocketGroup=tm_oap_app`, `DirectoryMode=0755`). 서비스는 `LISTEN_PID`/`LISTEN_FDS`로 받은 fd 3을 씁니다. 서비스의 `RuntimeDirectory`는 뺐습니다(소켓 폴더를 systemd 소켓 유닛이 만들어야 서비스가 멈춰도 소켓 폴더가 남습니다).
- 소켓을 직접 만드는 경로(PC, 시뮬레이션)는 그대로 둡니다.
- `component.json`: 유닛 두 개(socket, service), 활성화 두 개(socket → sockets.target, service → multi-user.target).
- 확인: 개발 VM에서 `systemd-socket-activate`로 소켓을 넘겨 클라이언트가 연결되고 데몬의 첫 줄을 받는 것까지 확인했습니다. 차에서 `ls -ln /run/lane-camera-control/ui.sock`의 그룹과 앱 연결은 아직 확인 못 했습니다.

## 0.1.33: 데몬 로그를 파일로 남기고, 개발자 로그에 넣음

- 데몬이 떠 있지 않으면 로그가 메모리에만 있어서 개발자 로그에 빠졌습니다. 이제 데몬은 로그를 `/run/lane-camera-control/daemon.log`(최대 200KB)에도 남깁니다.
- 처리되지 않은 예외는 로그에 스택과 함께 남기고 종료합니다. 서비스가 계속 죽는 원인을 이 파일에서 볼 수 있습니다.
- UI 앱 0.1.150은 데몬이 없을 때 이 파일의 마지막 300줄을 데몬 섹션으로 보냅니다.
- 확인: 개발 VM에서만 확인했습니다. 차에서 서비스가 죽은 뒤 이 파일에 원인이 남는지 확인해야 합니다.

## 0.1.32: UI 소켓 그룹을 tm_oap_app으로 바꿈

- 원인: 데몬은 root로 돌고 소켓을 root 그룹으로 만듭니다. UI 앱(OAP 앱 프로세스)은 tm_oap_app 그룹만 있어서 연결하지 못했고, 데몬은 떠 있어도 앱 화면에는 "not connected"가 나왔습니다. 예전 사이드카는 SocketGroup=tm_oap_app이었습니다.
- 고침: `ui_link.js`가 소켓을 만든 뒤 `/etc/group`에서 tm_oap_app의 gid를 찾아 소켓 그룹을 바꿉니다. 그룹이 없으면 로그만 남기고 계속 돕니다.
- 확인: 시뮬레이션은 gid 찾기만 확인합니다. 차에서 `ls -l /run/lane-camera-control/ui.sock`의 그룹이 tm_oap_app인지 확인해야 합니다.

## 0.1.31: 차량용 애드온 빌드 확인, 버전 맞춤

- 차량용 애드온을 WSL에서 `sh build.sh`로 빌드했습니다(Docker, Ubuntu 18.04, glibc 2.27). `build/lane_native.node` 11,751,912 bytes를 만들었고 `native/build/lane_native_car.node`와 해시가 같습니다. ABI 검사와 시뮬레이션은 같은 실행에서 통과했습니다.
- 버전: `component.json`과 `daemon.js`의 VERSION을 0.1.31로 맞췄습니다. 0.1.30에서 `daemon.js`의 VERSION이 0.1.29로 남아 있었습니다.
- 내용은 0.1.30 절과 같습니다(사이드카 제외, 이름 변경, 의존성 끊기, OpenVINO 포함). 코드 변경은 버전 표기뿐입니다.
- 아직 차에서 실행하지 않았습니다. 사이드카 패키지 언인스톨과 옛 `lane-control.service` 제거가 먼저 필요합니다.

## 0.1.30: 이름을 lane-camera-control로 바꾸고 사이드카 프로세스를 쓰지 않음

- 이름: 키트 폴더, 패키지 id, 서비스 `lane-camera-control.service`, 소켓 `/run/lane-camera-control/ui.sock`, 상태 폴더 `/var/opt/lane-camera-control`, 환경 변수 `LANE_CAMERA_CONTROL_*`, `lane_camera_control.js`(옛 `lane_control.js`).
- 사이드카: `component.json`의 `requires`에서 `lane-camera-sidecar`를 뺐고, `mgu-repo.json`의 `tools`에서 사이드카 항목을 뺐습니다. 사이드카 서비스와 소켓은 더 이상 설치되지 않습니다. 설계: `claude/lane_camera_node_control_design.md`(2026-12-18).
- 의존성을 끊었습니다. 애드온 빌드는 이 키트 안의 파일만 씁니다. 사이드카 폴더, `kit/renderd`, 개발 VM의 OpenVINO 설치를 가리키지 않습니다.
- 옮긴 것: 사이드카 `src/` 62개(`native/src/`), MSDK 헤더(`native/third_party/mfx/`), ncnn 헤더와 `libncnn.a`(`native/third_party/ncnn-target/`), OpenVINO 2022.3 SDK의 헤더와 `lib/intel64`(`native/third_party/openvino/runtime/`), OpenVINO 런타임 파일 다섯 개(`native/lib/`, 사이드카 `build/ov/lib`과 같음), ncnn 모델 세 개와 OpenVINO 모델 두 개(`native/models/`), 차량 이미지 빌드 파일(`native/docker/`, `kit/renderd/docker`와 같음), ABI 검사(`native/tools/check_unit_abi.py`).
- 옮기지 않은 것: 사이드카의 빌드 중간 산출물(`build/host`, `build/ffmpeg*`, `build/ncnn-build`, `build/target`, `build/openvino`의 SDK 원본 밖 파일들), FFmpeg 소스 tar와 `build/ffmpeg-root`(FFmpeg는 0.1.18 결정으로 차 빌드에 없음), 사이드카 자체의 `main.cpp` 실행 파일, 소켓 유닛, 로그 파일, `*.__tmp`. `native/src/main.cpp`는 소스로만 들어 있고 빌드에서는 제외합니다.
- 애드온 빌드: `LCS_MSDK`, `LCS_NCNN`, `LCS_OPENVINO`를 켭니다. 링크는 `third_party/openvino/runtime/lib/intel64`의 `libopenvino`, rpath는 `$ORIGIN/../lib`(설치된 `lane-camera-control/native/lib`)입니다.
- 바뀐 경로: `native/Makefile`(`CR`, 소스, ncnn, OpenVINO), `build.sh`(ABI 검사), `daemon_main.js`(모델 루트 `/var/opt/lane-camera-control/current/lane-camera-control`), `component.json`(모델과 OpenVINO 런타임 파일 설치). 패키지 파일은 29개입니다.
- 확인: 개발 VM에서 `make build/lane_native_real.node` 통과. 차량용 소스(`msdk_decoder.cpp`, `ncnn_detector.cpp`, `ov_detector.cpp`, `runtime_detector.cpp`, `core_real.cc`)를 `-DLCS_MSDK -DLCS_NCNN -DLCS_OPENVINO`로 문법 검사 통과. 시뮬레이션 16개 파일 통과. Docker가 없어서 `car-target`(차량 링크)은 확인하지 못했습니다.
- 차에서 확인할 것: 옛 `lane-control.service`와 `lane-camera-sidecar` 서비스가 차에 남아 있으면 제거해야 합니다(패키지 업데이트만으로는 옛 유닛이 사라지지 않을 수 있음). 소켓 경로가 바뀌어서 UI 앱은 새 데몬과 짝으로 올려야 합니다.
- 시뮬레이션 16개 파일(`test/*.js`) 전부 통과(Node 22). UI 앱 `lane_change_alert` 0.1.146: `sim_report` 21, `sim_daemon_link`, `sim_ui_daemon_e2e` 통과.

## 0.1.29: 개발자 로그는 UI 앱이 보냅니다 (데몬은 로그만 넘김)

- 0.1.28의 전송 코드(`dev_log.js`의 POST, `config.json`의 report, 환경 변수)는 데몬에서 뺐습니다. 데몬은 인터넷 연결도 토큰도 없습니다. `dev_log.js`는 `_to_delete/`로 옮겼습니다.
- 데몬은 UI의 `sendLogs` 요청을 받으면 최근 로그 400줄과 사이드카 마지막 상태를 `{t:'logs', ev:'lines', lines, service}`로 UI에 보냅니다.
- 보고서 전송, 가리기, DNS는 UI 앱 (`apps/lane_change_alert`, 0.1.144)이 합니다. 라이드에니 앱처럼 데몬에서 보내지 않습니다.
- 시뮬레이션 `test/sim_dev_log.js`는 데몬 쪽만 봅니다 (네트워크 코드 없음, 줄 수 제한, 응답 형식).

## 0.1.28: 개발자 로그 보내기 (라이드에니와 같은 방식)

- `dev_log.js`: 로그를 가려서(토큰, 쿠키, 이메일, URL은 호스트만, Bearer) 라이드에니와 같은 서버에 `POST /v1/report`로 보냅니다. 헤더 `X-Api-Token`, 본문 `{app, service, os, log}`. 응답의 `id`가 코드입니다. 410은 closed, 429는 busy, 그 밖은 failed입니다.
- 보고서의 로그는 두 부분입니다. UI 앱의 최근 로그(요청과 함께 받음)와 데몬의 최근 로그(400줄 링 버퍼) + 사이드카 상태.
- 서버와 토큰: `config.json`의 `report` (라이드에니의 BUILT_IN과 같은 값), 환경 변수 `LANE_REPORT_URL`, `LANE_REPORT_TOKEN`이 우선합니다. 서버가 없으면 off입니다.
- 응답 id 검사를 고쳤습니다. id가 없을 때 문자열 `"undefined"`가 코드로 통과하던 문제입니다 (라이드에니의 같은 검사도 같은 약점이 있습니다).
- 시뮬레이션 `test/sim_dev_log.js` (가짜 릴레이 상대로 23개 점검). `build.sh` 목록에 넣었습니다.

## 0.1.27: 검출 신호가 꺼지면 경고음이 꺼지는지 점검

- 검출이 꺼지는 경로(깜박이 끔, 짧은 깜박이의 3초 유지가 끝남, 속도 미달, 인접 차선 상실, 대향 차선 출현, 게이트 설정 켬)에서 경고음이 즉시 꺼지는 것을 확인했습니다. 꺼질 때 래치(1초)를 남기지 않습니다 (`tick()`의 `if (!on) latchUntil = 0`). 코드는 바꾸지 않았습니다.
- 짧은 깜박이는 3초 유지(0.1.84) 동안 검출이 켜진 상태로 남으므로, 그 동안 경고음도 이어집니다. 유지가 끝나는 시점에 꺼집니다.
- 시뮬레이션 `test/sim_detection_off.js`를 추가했습니다 (12개 경우, 점검 17개). `build.sh` 테스트 목록에도 넣었습니다.

## 0.1.26: 경고음 래치와 절전 중 경고 상태, 시뮬레이션 재작성

- 래치: 코어는 경고 상태가 바뀔 때만 알려 줍니다. 앱은 상태 줄(점수가 들어 있어 경고 중 계속 옴)마다 래치를 갱신했으므로, 마지막 경고 1 표본 + 1초가 기준입니다. 그래서 상승뿐 아니라 하강 때도 래치를 1초 연장합니다 (`gong_rule.js` `setWarn`).
- 절전에 들어가면 경고 상태를 비웁니다 (`resetWarn`). 이전에는 절전 중 경고가 끝나도 `warn`이 남아 깨어난 뒤 경고음이 울 수 있었습니다.
- 시뮬레이션 `test/sim_warn_cases.js`를 다시 만들었습니다 (20개 경우, 점검 31개). 코어처럼 변화 때만 경고를 넣고, 차선 프레임은 10 Hz입니다. 요청 주기, 시작·정지, 펄스, 깜빡인 신호, 차단 조건, 경고음 끔, 게이트 끔, 깜빡이 유지, 차선 변경, 절전 중 등을 확인합니다.
- 기존 시뮬레이션 `sim_gong_rule`, `sim_lane_control`, `sim_integration`의 정지 시점과 요청 횟수를 새 래치 기준으로 고쳤습니다.

## 0.1.25: 경고음 요청 주기 수정

- 경고가 켜져 있으면 `requestGong`을 시작할 때 한 번, 그 뒤 1초마다 한 번만 보냅니다. 이전에는 차선 프레임(약 10 Hz)이 들어올 때마다 보내서 3초에 31번까지 나갔습니다 (`gong_rule.js`의 `lastReqAt`, `WARN_REPEAT_MS`).
- 반복 타이머는 마지막 요청에서 1초 뒤로 맞춥니다. 경고음을 끈 상태에서도 타이머가 1초마다 돌아 래치 끝에 정지합니다.
- 절전 중(`active` false)에는 네이티브의 경고 상태를 무시합니다 (`onWarn`).
- 새 시뮬레이션 `test/sim_warn_cases.js`를 추가했습니다 (23개 경우: 요청 주기, 시작·정지 시점, 래치, 무차선·저속·차선 확률·대향 차선 차단, 경고음 끔, 게이트 끔, 깜빡이 유지 3초, 차선 변경, 절전). `build.sh` 테스트 목록에도 넣었습니다.

## 0.1.24: 절전 진입 순서, 데몬 설정 우선, UI 연결 점검 수정

- 절전 진입 시 `onSleep()`에서 소켓을 먼저 멈추고 그 다음 로그를 남깁니다. 이전에는 "sleep" 로그 한 줄이 절전 중 UI로 나갔습니다.
- 데몬 설정이 우선합니다. 연결할 때 UI가 보내는 스냅샷은 저장된 설정을 덮어쓰지 않습니다. 데몬은 현재 설정을 `settings` 메시지로 UI에 돌려보내고, UI는 그 값을 화면에 반영하되 되돌려 보내지 않습니다. 설정 변경은 UI가 `set`으로 한 항목씩 보냅니다.
- UI↔데몬 종단 점검 `apps/lane_change_alert/test/sim_ui_daemon_e2e.js`로 확인했습니다. 설정 파일 형식(`{settings:{...}}`)에 맞게 점검을 고치고, 데몬 단독 복원과 재연결 후 설정 유지 점검을 추가했습니다. 시뮬레이션 `sim_settings_store`, `sim_sleep`은 설정 변경을 `set`으로 보내도록 바꿨습니다. 전체 통과.

## 0.1.23: 디코더 설정 제거 (GPU만)

- `setOptions`는 샘플링 속도(`sampleFps`)만 받습니다. 디코더는 항상 GPU(Intel Media SDK)입니다. `settings.js`, `index.js`, 테스트에서 `hwDecoder`를 뺐습니다.
- addon(`lane_native.cc`)의 `setOptions`도 `hwDecoder`를 요구하지 않습니다. 이 변경으로 기존 `build/lane_native.node`는 맞지 않으므로 `build.sh`로 다시 빌드해야 합니다.
- 시뮬레이션 전부 통과(stub addon 다시 빌드).

## 0.1.22: build.sh가 차량용 addon을 Docker에서 직접 빌드

- `build.sh` 순서: (1) `make -C native car-target`으로 Docker 안에서 addon 빌드, (2) `lane-camera-sidecar/tools/check_unit_abi.py --shared`로 차량 한계(GLIBC 2.27, GLIBCXX 3.4.24, CXXABI 1.3.11) 검사, (3) 테스트, (4) `build/lane_native.node`로 복사, (5) MGU Store 패커로 `dist/lane-control@<version>.tgz`.
- 필요: Docker(WSL에서 Docker Desktop 통합), `MGU_STORE`, Node 22 헤더(`NAPI_INC`, 기본은 이 PC의 `node` 옆 `include/node`).
- `native/Makefile`의 car 빌드에 `-static-libstdc++ -static-libgcc`를 넣었습니다. 차량 libstdc++는 6.0.24(GLIBCXX 3.4.24)라서 컨테이너의 libstdc++를 그대로 링크하면 로드되지 않습니다.
- `check_unit_abi.py`에 `--shared` 옵션을 추가했습니다(addon에는 인터프리터가 없으므로 인터프리터 검사를 건너뜁니다).
- 확인: 개발 VM의 addon으로 검사를 돌리면 GLIBC 2.34, GLIBCXX 3.4.30에서 실패합니다(예상대로). Docker 빌드 자체는 이 VM에서 실행하지 못했습니다.

## 0.1.21: 데몬을 jap-node22(Node 22)로 실행

- 차량의 `/usr/bin/node`는 Node 8입니다(rideani-d README의 "anid.js, Node 8"). addon이 N-API threadsafe 함수(Node 10.6 이상)를 쓰므로 Node 8에서는 로드되지 않습니다.
- `systemd/lane-control.service`의 `ExecStart`를 `/var/opt/jap-node22/current/bin/node`로 바꿨습니다. rideani-d가 Node 22 작업에 jap-node22를 쓰는 방식과 같습니다. 단, rideani-d는 Node 22를 자식 프로세스로 띄우고 메인 데몬은 Node 8에 둡니다. lane-control은 addon이 데몬 프로세스 안에서 로드되므로 데몬 전체를 Node 22로 돌립니다.
- `component.json`의 `requires`에 `jap-node22` 22.23.4를 넣었고, `check.sh`도 jap-node22로 addon을 로드합니다.
- 이전 0.1.20 README의 "차량 `/usr/bin/node` 버전 미확인"은 잘못된 기록입니다. 차량 Node는 8입니다.

## 0.1.20: 차량용 addon을 차량 툴체인 이미지에서 빌드 (`make -C native car-target`)

- `native/Makefile`의 `car-target`: 사이드카의 `make target`과 같은 방식입니다. `../../renderd/docker`의 Ubuntu 18.04 이미지(glibc 2.27, gcc 7.5)를 만들고, 그 안에서 `make build/lane_native_car.node`를 돌립니다. 결과는 `native/build/lane_native_car.node`이고, `build.sh`가 이 파일을 씁니다.
- N-API 헤더는 이 PC의 Node include 디렉터리(`NAPI_INC`, 기본값 `NODE_INC`)에서 가져옵니다. addon은 Node 내부 헤더를 쓰지 않습니다.
- 제약: addon은 N-API threadsafe 함수를 씁니다(Node 10.6 이상). 차량의 `/usr/bin/node` 버전이 이보다 낮으면 로드가 실패하고, `check.sh`에서 롤백됩니다. 차량 `/usr/bin/node`가 이 조건을 만족하는지 확인해야 합니다. 안 되면 `jap-node22`로 데몬을 돌리는 방식을 검토합니다.
- 확인: `make -n car-target`으로 명령만 확인했습니다. 개발 VM에 Docker가 없어서 실제 컨테이너 빌드는 아직 실행하지 못했습니다.
- `build.sh`의 안내 문구도 `car-target`으로 바꿨습니다.

## 0.1.19: rideani-d와 같은 빌드/배포 구조

- `build.sh`: 차량용 addon(`native/build/lane_native_car.node`, 사이드카의 Ubuntu 18.04 이미지에서 빌드)을 확인하고 `build/lane_native.node`로 복사한 뒤 테스트를 돌리고 MGU Store의 `deploy/hu artifact`로 `dist/lane-control@<version>.tgz`를 만듭니다. `MGU_STORE`는 mgu-store 클론 경로입니다.
- addon 검사: x86-64 ELF이고 GLIBC 심볼이 2.27 이하여야 합니다. 개발 VM의 addon(GLIBC 2.34)은 이 검사에서 막힙니다.
- `check.sh`: `component.json`의 `check`로 실행됩니다. 차량의 `/usr/bin/node`가 addon(N-API)을 로드하는지 확인하고, 실패하면 이전 버전으로 롤백됩니다.
- `component.json`: 소스 파일은 `from`으로 패키지 루트의 파일을 가리킵니다(이전에는 `from`이 없어서 패커가 실패했습니다). addon은 `native/build/lane_native.node`로 설치되고, 네이티브 소스와 Makefile은 패키지에 넣지 않습니다. `recmgr`에 `lane-control`을 추가했습니다. `requires`의 `lane-camera-sidecar`는 0.1.108입니다.
- 확인: 패커를 임시 복사본에서 돌려 `lane-control@0.1.19.tgz`가 만들어지는 것을 확인했습니다(개발 VM의 addon으로, 차량용 아님). 차량용 addon으로 `build.sh`를 돌리는 것은 아직 못 했습니다.
- 아직 없음: 차량 이미지에서 addon 빌드(Docker 타깃), 차량 `/usr/bin/node` 버전 확인, GPL 라이선스 파일 포함 여부.

## 0.1.18: 차량 빌드 = MSDK(GPU) + ncnn (FFmpeg 없음)

- 차량용 addon 타깃 `make build/lane_native_car.node`: `-DLCS_MSDK -DLCS_NCNN`, 사이드카의 소스 목록 + `ncnn_detector.cpp` + `msdk_decoder.cpp`, 헤더는 사이드카 `third_party/mfx`, ncnn은 정적 링크입니다. 사이드카 unit 빌드와 같은 구성입니다.
- FFmpeg은 차량 빌드에서 빠집니다. 소프트웨어 디코더 대체가 없습니다(UI의 H/W 설정이 꺼져 있어도 GPU 경로를 씁니다). 결정: 사용자 선택.
- 개발 VM 확인: 빌드 통과, 스모크 테스트 통과(시작, 상태, 체크, 재시작). 디코더는 libmfxhw64가 없어서 "GPU NOT open"입니다. 개발 VM의 .node는 glibc 2.35라 차량에서 로드되지 않습니다. 차량용은 사이드카의 Ubuntu 18.04 이미지에서 빌드해야 합니다.
- 아직 없음: 차량 이미지에서의 빌드와 로드 확인, 차량 패키지 구성(사이드카 소스와 ncnn 포함 여부), 차량 GPU 디코더 실제 동작 확인.

## 0.1.17: 실제 코어 (native/core_real.cc), 개발 VM host 빌드

- `native/core_real.cc`: lane-camera-sidecar의 파이프라인(AVB 참가와 재시도, RTP→Annex B, SEI 9/10 픽처 샘플링, 쌍별 워커 2개, 판정)을 소켓 없이 `Core` 인터페이스로 옮겼습니다. 판정 1.0 s 유지, 상태 JSON 키는 스텁과 같습니다.
- 워커 정지: 사이드카 0.1.108의 `YoloPairWorker::request_stop()`을 씁니다.
- 빌드: `make build/lane_native_real.node` (개발 VM). 사이드카 host 빌드와 같은 소스 목록(MSDK, FFmpeg, ncnn, ONNX, OpenVINO 제외)이라 디코더와 검출기는 들어가지 않습니다. 차량 빌드에서는 이 디코더와 검출기를 매크로(`LCS_MSDK`, `LCS_FFMPEG`, `LCS_NCNN`)로 추가해야 합니다.
- 확인: 시작, 상태 발행, 체크(recv 1), 속도, 정지, 재시작을 확인했습니다. AVB 브리지가 없는 개발 VM에서는 camera가 err로 나오고, 재시도 대기 후 다시 시도합니다. 판정(warn)은 프레임이 없어서 이 VM에서는 확인하지 못했습니다.

## 0.1.16: 시작 방식은 rideani-d와 같음 (패키지의 systemd 유닛)
- `systemd/lane-control.service`: rideani-d.service와 같은 구조입니다. `component.json`의 `units`, `enable` (multi-user.target), `restart`로 설치합니다. ExecStart는 `/usr/bin/node`로 `daemon_main.js`를 실행합니다 (rideani-d와 같은 노드 경로).
- `daemon_main.js`: 차량용 진입점. 소켓 `/run/lane-control/ui.sock` (RuntimeDirectory), 설정 `/var/opt/lane-control/state/settings.json`, 모델 루트 `/var/opt/lane-camera-sidecar/current`, 신호 라이브러리 `LANE_CONTROL_SIGNALS` (기본 값은 차량에서 확인 필요). SIGTERM과 SIGINT를 받으면 코어와 소켓을 닫고 끝냅니다.
- 소켓은 시스템이 만든 뒤 0660으로 바꿉니다 (UI 앱이 붙도록).
- UI 앱의 `DAEMON_SOCK`을 `/run/lane-control/ui.sock`으로 맞췄습니다.
- 차량에서 확인할 것: 설치 경로 (`/var/opt/lane-control/current/lane-control/`는 files의 경로 규칙을 따른 것), `/usr/bin/node`의 버전 (rideani-d는 jap-node22 컴포넌트를 requires), 신호 라이브러리 경로, 소켓 그룹 (UI 앱이 붙는지).
- 아직 배포하지 않습니다: 네이티브 addon은 스텁입니다 (실제 코어 없음). 스텁을 차에 올리면 안 됩니다.

## 0.1.15: 상태에 레버와 차선 값을 넣음 (UI 정리용)
- 데몬 상태 메시지에 `lever` (turnShown: left, right 또는 null)과 `lanes: {pl, pr, ocl, ocr}`를 추가했습니다. UI의 Lane Warning 화면이 차량 신호를 직접 읽지 않고 이 값을 씁니다.

## 0.1.14: 슬립 중에는 데몬과 UI가 통신하지 않음
- `ui_link.pause()`: 쓰기 (상태, 로그, ack)를 멈추고, UI 소켓의 읽기도 멈춥니다 (`sock.pause()`). 슬립 중 UI가 보낸 설정은 소켓에 그대로 남습니다.
- 슬립 중 데몬이 만든 상태와 로그는 큐에 쌓이고 (기존 한도 안에서), `resume()`에서 한꺼번에 나갑니다. 설정은 복귀 뒤에 읽어서 저장하고 적용합니다.
- 복귀 순서: `link.resume()` (읽기와 쓰기 재개) 뒤 `ctl.wake()`. 슬립 순서: `link.pause()` 뒤 `ctl.sleep()`. 그래서 슬립 중 생기는 상태 변화도 밖으로 나가지 않습니다.
- 테스트: `sim_sleep.js`에서 슬립 중 UI가 받는 줄이 없고, UI의 설정이 읽히지 않으며 (ack 없음, 저장 안 됨), 복귀 뒤 읽히는지 확인.

## 0.1.13: 슬립 중에는 주기 동작을 모두 멈춤
- 슬립 중 도는 타이머는 UI 링크의 1 s heartbeat 하나였습니다. `ui_link.pause()`로 멈추고, `resume()`에서 UI가 붙어 있으면 다시 시작합니다.
- lane_control의 타이머 (속도 간격, gong 반복, 홀드)는 `deactivate()`에서 모두 지웁니다 (0.1.11).
- 남는 것: `dbus-monitor`의 신호 대기 (이벤트 대기, 폴링 아님). `PrepareForSleep(false)`를 받으려면 이 대기는 남아야 합니다.
- 신호 라이브러리 (`kit/runtime/signals.js`)의 `pollMs` 간격 조회는 lane-control이 `pollMs`를 주지 않으므로 돌지 않습니다.
- 테스트: `sim_sleep.js`에 슬립 중 heartbeat가 없고 복귀 뒤 다시 나오는지 검사를 추가. 통과해야 합니다.

## 0.1.11: 슬립과 복귀 (PrepareForSleep)
- `sleep_watch.js`: systemd-logind의 `PrepareForSleep` (시스템 D-Bus)을 `dbus-monitor --system` 자식 프로세스로 읽습니다 (D-Bus 라이브러리 없음). true = 슬립 전, false = 깨어난 뒤. 자식이 끝나거나 시작하지 못하면 2 s 뒤 다시 시작합니다.
- true (슬립): 데몬이 `ctl.sleep()`을 부릅니다. 타이머를 멈추고, 켜져 있던 gong은 stopGong으로 끄고, 자동차 신호 처리는 무시합니다 (`active = false`). 네이티브 코어는 `native.stop()`으로 내려서 카메라 (AVB) 연결과 디코더, 모델을 놓습니다.
- false (복귀): `ctl.wake(현재 설정)`을 부릅니다. 네이티브 콜백을 다시 등록하고 코어를 다시 초기화 (`init`, 카메라 설정 포함, 옵션 적용)한 뒤, 설정 중 바뀐 값을 모두 적용하고 자동차 신호 처리를 다시 씁니다.
- 자동차 신호는 다시 구독하지 않습니다. 신호 라이브러리에 구독 해제 함수가 없어서 구독을 한 번만 두고, 처리기만 켜고 끕니다.
- 슬립 중 UI에서 바뀐 설정은 파일에 저장되고, 복귀 때 적용됩니다.
- 테스트: `sim_sleep_watch.js` (줄 구분, 값 읽기, 자식 재시작, dbus-monitor 없음), `sim_sleep.js` (슬립 중 자동차 신호가 네이티브에 가지 않음, 슬립 중 설정은 저장만, 복귀 때 코어 재시작과 콜백 재등록, 구독 중복 없음, 복귀 후 속도 전달). 통과.
- 차에서 확인할 것: `dbus-monitor`가 있는지, lane-control이 시스템 버스를 읽을 권한이 있는지 (`PrepareForSleep` 로그: `sleep:`/`wake:` 줄). 시뮬레이션만 통과했습니다.

## 0.1.10: UI에 AVI 연결 상태 (error, wait 등)를 보냄
- 데몬 상태 메시지 (`state`)에 `camera: { status, error }`를 추가했습니다. status는 na, err, wait, ok, lost (`CameraLink`의 상태), error는 마지막 연결 실패 사유입니다.
- 네이티브 상태 JSON에 `camera_error` 키를 추가했습니다. 스텁은 연결 상태가 바뀔 때마다 상태를 보냅니다 (경고가 없어도).
- 테스트: `sim_status.js` (camera 상태와 오류 전달), `sim_native.js` (상태에 camera 값이 들어옴). 통과.

## 0.1.9: 카메라 연결 재시도 정책 (네이티브)
- 상태 화면의 DR (mgu-driverec-rx) 상태는 넣지 않습니다. 카메라 연결 성공/실패만 봅니다.
- `native/camera_link.h/.cc`: `CameraLink`. 카메라 수신(`CameraReceiver`: `start`, `stop`)을 감싸서 시간(ms)을 밖에서 받습니다. 입출력 없음.
  - 연결 실패 → `err`, `retryMs` 뒤에 다시 연결.
  - 연결 성공 후 패킷 없음 → `wait`. 마지막 패킷 (또는 연결 시각)부터 `lostMs` 동안 패킷이 없으면 `lost`: 수신을 끊고 `retryMs` 뒤에 다시 연결.
  - 패킷이 오면 `ok`.
- 설정 `config.json`의 `camera.retryMs` (5000), `camera.lostMs` (3000): 제안값이며 차에서 확인 전입니다.
- `index.js`가 `native.init`에 `camera`를 넘깁니다. 애드온은 `camera.retryMs`, `camera.lostMs`가 없으면 초기화를 거부합니다 (기본값 없음).
- `CoreConfig`에 `camera_retry_ms`, `camera_lost_ms` 추가. 스텁 코어는 `CameraLink`를 쓰고, 수신이 항상 성공하는 가짜 수신기를 씁니다 (상태 JSON의 camera 값이 `CameraLink` 상태).
- 테스트: `native/test/camera_link_test.cc` 16개 검사 (연결 실패 후 재시도 시각, 계속 실패할 때 5 s마다 재시도, 패킷 유지 시 ok, 패킷 없음 → wait → lost → 재연결, 패킷 중단 → lost, 실패 중 패킷 무시). 통과.
- `sim_native.js`: camera 없으면 throw 검사 추가, 나머지 통과.
- 아직 없음: 실제 코어의 AVB 연결 (`AvbSource` 감싸기)과 재시도 (실제 수신기 구현). 다음 작업.

## 0.1.8: 데몬의 설정 파일
- `settings_store.js`: 데몬이 자기 설정 파일을 보관합니다 (`settingsPath`, 호출자가 넘김, 코드에 경로 없음). 내용은 `{ "settings": {...} }`로 정규화된 값입니다. 쓰기는 임시 파일 후 이름 바꾸기입니다.
- 시작: 설정 파일이 있으면 그 값으로 바로 구동합니다 (UI를 기다리지 않음). 파일이 없거나 깨졌으면 UI의 스냅샷을 기다립니다.
- UI가 전체 설정 (`snapshot`)을 보내면: 파일에 저장 → 이전 값과 비교 → 바뀐 설정만 적용합니다. 같은 스냅샷은 아무것도 적용하지 않습니다.
- `set` (한 항목)도 같은 순서로 저장하고 적용합니다.
- 한 번만 하는 설정 (clearModel, resetStatus)은 true일 때 적용하고, 파일에는 false로 저장합니다.
- `test/sim_settings_store.js`: 파일 없음 대기, 저장 후 구동, 재시작 시 파일로 구동, 바뀐 것만 적용, 같은 스냅샷은 적용 없음, 한 번만 하는 설정, 깨진 파일 처리. 통과.
- `sim_daemon.js` 수정: `settingsPath` 필요.

## 차에서 확인할 것 (배포 전)
- `config.json`의 location, identifier 값
- 앱과 같은 `requestGong`/`stopGong` 응답이 나오는지 (`gong status` 줄)

## 실행 금지
이 버전은 차에 배포하지 않습니다. 시뮬레이션만 통과한 상태입니다.
