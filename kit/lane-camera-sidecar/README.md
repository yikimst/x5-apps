## 0.1.108: 화면이 꺼져 있어도 경고 상태를 보냄 (경고음 누락 수정)

- 증상: 다른 앱이 HU 화면에 떠 있으면(MAIN 화면이 안 보이면) 옆 차가 있어도 경고음이 나지 않았습니다.
- 원인 (코드 근거): `StatusNotifier::run()`이 `ui_shown()`이 0이면 결과를 버리고 `continue`했습니다. 그래서 MAIN이 숨겨진 동안에는 경고 상태 줄이 앱으로 나가지 않았고, 앱(`lane_change_alert` `sidecarWarn()`)은 옛 값을 보거나 아무 값도 못 받았습니다.
- 바꾼 것: 숨겨진 상태에서도 결과가 올 때(kick)마다 상태를 계산해서, 값이 바뀌었을 때만 보냅니다. 1 s 타이머는 여전히 화면이 보일 때만 돕니다(슬립 문제를 만들지 않도록 깨우는 횟수는 늘리지 않았습니다).
- 버전 0.1.108 (`component.json`). 소스는 `src/main.cpp`. 빌드 바이너리는 아직 새로 만들지 않았습니다(빌드는 사용자 WSL에서).
- 차에서 확인할 것: MAIN이 숨겨진 상태에서 경고가 날 때 `gong rule: ... warn 1` 줄과 gong 요청이 찍히는지, 그리고 화면을 다시 켰을 때 상태가 맞는지.

# lane-camera-sidecar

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

네이티브 도구(tool) 컴포넌트입니다. 드라이브 레코더의 카메라 프레임(RAM, H.264)을 읽어
차량 측방 존재 여부를 판정하고, 결과를 로컬 소켓으로 내보냅니다. 화면은 그리지 않습니다.
화면은 별도 앱 `lane_change_alert`(JS)가 맡습니다.

## 현재 상태 (component.json 0.1.75, 코드 전체 재분석 2026-12-09)

이 절이 아래의 모든 옛 절과 어긋나면 이 절을 우선합니다. 옛 절은 기록으로 남겨 두며, 아래 "옛 기록의 정정"에 틀린 내용을 적었습니다.

### 실행 파일과 설치

- 바이너리 `lane-camera-sidecar`(0.1.75). 설치 목록은 `component.json`의 `files`, `units`, `enable`입니다.
- 설치 파일: 실행 파일, 모델 세 폴더(`yolo11n_320x160_int8_ncnn/`, `yolo11n_320x160_fp16_ncnn/`, `yolo11n_320x160_ncnn/`의 `model.ncnn.param`과 `model.ncnn.bin`), 소켓 유닛과 서비스 유닛입니다.
- 기본 모델 폴더는 실행 파일 옆의 `models/yolo11n_320x160_int8_ncnn`입니다(`--model`로 바꿉니다).
- 샘플링 설정은 `/var/opt/public/oap/oap_12234/data/lane_camera_sidecar.conf`에 `fps=N`으로 저장되고, 없으면 3 fps입니다(`--fps-file`).

### 입력과 디코드

- 입력: AVB 카메라 스트림(`--avb`, 기본 값은 `main.cpp`), RTP/H.264 복원(`rtp_h264.cpp`), 픽처 분할과 AUD/SPS/PPS 처리(`au_stream.cpp`, `au_prep.cpp`, `msdk_decoder.cpp`의 `with_param_sets`).
- 디코드: 기본은 Intel Media SDK GPU 디코더(`msdk_decoder.cpp`, `MsdkFrameDecoder`)입니다. 그림을 못 내면 FFmpeg 소프트웨어 디코더로 바뀝니다(`ff_frame_decoder.cpp`). 앱의 `decoder` 줄(1 = GPU, 0 = 소프트웨어)로 고릅니다.
- 샘플링: 페어(후방, 측방)마다 픽처 15장/s 가운데 `fps` 값만큼 샘플을 뽑습니다(`main.cpp`의 credit 방식). 허용 값은 5, 4, 3, 2이고 기본은 3입니다. `yolo_worker.h`의 `kSampleEvery = 3`(5 fps 고정)은 현재 실행 경로에서 쓰지 않고 `tools/yolo_worker_test.cpp`만 씁니다.

### 감지

- 런타임: ncnn, `NcnnDetector`(`ncnn_detector.cpp`, `LCS_NCNN`). 페어마다 워커 하나(`yolo_worker.cpp`)이며, 워커는 자기 디텍터만 씁니다. 두 디텍터는 모델 가중치를 공유합니다(`open_shared`).
- 입력 320x160, 임계값 conf 0.25 / IoU 0.45 (`main.cpp`).
- 모델 선택: 앱 `model` 줄의 `int8`(기본), `fp16`, `fp32`가 위 세 폴더 중 하나를 고릅니다. 다른 값은 거부합니다(`set_model_choice`).
- 판정 규칙(`detect_inferencer.cpp`): 깜박이 쪽 존(`zone_left`/`zone_right`)과 박스가 겹치면 히트입니다. 박스는 ROI 행 범위(`roi_r0`~`roi_r1`)와 최소 높이(`min_h`)를 넘어야 합니다. 후방은 `need_hits` 이상 히트일 때 판정합니다. 겹침은 박스 전체로 봅니다(`box_hits`, 0.1.65).
- 경고 판정(`main.cpp`의 Judge): 깜박이가 켜진 쪽의 히트가 `kHitHoldS`(1.0 s) 안에 있으면 warn입니다. 두 페어 가운데 하나라도 히트이면 됩니다.

### 상태, 명령, 소켓

- 소켓(`/dev/shm/lane-camera-sidecar/`, systemd 소켓 활성화, 그룹 tm_oap_app): `ctl.sock`(상태 요청, 로그 요청 `log`), `cmd.sock`(명령 한 줄씩), `event.sock`(상태 줄 푸시, 채널 0), `log.sock`(로그 줄 푸시, 채널 1). 연결 때 event.sock과 log.sock은 스냅샷을 먼저 보내고, 스냅샷이 다 가지 않으면 클라이언트를 받지 않습니다(0.1.74).
- 명령(`cmd.sock`, 줄 끝은 `\n`): `set <receive 0|1> <side left|right|none>`, `speed <km/h|na>`, `fps <5|4|3|2>`, `tz <분>`, `decoder <0|1>`, `model <int8|fp16|fp32>`, `engine <ncnn|openvino>`(0.1.77). 응답은 `ok` 또는 `err`입니다.
- 상태 줄(event.sock, `ctl.sock` 응답): `status\t1\t<state>\t<receive>\t<analyse>\t<phase>\t<mapped>\t<score>\t<warn>\t<camera>\t<analysis>\t<input>\t<decoder>\t<model>`. 앱은 9번째 필드(warn)를 읽습니다(0-base로 f[8]).
- warn 필드: 마지막 분석 결과가 warn이면 1로 보내되, 분석 뒤 `kWarnHoldS`(1.0 s)가 지나면 0입니다(`input_state.cpp`). 분석 결과가 없으면 warn은 0입니다.
- 상태는 값이 바뀔 때만 푸시합니다(`StatusNotifier`, 200 ms마다 다시 계산). 값이 그대로면 줄이 나가지 않으므로, 소켓이 살아 있어도 상태 줄이 없으면 "멈춤"과 구별되지 않습니다. 앱은 깜박이 요청이 끊기는 것으로 정지를 판단합니다(앱 0.1.104~0.1.107).

### 빌드

- `make target`(Docker, Ubuntu 18.04, glibc 2.27, gcc 7.5)으로 바이너리를 만듭니다. 이 타깃은 `-DLCS_NCNN`과 `libncnn.a`를 링크하고 `src/msdk_decoder.cpp`와 FFmpeg를 함께 링크합니다.
- ONNX Runtime(`ort_detector.cpp`)과 움직임 검사(`motion_flow.cpp`, `pipeline.cpp`)는 빌드에 들어가지 않습니다.

### 옛 기록의 정정

- 0.1.22~0.1.25 절의 "YOLO를 실행 경로에서 뺐다"와 "차에서 ncnn 감지가 돌지 않는다"는 옛 상태입니다. 0.1.36에서 YOLO INT8을 다시 실행 경로에 올렸고, 지금 차 바이너리(0.1.75)는 ncnn 감지를 실행합니다.
- 0.1.25 절의 "YOLO 모델 설치를 뺐다"도 옛 상태입니다. 지금 설치 목록에는 INT8, FP16, FP32 세 모델이 있습니다.
- "감지 런타임(ONNX Runtime, ncnn)은 차에서 실행한 적이 없다"(옛 현재 상태 절)는 옛 기록입니다.
- 0.1.36 이전의 "5 fps 고정"(`kSampleEvery`)은 0.1.45 이후 fps 설정으로 바뀌었습니다.
- Makefile 50~52행의 "unit build는 FFmpeg만 쓰고 ncnn을 링크하지 않는다"는 주석은 틀렸습니다. 실제 규칙은 ncnn을 링크합니다. 주석은 아직 고치지 않았습니다(코드 변경).
- `yolo_worker.h` 4행과 41행의 `kSampleEvery` 설명(5 fps)과 `main.cpp` 16~17행의 "every third picture" 설명은 옛 것입니다.
- 앱 쪽 0.1.67 이후 경고음 설명(정지 유예 1초, 소켓 끊김 3초 정지)은 0.1.104에서 바뀌었습니다(앱 README 참고).

## 프로토콜 v1

클라이언트가 연결하면 서버가 한 줄을 보내고 닫습니다. 탭으로 구분합니다.

    status \t 1 \t state \t receive 0|1|na \t analyse left|right|none|na \t phase|na \t mapped 0|1 \t score|na \t warn 0|1 \t camera off|err|wait|ok|lost|na

- `state`: `stub`(명령 없음), `ok`(명령 수신 중), `nodata`(1 s 넘게 명령 없음 → 중지). `error`는 추후
- `receive`: 1이면 수신 중(속도가 기준 이상), 0이면 중지, 모르면 `na`
- `analyse`: 분석 중인 쪽 `left`/`right`, 분석 안 함 `none`, 모르면 `na`
- `phase`: 마지막 판정. `not_receiving`, `idle`, `unmapped`, `ready`, 없으면 `na`
- `mapped`: 좌우 쌍 태그가 둘 다 정해졌으면 1
- `camera`: 카메라 링크(AVB 브리지). `off`(`--no-avb`), `err`(브리지가 수신자 생성/등록을 거부), `wait`(등록됨, 아직 패킷 없음), `ok`(1 s 안에 패킷 있음), `lost`(1 s 넘게 패킷 없음), `na`(모름). 필드는 끝에 추가되어 이전 형식을 읽는 쪽은 9번째까지만 보면 됩니다.
- `score`: 마지막 분석 점수(소수 둘째 자리), 없으면 `na`
- `warn`: 마지막 분석이 경고였으면 1
- 소켓 경로: `/dev/shm/lane-camera-sidecar/ctl.sock` (`--socket PATH`로 바꿀 수 있음)
- 형식 검사: `make status-test`. 실행 예: `lane-camera-sidecar --socket /tmp/s.sock` 후 `socat - UNIX-CONNECT:/tmp/s.sock`

0.1.10부터 `main`은 파이프라인 상태를 보냅니다. 감지기가 없으면(모델 열기 실패, 호스트 빌드) `phase`는 나오지만 `warn`은 항상 0입니다.

## 명령 소켓 (입력: UI 앱 → 사이드카)

- 소켓 경로: `/dev/shm/lane-camera-sidecar/cmd.sock` (`--cmd PATH`로 변경). 권한 0660.
- 한 연결에 한 줄을 보내고, 응답 한 줄을 받은 뒤 닫습니다.
- 명령: `set \t <receive 0|1> \t <analyse left|right|none>`
  - `receive 1`: 속도가 기준 이상 → 수신 유지(1 s 창을 채움). 기준은 UI 앱 설정 `speedThreshold`(10~40 km/h, 5 단위, 기본 25)
  - `analyse left|right`: 수신 중 해당 깜박이 쪽을 분석. 깜박이가 0이면 `none`
  - 속도가 떨어지면 `set 0 none`으로 중지
  - 응답: `ok` 또는 `err \t bad command`
- 명령은 0.5 s마다 보내고, 1 s 넘게 없으면 `nodata`가 되어 수신과 분석이 멈춘 것으로 봅니다.
- 깜박이 레버: 좌 0x04(5회 후 꺼짐), 0x08(계속) → `left`. 우 0x01(5회 후 꺼짐), 0x02(계속) → `right`.
- 검사: `make status-test`. PC에서 소켓 왕복을 확인했습니다(`set 1 left` → `ok 1 left`, `set 0 none` → 중지, 1.2 s 뒤 `nodata`).
- 차에서 아직 확인하지 않은 것: 앱 런타임의 `net` 모듈 동작(녹화 앱 `oap-driverecorder-next`가 같은 방식으로 `net.connect`를 씁니다), `/dev/shm` 접근 권한, 속도 단위(km/h 가정).

## 동작 로직 (v1, 확정 전)

차량 속도가 설정값 이상이고 깜박이가 켜졌을 때만 추론합니다. 평소에는 영상을 디코드하거나 추론하지 않습니다.

1. 수신 조건: 차속이 설정값 이상이면 스트림을 계속 받습니다. 설정값은 10에서 40까지 5 단위이고 기본은 25입니다. 단위는 km/h로 가정했습니다(확인 필요).
2. 버리기: 깜박이가 꺼져 있으면 추론하지 않습니다. 디코드도 하지 않고, 1초보다 오래된 프레임은 버퍼에서 지웁니다.
3. 순환 버퍼: 수신 중에는 항상 최근 1초 분량의 프레임만 유지합니다(깜박이와 무관). 장기 저장이 아니라 순환 버퍼이며, 깜박이를 켜는 순간에도 직전 1초가 있어야 하기 때문입니다.
4. 깜박이: 왼쪽은 0x04, 0x08, 오른쪽은 0x01, 0x02입니다(`IndicatorSteeringColumn`, 차에서 확인).
5. 해당 방향 프레임만 골라 디코드하고 추론합니다. 1초 분량에서 몇 장만 디코드하면 됩니다.
6. 위험하면 경고음을 내고 UI에 표시합니다.

부하 추정(저장된 클립 기준, 실시간 값은 차에서 측정 필요):
- 비트레이트 약 2.7MB/s, 1초 버퍼는 약 2.7MB(한쪽 쌍만 유지하면 약 1.4MB)입니다.
- 메모리와 복사 부하는 무시할 수준입니다. 실제 부담은 스트림을 받아 프레임 경계를 자르는 작업입니다.
- 디코드는 트리거 시에만 하므로 평소 부하는 거의 없습니다.

구현 상태: `src/lane_logic.{h,cpp}`에 로직이 있고, `tools/logic_test.cpp`의 시나리오 테스트(임계값 보정, 깜박이 비트, 수신 게이트, 1초 버퍼, 미매핑 시 미분석, 쌍 선택, 좌우 쌍 분리, 수신 중단 시 버퍼 비움)가 통과했습니다. 쌍 매핑은 설정값(-1)으로 비워 두었으므로 판독 전에는 추론하지 않습니다. 추론과 디코드 연결은 아직 없습니다.

## 클립 분석으로 확인된 사실

샘플 클립 두 개(10초, 30초)에서 같은 패턴을 확인했습니다.
- IDR 프레임은 0개이고, 모든 프레임이 I 슬라이스(NAL 타입 1)입니다. 프레임마다 SPS, PPS, AUD, SEI가 같이 들어 있어서, 프레임 하나를 떼어도 디코드됩니다(PC의 FFmpeg로 확인).
- 프레임 경계는 AUD(타입 9)로 나뉩니다. 10초 클립은 303프레임, 30초 클립은 910프레임입니다(약 30fps).
- SEI의 user data에 "01 33 32 XX" 형태의 태그가 있고, XX는 프레임마다 9와 10이 번갈아 나옵니다. 이 값이 쌍 번호입니다(해석은 확인 필요).
- 쌍 분석(20261205_103946 클립, 606프레임, 2026-12-05): 태그는 10, 9, 10, 9... 로 번갈아 나오고(각 303개). 한 모자이크 안에 있는 두 절반은 같은 태그 프레임에서 함께 바뀝니다. 같은 태그끼리는 연속 프레임과 i+2 프레임이 비슷하고(왼쪽 절반 차이 평균 6.8), 태그가 다른 i+1 프레임과는 차이가 큽니다(42.9). 오른쪽 절반도 같은 패턴입니다(7.9 대 27.2). 즉 한 모자이크 프레임은 쌍 9 또는 쌍 10 중 하나의 장면이고, 두 쌍이 프레임마다 번갈아 들어옵니다.
- 쌍 역할(사용자 확인, 2026-12-05): 쌍 10은 좌/우 측면 쌍이고, 쌍 9는 앞/뒤 쌍입니다. 쌍 10 사진의 오른쪽 절반(파란색 영역)이 우측 카메라이고, 쌍 9 사진의 오른쪽 절반(빨간색 영역)이 후방 카메라입니다. 쌍 10의 왼쪽 절반이 좌측 카메라이고, 쌍 9의 왼쪽 절반이 앞입니다(나머지 절반으로 추정).
- 설계 영향: 한 사진에 한쪽 쌍만 있으므로, 0.3 s 주기 분석에서 쌍을 섞으면 안 됩니다. 분석 전에 태그로 사진을 나누거나, 같은 쌍의 사진끼리 묶어서 판정해야 합니다.
- 같은 SEI에 날짜와 시각 값이 들어 있는 것으로 보입니다. 10초 클립에서 21:30:24로 읽혔는데, 파일 이름 21:30:34의 10초 전 구간과 맞습니다(해석 확인 필요).
- 저장 경로는 인코딩을 하지 않고 압축된 패킷을 TS로 묶는 것으로 보입니다(바이너리 문자열 기준).

디코더 인터페이스: `src/frame_decoder.h`의 `FrameDecoder`는 한 프레임(AU)을 받아 NV12를 돌려줍니다. PC 구현은 `tools/decode_test.cpp`의 ffmpeg CLI이고, 차 구현은 MSDK/VA-API로 나중에 씁니다. 호스트 테스트에서 클립의 프레임 101장을 전부 디코드했습니다(`make decode-test`).

중요한 발견: 이 스트림에는 IDR이 없어서 ffmpeg는 기본 설정으로 I 프레임 일부를 키프레임으로 보지 않고 출력하지 않습니다. `-flags2 showall`을 주면 전부 출력됩니다. 차의 MSDK 디코더도 같은 정책을 가질 수 있으니, 차에서 IDR 없이 I 프레임을 전부 출력하는지 반드시 확인해야 합니다.

## 미확인 사항

- 쌍 10 좌/우 절반 매핑: 오른쪽 절반이 우측 카메라인 것은 사용자가 확인했습니다. 왼쪽 절반이 좌측 카메라인 것은 나머지 절반으로 추정한 것이라 같은 방식으로 한 번 더 확인해야 합니다.
- 속도 단위(km/h 가정)와 `statusCarSpeed2` 값의 정확성은 계기판과 대조해야 합니다.
- 차의 MSDK 디코더가 IDR 없는 I 프레임을 전부 출력하는지 확인되지 않았습니다(ffmpeg는 기본 설정에서 일부를 버렸습니다).
- 실시간 스트림의 비트레이트와 CPU, 메모리 부하는 차에서 측정해야 합니다.
- 받기만 하는 단계의 메모리 증가 여부는 메인 수신기 사례(276MB에서 529MB)가 있어서 따로 확인해야 합니다.

## 복구 지점 SEI 삽입 (결정)

- 클립의 모든 프레임이 I 프레임이고 IDR이 없으므로, I 슬라이스인 AU에는 AUD 바로 뒤에 복구 지점 SEI(`00 00 00 01 06 06 01 C4 80`)를 항상 넣고 디코더에 넘깁니다.
- P/B 프레임에는 넣지 않습니다(잘못된 복구 지점 표시가 되기 때문).
- 검증: `make au-prep-test` 후 `build/host/au_prep_test /tmp/pics` 결과가 I 프레임 101장, showall 없이 디코딩 101장, 실패 0입니다.
- 차의 MSDK가 이 SEI를 어떻게 처리하는지는 차에서 확인해야 합니다.
- 파이프라인 검증: `make pipeline-test` 후 `build/host/pipeline_test /tmp/pics`. 좌측 깜박이, 속도 30으로 101장을 흘리면 Ready 101회, 선택 196장, 디코딩 196장, 실패 0입니다. 추론 주기는 0.3 s로 제한했습니다(`LogicConfig::infer_period_s`). 같은 입력에서 Ready 29회, 선택 56장, 디코딩 56장, 실패 0입니다. `logic-test`에 주기 검사(G)를 추가했습니다.

## 파이프라인 (`src/pipeline.h`, 입출력 없음)

- `Pipeline::on_picture(tag, t, index, annexb)`: 최근 1 s의 사진을 보관하고, `LaneLogic`이 Ready를 내면 선택된 사진을 `prepare_picture`로 준비해 디코딩한 뒤(오래된 순서) `Inferencer`에 넘깁니다.
- `Pipeline::set_state(kmh, side)`: 속도와 깜박이 쪽을 받습니다. 속도가 기준 아래로 내려가면 보관한 사진도 비웁니다.
- 차에서는 AVB 수신 쪽이 `on_picture`를 호출하는 구조입니다. 수신부는 아직 없습니다.
- `src/ts_demux.cpp`: 녹화 클립(.ts)에서 사진을 꺼냅니다. `clip_inspect`와 파이프라인 테스트가 함께 씁니다.
- `tools/pipeline_test.cpp`는 덤프 폴더 또는 녹화 클립(.ts)을 받아 파이프라인에 흘립니다. 사진 시간은 30장/s로 가정합니다.
  - 10 s 클립(303장): Ready 32, 선택 152, 디코딩 152, 실패 0, 경고 0. 점수 0.00~2.48.
  - 30 s 클립(910장): Ready 96, 선택 470, 디코딩 470, 실패 0, 경고 0. 점수 0.00~2.84(왼쪽 최대 3.14).
  - 두 클립 모두 주차 중이라 움직임이 없습니다. 임계값 판단은 주행 클립 이후입니다.

## 추론 인터페이스 (자리 표시자)

- `src/inferencer.h`: `Inferencer::infer(frames, side)`가 디코딩된 사진(오래된 순서)과 깜박이 쪽을 받아 `Verdict{warn, score}`를 돌려줍니다.
- `src/motion_inferencer.cpp`: 모델 없이 연속 사진의 휘도 평균 절대차를 점수로 씁니다. 전체 Y 평면을 쓰고 ROI는 없습니다. 임계값 4.0은 추정값이라 튜닝하지 않았습니다.
- 파이프라인 검증 결과: Ready 29회, 디코딩 56장, 추론 29회, 경고 0회(이 클립에서는 경고가 나지 않음).
- 점수 분포(10 s 클립, 주차 중 야간): 모자이크 왼쪽 절반 2.57~2.62, 오른쪽 절반 2.30~2.37. 움직임이 거의 없어서 값이 잡음 수준입니다. 임계값은 이 클립으로 정할 수 없으므로 주행 중 클립(깜박이 on 포함)이 필요합니다.
- 모자이크 한 장(1280x480)에는 한 쌍의 카메라 두 대가 좌우로 들어 있고, 쌍 9와 10이 프레임마다 번갈아 옵니다. 쌍 10은 좌/우 측면(왼쪽 절반 좌측, 오른쪽 절반 우측), 쌍 9는 앞(왼쪽 절반)/후방(오른쪽 절반)입니다.
- 실제 추론 엔진(ONNX Runtime, OpenVINO 등)은 차의 glibc 2.27 제약 때문에 빌드 방식을 먼저 정해야 합니다.

## 물체 감지 실험 (PC, 2026-12-05)

- 모델: YOLO11n(Ultralytics). 라이선스: AGPL-3.0이 기본이고, 제품에 넣으려면 Enterprise 라이선스 또는 프로젝트 전체 공개가 필요합니다. 제품화 전에 결정해야 합니다.
- 입력: 10 s 클립에서 3장/s로 뽑은 11장을 모자이크 좌/우 절반(640x480)으로 나눈 22장.
- FP32(ONNX, 640): 자동차 0.89~0.93(주차된 차), 사람 0.26~0.43(약함), 건물을 기차로 오인 0.27~0.44. 약 164 ms/장(2코어 컨테이너, 전처리 포함).
- INT8 (헤드 FP32 유지, MinMax 보정): 자동차 0.88~0.90, 위치는 FP32와 거의 같음. 사람은 0.49 하나만 남고 약한 검출은 빠짐. 약 62 ms/장.
- 헤드까지 양자화하면 점수가 0이 되거나 검출이 사라졌습니다.
- 한계: 주차 중 야간 장면 11장뿐이고, 헤드 유닛(Atom)에서는 시간이 다릅니다. 실측 전까지 속도 판단은 보류합니다.
- 재현: `tools/yolo_int8.py HALVES_DIR OUT_DIR`.

## OpenVINO 실험 (PC, 2026-12-05)

- 런타임: OpenVINO 2026.5 (CPU 플러그인만 사용 가능, PC에는 GPU 장치 없음). 양자화: NNCF, 헤드(`model.23`)는 float 유지, 보정은 22장 절반 영상.
- 결과(모델 실행 시간만, 전처리·NMS 제외, 2코어 Xeon 컨테이너, 22장 평균):
  - 320 FP32 9 ms, 320 INT8 10 ms
  - 416 FP32 13 ms, 416 INT8 18 ms
- 검출: 320과 416 모두 주차된 차 4곳(0.83~0.92)을 같은 위치로 잡았습니다. 약한 사람 검출은 두 크기 모두에서 빠졌습니다.
- 이 PC에서는 INT8이 FP32보다 빠르지 않았습니다. INT8 속도 이득은 CPU 명령어 지원에 따라 달라서, 헤드 유닛(Atom)에서 따로 재야 합니다.
- 설계 메모: 감지는 Ready마다 전체 5장이 아니라 가장 최근 사진 한 장(좌/우 절반)에만 돌리는 것이 부하 면에서 맞습니다.
- 헤드 유닛의 HD 505 GPU 실측은 아직 없습니다. 차의 OpenVINO 런타임 호환(glibc 2.27, GLIBCXX 3.4.24)은 확인하지 못했습니다.

## 감지 엔진 연결 (PC 검증, 2026-12-05)

- `src/yolo_decode.cpp`: YOLO 출력(84 x N) → 박스, 클래스별 NMS. Ultralytics NMS 결과와 같습니다(`make detect-test`의 yolo_decode 검사).
- `src/nv12.cpp`: 모자이크 한 절반을 RGB CHW float로 바꿉니다(BT.601 limited). 회색 프레임 검사 통과.
- `src/detector.h`: 감지 백엔드 인터페이스. OpenVINO C++ 백엔드는 아직 없습니다. OpenVINO C++ SDK가 있는 환경(차 또는 WSL)에서 구현해야 합니다.
- `src/detect_inferencer.cpp`: 쌍 9 사진(후방, 오른쪽 절반)에서 구역 판정을 하고, 박스를 모자이크 좌표로 되돌립니다. 차량 클래스(자전거, 자동차, 오토바이, 버스, 트럭)가 기준 점수 이상이고 하단 중앙점이 구역 안이면 경고 후보입니다. 사람은 경고 기준에 넣지 않았습니다. 아래 '후방 경고 구역과 판정' 항목이 현재 기준입니다.
- `Inferencer::frames_needed()`: 엔진이 필요한 최근 사진 수를 알려 줍니다. 감지 엔진은 1이라서, 파이프라인은 선택된 5장 중 최근 1장만 디코딩합니다.
- 검사: `make detect-test`(기준 텐서는 `build/ref`에 있음 → 이 폴더는 git에 넣지 않음). 결과: 박스 좌표 매핑과 경고 검사 통과.
- 아직 없는 것: 실제 감지 백엔드, 좌우 쌍과 절반의 매핑, 헤드 유닛에서의 시간.

## 후방 경고 구역과 판정 (PC 검증, 2026-12-05)

- 판정 시작: UI 앱이 차속이 설정값(10~40 km/h, 기본 25) 이상이고 깜박이가 켜졌을 때 `set 1 left|right`를 보냅니다. 이때부터 판정이 시작됩니다. 깜박이가 꺼지거나 속도가 내려가면 `set 0 none`으로 중지하고 버퍼를 비웁니다.
- 판정 창: 시작 시점보다 1초 전 프레임부터 분석합니다. 프레임은 1초 순환 버퍼에서 고르고, 분석 간격은 0.3초입니다(`LogicConfig::infer_period_s`).
- 판정 입력(2026-12-05 사용자 확인): 후방 검사는 쌍 9 사진의 오른쪽 절반(후방)을 씁니다. 측면 검사는 쌍 10 사진의 감지 방향 절반을 씁니다(좌측 방향은 왼쪽 절반, 우측 방향은 오른쪽 절반). 두 검사 중 하나라도 맞으면 경고합니다. 이 OR 조건은 구현 시 정한 해석입니다.
- 위험 판정 결과: 위험하면 경고음을 내고 UI에 표시합니다(프로토콜의 `warn 1`). 위 동작 로직(v1)과 같은 흐름입니다.
- 아직 정하지 않은 것: 띠 판정의 높이 조건, 측면 검사와 후방 검사의 OR 조건(이번 구현은 둘 중 하나로 경고), 방향별 측면 절반 매핑 검증(쌍 10 왼쪽 절반이 좌측 카메라인지는 추정).
- 클립 전체 프레임 판정(깜박이·차속 조건 없이, 2026-12-05, 모델 YOLO11n FP32 640, 조건: 차량 클래스, 신뢰도 0.25, 후방은 높이 10% 이상, 띠는 높이 조건 없음):
  - 103946 클립(쌍 9 303장, 쌍 10 303장): 후방 구역 193장(1–251, 259–261, 471, 479–605 구간), 좌측 띠 127장(프레임 번호 0–188, 200, 216–220, 466–468, 498–554), 우측 띠 199장(0–396 연속).
  - 100640 클립(쌍 9 304장, 쌍 10 303장): 후방 구역 89장(0–46, 292–310, 310–422 구간 등), 좌측 띠 80장(31–73, 423–587 구간), 우측 띠 0장.
  - 띠 검출 박스는 실제 차량(SUV, 승합차)의 하단이 띠 안에 들어온 것을 확인했습니다(검사 이미지 band_view.png, 프레임 100·200·300). 그림자와 자차 보닛은 검출되지 않았습니다.
  - 주의: 위 수치는 클립의 모든 프레임에 판정을 돌린 값입니다. 실제 동작은 깜박이가 켜지고 차속이 기준 이상일 때만 판정하므로, 이 수치로 경고 빈도를 판단하면 안 됩니다. 깜박이와 차속 구간을 알아야 다시 셀 수 있습니다.
- 좌표: 화면 비율(0~1, x는 가로 폭, y는 세로 높이 기준). 모델 입력(640x640)의 세로 비율도 같아서 그대로 씁니다. 꼭짓점은 빨간 선 픽셀에서 추출했습니다.
  - 좌측 구역: (0.002, 0.639), (0.242, 0.568), (0.422, 0.572), (0.399, 0.591), (0.000, 0.952)
  - 우측 구역: (0.585, 0.580), (0.742, 0.575), (0.999, 0.652), (0.999, 0.999), (0.949, 0.999)
  - 픽셀(640x480) 기준: 좌측 (2, 307), (155, 273), (270, 275), (256, 284), (0, 457) / 우측 (374, 278), (475, 276), (640, 313), (640, 480), (608, 480)
