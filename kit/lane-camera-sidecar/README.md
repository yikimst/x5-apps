# lane-camera-sidecar

네이티브 도구(tool) 컴포넌트입니다. 드라이브 레코더의 카메라 프레임(RAM, H.264)을 읽어
차량 측방 존재 여부를 판정하고, 결과를 로컬 소켓으로 내보냅니다. 화면은 그리지 않습니다.
화면은 별도 앱 `lane_change_alert`(JS)가 맡습니다.

## 현재 상태 (component.json 0.1.6, 2026-12-05 기준)

- 명령 소켓, 상태 소켓, AVB 카메라 입력(RTP/H.264 복원과 픽처 분할), ffmpeg 소프트웨어 디코드, 파이프라인, 후방 구역 판정 코드가 있습니다.
- 감지 런타임(ONNX Runtime, ncnn)은 PC에서 검증 중이며, 차에서 실행한 적은 없습니다.
- 0.1.10: 카메라 → 파이프라인 → 감지기 → 상태 줄까지 하나의 바이너리로 연결했습니다(아래 '통합 (0.1.10)').
- 호스트 빌드(`make host`)와 소켓 응답은 확인했습니다.
- 차량 빌드(`make target`)는 waze-on-cluster와 같은 Ubuntu 18.04 빌드 이미지
  (gcc 7.5, glibc 2.27)에서 돌고, 그 뒤 `tools/check_unit_abi.py`로 차에서 실행
  가능한지 검사합니다. 검사는 인터프리터 경로(`/lib/ld-linux-x86-64.so.2`),
  GLIBC 2.27, GLIBCXX 3.4.24, CXXABI 1.3.11 이하를 봅니다.
- 호스트 빌드 결과(22.04, glibc 2.34 심볼과 `/lib64` 인터프리터)는 검사에서 실패합니다.
  이것이 22.04에서 직접 빌드하면 안 되는 이유입니다.
- `make target`은 WSL Ubuntu 22.04에 Docker가 있어야 합니다. 이미지 빌드 자체는
  아직 실행해 보지 않았습니다.
- systemd 유닛의 사용자/그룹(hmi_5000)과 소켓 권한(tm_oap_app)은 차에서 확인하지 않았습니다.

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
- 결정: ffmpeg 소프트웨어 디코드를 씁니다(`FfH264Decoder`, thread_count 1, LOW_DELAY, SHOW_ALL). 실제 스트림 기준 약 16.8 ms/장으로 측정했지만 측정 환경 기록이 없고, 차에서는 아직 측정하지 않았습니다.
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
