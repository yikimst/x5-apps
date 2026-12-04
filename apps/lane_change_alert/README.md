# Lane Change Alert (`lane_change_alert`) 0.1.65 - 진단용

차선 변경 경고 기능을 만들기 위한 진단 앱입니다. 차의 신호를 구독해 화면과 로그로 보여 주고, 주행 데이터를 파일로 남깁니다. `traffic_guidance`와 분리해 둔 이유는 이 앱의 오류가 내비게이션을 멈추지 않게 하기 위해서입니다.

## 차량 전제

- 2020 X5 (G05), iDrive 7 (MGU18).
- 드라이빙 어시스턴스 플러스 없음, 주차 보조 플러스 있음.
- 그래서 사각지대와 차선 변경 경고를 만드는 차량 쪽 신호(레이더 기반)는 이 차에서 나오지 않는 것으로 판단했습니다. 0.1.65에서 해당 구독을 모두 뺐습니다.

## 화면 (탭)

1. **Status**: 신호 구독 상태, 차선 경계와 차선 변경 정보 수신 횟수, 테스트 경고음 요청 결과, 차 경고음 상태.
2. **Log**: 지금 구독 중인 신호의 DG 줄만 표시합니다. 구독이 해제되었거나 기록하지 않는 신호(`lanesDet`, `bounds`)는 빠집니다.
3. **Live Lane**: LanesDetection(자차, 좌, 우 차선)과 LaneBoundaries의 전방 경계 값을 디코딩해 보여 줍니다.
4. **Lane Warning**: 방향지시등이 켜진 쪽을 보여 줍니다. 측면 객체 입력이 없으므로 "no side object data"만 표시하고, 경고나 정상 판정은 하지 않습니다.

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
- Lane Warning 페이지는 측면 객체 입력이 없어서 경고 판정을 하지 않습니다.
- DG 줄의 긴 페이로드는 앱 로그에서 600자에서 잘립니다.

## 빌드와 설치

`idrive7-apps` 저장소에서 `python3 kit/tools/build.py lane_change_alert`로 빌드합니다. 버전은 `app.json`의 0.1.65입니다. 설치 후에는 Status 화면에서 구독 상태를 먼저 확인합니다.

## 다음 단계 (검토 중)

이 차에는 사각지대 센서가 없으므로, 측면 차량 감지는 카메라 영상으로 해야 합니다. 검토 중인 경로는 다음과 같습니다.

- 카메라 영상은 `oap-driverecorder-next` 앱의 녹화 수신기(`mgu-driverec-rx`)가 AVB 역할 `media_transport.avb_streaming.1`에서 받습니다. 전체 카메라 뷰(7)는 2x2 모자이크이고, 좌측 카메라는 레이아웃 5, 우측은 6입니다.
- 이 앱이 쓰는 `my-dr-daemon`은 사용하지 않습니다.
- 사이드카(네이티브)로 같은 역할에 두 번째 수신자를 붙일 수 있는지 먼저 확인합니다. `mgu-driverec-rx`에는 `--role`, `--dir`, `--ram-mb` 옵션이 있습니다.
- 디코딩과 크롭, 축소는 Intel MSDK VPP에 맡기고, 추론은 CPU에서 INT8 경량 모델로 1~2스레드만 씁니다.
- 디코딩, 변환, 추론 시간, 렌더러 fps, 녹화 수신기 상태를 함께 측정합니다.

이 기능은 양산 안전 기능이 아니므로 진단과 보조 용도로만 쓰고, 누락 비율은 실제 주행 데이터로 측정해야 합니다.