- 판정 기준: 차량 박스(자동차, 오토바이, 버스, 트럭)의 하단 중앙점이 구역 안에 있으면 그 사진은 "구역 진입"입니다. 신뢰도는 0.25 이상만 봅니다. 사람은 넣지 않습니다.
- 판정 코드(구현, 2026-12-05): `src/detect_inferencer.{h,cpp}`.
  - 후방(쌍 9, 오른쪽 절반): 다각형 구역(`DetectRule::zone_left`, `zone_right`)에 차량 박스의 하단 중앙점이 들어가면 후보입니다. 높이는 화면 높이의 10% 이상이어야 합니다.
  - 측면(쌍 10, 감지 방향 절반): 붉은 띠(`band_y1` 0.65 ~ `band_y2` 0.99, 화면 전체 폭)에 차량 박스의 하단 중앙점이 들어가면 후보입니다. 띠 검사에는 높이 조건을 두지 않았습니다.
  - 각 검사는 `need_hits`(기본 2)장 이상의 사진에서 후보가 있어야 경고가 됩니다.
  - 프레임 태그는 `Frame::tag`로 파이프라인이 채웁니다. 감지 박스는 `Verdict::detections`(후방)와 `Verdict::side_detections`(측면)로 로그에 남깁니다.
- 검사: `make detect-test`의 `detect_test`(검출 결과를 합성해서 쓰므로 모델 파일 없이 실행). 샌드박스 gcc에서 `-Werror`로 빌드하고 모든 검사를 통과했습니다. 빌드 이미지와 차에서는 아직 실행하지 않았습니다.
- 클립 검증(`20261205_103946` 20초 클립, 606프레임): 하단 중앙점 기준으로 좌측 구역에 들어간 사진은 254개, 우측 구역은 245개였습니다. 다만 이 수치는 쌍 9와 10 사진을 모두 센 값이라 틀립니다. 쌍 9 사진만 다시 세야 합니다. 연속 프레임 조건이나 최소 높이 조건은 아직 넣지 않았습니다.
- 예: 337번 프레임(우측 절반)에서는 왼쪽 가장자리 차(0.82)와 가운데 차(0.65)의 하단 중앙점이 구역보다 위에 있어서 경고가 나지 않습니다. 구역 경계 바로 위라서 기준이 조금 바뀌면 판정이 달라질 수 있습니다.
- 아직 확인하지 않은 것: 실제 차선과 구역 위치가 맞는지(여러 장면), 차에서의 판정 시간, 깜빡이·속도 조건과의 연결.

## 작업 기록 (2026-12-05, 커밋 전)

### 디코드 경로

- MSDK GPU 디코드(`DecodeFrameAsync`)는 -16(UNDEFINED_BEHAVIOR)으로 실패했고, 여러 번 시도했지만 해결하지 못했습니다.
- VA-API 경로도 막혔습니다. 차의 libva는 1.9900이고 빌드 이미지의 libva는 2.x라서 patchelf로 NEEDED를 바꾸고, 누락 심볼(`vaExportSurfaceHandle`, `vaSetErrorCallback`, `vaSetInfoCallback`)은 `libvastub.so.1`로 채웠습니다. 그래도 매핑이 `VA_STATUS_ERROR_INVALID_CONTEXT`로 실패해 이 경로는 중단했습니다.
- 결정: ffmpeg 소프트웨어 디코드를 씁니다(`FfH264Decoder`, thread_count 1, LOW_DELAY, SHOW_ALL). 차에서 실측한 디코드 시간은 16~20 ms/장입니다(사용자 실측, 측정 날짜 기록 없음).
- 파이프라인은 디코드가 성공하면 `Frame::tag`(쌍 9 또는 10)를 채웁니다.

### 차 CPU

- Intel Atom x7-A3960(Goldmont, Apollo Lake): SSE4.2 지원, AVX2 미지원. 앞선 안내의 AVX2 표기는 잘못이었습니다.
- 따라서 AVX2 전제의 추론 런타임 빌드는 쓸 수 없습니다. 공식 ONNX Runtime 사전 빌드가 SSE4.2 CPU에서 실행되는지는 확인하지 못했습니다(불법 명령 오류 위험).

### ONNX Runtime (CPU, dlopen)

- 런타임: `third_party/onnxruntime/lib/libonnxruntime.so.1.20.1`(16,559,416 bytes, SHA-256 `be3dd32e78f6906fd4fa6208dbd296031fa1c3ffb42b40f706cf68d3de269f2b`). 사용자가 해시를 확인했습니다.
- 헤더: conda-forge `onnxruntime-cpp` 1.31.1(ORT_API_VERSION 31). GitHub 접근이 막혀 공식 저장소에서 받지 못해 이 헤더를 썼습니다. 헤더가 `noexcept`를 쓰므로 해당 번역 단위만 `-std=c++17`로 컴파일합니다.
- 런타임(1.20.1)과 헤더 버전이 다르므로 `GetApi(20)`을 명시적으로 씁니다.
- `src/ort_detector.{h,cpp}`: `dlopen`으로 열고, 입력 `images`, 출력 `output0`를 씁니다. 출력 `[1,84,8400]`을 `yolo_decode`(80 클래스)로 변환합니다. 샌드박스에서 1 스레드 약 90 ms로 확인했고, 차에서는 아직 돌리지 않았습니다.
- `tools/ort_bench.cpp`: `ort_bench LIBONNXRUNTIME MODEL.onnx [iterations] [threads]`. Makefile에 `$(BUILD)/target/ort_bench` 규칙과 target-in-docker 항목을 추가했습니다.

### ncnn (차 CPU 대안)

- 저장소: `C:\Projects\idrive7\ncnn`(NCNN_RUNTIME_CPU ON). NCNN_OPENMP는 기본 ON이라 차에 libgomp가 있어야 합니다. 차에 있는지는 확인하지 않았습니다.
- 모델: `models/yolo11n_640_ncnn/`(model.ncnn.param, model.ncnn.bin SHA-256 `473134686ff9f37d94486736e61e0dd56bf0e5a9851e205c923b201ac80146ee`, metadata.yaml). 입력 `in0`, 출력 `out0` [1,84,8400]. 샌드박스에서 출력 형식을 확인했습니다.
- 정적 라이브러리 빌드와 ncnn 감지 백엔드는 아직 없습니다.

### 차에서 확인할 것 (대기)

- `ort_bench`를 차에서 실행해 SSE4.2 명령 오류가 없는지 확인
- `lscpu`, `df -h /var/opt`, libgomp 존재 여부(`ls /usr/lib/x86_64-linux-gnu | grep -i gomp`) 확인
- ncnn 정적 라이브러리를 Docker 18.04 이미지에서 빌드하고 OpenMP 사용 여부 결정
- MSDK 디코드의 IDR 없는 I 프레임 처리(위 중요한 발견 항목) 확인

### 추론 엔진 결정 (2026-12-06)

- 1순위는 ncnn이다. 차 CPU가 SSE4.2만 지원하므로 외부 의존성이 없고 SSE4.2 커널이 있는 ncnn을 쓴다(전략 문서 기준). ONNX Runtime(`ort_detector`, `ort_bench`)은 PC 비교용으로만 남기고 차 빌드에는 넣지 않는다.
- 입력은 640x640을 유지한다. 원본은 모자이크 1280x480이고, 카메라 한 대는 640x480이다. 640x640은 이 640x480 절반을 세로로 늘린 모델 입력이다. 320x320으로 줄이면 멀리 있는 차의 픽셀이 줄어 검출이 약해지므로, 차에서 시간을 잰 뒤에만 바꾼다. 4분할 스티칭은 연산량이 640과 같아 속도 이득이 없다.
- 연산량을 줄이는 방법은 입력 해상도를 낮추는 대신 후방 구역과 측면 띠 주변만 잘라서 넣는 것이다. 차에서 측정한 뒤 정한다.
- ncnn 빌드: `tools/build_ncnn.sh`(CPU 전용, Vulkan 끔, 정적 라이브러리, `NCNN_RUNTIME_CPU=ON`). OpenMP는 차의 libgomp 확인 전까지 끈다.
- 감지 백엔드: `src/ncnn_detector.{h,cpp}`(`Detector` 구현). 입력 `in0`, 출력 `out0`(84 x 8400). 출력 배치가 `c=1,h=84` 또는 `c=84,h=1`인 두 경우를 모두 읽는다. 빌드와 실행은 아직 하지 않았다.
- 벤치: `tools/ncnn_bench.cpp`, `make ncnn-bench-target`(ncnn 라이브러리가 먼저 있어야 한다).
- 아직 하지 않은 것: ncnn 빌드(Docker 18.04), 차에서 `ncnn_bench` 실행, 차의 libgomp와 OpenMP 결정, 출력 배치 확인(실제 모델로 한 번 돌려야 한다).

### ncnn 빌드 결과 (WSL, 2026-12-06)

- 빌드 이미지: renderd의 `cluster-render-build`(Ubuntu 18.04, gcc 7.5, glibc 2.27) 위에 cmake 3.27.9를 pip로 더한 `sidecar-ncnn-build:1`. 18.04의 apt cmake는 3.10이라 ncnn 요구(3.12 이상)를 만족하지 않는다. pip는 `pip==21.2.4`로 올려야 cmake 휠을 받을 수 있다(pip 9는 manylinux 휠을 못 읽고 소스 빌드로 넘어가 실패).
- ncnn 빌드 실패 원인: gcc 7.5가 AVX-512 파일(`permute_bf16s_fp16s.h`의 `_mm512_set_epi16`)을 컴파일하지 못함. 차 CPU(Atom x7-A3960)에 AVX2와 AVX-512가 없으므로 `tools/build_ncnn.sh`에서 AVX2, AVX-VNNI 계열, AVX-512 계열을 모두 끔. SSE4.2와 AVX 커널은 유지(`NCNN_RUNTIME_CPU=ON`).
- 결과: `build/ncnn-target/lib/libncnn.a`(14 MB, 정적), `build/target/ncnn_bench`(9.3 MB). `tools/check_unit_abi.py`에서 인터프리터, GLIBC, GLIBCXX, CXXABI 모두 통과.
- OpenMP는 꺼둠(`OPENMP=OFF`). 차의 libgomp 존재 확인 전까지 유지.
- 차에서 아직 실행하지 않음. 다음: `ncnn_bench`와 모델(`models/yolo11n_640_ncnn`)을 차로 옮겨 시간과 출력 배치(`c=1,h=84` 또는 `c=84,h=1`)를 확인.

### UI 연동 (lane_change_alert 0.1.67~0.1.71)

- UI 앱은 명령 소켓에 0.5 s마다 `set` 명령을 보냅니다. 속도가 `speedThreshold` 이상이고 깜박이가 켜졌을 때만 수신과 분석을 요청합니다.
- UI 앱은 상태 소켓을 0.5 s마다 읽습니다. `warn 1`이면 설정 `warnSound`가 켜진 경우 CWA 경고음(INTERMITTENT)을 요청하고, `warn 0`이면 멈춥니다. 경고음의 location과 identifier는 카탈로그에 없어서 0으로 두었고(handle 1), 차에서 확인하지 않았습니다.
- Status 화면에 sidecar 상태와 camera 줄을 표시합니다.
- Lane Warning 탭: 깜박이가 켜진 쪽 차선 위에 화살표를 그립니다. `warn 1`이면 빨강, `warn 0`이면 초록이고, 같은 색으로 그 쪽 차선 선과 강조 색도 바뀝니다. 깜박이가 꺼지면 화살표가 없습니다.
- Live Lane 탭은 0.1.71에서 제거했습니다.
- 색 동작은 PC에서 코드만 확인했고, 차에서 실제 경고로 확인하지는 않았습니다.

### 미커밋 상태

- `x5-apps` 저장소(origin `yikimst/x5-apps`)에서 `apps/lane_change_alert`의 `main.js`, `app.json`, `README.md`가 수정된 상태로 커밋되지 않았습니다.
- 사이드카의 `component.json` 버전은 아직 0.1.6이고, 이번 코드 변경에 맞춰 올리지 않았습니다.

## 통합 (0.1.10)

하나의 바이너리 안에서 다음 순서로 동작합니다.

1. AVB 수신(`avb_source`) → RTP/H.264 복원 → 픽처 분할. 태그 9 또는 10인 픽처만 처리합니다.
2. 픽처는 `PictureWorker`(별도 스레드) 큐로 넘깁니다. 큐는 8개까지이고, 가득 차면 가장 오래된 픽처를 버리고 로그에 셉니다. AVB 콜백은 디코드나 추론을 기다리지 않습니다.
3. 워커는 UI 제어(`set <receive> <side>`)가 바뀌었을 때만 `Pipeline::set_control`을 호출합니다.
4. `Pipeline` → `LaneLogic`: 깜박이가 켜지면 최근 1 s의 창에서 태그 9 두 장과 태그 10 두 장(3장 간격)을 고르고, 추론 주기는 0.3 s입니다. 쌍 태그는 고정입니다(9 = 후방, 10 = 측면).
5. 고른 픽처는 `prepare_picture`(I 픽처에 복구 지점 SEI 추가) 후 `FfFrameDecoder`(FFmpeg 소프트웨어)로 NV12가 됩니다.
6. `DetectInferencer`(후방 구역 9, 측면 띠 10, 신뢰도 0.25, IoU 0.45, 640x640)가 `NcnnDetector`(ncnn, CPU)로 판정합니다. 경고 조건은 위 '후방 경고 구역과 판정'과 같습니다.
7. 결과는 `InputState::set_result`로 들어가 상태 줄에 나옵니다. 경고는 마지막 분석 후 1 s까지 `warn 1`로 유지됩니다.

옵션: `--model DIR`(기본 `/var/opt/lane-camera-sidecar/current/yolo11n_640_ncnn`; 0.1.12부터 모델 두 파일은 `component.json`의 `files`로 `current/yolo11n_640_ncnn/`에 설치). 빌드: 호스트는 `make host`(감지기와 디코더 없음), 차용은 `make target`(ncnn 정적 라이브러리와 FFmpeg 필요, `NCNN_INSTALL`로 위치 지정).

PC에서 확인한 것(0.1.10): `make host`, `make logic-test`, `make status-test`, `make detect-test` 통과. 호스트 바이너리를 `--no-avb`로 띄워 소켓 확인(`set 1 left` → `ok`, 상태 줄 `nocam`: 카메라 없음). 차용 소스 중 감지기와 FFmpeg를 제외한 파일은 `-Werror`로 문법 검사 통과.

아직 확인하지 않은 것: 차용 빌드의 링크(WSL Docker에서 `make target`), 차에서 디코드 시간(Atom)과 추론 시간, 큐 버림 비율, 실제 차 영상에서의 경고 정확도, `--model` 기본 경로(0.1.12에서 `current/` 아래로 정함).

## FFmpeg 정적 링크 (0.1.11)

- `ffmpeg/build.sh`: `--enable-static --disable-shared`, VA-API와 libdrm을 뺐습니다. 디코더는 h264와 h264 파서만 있습니다.
- 결과: `libavcodec.a`, `libavutil.a`가 바이너리에 들어가므로 차에는 실행 파일 하나만 올리면 됩니다. `$ORIGIN` RUNPATH와 libva 패치는 필요 없습니다.
- 이유: 차의 libva(1.9900)는 VA-API 경로에서 맞지 않았고, 소프트웨어 디코드에는 libva가 필요 없습니다.
- 확인 필요: 정적 빌드를 WSL에서 다시 만들고(`make ffmpeg`, `make target`) 링크가 되는지, `libavcodec.so.58`에 대한 `NEEDED`가 사라졌는지 확인.

## 도구

- `make host`: 사이드카 호스트 빌드
- `make target`: 차용 빌드(Ubuntu 18.04 Docker 이미지) 후 ABI 검사
- `make tool`: 클립 분석 도구 `clip_inspect`(PC 전용). 사용법: `./build/host/clip_inspect FILE.ts [--every N] [--dump DIR]`
- `make logic-test`: 트리거 로직의 시나리오 테스트(PC 전용)
- `make decode-test`: 덤프된 프레임을 호스트 디코더로 디코드하는 테스트(PC 전용, ffmpeg 필요)

## 다음 단계

1. (2026-12-05 완료) 쌍 9와 10의 절반 매핑 확인: 쌍 10 오른쪽 절반 = 우측 카메라, 쌍 9 오른쪽 절반 = 후방
2. 디코더 인터페이스와 프레임 선택기 구현(PC는 FFmpeg, 차는 MSDK로 교체). PC 파이프라인과 0.3 s 추론 주기 검증은 완료
3. 차에서 속도 단위와 깜박이 신호 확인
4. 차에서 받기만 하는 단계의 CPU, 메모리 측정
5. 차에서 MSDK 디코드 확인 후 추론 연결
6. `lane_change_alert` Status 화면에 사이드카 상태 표시

## 카메라 입력 (AVB 브리지)

- 사이드카는 `libias-media_transport-avb_ufipc_bridge.so.1`을 `dlopen`으로 열고, `mgu-driverec-rx`와 같은 호출(`ias_avbbridge_create_receiver`, `ias_avbbridge_register_H264_cb`, `ias_avbbridge_destroy_receiver`)로 `media_transport.avb_streaming.1`을 받습니다.
- 차에서 확인한 것(2026-12-05): 리시버 생성은 `hmi_5000`으로는 실패했고(UFIPC 소켓 `sin_ufip:mgu_ufipc 0660`에 접근 불가), root로는 됩니다. `mgu-driverec-rx`도 root로 실행됩니다. 그래서 서비스를 root로 두었습니다.
- 패킷은 Annex B가 아니라 RTP(버전 2, 페이로드 타입 96)이고, 페이로드는 H.264 RFC 6184(단일 NAL, STAP-A, FU-A)입니다. 사이드카는 RTP 헤더를 떼고 NAL을 복원해 Annex B로 만든 뒤 픽처로 자릅니다. 픽처는 AUD가 없으면 파라미터셋/SEI/첫 슬라이스(`first_mb_in_slice == 0`)에서 나눕니다.
- 호스트 검사: `make stream-test`(RTP 분할, STAP-A, 손실 조각, 비RTP 거부 포함).

## 배포 바이너리 (0.1.12, 2026-12-06)

- `build/target/lane-camera-sidecar`(WSL에서 `make target`으로 빌드)를 component.json이 설치하는 경로 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해 커밋했습니다. 빌드 결과가 `build/`에 남는 것은 `.gitignore` 때문이므로, 배포되는 파일은 이 경로의 파일입니다.
- 이전에 추적되던 `lane-camera-sidecar`(47 KB)는 예전 스텁이었고, 이번에 11 MB 실행 파일로 바뀝니다.
- 검사: `tools/check_unit_abi.py` 통과(인터프리터, GLIBC ≤ 2.27, GLIBCXX ≤ 3.4.24, CXXABI ≤ 1.3.11). 바이너리에 `current/yolo11n_640_ncnn` 기본 경로가 들어 있는지 확인했습니다.
- sha256: 70af8a1199d05266e04f9943b8b45a7704a25e33991ee7152522f60b3750492e
- 소스는 바뀌지 않았으므로 버전은 0.1.12를 유지합니다.
- 배포: 푸시 후 mgu-deploy가 component.json의 `files`(바이너리와 모델 두 파일)를 `/var/opt/lane-camera-sidecar/current/` 아래에 설치합니다. 차에서 `systemctl cat lane-camera-sidecar`로 ExecStart가 `current/`를 쓰는지 확인해야 합니다.

## 0.1.13 (2026-12-06): 메모리와 디코드 점검 후 수정

점검 결과(ASan/UBSan, 파서와 검출 경로 무작위 입력 3000회, 소켓 명령 3000회 반복 시 RSS 변화 없음)에서 누수는 없었습니다. 다음 세 가지를 고쳤습니다.

1. 소프트웨어 디코드가 full range 픽처(`YUVJ420P`)를 버려서 모든 픽처가 실패할 수 있었습니다. 이제 `YUV420P`와 `YUVJ420P`를 같은 레이아웃으로 받습니다(`ff_h264.cpp`).
2. `avcodec_send_packet`이 EAGAIN을 돌려주면 픽처를 버렸습니다. 이제 준비된 프레임을 먼저 꺼내고 같은 패킷을 최대 3번까지 다시 보냅니다. 그래도 받지 않으면 오류를 기록합니다(`ff_h264.cpp`).
3. `nv12_half_chw`가 호출마다 약 4.9 MB의 float 배열을 새로 만들었습니다. 이제 `DetectInferencer`가 한 버퍼를 재사용합니다(`nv12_half_chw_into`, `detect_inferencer.{h,cpp}`).

검증:
- 실제 녹화 클립 `20261205_103946`의 쌍 픽처 606장을 FFmpeg 4.4.2 정적 라이브러리(소프트웨어)로 디코드했습니다. 전부 1280x480 NV12로 나왔고 ASan/UBSan 오류는 없었습니다.
- 변경한 소스는 `-std=c++14 -Wall -Wextra -Werror`로 호스트 컴파일을 통과했습니다(`ff_h264.cpp`는 빌드용 FFmpeg 4.4.2 헤더로).

미완료(차에서 해야 함):
- 배포 바이너리는 0.1.13 빌드로 교체했습니다(아래 「배포 바이너리 (0.1.13)」 항목).
- 차 로그에서 `decoded`가 0이 아닌지 확인하고, 디코드 시간과 추론 시간을 측정합니다.

## 배포 바이너리 (0.1.13, 2026-12-06)

- WSL에서 `make target`으로 빌드한 0.1.13 바이너리를 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해 커밋했습니다. 이전 0.1.12 바이너리를 대체합니다.
- 검사: `tools/check_unit_abi.py` 통과. 바이너리에 `current/yolo11n_640_ncnn` 기본 경로와 새 디코드 경로 문자열이 들어 있는 것을 확인했습니다.
- sha256: b405f9d7e53639629f144588673e5ab3b19c2228933c7e42adbd6134d6c73516
- 차에서 확인할 것: `decoded` 값이 0이 아닌지, `decoder: FFmpeg H.264 ready` 로그가 나오는지, 디코드와 추론 시간.

## 0.1.14 (2026-12-06): 분석 줄을 상태 소켓으로

- 분석 한 번마다 `analysis N: WARN|clear, score S (left L right R), picks P, decoded D` 줄을 만들어 상태 소켓의 11번째 필드(`analysis`)로 보냅니다. 상태 줄의 앞 10개 필드는 바뀌지 않아서 이전 UI도 그대로 읽습니다. 분석이 없으면 `na`입니다.
- 사이드카 journal에는 기존처럼 경고가 바뀔 때와 300번마다만 찍습니다.
- 상태 줄 형식 설명(`status.h`)과 `tools/status_test.cpp`를 맞췄습니다. `status_test`, `logic_test`를 `-Werror`로 통과했고, 호스트 빌드도 통과했습니다.
- UI 0.1.72의 Analysis 줄이 이 필드를 읽습니다. 0.1.13 바이너리가 설치된 차에서는 `sidecar too old (no analysis field)`로 나옵니다.
- 배포 바이너리는 아직 0.1.13입니다. WSL에서 `make target`으로 0.1.14를 다시 빌드해 같은 경로에 복사해야 합니다.

## 0.1.15 (2026-12-06): 분석 줄에 추론 시간

- 분석 줄(상태 소켓 11번째 필드)에 `decode N ms, infer M ms`를 붙였습니다. decode는 고른 픽처의 준비와 디코드 시간, infer는 검출기 추론 시간입니다. 시간은 `Pipeline::on_picture`에서 `steady_clock`으로 잽니다.
- 상태 줄 예: `analysis 12: WARN, score 0.83, picks 4, decoded 4, decode 12 ms, infer 46 ms`
- 사이드카 journal의 줄에는 좌우 점수를 뒤에 덧붙였습니다. 상태 줄에서는 좌우 점수를 뺐습니다(화면 길이 때문).
- 호스트 빌드와 `status_test`, `logic_test`를 `-Werror`로 확인했습니다. 실제 시간은 차에서만 나옵니다.
- 배포 바이너리는 아직 0.1.13입니다. WSL에서 `make target`으로 0.1.15를 다시 빌드해 같은 경로에 복사해야 합니다.

## 배포 바이너리 (0.1.15, 2026-12-06)

- WSL에서 `make target`으로 빌드한 0.1.15 바이너리를 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해 커밋했습니다. 이전 0.1.13 바이너리를 대체합니다.
- 검사: `tools/check_unit_abi.py` 통과. 바이너리에 `decode %.0f ms`, `infer %.0f ms` 문자열이 들어 있는 것을 확인했습니다.
- sha256: 1648d0421bc451fba84464aa379fff9d16f2171e867d3be99c965efb8d6b3a5f
- 차에서 확인할 것: 깜박이를 켠 상태에서 Analysis 줄에 `decode N ms, infer M ms`가 나오는지, 그 값이 몇 ms인지.

## 0.1.16 (2026-12-06): 분석 한 번에 추론 2장

- 분석 한 번에 쓰는 픽처를 쌍마다 최신 1장으로 줄였습니다(`LogicConfig::max_pick` 2 → 1). 추론은 4장에서 2장(후방 1, 측면 1)으로 줄어 시간이 절반이 됩니다.
- 판정 조건도 바꿨습니다. 후방 픽처가 1장뿐이라 `need_hits`가 2이면 후방 경고가 절대 나지 않으므로, `need_hits`를 1로 낮췄습니다. 즉 한 장에서 차량이 zone에 들어오면 바로 경고입니다. 이전에는 두 장에서 연속으로 확인했습니다. 오경보가 늘 수 있으니 차에서 확인이 필요합니다.
- `tools/logic_test.cpp` D 항목을 1장/쌍으로 맞췄습니다. `logic_test`, `status_test`는 `-Werror`로 통과합니다.
- 배포 바이너리는 아직 0.1.15입니다. WSL에서 `make target`으로 0.1.16을 다시 빌드해 같은 경로에 복사해야 합니다.

## 0.1.17 (2026-12-05): 측면 픽처의 두 절반을 모두 검출

- 사용자 지시: 좌우측 픽처 한 장에서 물체 위치로 좌인지 우인지, 존에 있는지 판단하고, 후방도 같은 방식으로 판단합니다.
- 측면 픽처는 두 절반(왼쪽 카메라, 오른쪽 카메라)을 모두 검출합니다. 물체가 있는 절반이 카메라 쪽을 알려 줍니다. 경고 판정은 깜박이 쪽 절반의 띠 조건으로만 합니다. 다른 절반은 위치 기록용입니다.
- 분석 한 번의 추론은 측면 2회(좌/우 절반) + 후방 1회, 총 3회입니다. 0.1.16의 2회에서 늘었으므로 시간도 늘어납니다. 차 CPU 기준 추론 한 번이 약 1.7 s였으므로 분석 한 번에 약 5 s가 걸릴 것으로 예상합니다. 속도는 양자화 모델로 줄여야 합니다.
- 배포 바이너리는 아직 0.1.15입니다. WSL에서 `make target`으로 0.1.17을 다시 빌드해 같은 경로에 복사해야 합니다.

## 0.1.18 (2026-12-06): 모델 입력 320x320으로 전환 (CPU 부하 감소)

- 배경: 차 CPU(Atom x7-A3960, SSE4.2만 사용)에서 640 추론이 한 번 약 1.7 s였고 분석 한 번에 3회 추론이라 약 5 s가 걸렸습니다. 사용자 결정에 따라 입력을 320x320으로 낮춥니다.
- 모델: Ultralytics 8.4.227, yolo11n.pt(COCO)를 `imgsz=320`으로 ncnn export했습니다. 출력은 `out0` 1x84x2100(40²+20²+10²)이고 입력 이름은 `in0`입니다. 파일은 `models/yolo11n_320_ncnn/`에 있습니다. 640 모델(`models/yolo11n_640_ncnn/`)은 롤백용으로 남겨 두었고 component.json에서는 설치하지 않습니다.
- 코드: `main.cpp`의 모델 크기 640 → 320, 모델 경로를 `yolo11n_320_ncnn`으로 바꿨습니다. 디코드(`ncnn_detector.cpp`)는 앵커 수를 입력 크기에서 계산하므로 수정하지 않았습니다. 박스 좌표는 입력 크기 기준으로 복원되어 존 판정은 그대로 비율 좌표를 씁니다.
- 트레이드오프: 320에서는 원거리·작은 차량의 픽셀이 640의 1/4이므로 검출을 놓칠 수 있습니다. 0.1.18에서 이 차이를 PC 클립으로 비교하기 전에는 판정 정확도가 확인되지 않았습니다. 차에서 "분석 Y ms" 값과 경고 누락을 함께 확인해야 합니다.
- 배포 바이너리는 아직 이전 버전입니다. WSL에서 `make target`으로 0.1.18을 빌드해 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해야 합니다.

## 0.1.19 (2026-12-06): 320 입력 int8 양자화 모델로 전환

- 배경: 0.1.18은 320 fp32 모델입니다. 차 CPU 부담을 더 줄이기 위해 int8 모델로 바꿉니다.
- 모델: `models/yolo11n_320_int8_ncnn/` (model.ncnn.param/bin). 설치 경로는 `yolo11n_320_int8_ncnn/`입니다. fp32 320(`models/yolo11n_320_ncnn/`)과 640 모델은 롤백용으로 남겨 두었습니다.
- 변환 방법(재현용): 1) Ultralytics 8.4.227 `yolo11n.pt`를 `imgsz=320`으로 ncnn fp32 export. 2) 캘리브레이션 이미지는 차에서 녹화한 클립(20261205_100640)의 프레임 2 fps 40장을 640x480 반쪽으로 나눈 뒤 320x320으로 최근접 이웃 샘플링해서 80장으로 만들었습니다(차 `nv12.cpp`와 같은 샘플링). 3) `ncnn2table ... shape=[320,320,3] pixel=RGB method=kl type=0`으로 `calib_table.txt`를 만들었습니다. 4) `ncnn2int8`로 변환했습니다. 테스트 9장(모자이크)은 캘리브레이션에 쓰지 않았습니다.
- 검증 (PC, 테스트 반쪽 18개, 같은 320 입력): fp32 대비 int8 박스 21/23 일치, 존 판정 일치 17/18. Ultralytics 기준 fp32 존 판정 일치 17/18과 같은 수준입니다. 샘플이 작아서 통계적 근거는 약합니다.
- 속도 (클라우드 CPU, 2스레드): fp32 320 약 24 ms, int8 320 약 20 ms. 차에서의 실제 값은 Status의 "infer" 값으로 확인해야 합니다.
- 차의 ncnn 정적 라이브러리에 int8 커널 심볼이 있음을 확인했습니다. 차 빌드의 ncnn 소스(`idrive7/ncnn`, 커밋 f8cd618e)와 같은 커밋의 변환 도구로 다시 만들었고, 캘리브레이션 테이블과 `model.ncnn.param`/`model.ncnn.bin`이 바이트 단위로 같았습니다. 즉 커밋된 int8 모델은 차 런타임 버전과 맞는 형식입니다. 차에서 로드가 실패하면 그때는 런타임 쪽 문제를 봐야 합니다.
- 알려진 한계: 320에서는 존 안 차량 1대를 여전히 놓칠 수 있습니다(테스트에서 fp32 320도 동일). 0.1.18과 같은 한계입니다.
- 배포 바이너리는 아직 이전 버전입니다. WSL에서 `make target`으로 0.1.19를 빌드해 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해야 합니다.

