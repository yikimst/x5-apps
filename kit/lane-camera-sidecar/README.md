# lane-camera-sidecar

네이티브 도구(tool) 컴포넌트입니다. 드라이브 레코더의 카메라 프레임(RAM, H.264)을 읽어
차량 측방 존재 여부를 판정하고, 결과를 로컬 소켓으로 내보냅니다. 화면은 그리지 않습니다.
화면은 별도 앱 `lane_change_alert`(JS)가 맡습니다.

## 현재 상태 (0.1.0, 골격)

- 소켓 서버만 있습니다. 카메라 입력과 추론은 아직 없습니다.
- 응답은 항상 `state=stub`, 좌/우 값은 `unknown`입니다.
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

현재 `main`은 파이프라인을 아직 연결하지 않아서 `stub` 줄만 보냅니다. 파이프라인 상태를 넣는 작업은 수신부와 함께 진행합니다.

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
- 같은 SEI에 날짜와 시각 값이 들어 있는 것으로 보입니다. 10초 클립에서 21:30:24로 읽혔는데, 파일 이름 21:30:34의 10초 전 구간과 맞습니다(해석 확인 필요).
- 저장 경로는 인코딩을 하지 않고 압축된 패킷을 TS로 묶는 것으로 보입니다(바이너리 문자열 기준).

디코더 인터페이스: `src/frame_decoder.h`의 `FrameDecoder`는 한 프레임(AU)을 받아 NV12를 돌려줍니다. PC 구현은 `tools/decode_test.cpp`의 ffmpeg CLI이고, 차 구현은 MSDK/VA-API로 나중에 씁니다. 호스트 테스트에서 클립의 프레임 101장을 전부 디코드했습니다(`make decode-test`).

중요한 발견: 이 스트림에는 IDR이 없어서 ffmpeg는 기본 설정으로 I 프레임 일부를 키프레임으로 보지 않고 출력하지 않습니다. `-flags2 showall`을 주면 전부 출력됩니다. 차의 MSDK 디코더도 같은 정책을 가질 수 있으니, 차에서 IDR 없이 I 프레임을 전부 출력하는지 반드시 확인해야 합니다.

## 미확인 사항

- 쌍 9와 10이 왼쪽과 오른쪽 중 어디인지 아직 모릅니다. 프레임 이미지로 확인해야 합니다.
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
- 모자이크 한 장(1280x480)에는 카메라 두 대가 좌우로 들어 있습니다. 좌우 쌍(9, 10)이 어느 절반인지 알아야 ROI를 정할 수 있으므로, 좌우 매핑과 함께 결정합니다.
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
- `src/detect_inferencer.cpp`: 가장 최근 사진 한 장의 좌/우 절반에 감지를 돌리고, 박스를 모자이크 좌표로 되돌립니다. 차량 클래스(자전거, 자동차, 오토바이, 버스, 트럭)가 기준 점수 이상이면 경고입니다. 사람은 경고 기준에 넣지 않았습니다.
- `Inferencer::frames_needed()`: 엔진이 필요한 최근 사진 수를 알려 줍니다. 감지 엔진은 1이라서, 파이프라인은 선택된 5장 중 최근 1장만 디코딩합니다.
- 검사: `make detect-test`(기준 텐서는 `build/ref`에 있음 → 이 폴더는 git에 넣지 않음). 결과: 박스 좌표 매핑과 경고 검사 통과.
- 아직 없는 것: 실제 감지 백엔드, 좌우 쌍과 절반의 매핑, 헤드 유닛에서의 시간.

## 도구

- `make host`: 사이드카 호스트 빌드
- `make target`: 차용 빌드(Ubuntu 18.04 Docker 이미지) 후 ABI 검사
- `make tool`: 클립 분석 도구 `clip_inspect`(PC 전용). 사용법: `./build/host/clip_inspect FILE.ts [--every N] [--dump DIR]`
- `make logic-test`: 트리거 로직의 시나리오 테스트(PC 전용)
- `make decode-test`: 덤프된 프레임을 호스트 디코더로 디코드하는 테스트(PC 전용, ffmpeg 필요)

## 다음 단계

1. PC에서 쌍 9와 10의 좌우 매핑 확인(프레임 이미지)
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