## 0.1.20 (2026-12-06): 디코딩 실패 진단과 디코더 초기화

- 차에서 본 현상: 분석 줄에 `picks 2, decoded 0`이 나왔습니다. 선택(picks)은 LaneLogic이 하고, decoded는 디코딩 성공 수입니다. 0이면 두 사진 모두 디코딩에 실패했거나 저장소에서 사진을 찾지 못한 것입니다.
- 처음에는 P-프레임 참조 문제로 추정했으나, 이 스트림은 모든 프레임이 I 슬라이스(IDR 없음)이고 프레임마다 SPS/PPS/AUD/SEI가 있어 한 프레임만으로 디코딩됩니다(위 0.1.13 기록과 `ff_frame_decoder.h`의 설명). 그래서 이 추정은 틀렸고, 연속 디코딩 방식으로 바꾸지 않았습니다.
- 변경 1: 디코딩 실패와 저장소 미스를 `pipeline:` 로그로 남깁니다(처음 5회, 이후 100회마다). 로그에 태그, 사진 인덱스, 크기, 실패 횟수가 들어갑니다.
- 변경 2: 디코딩 실패 후 디코더를 `avcodec_flush_buffers`로 초기화합니다. 한 사진의 실패가 다음 사진들의 디코딩까지 실패시키는지 확인하기 위한 조치이며, 실패 원인을 고친 것은 아닙니다.
- 차에서 확인할 것: journal에서 `pipeline:`과 `decoder:` 줄을 찾아 주세요. `decoder: picture not accepted after drain`, `decoder: frame not received, error N`이 나오면 FFmpeg 쪽 문제이고, `picture not in store`가 나오면 저장소 쪽 문제입니다.
- 배포 바이너리는 아직 0.1.19입니다. WSL에서 `make target`으로 0.1.20을 빌드해 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해야 합니다.

## 0.1.21 (2026-12-06): 사이드카 로그를 상태 소켓으로 제공

- 목적: lane_change_alert 앱의 Log 탭에 사이드카 로그를 보여 줍니다. 앱 로그의 구독 신호 줄은 더 이상 쓰지 않습니다.
- 구현: `src/log_tap.{h,cpp}`. `main`이 시작할 때 stderr를 파이프로 돌리고, 스레드가 모든 바이트를 원래 stderr(저널)에 그대로 쓰면서 마지막 400줄을 보관합니다. 줄마다 시각(HH:MM:SS)을 붙이고 240자를 넘으면 자릅니다.
- 요청: 상태 소켓(`ctl.sock`)에 연결한 직후 `log\n`을 보내면 최근 200줄을 돌려줍니다. 아무것도 보내지 않으면 기존처럼 상태 줄을 줍니다(50 ms 안에 요청이 없으면 상태). 기존 상태 읽기는 바뀌지 않습니다.
- 확인: 호스트에서 `log_tap` 시험(500줄 출력 후 최근 줄 확인, 저널에 504줄 모두 전달)을 통과했습니다.
- 주의: 소켓 설정(systemd 유닛)은 바꾸지 않았습니다. 새 소켓이 아니라 기존 `ctl.sock`을 씁니다.
- 배포 바이너리는 아직 이전 버전입니다. WSL에서 `make target`으로 0.1.21을 빌드해 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해야 합니다.

## 0.1.22 (2026-12-06): 속도 적응형 1차원 투영 검사로 전환 (YOLO는 실행 경로에서 뺌)

- 배경: 사용자 결정. Atom(4코어, SSE4.2, AVX2 없음)에서 Farneback과 추론 모두 감당이 안 됩니다. 디코딩은 한 사진에 26~40 ms이므로 디코딩이 바닥입니다. 깜박이를 켠 동안만 5 fps로 디코딩하고, 물체 판정은 신경망이 아니라 영상 신호로 합니다.
- 구성 (`src/motion_flow.{h,cpp}`, 새 파일):
  - 존 투영: 640x640 정사각형을 반쪽 사진에서 최근접 이웃으로 뽑고(차 `nv12.cpp`와 같은 샘플링, 480행으로 늘림), 존 다각형 안의 픽셀을 열(4 px 단위, 160열)별로 평균합니다. Y 평면만 읽고 전체 프레임 복사는 하지 않습니다.
  - 기대 이동: 차량 속도 v(km/h)와 샘플 간격 dt로 `30.5열/m × v/3.6 × dt`만큼 기대 이동량을 구합니다. 이전 샘플을 이 값 ±3열 안에서 밀어 가며 비교하고, 최소 평균 절대차(SAD)를 점수로 씁니다.
  - 플래그: SAD > 45이면 1회 플래그입니다. 2 s 안에 깜박이 쪽 존의 후방 트랙 또는 측면 트랙에 플래그가 3회 이상이면 경고입니다(OR).
  - 비교할 열: 두 샘플 모두 존 픽셀이 있는 열만 씁니다. 겹치는 열이 40 미만이면 그 샘플은 비교하지 않고 `skip`으로 셉니다(플래그 아님).
- 파이프라인 (`pipeline.{h,cpp}`):
  - 저장 창 2 s (`LogicConfig::window_s` 1.0 → 2.0).
  - 깜박이가 켜지거나 쪽이 바뀌면 이력을 비우고, 최근 2 s를 쪽(후방 9, 측면 10)별 3번째 사진마다(5 fps) 역순으로 골라 오래된 것부터 디코딩해 넣습니다(백필). 백필은 최대 약 20회 디코딩이라 차에서 0.5~0.8 s가 걸리며, 그 동안 워커가 막혀 대기열이 찰 수 있습니다(가득 차면 오래된 사진부터 버림, 기존 동작).
  - 그 뒤에는 쌍마다 3번째 사진마다 디코딩합니다(쌍당 5 fps, 두 쌍 합쳐 10 디코딩/s).
  - 생성자의 `motion` 인자(기본 false)로 기존 검출기 경로를 그대로 남겼습니다. `main`은 motion = true입니다.
- 사이드카 (`main.cpp`):
  - 명령 소켓에 `speed\t<km/h|na>` 줄을 추가했습니다(앱이 0.5 s마다 보냄). 1 s 이상 없으면 속도를 모르는 것으로 보고 플래그를 세우지 않습니다. 잘못된 값도 모름으로 봅니다.
  - YOLO(ncnn) 로드는 `main`에서 뺐습니다. `--model`은 받기만 하고 무시합니다. `detect_inferencer`, `ncnn_detector` 파일과 Makefile의 NCNN 타깃은 그대로 둡니다.
  - 분석 줄: `analysis N: WARN|clear, share x, skip n, speed v km/h, picks, decoded, decode ms, check ms`. share는 2 s 안에서 플래그 비율입니다.
- 검증 (호스트, 합성 영상): 도로 질감을 `122 px/m × v × dt`로 움직인 사진으로 시험했습니다. 기대 방향(+)에서 도로만 있으면 플래그가 0이었습니다(10~40 km/h). 반대 방향(-)에서는 10~15 km/h에서 도로만 있어도 플래그가 나왔습니다. 따라서 부호가 틀리면 바로 드러납니다. 존 안에 고정된 물체 패치는 40 km/h를 포함해 대부분 플래그가 안 나왔습니다(아래 한계). 속도 모름이면 플래그가 0입니다. 이 시험은 PC에서만 했고 차에서는 아직 돌리지 않았습니다.
- 알려진 한계 (실주행 전에 결정이 필요합니다):
  1. 겹침 문제: 현재 존의 가로 폭은 약 67열입니다. 0.2 s 간격의 기대 이동량이 겹침 40열을 넘기면 비교할 열이 모자랍니다. 대략 16 km/h를 넘으면 검사가 무력해지고 모든 샘플이 skip이 됩니다. 기준 속도는 25 km/h입니다. 존 형태를 바꾸거나(세로 투영, 넓은 존), 샘플 간격을 줄이거나(예: 0.2 s를 더 짧게), 겹침 기준(40열)을 낮추는 것 중 하나가 필요합니다. 차에서 skip 값을 먼저 보고 정하는 것을 권합니다.
  2. 기대 이동의 부호(+)는 PC 합성 시험과 0.1.22 이전 피팅 기록에 맞춘 것입니다. 실제 차 카메라의 방향과 맞는지 실제 클립으로 확인해야 합니다. 부호가 틀리면 도로에서 플래그가 많이 나옵니다.
  3. 임계 SAD 45와 3회 규칙은 임시값입니다. 존의 일부만 물체가 가리면 평균 SAD가 임계 아래로 떨어질 수 있습니다(합성 시험에서 확인됨).
  4. 차량 속도가 바뀌면 기대 이동량도 바뀝니다. 백필에는 각 사진 도착 시점의 속도를 씁니다.
- 원래 목적(부하): 디코딩 두 쌍 합 10/s가 차에서 약 0.26~0.4 코어입니다. 나머지는 열 투영과 SAD로 작습니다(PC 측정은 아직 없음).
- 버전: 사이드카 0.1.22(`component.json`, `main.cpp`). 호스트 `-Wall -Wextra -Werror` 통과(C++11, C++14). 차에 올라간 바이너리는 아직 0.1.21입니다. WSL에서 `make target`으로 0.1.22를 빌드해 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사해야 합니다. 커밋과 푸시는 하지 않았습니다.
- 차에서 확인할 것: journal의 `analysis` 줄(`skip`, `speed`, `share`), `pipeline:` 줄, `decode ms`. 도로 주행에서 share가 높게 나오면 부호나 임계를 의심하고, skip이 높으면 위 1번입니다.

## 0.1.23 (2026-12-06): 디코딩 부하 줄이기 (디블로킹 생략, 휘도만 복사, FFmpeg 빌드 옵션)

- 배경: 차 CPU에서 소프트웨어 디코딩이 사진 한 장에 26~40 ms이고, 깜박이를 켠 동안 10 디코딩/s가 듭니다. 디코딩이 부하의 대부분이므로 여기부터 줄입니다.
- 1. 디블로킹 생략 (`skip_loop_filter = AVDISCARD_ALL`, `ff_h264.cpp`): 이 스트림은 모든 사진이 I 사진이라 디블로킹을 생략해도 다음 사진으로 오차가 번지지 않습니다. 경계가 조금 거칠어져 투영 값이 흔들릴 수 있습니다. 기본은 생략이고, `--keep-loop-filter`로 켜고 끌 수 있습니다(A/B). 절감량(10~15 ms 추정)은 차에서 측정해야 합니다.
- 2. 휘도만 복사 (`luma_only`): 움직임 검사는 Y 평면만 씁니다. 디코더 출력을 `Frame`으로 옮길 때 UV 평면을 복사하지 않습니다(1280x480에서 약 0.31 MB 절감, 프레임당). `Frame::nv12`는 이때 w x h 바이트(Y만)입니다. 검출기 경로(UV 사용)는 이 동작을 쓰지 않습니다.
- 3. 파이프라인: 변경 없음. 디코더는 사진 단위로 디코딩하며, 깜박이 시작 시 IDR을 기다리지 않습니다(이 스트림에는 IDR이 없어 기다리면 시작하지 못합니다).
- 적용하지 않은 것: `skip_idct = AVDISCARD_NONREF`는 H.264 디코더에서 실제로 효과가 있는지 확인하지 못해 넣지 않았습니다.
- FFmpeg 빌드 (`ffmpeg/build.sh`): `--enable-asm --cpu=silvermont --disable-avx --disable-fma3 --disable-fma4 --disable-avx2 --disable-avx512`를 넣었습니다. (0.1.25 정정: 처음에는 `goldmont`로 적었으나, 빌드 이미지의 gcc 7.5가 goldmont를 몰라 `silvermont`로 바꿨습니다.) `--enable-asm`은 nasm/yasm(Dockerfile에 설치됨)으로 SSE 어셈블리 루틴을 빌드합니다. `--disable-asm`은 쓰지 않습니다. 기존 `--disable-everything` 설정이 avfilter, postproc, swscale, avformat을 이미 뺐고, 디코더는 `h264`만 넣었으므로 그 밖의 옵션을 더 넣을 필요는 없었습니다. 입력은 FFmpeg가 아니라 RTP 파서(`rtp_h264.cpp`)가 받으므로 network나 avdevice를 열 필요도 없습니다.  `--enable-asm`은 x86에서 기본값이라 실제 변화는 없습니다. `--cpu=goldmont`는 gcc `-march=goldmont`로 바뀝니다(Atom x7-A3960, AVX 없음). FFmpeg 4.4.2 configure에 goldmont 항목은 따로 없고 gcc 값으로 넘어갑니다. 빠르기 향상(20~30%)은 확인되지 않은 기대치입니다. 빌드는 Docker(`make ffmpeg`)가 필요하며 이 환경에서는 만들지 못했습니다.
- 확인 방법: 차 journal의 `decoder: FFmpeg H.264 ready (software, loop filter skipped, luma only)` 줄로 설정을 확인합니다. 분석 줄의 `decode ms`로 디코딩 시간을 봅니다. 같은 주행에서 `--keep-loop-filter`와 기본 설정을 번갈아 비교하고, `skip`과 `share`가 크게 달라지지 않는지도 봅니다.
- 버전: 사이드카 0.1.23. 호스트 검사(C++11)와 FFmpeg 헤더를 쓴 검사(C++14, `-DLCS_FFMPEG`)를 `-Werror`로 통과했습니다. 차에 올라간 바이너리는 아직 0.1.22입니다. FFmpeg도 새로 빌드해야 `goldmont` 옵션이 적용됩니다. 커밋과 푸시는 하지 않았습니다.
- 검토 결과 (코드 변경 없음): 깜박이 쪽 정보만 디코딩하는 방안은 불가능합니다. 디코더는 사진 전체를 디코딩하고, 측면 쌍과 후방 쌍은 둘 다 필요합니다. 후방 쌍만 3 fps로 낮추는 안(디코딩 약 20% 감소)은 반응과 누락에 영향을 주므로 보류했고, 사용자 결정으로 쌍당 5 fps를 유지합니다.
- GPU 디코딩(MSDK, VA-API)은 이 문서의 이전 기록대로 중단된 상태이며, 이번 검토에서 다시 시도하지 않았습니다.

## 0.1.24 (2026-12-06): 속도에 따른 샘플링 계단 (쌍당)

- 배경: 0.1.22의 5 fps 고정은 기대 이동이 비교 열 한계(0.2 s 간격에서 약 15 km/h)를 넘으면 검사가 작동하지 않습니다. 사용자 주행은 50~65 mph이므로, 속도에 따라 샘플링을 바꿉니다. 근거 계산은 대화 기록의 표를 따릅니다(160열 투영 띠, 기대 이동 30.5열/m, 여유 3열, 최소 비교 열 40).
- 계단 (쌍당, 사진 15장/s 기준. 속도는 사진 처리 시점의 차량 속도):
  - 69 km/h(43 mph) 미만, 또는 속도를 모름: 사진 세 장마다 1장 (5 fps)
  - 69~103 km/h(43~64 mph): 사진 두 장마다 1장 (7.5 fps)
  - 103 km/h(64 mph) 이상: 사진마다 (15 fps)
  - 깜박이가 꺼져 있으면 기존처럼 검사하지 않습니다(디코딩 없음).
- 백필: 깜박이를 켤 때 쌍당 최근 10장까지만 현재 계단으로 디코딩합니다(최대 약 20회). 고속 계단에서 2 s 전체를 되살리면 60회가 한꺼번에 들어가므로 제한했고, 그 결과 고속에서는 백필 구간이 2 s보다 짧습니다.
- 디코딩 횟수(검증, 가짜 디코더): 30 km/h 10장/s, 80 km/h 15장/s, 110 km/h 30장/s. 사진 저장소는 61장에서 머뭅니다. ASan, UBSan, LSan으로 10 s 시험을 돌려 오류와 누수가 없었습니다.
- 분석 줄에 `fps`(현재 계단)를 추가했습니다.
- 주의 (실주행에서 확인할 것):
  1. 플래그 규칙(2 s 안에 3회)은 그대로입니다. 샘플이 많은 계단에서는 같은 3회라도 노이즈가 더 자주 누적되므로 오경보 비율이 달라질 수 있습니다.
  2. 15 fps 계단은 깜박이 중 고속에서만 쓰이지만, 디코딩이 초당 30장입니다(차에서 0.8~1.2코어 수준으로 추정, 디코딩 시간 측정 전). 
  3. 50~65 mph의 기대 이동 모델(30.5열/m)은 아직 검증되지 않았습니다. 고속 클립으로 확인해야 합니다.
- 버전: 사이드카 0.1.24. 호스트 빌드 검사(C++11)는 `-Werror`로 통과. 차에 올라간 바이너리는 아직 0.1.22(또는 0.1.23 설치 전)입니다. 커밋과 푸시는 하지 않았습니다.
- 0.1.25 (설치 목록): `component.json`에서 YOLO 모델 두 파일(`yolo11n_320_int8_ncnn/`) 설치를 뺐습니다. 실행 파일은 이 모델을 쓰지 않습니다. `models/yolo11n_320_int8_ncnn/`는 기록용으로 저장소에 남겨 둡니다. 빌드 쪽은 ncnn 없이 FFmpeg만 링크합니다(Makefile의 DET_SRC 정리).

## 0.1.26 (2026-12-06): 안 쓰는 라이브러리와 VA-API 정리

- 배경: 0.1.22 이후 실행 경로는 FFmpeg 소프트웨어 디코더와 움직임 검사만 씁니다. 그런데 VA-API 코드, libva/libdrm/patchelf 설치, MSDK 연결 흔적이 남아 있었습니다. 이번에 빌드와 설치에서 뺐습니다.
- 코드: `src/ff_h264.{h,cpp}`를 소프트웨어 전용으로 다시 썼습니다. VA-API 경로, libva `dlopen`, 자체 `va_types.h` 복사본, 사용하지 않는 `sw_` 프레임을 뺐습니다. `DecodedFrame`과 `FrameFn`은 `ff_h264.h`로 옮겨서 MSDK 헤더(`h264_decoder.h`)에 기대지 않습니다. `FfH264Decoder::open(err, skip_loop_filter, luma_only)`로 인자가 줄었습니다. 디코딩 결과는 이전과 같습니다.
- 빌드(Makefile): `target-in-docker`는 사이드카와 `ff_test`만 만듭니다. `va_probe`, `gpu_test`(MSDK), `ort_bench`(ONNX) 규칙을 뺐고, `ffmpeg-stub` 타깃을 뺐습니다. `-ldl`은 AVB 브리지 로드에 쓰이므로 남깁니다.
- FFmpeg 이미지(`ffmpeg/Dockerfile`): `libva-dev libdrm-dev patchelf`를 뺐습니다. `ffmpeg/stub.sh`와 `ffmpeg/vastub.c`를 지웠습니다. `build.sh`는 `--disable-autodetect`와 `--disable-everything`으로 설정되어 있어서 libva를 찾지 않습니다.
- 삭제: `third_party/va/`(libva 타입 복사본)를 지웠습니다.
- 남겨 둔 것 (소스만, 빌드에는 안 들어감): `src/h264_decoder.*`와 `third_party/mfx/`(MSDK), `src/ort_detector.*`와 `third_party/onnxruntime/`, `src/ncnn_detector.*`, `src/detect_inferencer.*`, `tools/gpu_test.cpp`, `tools/va_probe.cpp`, `tools/ort_bench.cpp`, `tools/ncnn_bench.cpp`. 지울지는 따로 정합니다.
- 검증: 호스트에서 `-DLCS_FFMPEG`로 `ff_h264.cpp`, `ff_frame_decoder.cpp`, `main.cpp`, `tools/ff_test.cpp`를 C++14 `-Werror`로 통과했습니다. 차의 빌드는 WSL에서 다시 해야 합니다.
- 버전: 사이드카 0.1.26. 차에 올라간 바이너리는 아직 이전 버전입니다. 커밋과 푸시는 하지 않았습니다.

## 0.1.27 (2026-12-06): 로그와 상태 줄 정리

- 로그(`log` 요청, UI의 Log 페이지)에서 패킷과 픽처 수신 줄을 뺐습니다: `avb packet`, `avb: receiving`, `camera picture`. 이 줄들은 8개 뒤 300개마다 나와서 로그 400줄을 몇 초 만에 채웠습니다.
- 로그에는 디코드와 추론 상세만 남깁니다: `analysis N: WARN|clear, share, skip, speed, fps, picks, decoded, decode ms, check ms (left, right)` 줄을 1초에 한 번, 그리고 경고가 바뀔 때마다 씁니다. 이전에는 300번째 분석마다 한 번이었습니다.
- 상태 줄의 분석 텍스트(UI Status 페이지의 Analysis 행)는 한 줄에 맞게 줄였습니다: `#N clear, share, skip, km/h, fps, decode ms, check ms`.
- 디코더 줄(`decoder: ...`)과 `pipeline:` 실패 줄은 그대로입니다.
- 코드 동작(검사, 샘플링, 상태 필드 순서)은 바뀌지 않습니다.

## 0.1.28 (2026-12-07): 페어별 워커 스레드, 코어 고정

- 배경: 후방 페어와 측방 페어는 서로 독립된 픽처라서 디코드를 나눌 수 있습니다. 0.1.27까지는 워커 스레드 하나가 두 페어를 번갈아 디코드해서 코어 하나만 썼습니다. 15 fps 구간은 두 페어 합쳐 초당 30장이라 한 코어로는 부족합니다.
- 구조: 페어마다 워커 스레드(`PictureWorker`) 하나, 디코더 하나, 파이프라인 하나, 모션 엔진 하나를 둡니다. 엔진은 자기 페어의 트랙만 씁니다.
  - 파이프라인은 `set_pair(9|10)`으로 자기 페어의 픽처만 받습니다. 백필과 샘플링 규칙은 페어마다 원래 독립이라 바뀌지 않습니다.
  - 두 페어의 결과는 `PairCombiner`(`src/pair_verdict.h`)가 합칩니다. 경고 규칙은 그대로입니다: 신호 쪽 측방에서 후방 트랙이나 측방 트랙에 2 s 안에 플래그 3개 이상이면 경고. 2 s 넘게 분석이 없는 페어는 빠집니다.
  - 상태 소켓의 분석 번호(`#N`)와 Log의 `analysis` 줄은 두 페어를 합쳐 한 번씩 셉니다. 로그 줄에 `pair rear|side`를 붙였습니다.
- 코어 고정: 각 워커는 `pthread_setaffinity_np`로 자기 CPU에 고정합니다. 기본값은 후방 CPU 1, 측방 CPU 2입니다(CPU 0은 HU의 다른 작업에 남깁니다). `--cpu-rear N`, `--cpu-side N`으로 바꾸고, `-1`이면 고정하지 않습니다. 고정 결과는 로그의 `worker rear: pinned to cpu 1` 줄로 확인합니다. 차의 CPU가 4코어라고 확인되었습니다.
- 페어별 상태 필드: 파이프라인이 낸 `phase`는 워커마다 기록되고, 분석이 없는 픽처는 phase만 갱신합니다. 경고와 점수는 분석이 있을 때만 씁니다.
- 바뀌지 않는 것: 상태 줄 필드 순서, 샘플링 구간(속도별 5/7.5/15 fps), 임계(SAD 45, 3 flags/2 s), 앱 쪽 코드.
- 검증: 호스트 빌드와 문법 검사(`-Werror`)는 통과했습니다. `pair_verdict.h`의 합산(두 페어 플래그 합산, 3개 경고, 2 s 만료)을 단위 테스트로 확인했습니다. 실제 디코드 시간과 코어 부하는 차에서 확인해야 합니다.
- 차에서 확인할 것: journal의 `pinned to cpu` 두 줄, `analysis` 줄의 `pair` 값이 rear와 side로 모두 나오는지, `decode ms`가 페어마다 20 ms 안팎인지, 15 fps 구간에서 `queue full` 줄이 줄었는지.

## 0.1.29 (2026-12-07): 샘플 간격을 항상 15 fps로

- 변경: 속도 구간별 샘플링(0.1.24의 5 / 7.5 / 15 fps)을 없애고, 속도를 알 때는 페어의 모든 픽처를 검사합니다(15 fps). 속도를 모르면 5 fps를 씁니다(검사는 속도 없이 플래그하지 않습니다).
- 이유: 차에서 26~58 km/h 구간의 `skip`이 7~10 / 10이었습니다. 5 fps는 샘플 간격이 0.2 s라서 차가 약 3 m 가는 동안 도로 이미지가 약 95열 밀리고, 감지 영역은 폭이 약 68열이라 비교할 열이 40 미만으로 떨어졌습니다. 15 fps는 간격이 0.067 s라서 밀림이 3분의 1이 됩니다.
- 부하: 페어마다 코어를 따로 쓰므로(0.1.28), 15 fps는 페어당 약 19 ms × 15 = 285 ms/s, 코어 하나의 약 30%입니다.
- 한계: 15 fps에서도 밀림은 약 2.0열/(m/s)입니다. 감지 영역의 겹침 한계(약 28열)를 넘는 속도는 약 14 m/s(약 50 km/h)입니다. 그 이상에서는 `skip`이 다시 늘어납니다. 50 km/h를 넘는 주행을 검사하려면 투영을 전체 폭(160열)으로 넓히는 변경이 필요합니다(아직 구현하지 않았습니다).
- 바뀌지 않는 것: 상태 줄, 로그 형식, 임계(SAD 45, 3 flags/2 s), 워커와 CPU 고정(0.1.28).
- 차에서 확인할 것: `skip` 값이 26~50 km/h 구간에서 줄었는지, `decode ms`가 페어당 20 ms 안팎인지, `queue full`이 생기지 않는지.

## 0.1.30 (2026-12-07): 메모리에 1.5 s만 롤링, 백필은 1 s

- 배경: 신호가 켜지면 백필이 롤링 창 안의 픽처를 가져갑니다. 창이 2 s였고, 15 fps에서는 페어당 30장을 메모리에 들고 있었습니다.
- 변경: 롤링 창(메모리에 두는 픽처)은 1.5 s입니다(`LogicConfig::window_s`). 백필은 그중 마지막 1 s만 씁니다(`kBackfillS`). 백필 루프는 시간순 저장소에서 1 s보다 오래된 픽처에서 멈추므로 범위를 벗어난 인덱스를 찍지 않습니다. 페어당 최대 10장(`kMaxBackfillPerPair`)은 그대로입니다.
- 바뀌지 않는 것: 모션 검사의 2 s 플래그 창(`MotionEngine::kWindowS`), 샘플링(15 fps), 임계, 상태 줄.
- 신호가 켜지면: (1) 메모리의 마지막 1 s 픽처를 백필 대기열에 넣고 오래된 것부터 분석합니다. (2) 분석하는 동안 들어온 픽처는 대기열 뒤에 인덱스 순서로 붙고, 대기열이 빌 때까지 순서대로 분석합니다. (3) 대기열이 비면 카메라에서 들어오는 픽처를 그대로(실시간으로) 분석합니다. 신호 직후 샘플이 비는 구간은 없습니다. 반응 지연은 백필 분석 시간(페어당 최대 10장, 약 20 ms씩)입니다.
- 대기열은 스트림 인덱스로 찾습니다. 1.5 s 창을 벗어난 픽처는 건너뛰고 로그에 남깁니다(`picture left the window before its check`).

## 0.1.31 (2026-12-07): 푸시 이벤트 소켓, 1.5 s 창, 백필 후 따라잡기

- 인터페이스: UI가 상태를 주기적으로 읽지 않습니다. 사이드카가 이벤트 소켓(`/dev/shm/lane-camera-sidecar/event.sock`, `--event`로 변경)에 연결한 클라이언트에게 상태 줄과 로그 줄을 바뀔 때마다 밀어 줍니다. 연결하면 현재 상태 한 줄과 최근 로그 200줄을 먼저 받습니다.
  - `status\t...` 줄: 상태가 바뀔 때만 보냅니다(같은 줄이면 보내지 않습니다). 제어나 속도가 도착할 때와 분석이 끝날 때 바로 보내고, 200 ms 타이머로 카메라 끊김 같은 변화를 잡습니다.
  - `log\t...` 줄: 사이드카가 로그에 쓰는 줄마다 보냅니다.
  - 명령 소켓(`cmd.sock`)과 상태 소켓(`ctl.sock`)은 그대로입니다.
- 상태 줄 필드 12(`input`): 마지막 제어(수신 on/off, 방향)와 마지막 속도가 도착한 벽시계 시각과 값입니다. 예: `receive on, left at 06:45:20.569; speed 42.5 km/h at 06:45:20.569`.
- 로그에 카메라 수신 줄은 없습니다. 카메라 상태는 상태 줄의 camera 필드(ok, lost 등)에만 있습니다.
- 백필: 1.5 s 창(메모리), 백필은 신호가 켜진 시점의 마지막 1 s입니다. 백필 대기열의 픽처를 인덱스 순서대로 분석하고, 대기열이 비면 들어오는 픽처를 바로 분석합니다(신호 직후 샘플이 비지 않습니다).
- 확인: 호스트 빌드에서 이벤트 소켓의 스냅샷, 제어와 속도 푸시를 확인했습니다. 유닛 빌드는 WSL에서 `make target`으로 해야 합니다.

## 0.1.32 (2026-12-07): 디코더 옵션 GRAY, FAST 추가

- 변경: `FfH264Decoder::open`에서 휘도만 쓸 때(`luma_only`) `AV_CODEC_FLAG_GRAY`를 설정하고, `AV_CODEC_FLAG2_FAST`를 설정했습니다. 디블로킹 필터 생략(`AVDISCARD_ALL`)과 휘도 출력은 0.1.23부터 이미 켜져 있었습니다.
- GRAY 정정: 현재 FFmpeg 빌드에는 `--enable-gray`가 없어서 GRAY는 적용되지 않습니다(디코더 로그: "gray decoding requested but not enabled at configuration time"). 지금은 효과가 없습니다. 활성화 절차는 아래 "분석 기록"의 "GRAY 활성화 시 확인"을 따릅니다.
- FAST: 적용되어 있습니다. 100640 측방 클립 303장을 FAST를 켠 경우와 끈 경우로 디코드해 휘도를 비교했더니 바이트 단위로 같았습니다(이 클립 한정).
- 확인 필요: 디코드 시간 변화는 차에서 측정하지 않았습니다.

## 0.1.33 (2026-12-07): 페어별 디코더의 frame_num 수정

- 원인: 측방과 후방 픽처는 스트림에서 번갈아 오지만 페어마다 디코더가 따로 있습니다. 그래서 한 디코더는 frame_num이 2씩 뛰고, 31에서 1로 wrap할 때 FFmpeg가 "no picture ooo"로 그 뒤 픽처를 모두 버립니다. 디코더 로그에서 `Frame num gap 5 3`(빠진 프레임 처리)과 wrap 직후의 `no picture ooo`를 확인했습니다. 차에서 보인 "tag 10이 주기적으로 실패" 현상과 같은 종류로 보이지만, 차에서는 아직 확인하지 않았습니다.
- 수정: 각 디코더는 자기가 받은 픽처 수를 세고, 슬라이스 헤더의 frame_num을 그 수의 MaxFrameNum 나머지로 씁니다. frame_num 외의 비트는 바뀌지 않습니다. SPS의 log2_max_frame_num과 separate_colour_plane_flag를 읽어 씁니다. 시작 코드는 4바이트로 다시 씁니다.
- 검증(호스트, 100640 측방 클립 303장): 수정 전에는 측방만 넣은 디코더가 32장만 디코드했고, 수정 후에는 303장 모두 디코드했습니다. 같은 픽처를 두 페어 디코더로 디코드한 결과와 비교하면 303장의 휘도 값이 모두 일치합니다.
- 확인하지 않은 것: 후방 페어에도 같은 원인인지(같은 구조이므로 같을 것으로 봅니다), 차의 실시간 스트림에서 같은지, 디코드 시간이 얼마나 늘어나는지(픽처마다 복사와 헤더 재작성이 추가됩니다).
- 정정: 0.1.32의 `AV_CODEC_FLAG_GRAY`는 이 FFmpeg 빌드에서 동작하지 않습니다("gray decoding requested but not enabled at configuration time"). 동작시키려면 빌드에 `--enable-gray`가 필요하며, 이 빌드는 Docker가 필요해 지금은 다시 만들 수 없습니다. 0.1.32에 적은 GRAY 효과는 적용되지 않았습니다. `AV_CODEC_FLAG2_FAST`도 아직 효과를 측정하지 않았습니다.
- 빌드: WSL에서 `make target CR=../renderd`. 빌드 후 `build/target/lane-camera-sidecar`를 `kit/lane-camera-sidecar/lane-camera-sidecar`로 복사합니다.

## 분석 기록 (2026-12-07): 움직임 검사와 디코더

이 절은 0.1.22부터 0.1.33까지의 분석 결과를 한 곳에 모은 것입니다. 앞선 버전 절의 내용과 어긋나면 이 절을 우선합니다. 여기의 숫자는 테스트 클립 몇 개에서 얻은 값이며 일반화하지 않습니다.

### 1. 기대 이동 모델 (폐기)

0.1.22의 방식은 각 존(왼쪽, 오른쪽)을 160열로 투영하고, UI 차속으로 기대 이동량 e = round(30.5 열/m × v × dt)를 계산해 ±3열 안에서 SAD 최소값을 봅니다. 최소 SAD가 45를 넘으면 플래그이고, 2초 안에 3회 플래그면 경고입니다.

겹침 한계가 있습니다. 존의 유효 열은 약 68개이고 `kMinOverlap = 40`이므로 이동이 크면 비교할 열이 부족합니다. 15 fps에서는 약 50 km/h, 5 fps에서는 약 17 km/h가 한계입니다. 겹침 기준을 20으로 낮추면 약 85 km/h, 30이면 약 67 km/h까지 올라가지만, 그만큼 오탐 조건도 달라집니다.

스케일도 맞지 않았습니다. 실영상에서 측방 카메라의 흐름은 가운데 행(y≈224)에서 7~10 px/m, 아래 행(y≈320~360)에서 16~20 px/m였습니다. 투영의 4 px/열을 기준으로 하면 30.5열/m(약 122 px/m)는 12~15배 큽니다. 기대 이동량이 실제보다 과대 계산되고 있었습니다.

합성 영상으로 확인하면, 전체 폭 투영은 30~100 km/h의 이동을 복원했고 현재의 68열 존은 약 50 km/h 이상에서 실패했습니다.

결론: 차속 기준 기대 이동 모델은 폐기합니다. 스케일이 위치마다 다르고(어안 렌즈), UI 차속과 영상에서 추정한 속도가 일치하지 않으며(아래 2항), 실영상에서 분리도가 확인되지 않았습니다.

### 2. 속도 기준

메타데이터 속도와 영상 추정 속도가 일치하지 않는 클립이 있습니다. 095630은 메타데이터 55→18 km/h이지만 영상은 서행 후 정차로 보입니다. 100640은 22→46 km/h이며 영상과 맞습니다. 영상 기반 스케일 적합은 3.7, 5.1, 0 px/m처럼 퇴화했으므로 기준으로 쓰지 않습니다.

### 3. 정답 구간 (사용자 시청 기준)

100640: 좌측 차량이 1~3초와 15~20초에 나옵니다. 자차는 주행 중(22→46 km/h)이었습니다. 차량은 왼쪽에서만 나왔습니다.
095630: 좌측 차량이 10~16초에 추월합니다. 자차는 서행 후 신호에서 정차했습니다.
095702: 차량이 없는 깨끗한 클립입니다.
095549: 15초 이후 후방 좌측 차량이 있는 것으로 보이나 확인되지 않았습니다.

### 4. 기대 모델 기반 검증 결과

095630에서는 10~16초 주변에 국소 플래그 패턴이 보였습니다. 하지만 깨끗한 095702에서 플래그 비율이 0.24~0.50이었고 위치 특정이 되지 않았습니다. 100640 좌측의 정답 구간 AUC는 0.557로 분리가 없었습니다.

### 5. 상대 비교 (기대 이동 모델 없음)

`tools/relative_motion_test.cpp`(호스트 실험, 빌드 목록에 없음, 커밋하지 않음)에서 시험했습니다. 측방 영상을 반해상도(320x240)로 줄이고 16픽셀 블록을 이전 화면과 정수 탐색(가로 ±24, 세로 ±6)으로 매칭합니다. 표준편차 6 이상인 블록만 쓰고, 매칭 오차가 10 이하인 블록만 씁니다. 반경 2블록 이웃의 이동 중앙값과 차이가 임계값(2~10) 이상이면 플래그를 세웁니다.

결과: 100640 AUC는 0.47~0.53, 095630은 0.36~0.54였습니다. 깨끗한 095702에서는 302프레임 중 235~297프레임이 경고 조건을 충족했습니다.

원인: 구역당 유효 블록이 7~14개로 적고, 어안 렌즈 때문에 배경 흐름이 고르지 않습니다. 그래서 플래그가 차량이 아니라 배경 잡음에서 대부분 나옵니다. 이 형태로는 분리가 되지 않습니다. 다음 방향(블록 수 확대와 배경 모델, 또는 라벨 데이터 기반 재설계)은 아직 정하지 않았습니다.

### 6. 정답 프레임 읽기 오류 (정정)

픽처는 번갈아 옵니다. 짝수 번째 픽처는 후방 페어(tag 9), 홀수 번째 픽처는 측방 페어(tag 10)입니다. 이전에 만든 095549, 095630, 095702의 "측방" 초별 시트와 gt_095630은 후방 페어를 측방으로 잘못 읽은 것입니다. 100640의 측방 시트(sheet_side_pair_every_second.png)는 홀수 픽처로 다시 만든 것입니다. 따라서 그 이전 클립들의 결론은 다시 확인해야 합니다. 100640의 우측 흰색 차량 판단도 잘못이었고, 차량은 왼쪽에서만 나왔습니다.

### 7. 디코더

구성: FFmpeg 4.4.2 소프트웨어 H.264, `thread_count = 1`, `LOW_DELAY`, `SHOW_ALL`, 디블로킹 생략, 휘도만 출력합니다. 차에서 픽처당 16~20 ms입니다(사용자 실측). 페어별로 디코더를 두면 픽처 약 30장/s가 0.5 코어 정도의 부하입니다. 0.1.22 무렵 절의 "26~40 ms"는 그 시점의 값이며 이후 실측과 맞지 않아 쓰지 않습니다.

이미 버린 경로: VA-API는 libva 버전 불일치로 실패했고(0.1.26 제거), MSDK는 `DecodeFrameAsync`가 -16(UNDEFINED_BEHAVIOR)을 반환했습니다.

frame_num 문제(0.1.33에서 수정): 두 페어가 번갈아 들어오는데 페어마다 디코더가 있어서, 한 디코더는 frame_num이 2씩 뜁니다(`Frame num gap 5 3`). frame_num이 31에서 1로 wrap하면 FFmpeg가 "no picture ooo"로 이후 픽처를 모두 버립니다. 측방만 넣은 디코더는 303장 중 32장만 디코드했고, 두 페어를 한 디코더에 넣으면 303장 모두 디코드했습니다. 0.1.33에서 frame_num을 픽처 수로 다시 쓴 뒤 측방 303/303, 095630 304/304를 디코드했고, 휘도는 두 페어 디코드와 303장 모두 같았습니다.

아직 확인하지 않은 것: 차에서 보고된 "tag 10이 약 16장마다 실패"가 이 원인과 같은지, 후방 페어에도 같은 원인이 있는지, 0.1.33의 디코드 시간 증가(복사와 헤더 재작성)가 얼마인지.

GRAY: 현재 빌드에서 동작하지 않습니다(0.1.32 정정 참고). FAST: 휘도가 바뀌지 않았습니다(0.1.32 참고).

### 8. 열린 항목

- 차에서 0.1.33의 측방과 후방 디코드 성공률 확인
- 0.1.33의 디코드 시간 측정
- 움직임 검사 방식 결정: 상대 비교 개선, 또는 라벨 데이터 기반 재설계
- 커밋 e7e73bd와 10ad172 푸시 (PC에서 수행)

### GRAY 활성화 시 확인

1. `ffmpeg/build.sh`의 configure에 `--enable-gray`를 넣고, Docker로 FFmpeg를 다시 빌드합니다(`make ffmpeg`).
2. 디코더 로그에 "gray decoding requested but not enabled"가 없는지 확인합니다.
3. 같은 측방 클립에서 GRAY를 켠 빌드와 끈 빌드의 휘도를 바이트 단위로 비교합니다. 같아야 합니다.
4. 차에서 분석 줄의 디코드 ms를 GRAY 전후로 비교합니다.
\n
## 0.1.34 (2026-12-07): 검출 입력의 색차 읽기 수정, YOLO 판정 기록 정정

- 원인: `nv12_half_chw_into`는 색차 평면을 읽어 RGB를 만드는데, 휘도만 디코드한 프레임(`luma_only`)에서도 색차를 읽었습니다. 버퍼 끝을 넘는 값이 들어가 검출기가 엉뚱한 색의 영상을 받았습니다.
- 수정: 프레임에 색차가 없으면(크기가 w*h) 색차를 128(회색)로 씁니다. 색차가 있으면 이전과 같습니다. 검출 경로는 아직 실행되지 않지만, 다시 켜도 범위 밖을 읽지 않습니다.
- 정정: 이전 분석 기록의 YOLO 결과(INT8 경고 0회, 640 모델 이상, 1~3초 차량 판정)는 이 입력 오류 때문에 무효입니다. `yolo_clip_test`를 색차 포함 디코드로 고친 뒤 100640 좌측 클립(호스트 VM 기준)을 다시 돌렸습니다.
  - 320 INT8: 64회 분석 중 경고 28회, 검출기 약 95 ms/분석
  - 320 FP32: 경고 30회, 약 84 ms/분석
  - 640 FP32: 경고 32회, 약 357 ms/분석
  - 경고는 대부분 12~17초에 몰렸고, 정답 구간(15~20초)과 겹칩니다. 그 밖의 구간 오탐은 아직 세지 않았습니다.
- 1~3초 차량: 색을 맞춘 320 FP32에서도 그 차량은 바닥 중심이 입력 높이의 약 0.56 지점에 있어 측방 띠(0.65~0.99) 밖이고, 가까운 차량이 아니므로 판정 대상이 아닙니다(사용자 확인).
- 차 실측이 아니라 호스트 VM 기준입니다. 차에서는 `ncnn_bench`로 다시 재야 합니다.

## 0.1.35 (2026-12-07): 검출 입력을 직사각형 ROI로 (검출 경로, 아직 실행하지 않음)

- 변경: 검출기 입력을 정사각형에서 w x h로 바꿨습니다. `Detector::detect(chw, w, h)`, `NcnnDetector::open(dir, w, h, ...)`, `nv12_roi_chw_into`(행 범위 r0..r1만 잘라 w x h로 줄임). 앵커 수는 w와 h에서 계산합니다. 정사각형 입력(320)은 결과가 0.1.34와 같습니다(INT8 320 경고 28회, 회귀 확인).
- 판정 규칙(후방 구역, 측방 띠)은 여전히 "반쪽 전체 높이에 대한 비율"로 적혀 있으므로, 검출 박스를 반쪽 좌표로 되돌려서 비교합니다. `DetectRule`에 `input_h`, `roi_r0`, `roi_r1`을 추가했습니다(기본값은 정사각형 전체).
- 검출 경로(`DetectInferencer`)는 0.1.22 이후 실행되지 않으므로 차의 동작은 바뀌지 않습니다.
- 마스킹이 아니라 자르기입니다. 검은색으로 가린 영역도 모델이 계산하므로, 연산량을 줄이려면 입력 자체를 잘라야 합니다.

### 측정 (100640 좌측 클립, 호스트 VM, FP32, 검출기 시간은 분석 1회당)

| 입력 | ROI 행 | 검출기 시간 | 경고 분석 수 (64회 중) | 정사각형 320과 같은 경고 |
|---|---|---|---|---|
| 320x320 (정사각형, 전체 반쪽) | 0-480 | 약 84 ms | 30 | - |
| 320x160 | 240-480 | 약 44 ms | 22 | 21 (정사각형에만 있는 9회: 11.3~13.8초, 14.7초, 15.3초, 17.9초, 19.1초. 새로 생긴 1회: 0.6초) |
| 320x128 | 270-480 | 약 33 ms | 15 | 15 (정사각형에만 있는 15회, 15.3초와 17.5~19.7초 포함) |

- 연산량은 입력 픽셀 수에 비례해 줄었지만, 검출 기록은 줄었습니다. 15~20초(정답 구간) 안의 정사각형 경고 가운데 320x160은 3회, 320x128은 6회 이상을 잃었습니다. 정답이 없는 구간의 경고는 판단할 수 없습니다.
- 자른 위쪽 행(0~240 또는 0~270)에서 생기는 경고는 가까운 차량이 아니라고 보고 버렸는데, 정사각형 결과에서 떨어진 경고 중 일부는 그 위쪽이 아니라 세로 축소 비율 때문일 수 있습니다. 확인하지 않았습니다.
- 시간은 호스트 VM 기준입니다. 차에서 `ncnn_bench`로 다시 재야 합니다.
- 사이드미러 하우징 영역은 이 ROI 안에 들어 있습니다. 하우징의 위치(픽셀 좌표)를 알려 주시면 그 부분도 잘라낼 수 있습니다.
- 새 모델 폴더: `models/yolo11n_320x128_ncnn`, `models/yolo11n_320x160_ncnn` (FP32, Ultralytics 8.4.227 ncnn export, `imgsz=(H,320)`). INT8 변환은 하지 않았습니다.

## 분석 기록 (2026-12-07, 2차): INT8 재평가, 입력 fps, 대조 실험, 벤치 준비

이 절은 사이드카 버전(0.1.35)을 바꾸지 않은 분석 기록입니다. 도구(`tools/yolo_clip_test.cpp`)와 벤치 바이너리 복사만 했고, 둘 다 커밋하지 않았습니다. 모든 검출 시간은 호스트 VM 기준이며, 차(Atom x7-A3960)에서 잰 값은 없습니다.

### 1. INT8 320x160 ROI 모델

- 측정 조건: 클립 100640 좌측, 행 240-480, `yolo_clip_test` 기준. FP32 320x160은 경고 22회, 분석당 약 44 ms.

| 모델 | 보정 데이터 | 경고 | 분석당 검출 시간 | FP32 320x160과의 관계 |
|---|---|---|---|---|
| INT8 v1 | 100640 포함 (평가와 겹침) | 12 | 50.0 ms | 12회 모두 FP32에도 있음. FP32만 있는 10회: 1.53, 1.87, 2.20, 13.47, 14.10, 14.40, 16.30, 17.53, 18.80, 19.73초 |
| INT8 v2 | 095630, 095702 (124장, 10프레임마다, 평가 클립 제외) | 14 | 48.6 ms | 14회 모두 FP32에도 있음. FP32만 있는 8회: 1.53, 1.87, 2.20, 13.47, 14.10, 14.40, 16.30, 18.80초 |

- 보정은 `ncnn2table`(method=kl, type=0, mean 0, norm 1/255, shape 320x160x3, RGB)로 했고, `ncnn2int8`로 양자화했습니다. 보정 표 크기는 v1과 v2가 같은 92,830바이트입니다.
- 두 INT8 모델 모두 FP32보다 적게 잡고, 1.5~2.2초 경고는 두 모델 모두 놓쳤습니다. 1.23초 경고는 v2가 잡았습니다. 시작 위상은 0 한 번만 측정했습니다.
- 평가 클립을 보정에서 뺀 v2 결과가 v1보다 한두 개 더 나았을 뿐이라, 보정 데이터 누수가 결과 차이의 주된 원인은 아닌 것으로 보입니다.
- 속도: 호스트 VM에서 INT8이 FP32보다 빠르지 않았습니다(48~50 ms 대 44 ms). Atom은 SSE4.2까지만 지원하고 AVX2 또는 VNNI가 없어서, 차에서 INT8의 이득이 있는지는 호스트 결과로 판단할 수 없습니다. 차에서 `ncnn_bench`로 재야 합니다.
- 결론(현 시점): INT8 320x160은 그대로 쓰기 어렵습니다. FP32 320x160이 정확도 기준으로는 가장 나으며, 차에서의 속도가 확인되기 전까지는 속도 기준 결론을 내리지 않습니다.

### 2. 입력 fps 대조 (프레임 선정 점검)

- 입력 구조: 클립의 픽처 태그는 9와 10이 교대로 옵니다(태그 9 304장, 태그 10 303장). 전후방(9)과 측방(10)은 한 쌍씩 같은 비율로 줄어야 하므로, 실험에서는 쌍 단위로 건너뛰었습니다.
- 도구: `yolo_clip_test`에 인자를 추가했습니다. `CLIP MODEL size left|right [r0-r1] [stride] [pick_every] [phase]`. `stride N`은 쌍을 N개 중 1개만 남기고(15/N fps), `phase P`는 남길 쌍의 시작 위치를 정합니다. `pick_every`는 `LaneLogic`의 `pick_every`를 바꿉니다. 빌드는 `build/host/stride/yolo_clip_test_stride`로 했습니다(`-Isrc`를 ncnn 헤더 경로보다 앞에 둬야 합니다. ncnn 헤더의 `pipeline.h`가 `src/pipeline.h`를 가립니다).

| 입력 | 분석 수 | 위상 | 경고 | 1~3초 안의 경고 |
|---|---|---|---|---|
| 15 fps (원본) | 64 | - | 22 | 1.23, 1.53, 1.87, 2.20 (0.60, 0.90은 1초 미만) |
| 5 fps | 51 | 0 | 16 | 1.20, 1.60, 2.00, 2.40 |
| 5 fps | 51 | 1 | 13 | 1.33, 1.73, 2.13, 2.53 |
| 5 fps | 51 | 2 | 16 | 1.27, 1.67, 2.07, 2.47 |
| 3 fps | 61 | 0 | 17 | 1.33, 1.67, 2.00, 2.67 |
| 3 fps | 61 | 1 | 20 | 1.27, 1.60, 1.93, 2.27, 2.60 |
| 3 fps | 61 | 2 | 20 | 0.87, 1.20, 1.53, 1.87, 2.20, 2.53 |
| 3 fps | 61 | 3 | 21 | 1.13, 1.47, 1.80, 2.13, 2.47 |
| 3 fps | 61 | 4 | 18 | 1.40, 1.73, 2.07, 2.40 |

- 1~3초 구간의 경고는 3 fps와 5 fps 모든 위상에서 잡혔습니다. 15 fps에서만 잡힌 것은 0.60, 0.90초(1초 미만)입니다. 12~20초 구간의 경고 수는 위상에 따라 13~21회로 흔들렸습니다.
- `LaneLogic`의 실제 선택 방식: 창 길이(`window_s` 1.5 s)는 시간 기준이지만 `pick_every`(3)는 쌍 안의 화면 개수 기준입니다. `max_pick = 1`이면 쌍마다 가장 최신 화면 1장이 고르므로 `pick_every`는 결과에 영향이 없습니다. 실제로 `pick_every = 1`로 3 fps를 돌려도 결과가 같았습니다. 앞서 "`pick_every` 때문에 프레임이 잘못 선정된다"고 한 설명은 틀렸습니다.
- 트리거: 화면이 도착할 때마다 검사하고, 직전 판정 뒤 `infer_period_s`(0.3 s)가 지났을 때만 판정합니다. 판정은 그 시점의 최신 전후방 1쌍과 측방 1장만 보는 단일 프레임 규칙입니다. 그래서 입력 fps나 위상에 따라 "어떤 시점의 장면"이 판정되는지가 달라지고, 경계에 걸린 경고(0.6~0.9초)가 빠집니다.
- 결론: 입력(쌍 단위 같은 비율)과 프레임 선정은 정상입니다. 차이는 샘플링 시점과 단일 프레임 판정의 민감도에서 나옵니다. 15 fps에서 위상을 바꾼 대조는 아직 하지 않았습니다(현재 stride 1에서는 위상이 무시됩니다).

### 3. 벤치 준비

- `build/target/ncnn_bench`를 2026-12-07 14:14에 다시 빌드했고, `tools/check_unit_abi.py`를 통과했습니다. `kit/lane-camera-sidecar/ncnn_bench`로 복사했습니다(커밋 안 함).
- `ncnn_bench`는 입력을 640x640 합성 패턴으로 고정합니다. 320x160 모델을 재려면 가로와 세로 인자 추가와 실제 ROI 프레임(`.raw`) 입력이 필요합니다.
- 빌드 경고: Makefile 24행의 `IMAGE := ...$(shell cksum < $(CR)/docker/Dockerfile ...)`가 `:=`라서, 컨테이너 안에서 `make`가 실행되면 `../renderd`를 찾아 경고가 나옵니다. 벤치 규칙은 `IMAGE`를 쓰지 않으므로 결과에는 영향이 없습니다. `=`로 바꾸면 경고가 사라집니다(아직 바꾸지 않았습니다).

### 4. 열린 항목

- 차에서 `ncnn_bench` 실행: FP32 640, 그리고 320x160(벤치 인자 추가 후). INT8 속도 확인.
- GRAY: FFmpeg 재빌드(configure에 `--enable-gray`)와 `CONFIG_GRAY` 확인, luma 동일성과 디코드 시간 확인.
- 15 fps 위상 대조(stride 1에서 위상을 쌍 단위로 건너뛰는 옵션 추가 필요).
- 검출 규칙 개선 검토: 연속 두 번 이상 검출될 때만 경고, 최소 높이, 움직임 조건 등. 규칙 변경은 버전과 README 기록이 필요합니다.
- INT8 v2의 위상별 평가(위상 0~4).

## 0.1.36 (2026-12-07): YOLO INT8 320x160 경로로 전환 (모션 검사 제거, 2코어 워커)

- 변경: 실행 경로에서 모션 검사를 뺐습니다(`pipeline.cpp`, `motion_flow.cpp`는 빌드에서 제외, 소스는 유지). 판정은 YOLO11n INT8 320x160 ROI(행 240~480)가 맡습니다. 모델은 `--model`(기본 `models/yolo11n_320x160_int8_ncnn`, 보정은 100640 포함 v1). 보정이 평가 클립과 겹치지 않는 v2 모델이 더 정직한 평가 결과를 주므로, 차에 올릴 모델은 v2 중에서 고르는 것을 권합니다.
- 흐름: 카메라 쪽은 각 페어의 픽처 중 3개마다 1개(15 → 5 fps)만 워커에 넘깁니다. 워커는 페어마다 하나이고 자기 디코더와 자기 검출기를 씁니다. 후방 워커(페어 9)는 후방 카메라 절반(오른쪽)의 후방 구역 검사를, 측방 워커(페어 10)는 깜박이 쪽 절반의 측방 띠 검사를 합니다. 한 샘플마다 디코드 1회, 추론 1회입니다.
- 요청 시작: UI가 `set`으로 감지를 요청하면(수신 on, 깜박이 있음) 워커는 직전 1 s의 샘플(약 5개)을 먼저 처리하고, 그 뒤로는 새 샘플(0.2 s마다)을 처리합니다. 샘플 1개마다 결과 1개가 메인 스레드로 갑니다.
- 메인 스레드: 결과로 경고를 정합니다. 어느 페어든 깜박이 쪽에서 검출이 있으면 그 시각부터 1 s(`kHitHoldS`) 동안 경고입니다. 상태와 분석 줄은 기존 프로토콜(상태 소켓, 이벤트 소켓)로 UI에 푸시합니다. UI 쪽 변경은 없습니다.
- 코어: 후방 워커는 CPU 2, 측방 워커는 CPU 3에 고정합니다(`--cpu-rear`, `--cpu-side`로 바꿀 수 있음). CPU 0, 1은 나머지 스레드(AVB, 서버, 메인)에 남습니다.
- 디코드: 검출기가 색차를 읽으므로 컬러 디코드입니다(휘도만이 아님). 0.1.32의 GRAY 옵션은 이 경로에서는 쓰지 않습니다.
- 파일: `src/yolo_worker.{h,cpp}`(새 파일), `src/main.cpp`(재작성), `src/detect_inferencer.{h,cpp}`(`rear_hit`, `side_hit` 추가), `Makefile`(빌드 목록, ncnn 링크).

### 호스트 검증 (`tools/yolo_worker_test.cpp`, 실시간 페이싱, 100640 좌측 클립, 호스트 VM)

- 샘플 203개(페어당 약 100개 = 5 fps), 결과 203개, 드롭 0. 추론 1회 약 8~11 ms, 디코드 약 2~5 ms(호스트 기준, 차 아님).
- 요청을 0 s에 걸었을 때 측방 검출: 0.03, 1.03, 1.23 s와 15.6~19.8 s 구간. 1.5~2.2 s는 놓쳤습니다(INT8 v1의 알려진 한계와 같은 패턴).
- 요청을 14.5 s에 걸었을 때 백로그: 후방 5개, 측방 5개(직전 1 s). 결과 67개.
- 이 측정은 한 페어씩이 아니라 두 워커가 동시에 돌았습니다. 차에서의 실제 시간은 아직 잴 수 없습니다.

### 차에서 확인할 것

- 워커 한 개의 샘플당 시간: 디코드(컬러) + INT8 320x160 추론이 0.2 s(5 fps) 안에 끝나야 합니다. 넘으면 대기열이 밀리고 오래된 샘플부터 버려집니다(`dropped` 로그). Atom에서 추론이 이 예산을 넘는지가 이 설계의 핵심 확인 사항입니다.
- 2코어(2, 3번) 고정이 차의 코어 구성에서 가능한지(`worker ... pinned to cpu` 로그).

### 0.1.36 검증 (호스트 VM, 2026-12-07)

- 설계 반영: 실행 경로는 모션 검사를 쓰지 않고 YOLO INT8 320x160을 씁니다. 요청 시 직전 1 s 백로그(5 fps), 이후 0.2 s 주기, 페어별 워커(2, 3번 코어), 메인 스레드 판정과 상태 푸시를 모두 구현했습니다. 다만 "1.5 s 롤링"은 전체 픽처를 쌓던 방식에서 5 fps 샘플을 1.5 s 보관하는 방식으로 바뀌었습니다(백로그에 필요한 만큼만 보관). 또 판정에서 속도 조건은 쓰지 않습니다. 이 두 가지는 사용자 확인이 필요합니다.
- 컴파일: 사이드카 전체를 `-Wall -Wextra -Werror`로 빌드해 통과했습니다.
- AddressSanitizer + UBSan: 클립 100640 실행(요청 8 s)에서 메모리 오류와 정의되지 않은 동작 보고 0건. LeakSanitizer(실행 종료 전 검사)에서 누수 보고 0건.
- ThreadSanitizer: `std::condition_variable::wait_for`(steady clock)를 쓴 빌드는 83건을 보고했습니다. 보고는 `pthread_cond_clockwait`를 TSan이 가로채지 못해 생긴 거짓 양성으로 보입니다(잠금 해제가 보이지 않아 "double lock"과 그 뒤의 경쟁 보고가 이어짐). 같은 코드를 `wait_until(system_clock)`(pthread_cond_timedwait, TSan이 모델링함)로 바꾼 검증 빌드는 보고 0건이었습니다. 차의 빌드(gcc 7.5)는 이 함수를 다르게 구현할 가능성이 있으므로 차에서 같은 문제가 없는지는 확인되지 않았습니다.
- 실제 클립 통합 테스트(디코드 + INT8 추론 + 워커 + 판정 준비, 실시간 페이싱, 요청 0 s부터): 100640은 샘플 203, 결과 203, 드롭 0, 미디코드 0. 095630(좌측 요청)은 측방 검출 49회(10~20 s), 후방 15회. 095702(좌측 요청)는 측방 0회, 후방 2회(시작 부분). 두 클립 모두 드롭과 디코드 실패는 없었습니다.
- 사이드카 실행 파일 스모크 테스트(`--no-avb`): 명령 소켓 `set`, `speed`, 잘못된 명령 응답, 상태 소켓 응답, 이벤트 로그 확인, 2·3번 코어 고정 로그 확인. 카메라가 없으므로 상태는 `nodata`(예상된 동작)입니다.
- 메모리: 시험 실행의 최고 상주 메모리는 약 213 MB(호스트, 두 디코더와 두 검출기 포함)입니다. 차의 메모리 여유는 확인하지 않았습니다.
- 한계: 모든 시간은 호스트 기준입니다. 차에서 샘플당 디코드(컬러) + INT8 추론이 0.2 s 안에 드는지가 여전히 핵심입니다.

## 0.1.37 (2026-12-07): 검출기 옵션 flush_denormals = 3

- 변경: ncnn 검출기의 `net.opt.flush_denormals`를 3(DAZ, FTZ 켬)으로 설정합니다. 그 밖의 추론 설정(스레드 1, 패킹 레이아웃)은 그대로입니다.
- 근거: 아톰에서 비정규화 수 처리는 느릴 수 있다는 점 때문입니다. 호스트 측정에서는 차이가 없었습니다(FP32 320x160, INT8 320x160, 0과 3을 번갈아 300회 4번, 평균 차이 0.3 ms 이하, 출력 동일). 합성 입력만 썼고 호스트 CPU입니다. 차에서 실제 프레임으로 다시 확인해야 합니다.
- 영향: 비정규화 값이 0으로 바뀌므로 수치가 아주 조금 달라질 수 있습니다.

## 0.1.38 (2026-12-07): 메모리 절감 (모델 공유, malloc 아레나 제한)

- 검출기 두 개가 ncnn 모델(가중치 약 2.7 MB)을 따로 로드하던 것을 한 번만 로드합니다. 두 번째 검출기는 `NcnnDetector::open_shared`로 같은 `ncnn::Net`을 씁니다(`shared_ptr`). 추론마다 Extractor를 따로 만들기 때문에 두 워커 스레드가 동시에 써도 됩니다.
- `main`에서 `mallopt(M_ARENA_MAX, 2)`로 glibc 아레나를 2개로 제한합니다. 스레드마다 아레나가 생겨 해제된 블록이 쌓이는 것을 줄이려는 목적입니다(GLIBC 빌드에만 적용).
- 측정 기준: 0.1.37까지의 시험 기록(호스트 최고 상주 메모리 약 213~222 MB)은 `yolo_clip_test`가 클립 전체를 메모리에 올리는 값이라 사이드카 자체 값이 아닙니다. 입력 1 MB일 때 약 44 MB가 기본 비용입니다. 이번 절감은 그중 모델 중복분과 아레나 낭비분입니다. 절감 크기는 차에서 VmRSS를 재서 확인해야 합니다.
- 동작은 바뀌지 않습니다(같은 가중치, 같은 옵션, 같은 입력 크기).

## 0.1.38 빌드와 검증 (2026-12-07)

- 빌드: 사용자가 WSL에서 `make target CR=../renderd`로 빌드했습니다 (2026-12-07 23:51). 결과 파일을 `lane-camera-sidecar`로 복사했습니다 (0755). 0.1.37 바이너리와 바이트가 다릅니다.
- 문법 검사: `ncnn_detector.cpp`와 `main.cpp`를 `-Wall -Wextra -Werror`로 검사해 통과했습니다.
- 공유 모델 검사: 검출기 두 개(`open` 한 번, `open_shared` 한 번)를 두 스레드에서 각각 200회 실행했습니다. ThreadSanitizer 경고 0건, 검출 개수는 단일 검출기와 같았습니다(신뢰도 문턱 0.0005로 2개). 좌표 값까지는 비교하지 않았습니다. 검사 코드는 저장소 밖에 있습니다.
- 아직 하지 않은 것: 차에서 VmRSS 측정(0.1.37 대비 절감 확인), 차에서 INT8 검출 결과 재확인.

## 메모리 점검 기록 (2026-12-07)

- 이전에 적었던 "호스트 최고 상주 메모리 약 213 MB"(0.1.37까지)는 `yolo_clip_test`가 클립 파일 전체(100640, 54 MB)를 메모리에 올린 뒤 픽처를 모두 따로 보관한 값입니다. 사이드카 자체의 값이 아닙니다.
- 같은 도구에 입력 크기를 줄여 재측정했습니다: 1 MB 입력 약 43.7 MB, 8 MB 입력 약 60.2 MB, 54 MB 입력 약 221.8 MB. 입력과 무관한 기본 비용은 약 44 MB(모델, ncnn, FFmpeg, 프로세스)로 봅니다. 이 값도 검출 스레드 4개를 쓰는 테스트 도구 기준입니다.
- FFmpeg 디코더 두 개의 실측(`ffmem_probe`): 디코더 두 개를 여는 데 약 0.8 MB, 픽처 40장 디코딩 후 약 0.3 MB, 픽처 전체(태그 9 304장, 태그 10 303장) 디코딩 후 추가 증가 없음. 디코더 메모리는 작아서 FFmpeg 설정은 바꾸지 않습니다. 단, 이 프로브는 클립 전체를 demux해서 170 MB를 쓰므로 RSS 절대값은 디코더 증가분만 봐야 합니다.
- 0.1.38 절감 대상: 검출기 모델 가중치 중복(약 2.7 MB)과 glibc 아레나 낭비. 절감 크기는 차에서 VmRSS로 확인해야 합니다.
- 차에서 확인할 값: 사이드카 기동 직후, 1분 뒤, 5분 뒤의 VmRSS (`/proc/<pid>/status`). 0.1.37 바이너리와 0.1.38 바이너리를 같은 조건에서 비교합니다.

## ncnn 업스트림 점검 (2026-12-07)

- 사용자 PC의 ncnn 클론(`mnt/ncnn`) origin/master는 2026-12-07 기준 `66836942`입니다. 우리가 쓰는 소스(`ncnn-src/src`)는 이 클론의 `src`와 같습니다. 우리 라이브러리(2026-12-07 17:50 빌드)는 이 시점까지의 변경을 이미 포함합니다. GitHub API 접근은 이 세션에서 막혀 있어, 그 이후 커밋은 확인하지 못했습니다.
- 우리 경로와 관련 있는 업스트림 커밋: `c8a41dfa`(2026-12-03) x86 INT8 gemm의 패킹 가중치 stride 수정, VNNI 우선순위, 런타임 CPU 가드. Atom에는 VNNI가 없으므로 우리 INT8 경로(SSE)에 직접 닿습니다. `b2964ce6`(2026-12-03) SSE mathfun의 부호 마스크 보존(fast math). 둘 다 현재 라이브러리에 포함돼 있습니다.
- 권장: 0.1.38 바이너리로 차에서 INT8 검출 결과를 0.1.36/0.1.37 결과와 비교해 봅니다. 차 바이너리를 `c8a41dfa` 이전 ncnn으로 빌드했다면 결과가 달라질 수 있습니다.

## 앱 쪽 기록

- `lane_change_alert`(앱)의 0.1.80(traffic_guidance 카드 레이아웃)과 0.1.81(Lane Warning 하단 줄 간격)은 앱 README(`apps/lane_change_alert/README.md`)에 적었습니다.

## 저장소에 아직 없는 것

- `models/yolo11n_320x128_ncnn/`(실험용 모델, 11 MB)와 `ncnn_bench`(바이너리) 는 추적하지 않고 있습니다. 커밋 여부를 정해야 합니다.
- 1.5 s 전체 프레임 롤링 창은 아직 결정하지 않았습니다. 지금은 5 fps 샘플만 둡니다.
- 0.1.36 이전 커밋(e7e73bd, 10ad172, 4b774bd, 438e2fc, 0.1.38)은 사용자가 PC에서 푸시해야 합니다.

## 실험 기록: 혼합 정밀도 (conv_3만 FP32), 2026-12-07

목적: INT8 모델이 1.5~2.2 s 이벤트를 놓치는 문제를 첫 합성곱(conv_3)을 FP32로 두면 줄일 수 있는지 확인합니다.

방법
- FP32 모델(`yolo11n_320x160_ncnn`)을 원본으로 썼습니다. 캘리브레이션은 held-out 세트(`clips/calib_v2_bundle`, 124장, 320x160 RGB 원시 프레임을 PNG로 변환)를 썼습니다. 100640 클립은 포함되지 않습니다.
- `ncnn2table`(method=kl, type=0, shape=[320,160,3], pixel=RGB)으로 전체 테이블을 만들었습니다. 그 다음 테이블에서 `conv_3` 두 줄(`conv_3`, `conv_3_param_0`)만 뺀 테이블을 만들었습니다.
- `ncnn2int8`(인자: 입력 param, 입력 bin, 출력 param, 출력 bin, 테이블)으로 두 INT8 모델을 만들었습니다.
- 평가: 클립 100640, 왼쪽 측면, 320x160, `yolo_clip_test`(호스트).

결과
- 전체 INT8(held-out 테이블)의 `model.ncnn.bin` 크기가 저장소의 INT8 모델과 같은 2,687,404 바이트입니다. 같은 변환 절차를 재현했다고 봅니다.
- 경고 시각(초, 측면 쪽): FP32 22개 중 INT8 전체 15개가 맞고, 혼합(conv_3 FP32) 16개가 맞습니다. 혼합에서만 추가된 경고는 17.87 s, 19.10 s 두 개입니다. 저장소의 현재 INT8 모델은 12개만 맞습니다.
- 목표로 한 1.87 s, 2.20 s 경고는 세 INT8 모델 모두 없습니다. 혼합 정밀도로는 이 누락이 해결되지 않습니다.
- 단일 스레드 호스트 벤치(320x160, 100회): FP32 평균 12.1 ms, INT8 전체 8.6 ms, INT8 혼합 8.5 ms, 저장소 INT8 8.5 ms. 혼합으로 인한 시간 증가는 측정되지 않았습니다.

해석과 한계
- conv_3 하나를 FP32로 두는 것은 시간 비용이 거의 없고 경고가 조금 늘었지만, 주요 누락 이벤트를 고치지 못했습니다. 단일 클립의 결과이므로 효과가 크다고 볼 근거는 부족합니다.
- 추가된 경고 두 개가 맞는지는 이 클립에서 정답 라벨이 없어서 판단하지 못했습니다.
- 파라미터 파일에서 `int8_scale_term`만 지우는 방법은 쓰면 안 됩니다. INT8 가중치는 `model.ncnn.bin`에 정수로 저장돼 있어서 FP32 계산과 맞지 않습니다. 테이블에서 레이어를 빼고 `ncnn2int8`을 다시 돌려야 합니다.
- 도구 관련 관찰: `ncnn2table`은 OpenMP 스레드가 여러 개면 `build_activation_histogram`에서 ncnn 합성곱 커널이 잘못된 메모리를 해제해 죽습니다(ASan으로 확인). `OMP_NUM_THREADS=1`로 실행하면 정상입니다. 사이드카는 검출기를 스레드 1개로 쓰므로 이 문제의 영향은 없습니다. 다만 `yolo_clip_test`는 스레드 4개로 돌아 이 평가에서는 문제가 없었습니다.
- 실험 산출물(테이블, 모델 세 개, 로그)은 홈 폴더 `exp/`에 있고 저장소에는 넣지 않았습니다. 채택하려면 모델을 `models/`에 추가하고 기본값을 바꾸는 별도 변경이 필요합니다.

다음 단계 후보: 클립을 더 모아 정답 라벨로 경고를 평가하고, 대안으로 마지막 검출 헤드 합성곱을 FP32로 두는 실험을 같은 방식으로 진행합니다.

## 실험 기록 2: 검출 헤드 합성곱 FP32 유지, 2026-12-08

방법: 실험 1과 같은 held-out 캘리브레이션 테이블에서 마지막 헤드 합성곱 `conv_81`, `conv_82`, `conv_83`(가중치와 출력 항목 포함)만 뺀 뒤 `ncnn2int8`을 다시 실행했습니다. 평가는 클립 100640, 왼쪽 측면, 240-480 ROI, 320x160으로 같은 조건입니다.

결과: 모델 bin 크기는 2,699,564 B입니다(전체 INT8 2,687,404 B보다 12,160 B 큼, FP32 세 레이어 증가분과 일치). 경고는 16개이고 FP32 기준으로 추가 경고는 없었습니다. 전체 INT8이 놓친 경고 중 15.97 s와 16.30 s를 되찾았지만, 1.87 s와 2.20 s는 여전히 놓칩니다. 13.47 s, 14.10 s, 14.40 s, 18.80 s는 놓친 상태입니다.

정리: 실험 1(conv_3 FP32)과 비교하면 헤드 FP32는 추가 오탐 없이 경고 몇 개를 회복합니다. 다만 목표로 한 초반 1.5~2.2 s 누락은 세 INT8 변형 모두 해결하지 못했습니다. 단일 클립, 한쪽 측면, 정답 라벨 없음이라는 한계는 실험 1과 같습니다. 속도 측정은 하지 않았지만 FP32 헤드 세 레이어는 실험 1 수준의 비용이 예상됩니다(미측정).

결과 파일: 홈 `exp/eval_int8_head.txt`, 모델 `exp/int8_head/`, 테이블 `exp/calib_head.table` (저장소에는 넣지 않음).

## 실험 기록 3: 11개 클립 일치율 점검 (라벨 없음), 2026-12-08

방법: `clips/driverecorder`의 `.ts` 11개를 측면 왼쪽, ROI 240-480, 320x160 조건으로 FP32, 전체 INT8(held-out 테이블), 헤드 FP32 INT8 세 모델로 돌렸습니다. 두 모델의 경고 시각이 FP32와 0.01 s 안에서 맞으면 일치로 셉니다. 정답 라벨이 없으므로 이 수치는 정확도가 아니라 FP32 대비 일치율입니다.

결과(FP32 경고 합계 268개 기준): 전체 INT8은 76개를 놓치고 3개를 추가했습니다. 헤드 FP32 INT8은 58개를 놓치고 4개를 추가했습니다. 클립별로 차이가 컸습니다. 103856(63 s)은 FP32 111개, 전체 INT8 60개, 헤드 FP32 75개였습니다. 100640은 FP32 22개, 전체 INT8 15개, 헤드 16개였습니다.

해석: INT8은 대부분 클립에서 FP32보다 경고를 확실히 적게 냅니다. 헤드 FP32는 놓치는 수를 줄이지만 INT8 손실을 다 되돌리지는 못합니다. FP32가 더 많이 잡는 경고가 실제 이벤트인지, 오탐인지는 이 기록만으로 알 수 없습니다. 특히 103856처럼 FP32가 111개를 낸 클립은 오탐이 섞였을 가능성이 있습니다. 따라서 INT8 채택 여부는 정답 라벨로 정밀도와 재현율을 함께 봐야 결정할 수 있습니다.

결과 파일: 홈 `exp/sweep/` (클립별 `*_fp32.txt`, `*_full.txt`, `*_head.txt`).


## 0.1.39: 페이지 잠금 (mlockall), 2026-12-08

- 시작 시 `mlockall(MCL_CURRENT | MCL_FUTURE)`로 프로세스의 모든 페이지(코드, 공유 라이브러리, 힙, 링 버퍼)를 RAM에 잠급니다. 스왑으로 나가거나 파일 기반 페이지가 버려졌다가 다시 읽히는 지연을 막는 것이 목적입니다.
- 잠금 크기는 "30 MB"로 고정하지 않았습니다. mlockall은 상주 페이지 전체를 잠그므로, 힙 약 20~30 MB에 바이너리 코드와 라이브러리가 더해져 40~50 MB 정도로 예상합니다. 실측(VmLck, VmRSS)으로 확인해야 합니다.
- 권한: root 실행이거나 CAP_IPC_LOCK, 또는 RLIMIT_MEMLOCK이 잠금 크기 이상이어야 합니다. 거부되면 잠금 없이 계속 실행하고 stderr에 `mlockall failed`를 남깁니다. 성공하면 `pages locked in RAM (mlockall)`을 남깁니다. 차의 서비스 설정에서 이 줄을 확인하세요.
- 빌드하지 않았습니다. 이 변경은 WSL에서 `make target CR=../renderd`로 빌드한 뒤 바이너리를 교체해야 차에 반영됩니다.
- 실측 예정: 차에서 `grep -E "VmLck|VmRSS|VmHWM" /proc/$(pidof lane-camera-sidecar)/status`와 경고 중 major fault 수.


## 0.1.40: 프레임과 검출기 버퍼 재사용, 2026-12-08

- `YoloPairWorker`가 디코드 프레임(`frame_`)을 멤버로 들고 샘플마다 재사용합니다. 전에는 샘플마다 `Frame f;`를 새로 만들어 0.6~0.9 MB를 mmap으로 잡고 함수가 끝나면 munmap했습니다. 디코더의 `nv12`는 크기가 같으면 다시 할당하지 않습니다.
- `NcnnDetector::detect()`의 입력 `ncnn::Mat`(`impl_->in`)과 출력 행 벡터(`impl_->flat`)를 멤버로 옮겼습니다. `create()`와 `resize()`는 크기가 같으면 메모리를 그대로 씁니다.
- 남은 할당: ncnn 추론 자체가 호출마다 만드는 중간 활성값(ncnn 내부)은 이번 수정 범위가 아닙니다. 이 값은 실측 후 `Option`의 할당기 설정으로 다루는 것을 검토합니다.
- 기대 효과: 샘플마다 mmap과 munmap, 그리고 잠금 상태의 새 페이지 채우기 비용이 줄어듭니다. 동작 변화는 없어야 하며, 호스트 정확도는 같은 클립 결과와 비교해서 확인해야 합니다.
- 빌드하지 않았습니다. WSL에서 `make target CR=../renderd`로 빌드해 바이너리를 교체해야 차에 반영됩니다. 커밋은 요청 시 하겠습니다.

## 0.1.41: 모델 경로와 설치, 2026-12-08

- 차에서 journal에 `fopen models/yolo11n_320x160_int8_ncnn/model.ncnn.param failed`가 찍혔습니다. 원인은 두 가지입니다. 첫째, component.json이 실행 파일만 설치해서 모델이 차에 없었습니다. 둘째, 유닛(`/etc/systemd/system/lane-camera-sidecar.service`)에 WorkingDirectory가 없어 실행 디렉터리가 `/`이고, 기본 경로가 상대 경로라 `/models/...`를 찾았습니다.
- 수정 1: component.json의 files에 `models/yolo11n_320x160_int8_ncnn/model.ncnn.param`과 `model.ncnn.bin`을 추가했습니다. 설치 위치는 `current/` 아래이므로 `/var/opt/lane-camera-sidecar/current/models/yolo11n_320x160_int8_ncnn/`입니다.
- 수정 2: `--model`을 주지 않으면 기본 모델 폴더를 실행 파일이 있는 디렉터리 기준으로 잡습니다(`/proc/self/exe`). 실행 위치와 무관하게 `current/models/...`를 찾습니다. `--model`을 주면 그 경로를 그대로 씁니다. 해석한 경로는 `detector N: ... (model <경로>)` 로그에 나옵니다.
- 배포 후 차에서 `systemctl daemon-reload` 한 번과 서비스 재시작이 필요합니다. 유닛 파일이 디스크에서 바뀌었다는 경고가 떠 있었기 때문입니다.
- 확인할 것: journal에 `detector 0: ...`와 `detector 1: ...` 로그가 에러 없이 나오는지, `ls -la /var/opt/lane-camera-sidecar/current/models/yolo11n_320x160_int8_ncnn/`에 두 파일이 있는지.
- 빌드하지 않았습니다. WSL에서 `make target CR=../renderd`로 빌드해 바이너리를 교체해야 차에 반영됩니다.


## 0.1.42: 스레드 스택 기본 크기 1 MB, 2026-12-08

- 차에서 본 RssAnon 85 MB의 대부분은 크기 8192 kB인 익명 매핑 열 개였습니다. 이는 스레드 스택의 기본 크기입니다. 0.1.39의 `mlockall(MCL_CURRENT | MCL_FUTURE)`는 새 매핑을 할당 즉시 전부 채우므로, 스레드마다 8 MB 스택이 전부 상주하고 잠겼습니다.
- 수정: 시작 시 `pthread_setattr_default_np`로 새 스레드의 기본 스택을 1 MB로 바꿨습니다. std::thread가 기본 속성을 쓰므로 모든 워커와 서버 스레드에 적용됩니다. 설정에 실패하면 기본값을 그대로 쓰고 stderr에 `thread stack size: default kept`를 남깁니다.
- 기대 효과: 스레드 수 × 7 MB 정도의 RssAnon과 VmLck가 줄어듭니다. 스택은 실제로 수백 KB 이하를 쓰므로 동작 변화는 없어야 합니다.
- 확인할 것: `grep Threads /proc/$P/status`로 스레드 수, 같은 awk 명령으로 8192 kB 매핑이 사라졌는지, RssAnon와 VmLck 변화.
- 빌드하지 않았습니다. WSL에서 `make target CR=../renderd`로 빌드해 바이너리를 교체해야 차에 반영됩니다.

## 0.1.44: 차에서 실제 롤링 스트림으로 측정 (`--bench-live`)

- 방법: `--bench-live N`이면 두 워커가 AVB 실스트림의 1.5초 링을 받아, 검출 요청이 켜진 것처럼 동작한다. 쌍마다 N개 샘플을 디코딩하고 추론한 뒤 통계를 찍고 종료한다. 두 쌍은 동시에 돈다(검출기 두 개가 CPU를 나눠 쓰는 실제 상황).
- 실행: `make target`으로 빌드하고 `tools/car_live_bench.sh 200`으로 올린다. 스크립트가 서비스를 멈췄다가 다시 올린다. 서비스 이름은 `lane-camera-sidecar`.
- 조건: 정차 중, DR 롤링 저장 중, 샘플 200개씩(쌍당), 샘플 주기 200 ms(5 fps). 분석 결과는 모두 `clear`(검출 0)였다. 이 측정은 속도만 본 것이고 검출 정확도는 보지 않았다.
- 결과(200개씩, ms):

| 쌍 | 단계 | 평균 | 중앙값 | 95% | 최대 |
|---|---|---|---|---|---|
| rear | 디코딩 | 16.0 | 15.6 | 19.5 | 21.8 |
| rear | 추론 | 126.5 | 125.6 | 135.0 | 153.5 |
| side | 디코딩 | 17.0 | 16.7 | 21.4 | 29.4 |
| side | 추론 | 125.7 | 124.9 | 134.8 | 159.0 |

- 해석: 샘플 한 개의 평균 처리 시간은 약 143 ms이고, 주기 200 ms에 대해 평균 여유는 약 57 ms, 95% 지점 여유는 약 50 ms다. 200개 모두 디코딩에 성공했고, 샘플이 버려진 경우(`detector behind`)는 없었다.
- 앞선 합성 입력 측정(116 ms, 평균)보다 추론이 약 10 ms 길다. 실제 프레임을 쓰면서 생긴 차이로 보인다.
- 한계: 주행 중 부하(CPU 경쟁, 열)는 반영되지 않았다. 측정 중 사이드카 외에 Node 프로세스와 DR이 돌고 있었다.

## 0.1.44: 부팅 때 자동 시작 (배포 설정)

- `component.json`의 `enable`에 `lane-camera-sidecar.service`를 `multi-user.target`으로 추가했다. 소켓(`lane-camera-sidecar.socket`, `sockets.target`)만으로는 UI가 연결할 때까지 서비스가 뜨지 않았다.
- 설치 직후에 뜨는 것은 기존대로다. `restart` 목록이 설치 뒤에 서비스를 다시 시작한다.
- 차에서 확인: 설치 직후 `systemctl is-active lane-camera-sidecar`가 `active`, 재부팅 뒤에도 `active`이고 `systemctl is-enabled lane-camera-sidecar`가 `enabled`여야 한다.
- 차 루트 파일시스템은 읽기 전용이라 차에서 직접 `systemctl enable`은 실패한다. 배포 도구를 통해 적용한다.

## 0.1.44: 배포와 부팅 자동 시작 확인 (차)

- 배포 뒤 설치된 바이너리 md5가 빌드 결과(`ab5b290d...`)와 같았다.
- 배포 뒤 `systemctl is-enabled lane-camera-sidecar`는 `enabled`, `is-active`는 `active`였다.
- 재부팅 뒤에도 `enabled`, `active`였다. 부팅 자동 시작 확인 완료.

## 0.1.44: FP32 비교 (기각)

- 같은 조건에서 `models/yolo11n_320x160_ncnn`(FP32)을 `--bench-live 200`으로 쟀다.
- rear 추론 평균 188.5 ms(95% 200.2 ms), side 186.7 ms(95% 200.6 ms). INT8은 rear 126.5 ms, side 125.7 ms였다.
- FP32는 약 1.5배 느리고, 95% 지점이 샘플 주기 200 ms에 닿아서 실시간으로 쓸 수 없다. 이 CPU에서는 INT8을 유지한다.
- 320x128 모델은 배포하지 않는다. 실험 상태로 둔다.

## 0.1.45: 샘플링 속도 설정 (5 / 3 / 2 fps)

- 쌍마다 카메라 15 픽처/s 중 샘플로 쓸 비율을 앱 설정 `sampleFps`(5, 3, 2 fps, 기본 5)로 정한다.
- 앱은 설정이 바뀌면 `fps\t<n>`을 cmd.sock으로 보내고, 10 s마다 같은 값을 다시 보낸다.
- 사이드카는 값을 `/var/opt/public/oap/oap_12234/data/lane_camera_sidecar.conf`에 `fps=N` 한 줄로 저장하고, 시작할 때 읽는다. 값이 바뀔 때만 쓴다(플래시 쓰기 최소화). `--fps-file`로 경로를 바꿀 수 있다.
- 저장된 값이 없거나 잘못되면 3 fps로 동작한다.
- 샘플 선택은 "15 pictures/s 당 fps만큼 크레딧을 더하고 15에 닿으면 샘플"이다. 5 fps는 3픽처마다, 3 fps는 5픽처마다, 2 fps는 7~8픽처마다 한 번이다.
- 주의: 샘플 수가 줄면 두 샘플 사이의 이동량이 커져서 감지(겹침 비교)가 약해질 수 있다(0.1.29 메모). 3, 2 fps에서 오탐과 미탐을 실제 주행으로 확인한다.
- 이 변경은 빌드 전이다. 바이너리는 Docker `make target`으로 다시 빌드해야 한다.
- 디코드 출력 정리(FFmpeg 래퍼): 휘도는 디코더 프레임에서 바로 넘기고(복사 없음), 색차는 SSE2로 16쌍씩 NV12로 섞는다(스칼라 루프 대체). 인터리브는 기준 구현과 600개 케이스에서 같았다. 차에서 디코드 ms를 0.1.44 표와 비교한다.

## 0.1.46: 후방 최소 박스 높이 낮춤

- 후방 구역 판정의 최소 박스 높이를 절반 높이의 0.10(48행)에서 0.06(29행)으로 낮췄습니다. 먼 차량의 작은 박스가 걸러지던 문제를 줄입니다.
- 구역 다각형(`zone_left`, `zone_right`)과 신뢰도(0.25)는 그대로입니다.
- 주의: 기준을 낮추면 먼 차량이 늘고 오탐도 늘 수 있습니다(반대편 차량 오탐과 같은 방향). 차에서 확인 후 조정합니다.

## 0.1.48: 차량 시간대 사용

- 앱이 차량 시계(AutoTime `current`, 서머타임 포함)에서 구한 UTC 차이(분)를 `tz\t<분>` 줄로 cmd.sock에 보냅니다. 사이드카는 그 값으로 TZ를 설정해서 로그와 상태의 시각이 차량 현지 시각이 됩니다.
- 앱이 값을 받기 전에는 0.1.47의 미국 태평양 규칙(PST8PDT)을 씁니다. 값은 저장하지 않으므로 재시작 뒤에는 앱이 다시 보낼 때까지 그 규칙을 씁니다.
- 차에서 확인: 로그에 `time zone from the car: -480 min from UTC`처럼 찍히는지 봅니다.

## 0.1.49: 후방 구역을 화면 가장자리까지 넓힘

- 후방 구역(`DetectRule::zone_left`, `zone_right`)을 손으로 그린 구역에 맞췄습니다. 바깥 모서리는 화면 가장자리(x=0, x=1, 아래 y=1)까지 붙였고, 오른쪽 구역을 가운데 세로선 기준으로 뒤집어 왼쪽에 적용했습니다.
- 좌표는 후방 절반(640×480) 기준 비율입니다. 오른쪽: (1,1), (0.9406,1), (0.5469,0.55), (0.5461,0.5302), (0.6141,0.5333), (1,0.654). 왼쪽: (0,1), (0.0594,1), (0.4531,0.55), (0.4539,0.5302), (0.3859,0.5333), (0,0.654).
- 모델 입력(320×160)에 그대로 대응합니다: 후방 ROI 행 240~480을 320×160으로 줄인 프레임 위에서 확인했습니다.
- 차에서 확인: 후방 픽처에서 차량이 구역 안에 들어오는 시점이 이전보다 빨라졌는지, 오경보가 늘지 않았는지 봅니다.
- 측방 판정도 띠(높이 0.65~0.99)에서 구역으로 바꿨습니다(`DetectRule::side_zone_left`, `side_zone_right`). 바닥 중앙점이 깜박이 쪽 절반의 구역 안에 있으면 측방 차량입니다. 오른쪽 구역은 클립 20261205_103946 측방 프레임에 그린 것이고, 왼쪽은 가운데 세로선 기준으로 뒤집은 것입니다.
- 차에서 확인: 측방 경고가 구역 모서리(화면 왼쪽 끝, 오른쪽 끝)에서도 나는지, 띠 때보다 오경보가 늘지 않았는지 봅니다.

## 0.1.50: 디코드를 Intel Media SDK로 교체 (ffmpeg 대신)

- 목적: 차의 GPU로 H.264를 디코드해 CPU 부하를 줄입니다. ffmpeg 소프트웨어 디코드는 차에서 픽처당 16~20 ms였습니다.
- 참고한 구현: ridetube `native/ytdec`(차에서 재생되는 디코더). 같은 설정을 씁니다. `MFXInitEx`에 `MFX_IMPL_HARDWARE | MFX_IMPL_VIA_VAAPI`와 GPU copy(`MFX_GPUCOPY_ON`), VA 디스플레이(`/dev/dri/renderD128`), `DecodedOrder = 0`, 출력 `OUT_OPAQUE_MEMORY`, `AsyncDepth = 1`, VPP는 `IN_OPAQUE → OUT_SYSTEM`으로 NV12를 시스템 메모리에 복사합니다.
- 크기: VPP는 크기를 바꾸지 않습니다. 입력(1280x480 모자이크)과 같은 크기로 NV12를 내보내고, 검출기가 그 안의 ROI(행 240~480)를 잘라 씁니다.
- 파일: `src/msdk_decoder.{h,cpp}`(`MsdkFrameDecoder : FrameDecoder`, dlopen으로 `libmfxhw64`와 `libva`를 엽니다), `src/main.cpp`(`LCS_MSDK`일 때 이 디코더를 만듭니다), `Makefile`(target 빌드는 `-DLCS_MSDK`, ffmpeg 소스 `src/ff_h264.cpp`와 `ff_frame_decoder.cpp`는 빌드에서 뺌).
- ffmpeg 코드(`ff_h264.*`, `ff_frame_decoder.*`)는 지우지 않았습니다. `LCS_FFMPEG`로 다시 빌드할 수 있습니다.
- 확인: 호스트에서 `-std=c++14 -Wall -Wextra -Werror` 문법 검사만 통과했습니다(third_party 헤더 사용). 차에서 실행하지 않았습니다.
- 차에서 확인할 것: 로그 `msdk: session open`과 `msdk: decoder 1280x480`, 상태 줄 `decoded`가 0이 아닌지, 디코드 시간(분석 줄의 `decode N ms`), `msdk:` 오류가 없는지. 차에서 `MFXVideoDECODE_DecodeFrameAsync`가 -16을 내면 이전과 같은 문제이니 ytdec의 다른 설정(예: 재시도 변형)을 확인합니다.
- 두 픽처 디코더(쌍 9, 쌍 10)가 각각 세션을 엽니다. 차에서 두 세션이 함께 동작하는지 확인합니다.

## 0.1.51: MSDK API 1.24로 세션 열기 (차 라이브러리와 맞춤)

- 원인: 0.1.50은 `MFXInitEx`가 `MFX_ERR_UNSUPPORTED(-3)`을 내서 두 디코더 모두 열리지 않았고, 열리지 않은 디코더는 그림을 내지 않아 검출이 전부 0으로 남았습니다(차 벤치 실측).
- 바꾼 것: 헤더를 ridetube의 API 1.24 헤더(`third_party/mfx/mfxdefs.h`, `mfxstructures.h`, `mfxvideo.h`, `mfxplugin.h`)로 바꾸고, 세션 버전을 1.24로 요청합니다. `MFXInitEx`가 실패하면 `MFXInit`으로 한 번 더 시도하고, 두 에러 코드를 모두 로그에 남깁니다.
- 확인: 호스트 `-Werror` 문법 검사 통과, 빌드 바이너리 생성. 차 벤치 결과는 이 커밋 뒤에 확인해야 합니다(`msdk: session open`, 디코딩 50개 성공 여부).
- 남은 파일: `third_party/mfx/mfxcommon.h`, `mfxsession.h`, `mfxvstructures.h`는 1.35 헤더의 잔여물로 소스에서 쓰지 않습니다. 삭제는 나중에 합니다.

## 0.1.52: MSDK 디코더가 그림을 냄 (차 벤치 실측)

- 0.1.51 벤치: 두 쌍 모두 `msdk: session open`과 `decoder 1280x480`이 찍혔지만 디코드된 그림이 0장이었습니다.
- 원인: `yolo_worker`가 그림이 없을 때마다 `decoder_.reset()`을 불러서, MSDK 디코더가 샘플마다 닫혔다가 다시 열렸습니다(`decoder 1280x480`이 샘플마다 찍힘).
- 바꾼 것: 그림이 없는 결과(MFX_ERR_MORE_DATA)에서는 디코더를 리셋하지 않습니다. MORE_DATA 상태 코드는 처음 3번만 로그에 남깁니다. `INCOMPATIBLE_VIDEO_PARAM`을 만나면 그 코드도 로그에 남깁니다.
- 차 벤치(50개 샘플, 쌍별): 디코드 24/50, 디코드 평균 4.5~4.9 ms, 추론 평균 169~177 ms(디코드된 샘플 기준). 나머지 26개는 `more data (-10)`이었습니다.
- 확인할 것: 실제 주행에서 검출 누락이 없는지, `-10`이 정상 대기인지, 추론 시간이 0.1.44 기록(126 ms)보다 긴 이유.

## 0.1.53: 로그 시각을 표시할 때 찍음 (앱의 시간대 적용)

- 원인: 줄이 써질 때의 시각을 글자로 박아 두어서, 서비스 시작 줄은 `tz` 줄이 오기 전 기본 시간대(PST8PDT)로 남았습니다.
- 바꾼 것: 줄을 epoch 시각으로 저장하고, 보여 줄 때(`log` 요청과 저장된 줄) 그 시점의 시간대로 `HH:MM:SS`를 찍습니다.

## 0.1.54: 샘플링 4 fps 추가

- `fps` 명령과 저장된 설정에 4를 추가했습니다(5, 4, 3, 2). 4 fps는 주기 250 ms라서 추론 평균 170 ms에 여유가 약 80 ms입니다.


## 0.1.55 (작업 중: 미빌드, 미커밋)

component.json은 아직 0.1.54입니다. 아래 변경은 작업 트리에만 있고, 빌드와 차 확인 뒤에 버전을 올려 커밋합니다.

### frame_num 연속화 (`src/au_frame_num.{h,cpp}`)

- 원인: 워커는 샘플 픽처만 디코더에 넘깁니다(쌍마다 3 fps면 5장 중 1장). 그래서 픽처의 frame_num이 건너뛰고, 디코더는 이를 참조 프레임 손실로 보고 gap 처리를 합니다(`msdk`의 DPB에는 가짜 non-existing 프레임이 들어갑니다).
- 바꾼 것: `FrameNumRenumber`가 워커마다 `next_`를 가지고, 디코더에 들어가는 픽처마다 frame_num을 0, 1, 2 ... (mod MaxFrameNum)로 다시 씁니다. IDR은 0입니다. 참조 픽처(nal_ref_idc ≠ 0)만 `next_`를 올립니다. 슬라이스 헤더의 frame_num 비트만 바뀌고(길이 같음), 에뮬레이션 방지 바이트는 다시 넣습니다.
- 지원 범위: SPS의 profile이 고프로파일이고 chroma 3(separate colour plane)이거나 scaling matrix가 있으면 바꾸지 않고 그대로 넘깁니다. 이 카메라 스트림은 Constrained Baseline(66)이라 해당하지 않습니다.
- 워커 연결: `yolo_worker.cpp`의 `process()`에서 디코더 호출 전에 적용합니다. 번호를 샘플이 실제 디코더에 들어가는 순서로 매기므로, 버려진 샘플이 있어도 디코더 입장에서는 연속입니다. `Makefile` SRC에 `src/au_frame_num.cpp`를 넣었습니다.
- 호스트 검증(20초 클립, VM, ffmpeg로 디코드):
  - 5 fps 샘플(쌍당 100장): 재번호 없이는 후방 gap 경고 117회, 측방 148회였고, 재번호 후에는 0회였습니다. 프레임 수는 후방 99/100, 측방 100/100입니다.
  - 3 fps 샘플(쌍당 60장): 재번호 없이는 후방 18장(gap 85회), 측방 6장(gap 114회)만 나왔고, 재번호 후에는 두 쌍 모두 60장(gap 0회)입니다.
  - 재번호 비용: 픽처당 약 166 µs(VM 기준). 차(Atom)에서는 더 크겠지만 샘플 수(쌍당 3~5개/s)에 비해 작습니다.
- 주의: 검증은 ffmpeg로 했습니다. MSDK 디코더가 같은 방식으로 받는지는 차 벤치에서 확인해야 합니다(`decode` 수 60/60 가까이 나오는지).

### MSDK: SPS 대체 시작과 recovery point SEI (`src/msdk_decoder.cpp`)

- 원인: 카메라 스트림에는 IDR이 없고 I 픽처만 있어서, `MFXVideoDECODE_DecodeHeader`가 IDR을 찾지 못해 항상 `MFX_ERR_MORE_DATA`를 냈습니다(차 벤치에서 `decode 0 ms (no picture)`).
- 바꾼 것: (1) DecodeHeader가 MORE_DATA면 픽처의 SPS(`find_sps`)로 `mfxFrameInfo`(NV12, 1280x480, 프로파일과 레벨)를 채우고 시작합니다. (2) 디코드 입력은 `prepare_picture()`를 거칩니다. I 픽처에 recovery point SEI(recovery_frame_cnt 0)를 넣어서, 디코더가 그 픽처에서 시작할 수 있게 합니다. SEI는 첫 슬라이스 바로 앞에 넣습니다(카메라 픽처 순서 AUD, SPS, PPS, SEI, 슬라이스 뒤, 슬라이스 앞). 처음에는 AUD 뒤에 넣었는데, 그러면 SEI가 SPS와 PPS보다 앞에 와서 순서 규칙에 어긋났습니다(시뮬레이션에서 `9 6 7 8 6 1`로 확인). 지금은 `9 7 8 6 6 1`입니다.
- 확인: 로컬 시뮬레이션에서 샘플된 I 픽처 22장 모두에 SEI가 들어갔고(순서 수정 뒤에도 22/22), SPS 해석은 profile 66, level 3.1, 1280x480이었습니다. 재번호와 SEI를 함께 적용한 스트림은 ffmpeg로 5 fps 샘플 100장과 3 fps 샘플 60장이 모두 디코드되었고 gap은 0회였습니다. 차에서 MSDK가 이 픽처로 시작하는지는 아직 확인하지 못했습니다.

### 패킷 손실 처리: 잘린 NAL 단위를 넘기지 않음 (`src/rtp_h264.*`, `src/au_stream.*`, `src/main.cpp`)

- 원인: FU-A 조각이 패킷 손실로 빠지면, 이미 쓴 앞부분이 잘린 NAL 단위로 디코더에 들어갔습니다. 그 슬라이스는 디코더 오류(GPU 실패, FFmpeg 대체)를 일으키고, 픽처 일부가 빠진 채로 샘플링될 수 있었습니다.
- 바꾼 것 (1) FU-A는 끝 조각이 도착했을 때 한 NAL 단위로 완성해서 넘깁니다(`fu_buf_`). 중간에 손실이 나면 그 NAL 단위는 버립니다. 시작 조각 없이 온 조각도 버립니다(기존과 같음).
- 바꾼 것 (2) 시퀀스 번호 공백(패킷 손실)이 감지되면 `take_loss()`로 알리고, 메인은 쌓이고 있던 픽처를 `drop_picture()`로 버립니다. 그 뒤 남은 NAL 단위는 다음 AUD가 올 때까지 건너뜁니다. 손상된 픽처는 샘플링되지 않습니다.
- 로그: 50번에 한 번씩 `camera: packet lost (N missing so far), damaged picture dropped (M so far), K NAL unit(s) cut`.
- 검증(호스트, 20초 클립을 RTP로 쪼갠 뒤 패킷을 일정 간격으로 버림, `rtp_test`): 손실 없음이면 픽처 605장과 NAL 3025개가 모두 원본과 같습니다. 97패킷마다 하나씩 버리면(손실 524) 픽처 78장, 잘못된 NAL 0개입니다. 13패킷마다 버리면 모든 픽처가 손상되어 0장이지만, 잘못된 NAL은 0개입니다.
- 알려진 한계: AUD 패킷 자체가 빠지면 앞 픽처가 멀쩡해도 그 뒤 한 픽처까지 버립니다(보수적인 쪽). 손실이 실제로 얼마나 나는지는 차에서 로그로 확인합니다.

### 메모리 잠금 해제 (`src/main.cpp`)

- `mlockall(MCL_CURRENT | MCL_FUTURE)` 호출을 지웠습니다(`sys/mman.h` include도 지움). 0.1.39의 목적은 페이지 폴트로 경고가 늦어지는 것을 막는 것이었지만, 잠금이 모든 페이지(쓰지 않은 스택, 쓰지 않은 라이브러리 코드 포함)를 RAM에 올려서 RSS를 키웠습니다. 하드웨어 디코더로 바꾼 뒤 잠금의 이득보다 비용이 커서 풀었습니다.
- 차에서 확인: `grep -E "VmRSS|RssAnon|RssFile|VmLck" /proc/$(pidof lane-camera-sidecar)/status`. `VmLck`는 0이어야 하고, 10분 이상 돌린 뒤 `RssAnon`이 계속 오르는지 봅니다. 0.1.39 이전(153 MB 관찰) 값과 비교합니다.

### 디코더 선택: GPU 또는 소프트웨어 (`src/yolo_worker.*`, `src/main.cpp`, `src/frame_decoder.h`)

- 앱 설정 `hwDecoder`(기본 On)에 따라 사이드카가 쓸 디코더를 고릅니다. 앱은 `decoder\t1` 또는 `decoder\t0`을 바뀔 때와 10 s마다 cmd.sock에 보냅니다. 1은 GPU(Intel Media SDK), 0은 소프트웨어(FFmpeg)입니다. 사이드카는 값을 저장하지 않고, 앱이 보내기 전까지 GPU로 시작합니다.
- 두 디코더는 시작할 때 모두 엽니다(`hw_dec[2]`, `sw_dec[2]`). 빌드에 `LCS_MSDK`와 `LCS_FFMPEG`가 모두 있으면 두 가지가 다 들어갑니다. `Makefile`은 `build/ffmpeg-root/lib/libavcodec.a`가 있으면 FFmpeg 소스(`ff_frame_decoder.cpp`, `ff_h264.cpp`)와 정적 링크를 자동으로 넣습니다. 없으면 GPU만 들어갑니다.
- 전환: `pick_decoder()`가 설정한 쪽을 고르고, 그쪽이 `usable()`이 아니면 다른 쪽을 씁니다. 디코더가 바뀌면 이전 디코더를 `reset()`해서 GPU 서피스 풀과 VPP를 해제하고, 새 디코더도 `reset()`해서 깨끗하게 시작합니다. 로그: `decoder: software (FFmpeg) requested`, `worker rear: decoder software (FFmpeg)`.
- 메모리: 두 디코더를 항상 열어 두므로 FFmpeg 컨텍스트만큼 메모리가 더 듭니다. 측정 후 필요하면 FFmpeg를 처음 Off가 될 때 열도록 바꿉니다.

### GPU 실패 처리: 그 픽처만 소프트웨어, 다음 픽처에서 GPU 재시도 (`src/msdk_decoder.cpp`, `src/yolo_worker.cpp`)

- 이전 방식의 문제: 복구 불가 오류가 나면 `failed = true`로 영구히 GPU를 끄고, 설정이 GPU여도 재시도하지 않았습니다. 일시적인 오류여도 사이드카를 재시작해야만 GPU가 돌아왔습니다. 이 방식은 기각합니다.
- 지금 방식: 오류가 난 픽처는 `hard_fail`로 표시되고 `decode()`가 false를 돌려줍니다. 래퍼가 `stop()`으로 MSDK 디코더와 VPP를 닫고 서피스 풀을 비웁니다(세션은 유지). 다음 픽처가 들어오면 `start()`가 다시 초기화합니다. 그래서 GPU는 픽처마다 다시 시도합니다.
- 소프트웨어 대체: 워커는 GPU가 `failed_last()`일 때만, 그 픽처를 `prepare_picture()`를 거쳐 FFmpeg로 한 번 더 디코드합니다. 아직 프레임이 없는 경우(MORE_DATA)는 대체하지 않습니다.
- 로그: 실패는 50번에 한 번씩 `msdk: picture failed (...), N so far; the GPU is tried again on the next picture`로 남깁니다.
- 비용: 오류가 계속 나면 매 픽처마다 재초기화와 FFmpeg 디코드가 같이 돕니다. 재초기화 시간은 아직 재지 않았습니다.
- frame_num: 실패 뒤 재시작한 GPU 디코더는 이전 참조가 없으므로 frame_num이 건너뛰어도 gap으로 보지 않습니다. 워커의 `renumber_`는 디코더 재시작과 무관하게 계속 이어집니다. FFmpeg 경로는 `ff_h264.cpp`의 `rewrite_frame_num`이 자기 카운터(`frame_count_`, 받은 픽처 수)로 frame_num을 다시 씁니다. 대체로 들어가는 픽처가 모두 독립적인 I 픽처라서 참조에는 영향이 없습니다.

### 메모리 점검 (정적 검토, 차 측정 없음)

- 주요 버퍼는 모두 크기 또는 시간으로 제한되어 있습니다: 카메라 수신 버퍼(패킷마다 비우고 재사용), `AnnexBStream`의 `pending_`(1 MB)과 픽처(1 MB), 워커의 `incoming_`(루프마다 비움), `ring_`(1.5 s), `pending_`(6개), 로그(400줄 × 240자), 이벤트 클라이언트(실패 시 제거), `Frame`과 ncnn 버퍼(재사용).
- 확인된 미수정 항목: `log_tap`의 `g_partial`은 개행이 없으면 계속 커집니다. 길이 상한을 두어야 합니다.
- glibc: `M_ARENA_MAX = 2`만 있고 mmap 임계값은 고정하지 않았습니다. 잠금을 풀었으니 freed 힙이 RSS에 남는지 차에서 본 뒤에 정합니다.

### 추론 비용에 대해

- 히트존 크기는 추론 비용과 무관합니다. 입력은 고정 ROI(320x160)이고, 구역은 검출 뒤에 중심점이 폴리곤 안인지 판정하는 데만 씁니다. 마지막 구역 변경은 0.1.49(0f0682d)입니다.
- 샘플 수가 늘면 추론 부하가 비례해서 늘어납니다. 3 fps에서 4 fps로 바꾸면 샘플이 33% 늘어납니다. 같은 fps에서 `infer avg`를 비교하면 원인을 나눠 볼 수 있습니다.

### 차에서 확인할 것

1. `msdk: decoder 1280x480`과 `decoder: GPU (Intel Media SDK)` 줄이 뜨고, decode 수가 샘플 수에 가깝게 나오는지(0.1.52 벤치는 24/50이었음).
2. `hwDecoder`를 Off로 바꾸면 `decoder: software (FFmpeg) requested` 다음에 decode가 0이 아닌지, 그리고 다시 On으로 바꿨을 때 GPU가 돌아오는지.
3. `msdk: picture failed` 로그가 얼마나 자주 나는지, 나온다면 그 픽처에서 FFmpeg 대체가 성공하는지.
4. `VmLck`(0), `RssAnon`, `RssFile`의 변화(잠금 해제 효과).
5. 0.1.52 기준으로 남은 `-10`(MORE_DATA)이 정상 대기인지.

### 미확인 가정

- 카메라 스트림의 모든 픽처에 SPS가 있다는 가정(20초 클립에서 확인: 605개 픽처에 SPS 606개). 다른 스트림에서는 재시작 직후 픽처에 SPS가 없을 수 있습니다.
- MSDK가 recovery point SEI로 I 픽처에서 시작하는지(차 미확인).

## 0.1.60: 검출 모델 선택 (INT8 / FP16 / FP32, 앱 설정 detectModel)

- 앱의 `model\tint8|fp16|fp32` 줄을 받습니다(`set_model_choice`). 모델 폴더는 실행 파일 옆 `models/`에서 찾습니다: `yolo11n_320x160_int8_ncnn`(INT8), `yolo11n_320x160_fp16_ncnn`(FP16, 새로 만듦), `yolo11n_320x160_ncnn`(FP32).
- 바뀌면 워커마다 샘플 사이에 자기 검출기를 `Detector::reload`로 바꿉니다(`YoloPairWorker::sync_model`). 추론 중에는 바꾸지 않습니다.
- 모델 로드는 `load_net`이 맡고, 같은 폴더는 한 벌만 올립니다(두 워커가 공유, 약한 참조 캐시). 바꾸면 쓰지 않는 쪽 모델은 메모리에서 내려갑니다.
- 로드에 실패하면 이전 모델을 그대로 씁니다. 그 샘플 뒤로는 UI가 다시 요청할 때까지 재시도하지 않습니다.
- FP16 모델: FP32 모델을 `ncnnoptimize ... 65536`으로 변환했습니다. 가중치 파일 10.5 MB -> 5.3 MB, 레이어 수와 입출력 이름(`in0`, `out0`)은 그대로입니다. 정확도와 차 위 속도는 아직 재지 않았습니다.
- 차에서 확인할 것: 로그 `model: fp16 requested`, `worker rear: model ...`, 그 뒤 infer 시간과 RSS. FP16 저장 가중치를 Atom에서 어떻게 실행하는지(변환 시 fp32로 풀리는지)는 미확인입니다.
- 사이드카 component 버전은 아직 올리지 않았습니다(0.1.55 작업과 함께 올릴 때 정합니다).
- 호스트 점검: `g++ -std=c++14 -Wall -Wextra -Werror -DLCS_NCNN -fsyntax-only`로 `ncnn_detector.cpp`, `yolo_worker.cpp`, `main.cpp`, `detect_inferencer.cpp`가 통과합니다. `tools/yolo_worker_test.cpp`와 `tools/yolo_clip_test.cpp`는 이 변경 전부터 맞지 않는 생성자/클래스를 써서 컴파일되지 않습니다(이번 변경과 무관).
- 0.1.60 점검에서 고친 것: (1) 모델 교체 전에 한 번 추론해서 출력 모양(84 x 1050 등)이 검출기와 같은지 확인합니다(`probe_net`). 다르면 교체하지 않고 이전 모델을 씁니다. 전에는 모양이 다른 모델이 들어오면 샘플마다 실패 로그가 찍혔습니다. (2) `--model`을 폴더 이름만으로 주면 모델 루트가 비어 모든 `model` 요청이 실패하던 문제: 빈 루트는 작업 디렉터리 기준 상대 경로로 씁니다.
- 호스트 시험(`reload_test`, ncnn 호스트 빌드 + glibc 심볼 대체 코드): int8 -> fp16 -> fp32 -> fp16 -> 없는 폴더 -> 크기 다른 모델 -> int8 교체가 모두 기대대로 됐고, 실패한 교체 뒤에도 검출기는 사용 가능한 상태였습니다. 교체 시간은 40~70 ms입니다. 무작위 입력이라 검출 결과 자체는 검증하지 못했습니다.
- 알려진 잔여 문제: 크기가 다른 모델을 시험 추론할 때 ncnn이 `pool allocator destroyed too early` 경고를 찍습니다(시험에서는 종료 코드 0, 중단 없음). 배포 폴더의 모델은 고정이라 정상 경로에서는 나오지 않습니다. 차에서 로그로 확인합니다.
- 모델을 바꾸는 시점에 두 모델이 잠깐 같이 메모리에 있습니다(FP32는 약 10 MB 추가). 차에서 VmRSS로 확인합니다.

## TODO: OpenVINO CPU 플러그인 검토 (미결정)

- 확인됨: OpenVINO 2026.5.1 Linux 런타임(wheel)이 요구하는 최대 심볼 버전은 GLIBC_2.27, GLIBCXX_3.4.22입니다. 차(glibc 2.27, GLIBCXX 3.4.24)와 맞습니다. 필요한 시스템 라이브러리는 libc, libm, libdl, libpthread, libgcc_s, libstdc++뿐이고 libtbb와 libhwloc은 패키지에 들어 있습니다.
- 확인 안 됨: 차의 Atom x7-A3960(Goldmont, SSE4.2까지, AVX 없음)에서 CPU 플러그인이 시작되는지, 그리고 ncnn INT8/FP32 대비 추론 시간과 메모리.
- 차 GPU 경로는 해당 없음: 차에는 Vulkan 라이브러리, ICD, OpenCL 벤더 설정이 없습니다(/dev/dri 노드만 있음).
- 다음 할 일: OpenVINO C++ SDK(헤더 포함)를 받아 Docker 빌드 이미지(gcc 7.5, glibc 2.27)에서 시험 프로그램을 빌드하고, 차에서 시작 여부와 같은 INT8 모델의 추론 시간을 ncnn과 비교합니다. 결정 전까지 사이드카 코드에는 OpenVINO 백엔드를 넣지 않습니다.

## 0.1.61: 설정 로그와 상태 줄에 디코더·모델 표시

- 설정 변경(UI)은 바로 로그에 남깁니다: `UI: decoder set to ...`, `UI: model set to ...`, 이어서 `state (...)` 두 줄: 요청한 값과 지금 쓰는 값(디코더는 워커별 사용 중인 쪽, 모델은 워커별 로드된 폴더).
- 시작 때 `decoders at start: GPU ... / software (FFmpeg) ...`로 열린 디코더를 찍습니다. 요청한 쪽이 열리지 않으면 요청 로그에 `NOT available`이 붙습니다.
- 모델은 요청 즉시 파일 존재를 확인합니다. 없으면 `NOT changed, files not found`. 워커는 샘플을 기다리지 않고 루프에서 바로 적용합니다(`model loaded` / `NOT loaded`).
- 상태 줄 13번 필드(디코더)와 14번 필드(모델)를 추가했습니다. 예: `asked GPU, in use GPU/GPU, GPU ok, FFmpeg ok` / `asked fp16, loaded fp16/fp16`. 앱 0.1.96의 상태 화면 "Decoder, model" 행이 이 값을 보여 줍니다.
- component 버전은 아직 올리지 않았습니다(0.1.54). 앱 0.1.96은 사이드카 0.1.61 이상을 기대하므로, 버전을 올려 설치해야 합니다.

## 0.1.62: GPU가 그림을 못 내면 소프트웨어로 디코드, 분석 줄에 디코더 표시

- GPU(MSDK)가 "no picture"를 돌려준 샘플은 같은 픽처를 FFmpeg에도 넘깁니다(이전: GPU가 실패했을 때만). 이 샘플의 디코더는 FFmpeg로 기록됩니다.
- 확인: 호스트 클립(`clips/driverecorder`, 20 s)의 픽처 606장은 전부 non-IDR I 슬라이스였습니다(P 슬라이스 0). 그래서 이 스트림에서는 픽처마다 `prepare_picture`의 복구 SEI로 FFmpeg가 단독으로 디코드할 수 있어야 합니다. 그런데도 MSDK가 `no picture`를 내는 원인은 아직 모릅니다(디코더 쪽 대기일 가능성). 차 로그에서 `FFmpeg analysis`가 그림을 내는지로 확인합니다.
- 분석 줄 앞에 디코더를 붙였습니다: `MSDK analysis N: ...` 또는 `FFmpeg analysis N: ...`.

## 0.1.63: 노픽처 이유를 로그에

- 디코더마다 "그림이 안 나온 이유"를 돌려줍니다(`no_frame_reason`). MSDK 쪽 이유: `decoder not started` / `decoder not running` / `MORE_DATA: picture taken, no frame out` / `VPP holds the frame (MORE_DATA)`.
- 분석 줄에 이유를 붙입니다: `MSDK analysis N: ... (no picture, MORE_DATA: picture taken, no frame out) ...`. GPU가 못 내고 FFmpeg도 못 내면 `; FFmpeg: no frame out`이 더해집니다.
- 타이밍 줄(50 샘플마다)에 노픽처 이유별 개수를 따로 찍습니다: `timing rear: no picture: 12 x MORE_DATA: ...; 3 x VPP holds the frame ...`.
- 분석 줄은 기존처럼 변화, 검출, 1초마다만 찍히므로, 전체 개수는 타이밍 줄에서 봅니다.

## 0.1.64: 명령 소켓의 줄 끝 처리 (model 명령이 항상 거부되던 문제)

- 원인: 앱은 `model\tfp16\n`처럼 개행을 붙여 보내는데, 명령 서버가 개행을 떼지 않고 핸들러에 넘겼습니다. 핸들러가 `fp16\n`을 이름으로 비교해서 모든 모델 명령이 "model must be int8, fp16 or fp32"로 거부됐습니다. 그래서 차에서 모델 설정은 한 번도 적용되지 않았을 것입니다.
- 고침: `serve_commands`가 핸들러에 넘기기 전에 개행과 CR을 뗍니다. 다른 명령(`fps`, `tz`, `decoder`, `speed`, `set`)은 이미 개행을 허용하도록 짜여 있어서 영향이 없습니다.
- 점검한 것: 앱이 쓰는 소켓 경로(`cmd.sock`, `event.sock`)와 사이드카 기본 경로가 같습니다. systemd 소켓(ctl, cmd, event)은 경로로 찾아서 씁니다. `decoder\t0`은 `line[8]`이 `0`이라서 소프트웨어 요청이 그대로 도착합니다. 그러니 소프트웨어 설정이 안 먹었던 원인은 소켓이 아니라 디코더 선택(FFmpeg가 안 열렸을 때 GPU로 넘김) 쪽입니다. 0.1.61 로그의 `FFmpeg NOT open` 줄로 확인합니다.
- 앱은 명령 전송 실패를 무시합니다(`sendSidecarLine`). 그래서 실패는 앱 화면에 안 나오고, 사이드카 로그의 `UI: ...` 줄로만 확인합니다.


## 0.1.65: 경고 판정을 박스와 히트존의 교집합으로

- 요청: 차량 박스가 히트존과 조금이라도 겹치면 경고합니다. 전에는 박스의 아랫변 가운데 한 점이 존 안에 있어야 했습니다.
- 바뀐 것: 후면 검사(`qualifies`)와 측면 검사(`in_band`)가 박스 전체를 봅니다. 박스 사각형과 존 다각형이 넓이를 조금이라도 공유하면 히트입니다. 최소 높이(`min_h`), 차량 클래스, 신뢰도 기준은 그대로입니다.
- 판정 방법(`rect_hits_poly`): (1) 박스의 네 모서리 중 하나가 존 안에 있거나, (2) 존의 꼭짓점 하나가 박스 안에 있거나, (3) 존의 변과 박스의 변이 만나면 교집합입니다. 변이 정확히 닿는 경우도 히트로 봅니다.
- 좌표: 박스 픽셀(입력 w x h, ROI 행 r0..r1)을 반쪽 높이(480행) 비율로 바꿔서 존과 같은 좌표계에서 비교합니다.
- 함께 바뀐 것: `bottom_frac`과 `in_zone` 멤버를 없앴습니다. 존 안 판정은 `inside_poly`(자른 코드와 같은 짝수-홀수 규칙)가 맡습니다.
- 확인: 호스트에서 `src/detect_inferencer.cpp`를 직접 include하는 시험(정사각 존 기준)을 돌렸습니다. 안에 있음, 변에 닿음, 멀리 떨어짐, 변만 가로지름, 존 위쪽, 존 전체를 감쌈, 존 바로 아래: 7개 전부 기대값과 같았습니다. 문법 검사는 `-std=c++14 -Wall -Wextra -Werror`로 통과했습니다.
- 주의: 교집합 판정은 전에 비해 히트가 늘어납니다(박스가 존 가장자리를 스치기만 해도 경고). 차에서 경고 빈도가 늘었는지 로그의 `WARN` 줄과 `side hit`/`rear hit` 개수로 확인합니다.
- 이 변경은 커밋하지 않았습니다. 사이드카 버전 0.1.65.

## 0.1.66: 손상된 그림을 버린 뒤 카메라 그림이 다시 나오지 않던 문제

- 증상(차, 12:05:53): `camera: packet lost (2 missing so far), damaged picture dropped (1 so far), 1 NAL unit(s) cut` 뒤로 분석 줄이 끊겼습니다. 상태 화면은 `state nocam, recv 1, analyse none`, 입력은 `receive on, none`이고, DR 수신기는 `receiving picture data`였습니다. 즉 패킷은 들어오는데 사이드카가 그림을 하나도 만들지 못했습니다.
- 원인: 패킷이 빠지면 `drop_picture()`가 `skip_`을 켜고, 그 상태에서는 AUD(NAL 9)가 올 때까지 모든 NAL을 버립니다. 그런데 카메라 RTP 스트림에는 AUD가 없습니다(0.1.55 주석의 가정). 그래서 한 번 손상되면 다음 그림이 시작될 기회가 없었습니다.
- 고침: 손상된 그림은 다음 그림의 시작에서 끝나는 것으로 봅니다. 시작 표시는 AUD, SPS(7), PPS(8), SEI(6, 복구 지점), 또는 첫 슬라이스(`first_mb_in_slice == 0`)입니다. 복구 SEI는 인트라 그림 앞에 붙으므로(0.1.55) 여기서 다시 시작하면 그림이 디코더에 들어갑니다.
- 확인: `make host`(-Werror)와 `au_stream.cpp` 문법 검사는 통과했습니다. 실제 차 스트림으로는 아직 확인하지 않았습니다.
- 알고 있는 것: `make stream-test`에서 `RTP: lost fragment ...` 검사 하나가 이 변경 전 HEAD에서도 똑같이 실패합니다. 이번 변경 때문이 아니며, 원인은 아직 보지 않았습니다.
- 차에서 확인할 것: 같은 상황에서 `state nocam`이 풀리고 분석 줄이 다시 찍히는지, 그리고 손상 그림 이후 `decode` 실패 줄이 늘지 않는지.

## 0.1.67: AUD 삽입과 GPU 성공 횟수 로그

- 확인된 현상(차, 12:13): MSDK와 FFmpeg 분석 줄이 두 번에 한 번씩 번갈아 나왔습니다. GPU가 그림의 절반 정도를 못 내고(`MORE_DATA: picture taken, no frame out`), 그 그림은 FFmpeg가 대신 디코드한 것입니다. 타이밍 줄의 `(50 decoded)`는 합계라서 GPU가 얼마나 실패했는지 보이지 않았습니다.
- 가설: 카메라 스트림에는 AUD가 없어서 MSDK가 그림이 끝난 것을 다음 그림이 올 때까지 알 수 없고, 그래서 출력이 한 장씩 밀립니다. (확인되지 않은 가설입니다.)
- 고침 1: `prepare_picture`가 그림마다 AUD(NAL 9)를 맨 앞에 넣습니다. 이미 AUD가 있으면 그대로 둡니다. 복구 SEI는 AUD 뒤, 첫 슬라이스 앞에 들어갑니다. MSDK 디코드와 GPU가 실패했을 때의 FFmpeg 대체 디코드가 이 함수를 씁니다. FFmpeg를 주 디코더로 쓸 때는 원래 그림을 그대로 넘깁니다(0.1.67에서 바꾸지 않았습니다).
- 고침 2: 타이밍 줄 뒤에 `timing rear: GPU (MSDK) gave the picture for A of B samples, FFmpeg for the rest`를 찍습니다. B는 GPU를 요청한 샘플 수, A는 GPU가 스스로 그림을 낸 수입니다.
- 차에서 볼 것: (1) GPU 성공 비율이 50%에서 올라가는지, (2) 올라가지 않으면 AUD를 넣어도 같은 `MORE_DATA`가 나는지, (3) 0.1.66의 멈춤 재발 여부.
- 확인: `make host`(-Werror) 통과. 실제 디코더 결과는 차에서만 확인할 수 있습니다.

## 0.1.68: 멈춤을 만들 수 있는 상태를 전부 점검

0.1.66의 멈춤(손상 그림 뒤 AUD를 영영 기다림)과 같은 종류가 있는지 입력부터 디코더까지 다시 봤습니다.

- `au_stream.cpp`: 손상 뒤 건너뛰기는 0.1.66에서 고쳤습니다. 주석의 "다음 AUD"도 "다음 그림의 시작"으로 고쳤습니다. 나머지 상태(`pending_`, `scan_`, `kMaxPicture`, `kMaxPending`)는 조건이 끝나면 풀리고, 되돌아가지 않는 상태는 없습니다.
- `rtp_h264.cpp`: FU-A 조각 상태(`fu_active_`, `fu_buf_`)는 새 시작 조각, 패킷 손실, 끝 조각에서 모두 풀립니다. 손실은 `take_loss`로 한 번만 알립니다. 멈춤 원인은 아니었습니다.
- `au_frame_num.cpp`: `next_`는 참조 그림에서만 올라가고, 보낸 그림이 없으면 그대로 둡니다. 손상으로 버린 그림은 세지 않으므로 멈춤 원인이 아니었습니다.
- `msdk_decoder.cpp`: 오류가 나면 `hard_fail`로 디코더를 멈추고(`stop`), 다음 그림에서 다시 시작합니다. `open_ok`는 세션이 한 번 열리면 유지되므로, 세션이 열리지 못한 경우에만 FFmpeg로 넘어갑니다(시작 줄에 기록됨). 영구 정지는 없습니다.
- `ff_h264.cpp`: 거부된 그림 뒤에 버퍼를 비우지 않아서, 남은 상태 때문에 같은 실패가 이어질 수 있었습니다. 0.1.68부터 거부 때 `avcodec_flush_buffers`를 호출합니다. 다음 그림(복구 SEI가 붙은 I 그림)부터 깨끗하게 시작합니다.
- `yolo_worker.cpp`: 워커 루프에 샘플을 버리고 빠져나가는 경로는 없습니다. 디코더가 없으면 결과만 실패로 기록합니다.

확인: `ff_h264.cpp`와 `au_stream.cpp`를 `-Werror`로 문법 검사했습니다(FFmpeg 헤더는 `build/ffmpeg-root/include`). 호스트 빌드는 통과했습니다. `make stream-test`는 0.1.65와 같이 `RTP: lost fragment` 검사 하나만 실패합니다(이 실패는 이번 변경과 무관하며 아직 원인을 보지 않았습니다). 차에서 손상 뒤 멈춤이 다시 나오는지가 최종 확인입니다.

## 0.1.69: GPU가 그림을 못 낸 이유를 로그에 (FFmpeg가 대신 그림을 내도 남김)

- 빠져 있던 것: 0.1.63의 노픽처 이유는 그림이 완전히 없을 때만 찍혔습니다. GPU가 실패하고 FFmpeg가 그림을 내면 GPU의 이유가 지워져서, 차에서 두 번에 한 번씩 나온 GPU 실패는 이유 없이 `FFmpeg analysis ... (ok)`로만 보였습니다.
- 고침 1: GPU가 실패한 샘플은 GPU의 이유를 `gpu_why`에 따로 둡니다. FFmpeg가 그림을 내도 지우지 않습니다.
- 고침 2: 분석 줄은 FFmpeg가 대신 낸 그림이면 `(ok, GPU: MORE_DATA: picture taken, no frame out)`처럼 GPU 이유를 붙입니다.
- 고침 3: 타이밍 줄(50샘플마다)에 GPU 실패 이유별 개수를 찍습니다: `timing rear: GPU (MSDK) no picture: 23 x MORE_DATA: picture taken, no frame out; ...`. 0.1.67의 `GPU (MSDK) gave the picture for A of B` 줄과 함께 보면 GPU가 왜 못 냈는지 바로 나옵니다.
- 확인: `make host`(-Werror) 통과. 차에서 확인할 것은 `GPU (MSDK) no picture:` 줄의 이유가 `MORE_DATA`인지, `VPP holds the frame`인지, 아니면 다른 이유인지입니다.

## 0.1.70: MORE_DATA 뒤에 입력 없이 한 번 더 꺼내기 (GPU가 그림의 절반을 놓치던 문제 시험)

- 차 로그(12:55:57): 50샘플 중 GPU가 25개만 그림을 냈고, 나머지 25개가 전부 `MORE_DATA: picture taken, no frame out`이었습니다. 정확히 절반이라 우연한 실패가 아니라 디코더 출력이 한 장씩 밀리는 구조로 보입니다. AUD(0.1.67)로는 바뀌지 않았습니다.
- 가설: 디코더는 받은 그림의 출력을 쥐고 있다가, 입력 없이(NULL bitstream) 호출해야 내놓습니다. 지금 코드는 `MORE_DATA`에서 바로 포기합니다.
- 고침: `MORE_DATA`가 나오면 잠기지 않은 표면으로 입력 없는 `DecodeFrameAsync`를 한 번 호출합니다. 여기서 프레임이 나오면 그것이 방금 넣은 그림이므로 GPU의 그림으로 씁니다. 나오지 않으면 전과 같이 노픽처(`MORE_DATA`)로 처리합니다.
- 확인할 것(차): (1) `msdk: drained the held frame` 줄이 찍히는지, (2) `timing ...: GPU (MSDK) gave the picture for A of B`에서 A/B가 0.5에서 올라가는지, (3) FFmpeg 대체 줄이 줄어드는지. 올라가지 않으면 가설이 틀린 것이고, 다음은 디코더 출력 설정(AsyncDepth, DecodedOrder 등)을 봐야 합니다.
- 확인: `msdk_decoder.cpp`를 `-Werror`로 문법 검사했습니다(MSDK 헤더는 third_party). 실제 동작은 차 빌드에서만 확인됩니다.

## 0.1.71: 상태와 로그를 소켓 두 개로 나눔

- `event.sock`: 상태 줄만 보냅니다(연결 때 상태 한 번, 바뀔 때마다).
- `log.sock`: 로그 줄만 보냅니다(연결 때 최근 200줄, 그 뒤 쓰일 때마다). 앱 0.1.101이 받습니다.
- 채널마다 클라이언트 목록과 잠금이 따로 있어서, 로그 클라이언트가 밀려 끊겨도 상태 채널은 영향이 없습니다.
- 클라이언트를 끊을 때 `event channel N: client dropped (send failed ... | partial send)`를 stderr에 남깁니다.
- `lane-camera-sidecar.socket`에 `ListenStream=/dev/shm/lane-camera-sidecar/log.sock`을 추가했습니다. 설치 때 소켓 파일이 함께 올라가야 합니다. 없으면 사이드카가 직접 만들지만, systemd가 소켓을 관리하지 않습니다.
- 확인: `status_server.cpp`와 `main.cpp`를 `-Werror`로 문법 검사했습니다. 차에서 확인할 것은 `event channel 0` 끊김 줄이 줄었는지(상태 채널), 그리고 `event channel 1` 끊김이 나도 경고음이 유지되는지입니다.

## 0.1.72: 드레인을 MORE_DATA까지 반복, 프레임 대기열, 완전한 그림 플래그, SPS/PPS 보충

- 드레인: Media SDK 매뉴얼대로 NULL 비트스트림으로 DecodeFrameAsync를 MORE_DATA가 나올 때까지 반복한다 (최대 32번). 0.1.70은 한 번만 불렀다. 나온 프레임은 대기열(FIFO)에 넣고, decode()가 순서대로 한 장씩 돌려준다. 대기열은 stop()에서 비운다.
- Reset: 쓰지 않는다. 드레인 뒤 Reset이 필요한지는 확인한 매뉴얼 범위에서 나오지 않았다. 연속 스트림에서 그림마다 Reset하면 재초기화 비용만 생기므로 하지 않는다.
- bs.DataFlag = MFX_BITSTREAM_COMPLETE_FRAME: 한 번 부를 때 그림 한 장을 넣으므로 설정한다. 이 플래그로 MORE_DATA가 없어진다는 근거는 없다 (Intel 포럼 사례에서는 플래그를 써도 MORE_DATA가 났다).
- SPS/PPS 보충: IDR 그림에 SPS나 PPS가 없으면, 마지막으로 본 것을 AUD 뒤에 넣는다 (au_prep는 그대로). 카메라가 IDR마다 SPS/PPS를 보내는지는 차에서 확인한다.
- 적용하지 않음: DecodedOrder = 1. libvpl API 문서에는 AVC/HEVC에서 디코딩 순서로 출력하는 옵션으로 나와 있다. 다만 TimeStamp와 FrameOrder의 정확성이 보장되지 않아 무시해야 한다고 적혀 있다. 지연 실험으로 따로 빌드한다.
- 확인 필요: 지연된 프레임이 VPP에도 있을 수 있다. VPP가 MORE_DATA를 내면 입력 프레임을 잡고 있는데, 이 경우 드레인을 하지 않아 프레임이 빠질 수 있다. 로그의 "VPP holds the frame" 횟수를 차에서 확인한다.
- 검증: 호스트 빌드, au-prep-test, stream-test (기존 lost fragment 실패만 남아야 함), msdk_decoder.cpp -fsyntax-only -Werror. 차 빌드(make target)는 사용자 PC에서 해야 한다.

## 0.1.73: 프레임을 그림 번호로 짝 맞추기 (0.1.72의 대기열 방식은 취소)

- 0.1.72의 대기열(FIFO)은 틀렸다. 드레인으로 나온 프레임은 현재 그림이 아닐 수 있는데, 대기열이 그것을 현재 그림에 붙였다. 0.1.70의 드레인도 같은 문제가 있었다.
- 그림마다 번호를 bs.TimeStamp에 넣는다 (decode() 호출마다 1씩 증가). 디코더가 내보내는 surface의 Data.TimeStamp로 어느 그림의 프레임인지 안다.
- 그림 하나를 넣을 때마다 디코더가 MORE_DATA를 낼 때까지 넣고, 그 사이 나온 프레임은 sync 후 VPP로 보낸다 (SDK 매뉴얼의 디코딩 절차). 0.1.72까지는 프레임이 나오면 바로 반환해서, bs에 남은 부분이 버려질 수 있었다.
- 그 뒤 디코더를 NULL bitstream으로 MORE_DATA까지 드레인하고, VPP도 NULL 입력으로 더 나오지 않을 때까지 드레인한다. 그래서 현재 그림의 프레임은 같은 호출 안에서 나와야 한다.
- VPP 출력은 넣은 순서대로 나오므로, VPP에 넣은 그림 번호를 FIFO(vpp_in)로 기억해 출력 프레임에 붙인다.
- decode()는 번호가 현재 그림과 같은 프레임만 돌려준다. 다른 그림의 프레임은 버리고 "frame of another picture dropped" 로그를 남긴다 (50번마다). 현재 그림의 프레임이 없으면 false를 돌려주고, 그 그림은 FFmpeg 대체 경로를 탄다 (0.1.62).
- stop()에서 대기 중인 프레임과 번호 목록을 비운다.
- 검증: msdk_decoder.cpp -fsyntax-only -Werror 통과. 호스트 빌드와 단위 테스트에는 MSDK 코드가 들어가지 않는다. 차에서 확인할 것: "frame of another picture dropped" 횟수, GPU 성공 비율 (0.1.72보다 낮을 수 있음), 드레인 후 디코딩이 계속 되는지, TimeStamp가 VPP 출력까지 필요 없이 유지되는지 (현재 구현은 VPP 입력 순서로 번호를 맞추므로 VPP 출력 TimeStamp는 쓰지 않는다).
- 위험: 그림마다 드레인을 하므로 디코더의 참조 프레임 유지가 드레인 뒤에도 유지되는지 차에서 확인해야 한다. 문제가 생기면 드레인을 MORE_DATA가 나올 때만 하도록 되돌린다.

## 0.1.74: 이벤트 소켓의 스냅샷이 다 가지 않으면 클라이언트를 받지 않음

- serve_events()의 접속 스냅샷을 보내다 실패하거나 시간 초과가 나면 (send_all false), 클라이언트를 닫고 등록하지 않는다. 전에는 줄이 중간에서 잘린 채 등록되어, 뒤의 이벤트가 잘린 줄에 이어 붙었다 (앱이 잘못된 상태 줄을 읽을 수 있었다).
- 로그: "event channel N: snapshot not sent, client refused".
- 검증: status_server.cpp -fsyntax-only -Werror. 바이너리는 PC에서 make target으로 다시 빌드해야 한다 (이 버전에서는 아직 빌드하지 않았다).

## 0.1.75: 메모리 상한과 테스트 기대값 정리

- msdk_decoder.cpp: VPP에 넘긴 프레임 번호가 kVppInMax(16)를 넘으면 실패로 처리해 디코더를 다시 시작한다. 번호 목록을 잘라 내면 프레임이 엉뚱한 그림에 붙을 수 있어서 그렇게 하지 않았다.
- rtp_h264.cpp: 조각난 NAL 단위가 1 MiB를 넘으면 버린다 (au_stream의 그림 상한과 같다).
- log_tap.cpp: 줄바꿈 없이 쌓이는 stderr 조각은 kLineMax(240)까지만 보관한다.
- status_test: 상태 줄의 마지막 세 필드(input, decoder, model)를 기대값에 넣었다.
- logic_test: 롤링 창 기대값을 1.5초(30장/초, 최대 46장)로 고쳤다.
- 검증: 위 파일들을 -Werror로 문법 검사, status_test와 logic_test를 sanitizer로 실행. stream_test의 RTP 조각 손실 실패는 그대로 남아 있다 (별도 확인 필요).

## 0.1.76 문서 정리: 실행 경로 (코드 재분석, 2026-12-09)

코드(main.cpp, Makefile의 SRC, component.json)를 다시 읽어 확인한 현재 실행 경로입니다. 이 절이 앞선 절과 어긋나면 이 절을 우선합니다.

- 감지: YOLO11n INT8 320x160, ncnn 런타임입니다. 0.1.36에서 움직임 검사(0.1.22~0.1.35)를 실행 경로에서 뺐고, 지금은 YOLO가 경고를 냅니다. 0.1.22~0.1.25 절의 "움직임 검사만 쓴다"는 설명은 그 시점의 기록입니다.
- 워커: 페어마다 워커 하나(yolo_worker.cpp), 디텍터는 NcnnDetector(ncnn_detector.cpp, `LCS_NCNN`). 판정은 detect_inferencer.cpp와 yolo_decode.cpp가 합니다.
- 모델: 설치 목록(component.json)에 INT8(`yolo11n_320x160_int8_ncnn`, 기본), FP16(`yolo11n_320x160_fp16_ncnn`), FP32(`yolo11n_320x160_ncnn`) 세 폴더가 있습니다. 앱 설정 detectModel의 INT8/FP16/FP32 선택은 `model` 명령으로 바뀝니다(0.1.60).
- 디코드: MSDK GPU 디코드가 기본이고, 그림을 못 내면 FFmpeg 소프트웨어 디코드로 바뀝니다(0.1.50, 0.1.62).
- 빌드: 차 바이너리는 `make target`으로 만들며 `-DLCS_NCNN`과 `libncnn.a`를 링크합니다(Makefile의 target 규칙). 그래서 차 바이너리에는 ncnn 감지가 들어 있습니다.

### 이 절에서 바로잡은 내용

- "0.1.25에서 YOLO를 실행 경로에서 뺐다"는 0.1.25 절의 기록은 맞지 않습니다. 0.1.25는 설치 목록에서 INT8 모델을 뺀 것이고, 실행 경로에서 YOLO를 뺀 것은 0.1.22이며 0.1.36에서 YOLO를 다시 실행 경로에 올렸습니다.
- 앞선 설명의 "현재 차에서 ncnn 감지는 돌지 않는다"는 틀렸습니다. 지금 차 바이너리(0.1.75)는 YOLO ncnn 감지를 실행합니다.
- 현재 상태 절의 "component.json 0.1.6"과 "감지 런타임은 차에서 실행한 적 없다"는 옛 기록입니다.

### 아직 고치지 않은 것 (코드 주석과 Makefile)

- Makefile 21~22행: "run path is the YOLO path"라고 적혀 있어 맞지만, 50~52행의 "unit build: FFmpeg only ... does not link ncnn" 주석은 틀렸습니다. 실제 target 규칙은 ncnn을 링크합니다. 다음 작업에서 주석을 고쳐야 합니다.
- main.cpp의 detector 기본 모델 폴더는 `yolo11n_320x160_int8_ncnn`입니다.
- 엔진 선택(ncnn / OpenVINO) 작업은 이 실행 경로(detector.h 인터페이스와 yolo_worker)를 기준으로 합니다. OpenVINO 백엔드는 아직 없습니다.
- 차 바이너리는 0.1.75이며 PC에서 빌드해 커밋된 것입니다. 이 README 변경은 코드를 바꾸지 않았으므로 바이너리를 다시 만들 필요는 없습니다.

## 0.1.77: 추론 엔진 선택 명령 (engine)

- 명령 `engine ncnn|openvino`를 받는다. 앱 설정 inferenceEngine(기본 ncnn)이 보낸다(앱 0.1.108).
- ncnn만 이 빌드에 들어 있다. `openvino`는 LCS_OPENVINO로 빌드된 바이너리에서만 받고, 지금 바이너리는 거부한다("openvino is not built into this binary"). 거부하면 엔진은 ncnn으로 남고 로그에 남는다.
- 현재 엔진은 모델 줄의 `model` 필드 끝에 `engine ncnn`으로 표시한다(status 줄의 14번째 필드, 형식은 그대로).
- 아직 없는 것: OpenVINO 백엔드(Detector 구현). 필요한 것: OpenVINO C++ SDK의 헤더와 라이브러리를 Ubuntu 18.04 빌드 이미지(glibc 2.27, gcc 7.5)에서 쓸 수 있는지 확인, 그리고 IR 모델(.xml/.bin, 차 입력 320x160 INT8과 같은 판정 규칙). IR은 2026-12-05 PC 실험에서 만든 절차로 생성한다. 차에서 실행한 적은 없다.
- 엔진 전환 시 워커가 디텍터를 다시 여는 구현은 아직 없다. 지금은 명령을 받아 기록하고 표시만 한다.
- 검증: yolo_worker.cpp와 main.cpp를 `g++ -std=c++14 -fsyntax-only -Wall -Wextra -Werror`로 통과했다. 바이너리는 PC에서 `make target`으로 다시 만들어야 한다.

## 0.1.78: 추론 시간 점검과 NV12 변환 튜닝

- 측정 (차 실측 160~180 ms의 구성): infer_ms는 한 샘플의 nv12 변환(nv12_roi_chw_into)과 ncnn 추론(detect)과 yolo_decode를 합친 값입니다. 라이브 경로는 샘플당 detect를 한 번만 부릅니다(rear_hit, side_hit). 그래서 대부분은 ncnn INT8 320x160 추론이고, 변환은 작습니다.
- 변환 튜닝(nv12.cpp): 픽셀마다 하던 float 계산을 256개짜리 표(yc, rv, gu, gv, bu)로 옮기고, 열 인덱스를 호출마다 한 번만 계산합니다. 출력을 0으로 채우지 않습니다. 결과는 이전과 같습니다(tools 없이 임시 시험: 랜덤 프레임 3,023,856개 값에서 최대 차이 0). PC에서 변환 한 번은 0.98 ms에서 0.67 ms가 되었습니다. 차 CPU는 더 느리므로 절대값은 다르고, 이득은 수 ms 수준으로 예상합니다.
- 아직 바꾸지 않은 것: ncnn 옵션(스레드 수, fp16 저장, 입력 크기). 차에서 재지 않고는 효과를 알 수 없습니다.
- VPP 점검 (msdk_decoder.cpp): VPP는 GPU 표면을 시스템 메모리 NV12로 옮기는 단계입니다. 프레임마다 동기화 대기(kSyncWaitMs)와 행별 memcpy가 있으며, 이 시간은 infer_ms가 아니라 decode_ms에 들어갑니다. VPP가 MORE_DATA로 입력을 붙잡는 경우와 프레임 짝 맞추기 대기열(kVppInMax)이 복잡도의 주된 원인입니다. 디코더가 시스템 메모리로 바로 내보내도록(OUT_SYSTEM_MEMORY) 바꾸면 VPP를 뺄 수 있지만, 차에서 검증이 필요합니다.
- 차에서 측정할 것: 로그의 stat 줄(infer 평균과 최대)과 decode 평균을 보고, 필요하면 build/target/ncnn_bench(차에서 실행)로 `ncnn_bench models/yolo11n_320x160_int8_ncnn 100 1 320 160`을 돌려 ncnn 시간을 따로 봅니다.
- 검증: nv12.cpp -fsyntax-only -Wall -Wextra -Werror 통과.

## 0.1.79: ROI를 위쪽 80행 잘라 쓰기 (비율 유지)

- 변경(main.cpp): `rule.roi_r0`를 240에서 160으로 바꿨습니다(`roi_r1`은 480). 입력 320x160은 반쪽 640x480을 2배 균일 축소한 320x240에서 아래 160행을 취한 것과 같습니다. 원본 행 160~480을 2행마다 하나씩 뽑으므로 가로세로 비율이 맞습니다.
- 이전(0.1.78)에는 원본 행 240~480(640x240)을 320x160으로 가로 2배, 세로 1.5배로 따로 줄여서 세로가 약 1.33배 늘어난 상태로 모델에 들어갔습니다. 캘리브레이션 이미지(640x480을 320x320으로 눌러 만듦)와도 비율이 달랐습니다.
- 샘플링 식(nv12.cpp의 `nv12_roi_chw_into`)은 바꾸지 않았습니다. `(r1 - r0) / h`가 2가 되므로 `r0 = 160`이면 행 160 + 2y, 열 2x를 읽는 추출이 됩니다.
- 히트박스 검증: `box_hits`와 `to_mosaic`의 역변환은 원본 행 = 160 + 2 × 입력 y이고 같은 식이므로 맞습니다. 후방 구역의 가장 위는 약 254행(입력 y ≈ 47), 측면 구역의 가장 위는 약 279행(입력 y ≈ 60)이라 모두 입력 안에 들어갑니다. 최소 높이 0.06 × 480 = 28.8행은 입력 약 14.4픽셀에 해당합니다.
- 임시 비교(`yolo_clip_test`, INT8 320x160, 호스트 VM): 클립 20261205_103946 좌측은 수정 전 40회, 수정 후 50회 경고였습니다. 11쌍(클립 × 좌우) 중간 결과는 수정 전 합계 192회, 수정 후 합계 260회입니다. 늘어난 경고가 실제 차량인지는 확인하지 않았습니다.
- 아직 하지 않은 것: 차에서의 검증, INT8 캘리브레이션 재생성(입력 분포가 바뀌었으므로 FP32와 비교가 필요합니다), 프레임으로 늘어난 경고 확인.
- 검증: 구문 검사(`main.cpp`)와 빌드는 PC의 `make target`에서 해야 합니다.


## 0.1.80: 추론 런타임 선택 (ncnn INT8 / OpenVINO FP32 / OpenVINO INT8)

- UI의 `detectRuntime` 설정 하나로 엔진과 모델을 고른다. 명령줄 `runtime\t<값>`으로 보낸다.
  - `ncnn-int8`: `yolo11n_320x160_int8roi160_ncnn` (ROI 160-480으로 다시 캘리브레이션한 INT8)
  - `ov-fp32`: `yolo11n_320x160_fp32_ov` (OpenVINO IR, FP32)
  - `ov-int8`: `yolo11n_320x160_int8roi160_ov` (OpenVINO IR, INT8)
  - 예전 명령 `model\t`(int8/fp16/fp32)와 `engine\t`(ncnn/openvino)도 그대로 받는다. 두 값으로 고른 조합은 위 폴더 매핑을 따른다. ncnn fp16은 `ncnn-fp16`, ncnn fp32는 `ncnn-fp32`로도 고를 수 있다. OpenVINO fp16 모델은 없다.
- `src/runtime_detector.{h,cpp}`(새 파일): 워커마다 `RuntimeDetector` 하나가 ncnn 검출기와 OpenVINO 검출기를 함께 갖는다. 활성 엔진은 워커 스레드가 두 샘플 사이에 바꾼다(`sync_model`). 바꾸다 실패하면 이전 엔진과 모델을 그대로 쓴다. OpenVINO 검출기는 처음 바꿀 때 만든다.
- 기본 모델 폴더는 `yolo11n_320x160_int8roi160_ncnn`이다. 예전 `yolo11n_320x160_int8_ncnn`은 지우지 않았다.
- OpenVINO는 `LCS_OPENVINO`로 빌드한 실행 파일에서만 동작한다. 차에 깔리는 바이너리(`make target`)에는 아직 들어 있지 않으므로, 차에서 OpenVINO를 고르면 "not built into this sidecar"로 거절되고 ncnn이 계속 쓰인다.
- OpenVINO 빌드: `bash tools/build_sidecar_ov.sh`가 `make target-in-docker OV=1`로 `build/ov/target/lane-camera-sidecar`를 만든다. 라이브러리(libopenvino*.so, plugins.xml, libtbb)는 `build/ov/lib`에 복사되고 RPATH `$ORIGIN/lib`으로 찾는다.
- 확인 안 됨 (이번 단계): 빌드 스크립트와 문법 검사(ncnn/OpenVINO 모두 `-Werror`)는 통과했다. 실제 링크와 전환 실행, 차에서의 동작, 차에 OpenVINO 라이브러리를 싣는 방법은 아직 확인하지 않았다.
- component.json: 0.1.80, `int8roi160_ncnn` 모델 파일을 설치 목록에 추가했다. OpenVINO 파일은 차 배포 방식을 정한 뒤에 넣는다.
- 0.1.80 차 패키지: OpenVINO 라이브러리는 `lib/`에 함께 싣는다(libopenvino.so.2230, libopenvino_ir_frontend.so.2230, libopenvino_intel_cpu_plugin.so, plugins.xml, libtbb.so.2). 실행 파일의 RPATH `$ORIGIN/lib`이 이 폴더를 찾는다. 모델은 `yolo11n_320x160_fp32_ov`, `yolo11n_320x160_int8roi160_ov`(xml, bin)을 싣는다. ncnn 쪽은 `int8roi160_ncnn`을 싣고, 예전 `int8_ncnn`은 패키지에서 뺐다. fp16과 fp32 ncnn 모델은 명령(`ncnn-fp16`, `ncnn-fp32`)으로 아직 고를 수 있어서 남겼다.
- 패키지를 만들기 전에 `tools/build_sidecar_ov.sh`를 먼저 돌려 `build/ov/lib`과 `build/ov/target/lane-camera-sidecar`를 만들어야 한다. 그리고 패키지의 `lane-camera-sidecar`(루트)는 이 OpenVINO 빌드 결과로 바꿔야 한다. 이 단계에서는 아직 바꾸지 않았다.
- 0.1.80 검증 (이 VM, 실행 파일과 lib를 복사해 실행): `runtime\tov-int8`, `runtime\tov-fp32`, `runtime\tncnn-int8`을 차례로 보내면 두 워커가 모두 그 엔진과 모델을 로드했다(로그 "openvino model loaded" / "ncnn model loaded"). `runtime\tbogus`는 거절되었다. 실행 파일은 `build/ov/target/lane-camera-sidecar`에서 가져와 루트 `lane-camera-sidecar`로 복사했다. 라이브러리의 RUNPATH `$ORIGIN`은 빌드 스크립트에 patchelf로 넣도록 고쳤고, PC에서 스크립트를 다시 돌려 확인해야 한다. 이 VM은 인터프리터가 `/lib/ld-linux...`에 없어서 `/lib64` 로더로 실행했다. 차 환경과는 다르다.

## 0.1.80 작업 기록 (상세, 2026-12 세션)

이 절은 0.1.79 ROI 변경 뒤의 작업을 빠짐없이 적는다. 커밋은 아직 하지 않았다(사용자 요청 시). 아래에서 "확인됨"은 실제로 실행해서 본 것이고, "확인 안 됨"은 아직 실행하지 않은 것이다.

### 1. ROI와 입력 기하 (0.1.79에서 이어짐)
- 모델 입력 320x160은 반쪽(640x480)의 행 160..480을 2배 균일하게 잘라 쓴다. 리사이즈로 찌그러뜨리지 않는다. 확인됨: 프레임과 수식으로 대조했다.
- 히트박스(`detect_inferencer.cpp`)의 원래 행은 `160 + 2y`다. 존과 최소 높이(min_h 0.06 x 480행 = 28.8행)도 이 기준이다.
- 0.1.78의 "240행" 설명은 틀렸다. 0.1.79에서 바로잡았다.

### 2. 캘리브레이션 (ncnn과 OpenVINO 둘 다, 현재 ROI 기준)
- 교정 이미지: 홀드아웃 클립 `104007`, `104026`, `104132`, `104507`을 `fps=2`, yuv420p로 뽑아 320x160 RGB PNG 320장을 만들었다(`_calib_roi160/make_calib.py`). 평가 클립(`103946` 등)과 겹치지 않는다.
- ncnn: `tools/calib_roi160_ncnn.sh`. ncnn quantize 도구를 호스트에서 빌드하고 `ncnn2table`(KL, `shape=[320,160,3] pixel=RGB norm=1/255`)과 `ncnn2int8`을 돌렸다. 결과 `models/yolo11n_320x160_int8roi160_ncnn`(model.ncnn.param/bin, calib_table.txt, metadata.yaml). 기존 `yolo11n_320x160_int8_ncnn`은 덮어쓰지 않았다. `ncnn2table`은 `OMP_NUM_THREADS=1`로 돌려야 한다(스레드가 여러 개면 메모리 오류로 죽는다).
- OpenVINO: `tools/calib_roi160_ov.sh`. 가상환경 `~/ov-calib-venv`에 `openvino-dev==2022.3.0`, `ultralytics==8.4.227`, `opencv-python-headless`, `onnx==1.14.1`을 설치했다(onnx 최신 버전은 ml_dtypes와 충돌했다). ultralytics로 ONNX(`imgsz=(160,320)`, opset 12, dynamic=False)를 뽑고, `mo`로 FP32 IR을 만들고(`--input_shape [1,3,160,320]`), POT `MinMaxQuantization`(preset performance, stat_subset 300)으로 INT8 IR을 만들었다. 결과 `models/yolo11n_320x160_fp32_ov`, `models/yolo11n_320x160_int8roi160_ov`(yolo11n_320x160.xml/bin).
- 문제와 해결: 가상환경에 `python3.10-venv`가 없어서 `apt install python3.10-venv`가 필요했다. 학습 가중치 `yolo11n.pt` 자동 다운로드가 실패해서 파일을 직접 넣었다. POT DataLoader는 `(x, index)`를 반환해야 한다. POT `FastBiasCorrection`은 numpy int64 문제로 실패해서 `MinMaxQuantization`으로 바꿨다.

### 3. OpenVINO 2022.3.0 런타임 빌드 (glibc 2.27 / GLIBCXX 3.4.24 제한 안에서)
- 소스: `C:\Projects\idrive7\openvino`(태그 2022.3.0, 서브모듈 포함). 빌드: `tools/build_openvino_2022.3_wsl.sh`가 Ubuntu 18.04 기반 `cluster-ov-build:2022.3` 이미지를 만들고(`tools/Dockerfile.openvino`: build-essential, git, pkg-config, python3, libtbb-dev, binutils, `cmake==3.22.6`), 그 안에서 빌드한다.
- CMake 옵션: CPU 전용(`ENABLE_PYTHON=OFF`, `ENABLE_TESTS=OFF`, `ENABLE_SAMPLES=OFF`, `ENABLE_OV_ONNX/PADDLE/TF_FRONTEND=OFF`, `ENABLE_INTEL_GPU/GNA/MYRIAD=OFF`, `ENABLE_SYSTEM_TBB=ON`, `ENABLE_TBBBIND_2_5=OFF`, `THREADING=TBB`, `-march=silvermont`).
- 빌드 중 고친 것: 태그 확인을 git 설치 뒤로 옮김(git이 없어서 describe가 빈 값), pip의 cmake 최신 버전은 Ubuntu 18.04에서 sdist 빌드가 실패해서 3.22.6으로 고정, 설정 단계의 `tbbbind_2_5` 다운로드가 실패해서 `ENABLE_TBBBIND_2_5=OFF`, `/src`가 읽기 전용이라 `/tmp/ov-src`로 복사해서 빌드, 매번 apt와 pip을 받지 않도록 파생 이미지 사용.
- 결과: `build/openvino/openvino_2022.3.0`. 확인됨: 최대 GLIBC_2.27, GLIBCXX_3.4.22. 차 한계(2.27, 3.4.24) 안이다.

### 4. OpenVINO 검출기 (`src/ov_detector.{h,cpp}`)
- `OvDetector : Detector`. `open(dir, w, h, conf, iou, threads)`로 IR을 컴파일하고(CPU, `INFERENCE_NUM_THREADS`=1, `PERFORMANCE_HINT`=LATENCY), 입력 `(1,3,h,w)`과 출력 `(1,84,N)`을 확인한다. `reload(dir)`은 실패하면 이전 모델을 유지한다. 출력은 기존 `yolo_decode`에 넘긴다(ncnn과 같은 디코더).
- 빌드는 `LCS_OPENVINO` 매크로 아래에서만 들어간다.
- 진단 코드(커밋 전 정리 대상): 환경 변수 `LCS_OV_DEBUG=1`이면 처음 3번의 추론에서 출력 범위, 최고 클래스 점수, 검출 수, 첫 3개 검출을 stderr에 찍는다. `tools/run_clip_ov.sh`가 이 변수를 컨테이너로 넘긴다.

### 5. 평가 (클립 103946 좌측, ROI 160-480, 320x160, 분석 64회)
- 확인됨 (같은 harness, 같은 날 실행):
  - ncnn FP32(`yolo11n_320x160_ncnn`): 경고 64회, mean detector 30.1 ms
  - ncnn INT8 새 캘리브레이션(`int8roi160_ncnn`): 경고 64회, 35.5 ms
  - OpenVINO FP32(`fp32_ov`): 경고 64회, 10.9 ms
  - OpenVINO INT8(`int8roi160_ov`): 경고 64회, 6.5 ms
  - 네 설정의 경고 시각이 한 초 단위로 모두 같다(0.00 s, 0.30 s, ... 20.03 s).
- 이전 기록의 숫자는 신뢰하지 않는다: 앞서 적었던 "ncnn 옛 INT8 50회, 새 INT8 53회, ncnn FP32 55회"와 "OpenVINO 64회는 이상하다"는 판단은 이 harness에서 재현되지 않았다. 옛 숫자가 어떤 코드 상태와 옵션에서 나왔는지 기록이 없어서 비교 기준으로 쓰면 안 된다.
- 디버그 출력(`LCS_OV_DEBUG`, `LCS_NCNN_DEBUG`): 출력 범위 약 0~0.86, 최고 점수는 클래스 2(car), 검출 박스가 ncnn과 OpenVINO에서 거의 같다(첫 프레임 최고 점수 0.693 ncnn FP32 / 0.678 ncnn INT8 / 0.719 OV INT8). 따라서 OpenVINO 디코딩은 맞다.
- 프레임 확인 (PNG는 `build/host/`): 0.00 s 프레임에 흰색 SUV가 왼쪽 차선 옆 아래쪽에 있고, OpenVINO의 첫 박스(x -4.6~124.7, y 19.6~105.5)가 그 SUV와 거의 겹친다. 10 s 프레임에도 SUV가 옆에 있다. 19.5 s 프레임에는 왼쪽 가까운 차선이 비어 있고 멀리 있는 차만 보이는데, 20.03 s에 경고가 난다. 이 마지막 경고가 어떤 검출 때문인지는 아직 설명되지 않았다(존 판정 또는 멀리 있는 차). 확인 안 됨.
- 속도 참고는 PC 기준이다. 차의 Atom x7-A3960(SSE4.2만, AVX/VNNI 없음)에서 순서가 같을지는 확인 안 됨.

### 6. 런타임 선택 (사이드카 0.1.80)
- `src/runtime_detector.{h,cpp}`(새 파일): 워커마다 `RuntimeDetector` 하나가 ncnn 검출기(있을 때)와 OpenVINO 검출기를 함께 갖는다. `use(engine, dir)`로 활성 엔진과 모델을 바꾸고, 실패하면 이전 것을 유지한다. OpenVINO 검출기는 처음 전환할 때 만든다. 호출은 워커 스레드에서만 한다(`YoloPairWorker::sync_model`, 두 샘플 사이).
- 명령 `runtime\t<값>`: `ncnn-int8`(int8roi160_ncnn), `ncnn-fp16`, `ncnn-fp32`, `ov-int8`(int8roi160_ov), `ov-fp32`(fp32_ov). 잘못된 값은 `err`로 거절한다.
- 예전 명령 `model\t`(int8/fp16/fp32)와 `engine\t`(ncnn/openvino)는 남겼다. 두 명령은 현재 엔진과 모델을 조합해 폴더를 고른다. `int8`은 이제 새 캘리브레이션 폴더(`int8roi160_ncnn`)를 가리킨다. OpenVINO fp16은 없다.
- 기본 모델 폴더(`main.cpp`의 `model_dir`)는 `models/yolo11n_320x160_int8roi160_ncnn`이다.
- 확인됨 (이 VM, 실행 파일과 lib를 `/tmp`처럼 복사해 실행): `runtime\tov-int8` → `ov-fp32` → `ncnn-int8`을 차례로 보내면 두 워커가 모두 그 엔진과 모델을 로드했다. `runtime\tbogus`는 거절되었다. 다만 이 VM은 인터프리터 경로가 `/lib`에 없어서 `/lib64/ld-linux-x86-64.so.2`로 직접 실행했다. 차 환경과 다르다.

### 7. 차 빌드와 패키지 (Makefile, component.json)
- `make target`은 기본이 OpenVINO 포함(`OV ?= 1`)이다. `tools/build_sidecar_ov.sh`를 호출해 `build/ov/target/lane-camera-sidecar`와 `build/ov/lib/`를 만들고, 그 바이너리에 `tools/check_unit_abi.py`를 돌린다. `make target OV=0`은 예전처럼 ncnn 전용(`build/target/`)을 만든다.
- Makefile: `OV=1`이면 `EXTRA_CXXFLAGS += -DLCS_OPENVINO -isystem /ov/runtime/include`, `EXTRA_SRC = src/ov_detector.cpp`, `EXTRA_LDFLAGS = -L/ov/runtime/lib/intel64 -lopenvino -Wl,-rpath,$ORIGIN/lib`. `IMAGE`는 `=`로 바꿨다(`:=`이면 CR이 없을 때 셸 오류가 난다). `SRC`에 `src/runtime_detector.cpp`를 넣었다.
- `tools/build_sidecar_ov.sh`: 컨테이너 안에서 `build/ov/lib`에 라이브러리를 SONAME 이름으로 복사한다(`libopenvino.so.2230`, `libopenvino_ir_frontend.so.2230`, `libopenvino_intel_cpu_plugin.so`, `plugins.xml`, `libtbb.so.2`). 처음에는 `cp -L`로 이름이 어긋나서 실행이 안 될 수 있었다. 그 뒤 `patchelf --set-rpath "$ORIGIN"`으로 네 라이브러리에 RUNPATH를 넣었다. 없으면 `libopenvino`가 `libtbb.so.2`를 못 찾는다.
- 확인됨: 빌드 결과 라이브러리 네 개의 RUNPATH가 `$ORIGIN`이다. 바이너리 RUNPATH는 `$ORIGIN/lib`이다. ABI: 바이너리 최대 GLIBCXX 3.4.22, CXXABI 1.3.9. 라이브러리 최대 GLIBC 2.27, GLIBCXX 3.4.22, CXXABI 1.3.11. 차 한계(GLIBC 2.27, GLIBCXX 3.4.24, CXXABI 1.3.11) 안이다. 인터프리터는 `/lib/ld-linux-x86-64.so.2`.
- `component.json` 0.1.80, 16개 파일: 루트 `lane-camera-sidecar`(OpenVINO 빌드), `lib/`의 라이브러리 다섯 개, 모델 `int8roi160_ncnn`(param/bin), `fp16_ncnn`, `ncnn`(fp32)(param/bin), `fp32_ov`와 `int8roi160_ov`(xml/bin). 예전 `int8_ncnn` 항목은 뺐다.
- 루트 `lane-camera-sidecar`는 `build/ov/target/lane-camera-sidecar`와 같은 파일이다(cmp 확인).

### 8. UI (`apps/lane_change_alert`, 0.1.111)
- 설정 `detectModel`과 `inferenceEngine`을 없애고 `detectRuntime` 하나로 바꿨다. 선택지는 `ncnn-int8`(기본), `ov-fp32`, `ov-int8`. 바뀌면 바로 `runtime\t<값>`을 보내고, 10초마다 다시 보낸다(`sendDetectRuntime`).
- 확인됨: main.js 문법(`new Function`) 통과, app.json 파싱 통과. 확인 안 됨: 실제 화면과 차에서의 전환.

### 9. 검증 목록
- 확인됨: host, ncnn, OpenVINO 세 조합의 `g++ -fsyntax-only -Wall -Wextra -Werror` 통과(main, yolo_worker, runtime_detector, detect_inferencer, ov_detector). `make target`(OV=1) 성공, ABI 검사 OK.
- 확인됨: `runtime` 명령 전환 시험(위 6항).
- 확인 안 됨: 차에서 OpenVINO 로드와 추론, 차 설치 용량(라이브러리 약 62 MB 증가, CPU 플러그인이 약 43 MB), 차의 `/lib` 로더 경로, 실제 주행 중 경고 품질.

### 10. 아직 남은 일
- 커밋: 사이드카(`kit/lane-camera-sidecar`, 바이너리 포함)와 앱(`apps/lane_change_alert`)을 커밋하고 푸시한다. 사용자 요청 시.
- 배포: mgu-deploy가 `component.json` 파일을 `/var/opt/lane-camera-sidecar/current/` 아래에 설치한다. 설치 뒤 서비스 재시작을 확인한다(README 0.1.44 참고).
- 차 확인: 로그에 `UI: runtime set to ov-int8`과 `worker rear: openvino model loaded`가 찍히는지 확인한다. 설치 용량과 로더 경로를 확인한다.
- 정리: `tools/finite_shim.cpp`(쓰지 않는 파일, 삭제 권한이 없어서 남았다), idrive7 안의 `_hitbox_check`와 `_calib_roi160` 임시 폴더, 진단용 `LCS_OV_DEBUG`/`LCS_NCNN_DEBUG` 블록(커밋 전 제거 또는 유지 결정).
- 미해결: 103946의 마지막 경고(20.03 s)가 무슨 검출 때문인지. 검출 박스와 존 판정을 분석마다 기록하는 진단이 필요하다.
- 도구: `tools/run_clip_ncnn.sh`(ncnn 전용 평가 실행, 진단용 새 파일), `tools/run_clip_ov.sh`(OpenVINO 평가 실행), `tools/build_sidecar_ov.sh`(OpenVINO 차 빌드).
- 커밋 전 확인: 이번 세션의 변경 파일은 전부 커밋되지 않은 상태다. 목록은 `git status`로 확인한다.
- 0.1.80 커밋 준비: OpenVINO 라이브러리 다섯 개를 `build/ov/lib`(git에서 제외됨)에서 `lib/`로 복사해 커밋 대상에 넣었다. `component.json`의 `lib/` 항목 `from`도 `lib/`로 바꿨다. 용량: 라이브러리 약 62 MB(CPU 플러그인 약 43 MB)이므로, 라이브러리를 다시 빌드할 때마다 저장소가 그만큼 커진다.

## 0.1.81: 런타임 선택을 파일에 저장해 재시작 때 쓴다
- 변경: UI가 `runtime\t<key>`를 보내면 set_runtime_choice가 성공했을 때 `runtime=<key>`를 `/var/opt/public/oap/oap_12234/data/lane_camera_sidecar_runtime.conf`에 저장한다(임시 파일 → fsync → rename). 시작할 때는 worker를 만들기 전에 이 파일을 읽어 적용한다. 파일이 없거나 읽을 수 없으면 기본값(ncnn-int8)을 쓴다. `--runtime-file`로 경로를 바꿀 수 있다.
- 변경: OV 추론 스레드 수는 RuntimeDetector가 4로 넘기고, 힌트는 LATENCY로 고정했다(튜닝 파일과 환경변수 훅은 두지 않는다). 로그 `ov: inference threads 4, hint LATENCY`로 적용을 확인한다.
- 확인 안 됨: 차에서 재시작 후 저장된 런타임 복원, OV 스레드 4 / LATENCY 적용 로그, 저장 경로에 쓰기 권한이 있는지.

## 0.1.82: OV 스레드 4, 힌트 LATENCY를 코드에 고정
- 변경: 튜닝 파일과 LCS_OV_THREADS/LCS_OV_HINT 환경변수 훅을 없앴다. RuntimeDetector가 OV 검출기를 열 때 스레드 수 4를 넘기고, compile_dir가 PERFORMANCE_HINT를 LATENCY로 설정한다.
- 확인 안 됨: 차에서 로그 `ov: inference threads 4, hint LATENCY`와 `infer` 값.

## 0.1.83: 워커 코어 고정 코드 제거
- 이번 빌드(0.1.83)에서 코어 고정 코드를 지웠다: `pin_to_cpu`(pthread_setaffinity_np), 워커의 CPU 인자(`cpu_`), `--cpu-rear`/`--cpu-side` 옵션(기본값 2/3 포함), `<sched.h>` include. 워커 스레드는 CPU를 고정하지 않고 OS 스케줄러에 맡긴다.
- 위의 0.1.79/0.1.80 설명 중 코어 고정(CPU 1/2, 2/3)은 0.1.83에서 제거되어 더 이상 적용되지 않는다.
- 확인 안 됨: 고정을 없앤 뒤 차에서 `infer` 값과 CPU 사용 분포가 어떻게 바뀌는지.

## 0.1.84: 모델 초기화 명령, OV 설정을 모델 로드 줄에 표시
- 추가: `runtime_clear` 명령. 기본(ncnn INT8)으로 되돌리고 저장된 런타임 파일을 지운다(`clear_runtime`).
- 변경: OpenVINO 모델을 로드할 때 `worker rear/side: openvino model loaded: <dir> (inference threads 4, hint LATENCY)` 줄을 찍는다. 기존 `ov: inference threads` 줄은 차 로그에서 보이지 않아서 같은 정보를 이 줄에도 넣었다. 두 설정 값은 `kOvInferenceThreads`, `kOvHint` 상수(runtime_detector.h)다.
- 확인 안 됨: 차에서 모델 변경 때 이 줄이 찍히는지, 모델 초기화 설정 동작.
- 0.1.84 추가(OpenVINO 오류 처리, 코드 검토): compile_dir 전체와 detect의 추론 호출을 try/catch로 감쌌다. 잘못된 IR, 읽기 실패, 메모리 부족 등 ov::Exception은 이전에는 워커 스레드에서 잡히지 않아 프로세스가 죽었다(systemd 재시작). 이제는 모델 로드 오류로 돌려 이전 모델을 유지하고, 추론 오류는 로그에 찍고 그 프레임을 검출 없이 넘긴다.
- 메모리 점검: 소유권은 unique_ptr/shared_ptr/ov 객체(RAII)로 관리되고, 모델을 바꿀 때 이전 Impl(Core, CompiledModel, InferRequest)은 교체 시 해제된다. 코드상 누수는 찾지 못했다. 실차에서 연속 모델 교체 후 메모리 사용량을 확인해야 한다.

## 0.1.85: 제어 연결 판정을 시간이 아니라 앱 연결로 바꿈

- 원인: 제어(`set`, `speed`)가 1초 넘게 없으면 `nodata`로 빠졌다. 앱은 값이 바뀔 때만 보내므로 검출 신호가 켜진 채 조용해도 신호가 끊긴 것처럼 보였다(차 트레이스: 워닝 1 뒤 약 7초 `nodata`, 워닝 0).
- 변경: 명령 소켓을 앱 하나가 연결을 유지하며 쓰는 방식으로 바꿨다(`serve_commands`는 EOF까지 줄을 읽는다). 연결이 끝나면 앱이 떠난 것으로 보고 `InputState::set_app_connected(false)`를 호출한다. 그때만 `nodata`, receive 중지.
- 변경: `kStaleS`, `kSpeedStaleS` 삭제. 속도도 앱이 연결된 동안 유지된다(바뀔 때만 전송).
- 변경: `InputState::speed()`의 미사용 인자 `now_s` 삭제(`-Werror` 빌드 오류).
- 확인 안 됨: 차에서 앱 재시작/연결 끊김 시 receive가 멈추고 다시 살아나는지.

## 0.1.86: OpenVINO 추론 스레드 4 -> 8

- 변경: `kOvInferenceThreads` 4 -> 8 (`runtime_detector.h`). 양자화 OV 모델이 차에서 104~125ms였다.
- 주의: 이 Atom은 물리 코어가 4개라 8 스레드는 코어보다 많다. 빨라지지 않을 수 있다.
- 확인 안 됨: 차에서 추론 시간이 줄었는지.

## 0.1.87: OpenVINO 추론 스레드 8 -> 2 (시험)

- 변경: `kOvInferenceThreads` 8 -> 2 (`runtime_detector.h`). 8 스레드가 4코어 Atom에서 더 느린지 보려는 시험이다.
- 확인 안 됨: 차에서 추론 시간(104~125ms 기준)이 어떻게 바뀌었는지.
- 빌드: `tools/rebuild_ov.sh`(예전 바이너리를 지우고 `make target`, 결과 시각을 확인).

## 0.1.88: 빌드 스크립트 추가 (tools/rebuild_ov.sh)

- 추가: `tools/rebuild_ov.sh`. 예전 `build/ov/target/lane-camera-sidecar`를 지우고 `make target`을 돌린 뒤, 새 바이너리가 가장 최근 소스보다 새것인지 확인한다.
- 실행: WSL의 `kit/lane-camera-sidecar`에서 `bash tools/rebuild_ov.sh`.

## 0.1.89: 명령 연결 진단 로그 (journalctl)

- 원인 조사: 앱의 명령 연결이 1초마다 열렸다 바로 닫혔고, 모델(runtime) 명령이 사이드카 처리까지 가지 않았다(차 로그에 `UI: runtime` 없음).
- 추가: `cmd: app connected`, `cmd: line <명령>`, `cmd: app ended: read returned N, errno E (...)`를 stderr(journal)에 출력한다.
- 확인 방법: `journalctl -u lane-camera-sidecar -f | grep cmd:`.

## 0.1.90: 기본값 OV INT8, 스레드 4, 진단 로그 제거

- 변경: 모델 초기화(`runtime_clear`)의 기본 런타임을 ncnn INT8에서 OpenVINO INT8(`ov-int8`)로 바꿨다(`yolo_worker.cpp`).
- 변경: OpenVINO 추론 스레드 2 -> 4 (`kOvInferenceThreads`, `runtime_detector.h`).
- 제거: 0.1.89의 명령 연결 진단 로그(`cmd:`).

## 0.1.91: 패키지 바이너리 교체, 모델 변경 시 상태 줄 갱신

- 변경: 패키지에 들어가는 루트 `lane-camera-sidecar`를 OpenVINO 빌드 결과(`build/ov/target/lane-camera-sidecar`)로 바꿨다. 0.1.90까지는 옛 바이너리가 그대로 배포됐다.
- 변경: 모델, 런타임, 엔진을 바꾸면 상태 줄을 바로 다시 보낸다(`kick_status`).

## 0.1.92: 검출 신호가 꺼지면 디코더를 비운다

- 원인: MSDK 디코더가 디코드 호출 사이에 내보내지 않은 프레임을 `ready` 큐에 쌓아 두고, 신호가 꺼져 입력이 없는 동안 그대로 두었다. 다음 검출 때 옛 프레임이 먼저 나와 분석됐다.
- 변경: 검출 신호가 켜진 상태에서 꺼지면 rear, side 디코더를 `reset()`한다(`yolo_worker.cpp`). 보관 중인 프레임은 버리고, 다음 검출 때 디코더를 다시 시작한다.
- 확인 안 됨: 리셋 뒤 키프레임 전 백로그 프레임에서 `refused`가 잠깐 나오는지.

## 0.1.93: 검출 신호가 꺼지면 드레인 (리셋 대신)

- 변경: 0.1.92의 리셋(세션을 닫고 다시 열기)을 드레인으로 바꿨다. 신호가 꺼질 때 디코더와 VPP에 남은 프레임을 입력 없이 꺼내서 버리고, 세션은 열어 둔다(`msdk_decoder.cpp`, `frame_decoder.h`, `yolo_worker.cpp`).
- 이유: 리셋은 신호가 켜질 때마다 세션을 다시 열어서 추론 지연을 키울 수 있었다.
- 스레드는 4 그대로.
- 확인 안 됨: 드레인 뒤 옛 프레임이 다음 검출에서 빠지는지, 추론 지연이 줄었는지.

## 0.1.94: 분석 쪽이 바뀌면 옛 쪽의 warn을 이어받지 않는다

- 원인: 오른쪽 경보를 끄고 바로 왼쪽을 켜면, 오른쪽의 마지막 warn이 사이드카에서 1초(`kWarnHoldS`) 더 보고되고, 앱 래치(1초)와 겹쳐 최대 2초 울렸다.
- 변경: 분석 쪽(`set`의 side)이 바뀌면 warn 값과 보유 시간을 지운다(`input_state.cpp`).
- 확인 안 됨: 바뀐 직후 옛 쪽의 분석 결과가 수백 ms 늦게 도착하는 경우.

## 0.1.95: 후방 히트박스를 다시 정함

- 변경: 후방 영역(`zone_right`)을 손으로 그린 박스(파란 선)에 맞춘다. 왼쪽(`zone_left`)은 그 박스를 좌우로 뒤집은 값이다. 값은 1280x960 화면 기준 픽셀을 1280, 960으로 나눈 비율이다(`detect_inferencer.h`).
- 확인 안 됨: 차에서 실제 후방 경고가 새 영역에서 맞게 울리는지.

## 0.1.96: 롤링 창 없음, 신호가 켜진 뒤의 영상만 처리

- 변경(정정): `lane_logic.h`와 `pipeline.cpp`의 롤링 창만 없앴습니다. 이 둘은 실행 경로가 아니어서 차의 동작은 바뀌지 않았습니다. 실제 실행 경로는 `yolo_worker.cpp`이며, 이 판의 정정은 0.1.97에 있습니다.
- 변경: 측방 히트존(`side_zone_right`, `side_zone_left`)을 파란 박스에 맞췄습니다. 오른쪽은 그리신 파란 박스 그대로, 왼쪽은 좌우 뒤집은 값(x → 1 − x)입니다. 값은 1920x720 측방 화면의 절반(960x720) 기준 비율입니다.
- 테스트: `logic_test`를 새 동작에 맞췄습니다(롤링 창 대신 쌍별 최신 픽처, 신호 전 픽처 미사용 검사 H 추가). 호스트에서 전체 통과합니다.
- 패키지 바이너리: 루트 `lane-camera-sidecar`를 `build/ov/target/lane-camera-sidecar`(`tools/rebuild_ov.sh`로 만든 OpenVINO 빌드)로 바꿨다. cmp로 같은 파일을 확인했다(0.1.91 규칙).
- 확인 안 됨: 차에서 측방 경고가 새 히트존과 새 입력 방식으로 맞게 울리는지. 신호가 켜진 직후 디코더가 한 장씩 디코딩하는 동작도 클립으로 다시 확인해야 합니다.

## 0.1.97: 실행 경로(yolo_worker)의 백로그와 링 버퍼 제거

- 확인: 실행 경로는 `YoloPairWorker`(`yolo_worker.cpp`)입니다. 0.1.96의 롤링 창 제거는 여기에 적용되지 않았습니다. 로그의 `request on left, backlog 4 sample(s)`는 `kBacklogS = 1.0 s`(쌍마다 5 fps면 4장)의 백로그였습니다.
- 변경: `kBacklogS`와 `kRingS`, 링 버퍼 `ring_`을 없앴습니다. 분석 요청이 켜지면(또는 쪽이 바뀌면) 그 시점부터 들어오는 샘플만 `pending_`에 넣습니다. 요청 전 샘플은 쓰지 않습니다.
- 변경: 요청 로그를 `request on left, from now on (no backlog)`로 바꿨습니다. `apply_request`에서 쓰지 않는 `now` 인자를 뺐습니다.
- 검사: `yolo_worker.cpp`와 `detect_inferencer.cpp`를 `-std=c++14 -Wall -Wextra -Werror`로 컴파일했습니다. `make host`와 `logic_test`도 통과합니다.
- 확인 안 됨: 차에서 신호 직후 첫 경고까지 걸리는 시간(백로그가 없어져서 늦어질 수 있음), 그리고 새 바이너리로 실제 경고가 맞게 나오는지.
- 0.1.97 로그 정리(같은 판): 50 샘플마다 찍던 `timing` 줄(디코드·추론 평균과 최댓값, GPU가 그림을 준 횟수, GPU가 그림을 못 준 이유, 그림 없는 이유)을 뺐습니다. `kStatEvery`와 그 집계 변수도 없앴습니다. `--bench-live`는 그대로입니다.

## 0.1.99

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.1.100

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.1.103: OpenVINO 모델 캐시를 RAM(/run, tmpfs)에 둔다

- 추가: `src/ov_detector.cpp`의 `ov_cache_dir()`. `/run/lane-camera-sidecar/ov_cache`가 없으면 만들고, `compile_model` 설정에 `CACHE_DIR`로 넘긴다. 모델 로드와 재로드(다른 모델로 바꿀 때)가 같은 캐시를 쓴다.
- 이유: 캐시를 SSD에 두면 IO 문제가 있다. RAM에 두면 재시작과 재로드 때 컴파일 시간만 줄어든다(프레임당 추론 시간은 그대로).
- 실패: `/run`에 만들 수 없으면 캐시 없이 컴파일하고 `ov: no model cache (...)`를 stderr에 남긴다.
- 참고: 0.1.102는 커밋 전 버전이라 이번 커밋에 함께 들어갑니다.
- 확인 안 됨: 차에 `/run`이 쓰기 가능한 tmpfs인지(systemd 기본값)와 서비스 사용자가 `/run`에 쓸 수 있는지, 두 번째 로드가 실제로 빨라지는지(컴파일 시간). 이 소스는 OpenVINO 2022.3 빌드 환경(Docker)에서만 컴파일된다. 이번에는 컴파일하지 않았다.

## 0.1.101

- `lane-camera-sidecar.service`에 `TimeoutStopSec=3`을 넣었습니다. 전원 관리 워치독이 3초 안에 멈추지 않는 서비스를 절전 실패로 보기 때문입니다.
- 확인 안 됨: 차에서 절전 진입이 성공하는지.

## 0.1.104: 0.1.103 OpenVINO 캐시 변경을 바이너리로 배포

- 배경: 0.1.103(모델 캐시를 `/run`에 둠)은 소스만 커밋되고 패키지 바이너리는 12월 11일 빌드 그대로였다. 바이너리를 다시 만들어야 차에 반영된다.
- 한 일: `tools/rebuild_ov.sh`로 `build/ov/target/lane-camera-sidecar`를 새로 빌드(ABI 검사 통과, 소스보다 새것 확인)하고, 패키지 루트 `lane-camera-sidecar`에 복사했다(`cmp`로 같은 파일 확인).
- 버전: 바이너리가 바뀌었으므로 MGU Store가 새 버전으로 인식하도록 `component.json`을 0.1.104로 올렸다. 소스 변경은 없다.
- 확인된 것: 빌드 성공, ABI 검사 통과, 패키지 루트와 빌드 결과가 같은 파일.
- 확인 안 된 것: 차에서 설치 후 `/run` 캐시 동작(`df /run`, 로그의 `ov: no model cache` 여부).

## 0.1.105: 결과 큐 대기를 1초로 (깨어나는 횟수 줄이기)

- 바꾼 것: `main.cpp`의 결과 큐 대기 상한을 200ms에서 1000ms로 늘렸습니다. 결과가 들어오면 여전히 바로 깨어납니다. 상한은 결과가 없을 때만 의미가 있습니다.
- 아직 바꾸지 않은 것: 상태 알림 대기(200ms, `StatusNotifier`)와 워커 대기(20ms).
- 확인 안 됨: 이 소스로 만든 바이너리를 차에 올린 뒤의 동작. 바이너리는 아직 다시 만들지 않았습니다(AGENTS.md 규칙: `tools/rebuild_ov.sh`, 복사, `cmp`).

## 0.1.106: 상태는 메인 화면이 보일 때만 계산한다

- 바꾼 것: 앱이 보내는 `ui 1`/`ui 0`을 받아 `InputState`에 저장합니다. 화면이 보이면 상태 알림 대기는 1초 상한으로 깨어나 계산하고, 숨겨져 있으면 시간 제한 없이 기다리며 kick이 와도 계산하지 않습니다. 화면이 다시 보이면 `ui 1`이 바로 상태 계산을 부릅니다.
- 바꾼 것: 상태 알림 대기가 200ms에서 화면이 보일 때 1초, 숨겨졌을 때는 kick만으로 깨어나도록 바뀌었습니다.
- 주의: 상태 줄은 앱이 화면을 보고 있을 때만 나옵니다. 상태 요청(`log`나 상태 소켓 질의)은 그대로 동작합니다.
- 아직 안 한 것: 워커 대기(20ms)는 그대로입니다.
- 확인 안 됨: 바이너리를 다시 만들어 차에서 화면을 숨기고 보였을 때 상태가 즉시 맞는지, 카메라가 끊겼을 때 1초 안에 `lost`로 바뀌는지.

## 0.1.107: 워커 대기를 시간 제한 없이 (깨우는 신호로만)

- 바꾼 것: 워커 루프의 20ms 대기를 없앴습니다. 워커는 샘플이 도착할 때(`push`), 요청·모델·앱 연결이 바뀔 때(`wake()`)에만 깨어납니다.
- 깨우는 지점 세 곳(`main.cpp`): (1) "set" 명령의 `input.update` 뒤, (2) 앱 연결 훅의 `set_app_connected` 뒤, (3) "model", "runtime", "runtime_clear", "engine" 명령 뒤.
- 플래그(`wake_`)는 루프 맨 위에서 상태를 읽기 전에 지웁니다. 읽는 도중에 온 깨우기는 다음 바퀴에서 보입니다.
- 판정 로직은 그대로입니다. 달라지는 것은 요청을 알아채는 시간(최대 20ms → 즉시)과 요청이 켜지는 순간의 20ms 창에 든 샘플 몇 개입니다.
- 확인 안 됨: 차에서 수신을 켜고 끄기, 앱 종료 후 재연결, 모델 전환 뒤에 추론이 바로 시작되는지. 바이너리는 아직 다시 만들지 않았습니다.

