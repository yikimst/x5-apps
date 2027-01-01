# BMW iDrive 7 (MGU) Real-Time Traffic & ETA Overlay (`traffic_guidance`)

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

BMW MGU(iDrive 7) 순정 내비게이션의 목적지·경로 안내 기능을 그대로 유지하면서, **외부 교통 API(TomTom Routing API)의 실시간 교통 상황(정체 구간 폴리라인, 사고/통제 이벤트)과 실시간 도착예상시간(ETA)**을 차량 화면에 표시하는 OAP(Online Application Platform) 커스텀 애플리케이션 프로젝트입니다.

---

## 1. 한눈에 보는 전체 동작 흐름 (End-to-End 시나리오)

운전자가 평소처럼 BMW 순정 내비게이션에서 목적지만 설정하면, 이후 모든 과정은 백그라운드에서 자동으로 동작합니다.

1. **목적지 설정 (운전자 ➔ 순정 내비게이션):**
   * 운전자가 차량 순정 내비게이션에서 목적지를 검색하고 경로 안내를 시작합니다.
2. **목적지·현재위치 수신 (순정 내비게이션 ➔ 커스텀 OAP 앱):**
   * 순정 내비게이션이 `vsomeip` 버스로 송출하는 **목적지 위경도 좌표**와 **현재 차량 GPS 위치**를 커스텀 OAP 앱이 `ctx.signals.watch`로 구독해 받아옵니다.
3. **실시간 라우팅·교통·ETA 계산 (커스텀 OAP 앱 ➔ 외부 교통 API):**
   * 커스텀 앱이 받아온 출발지·목적지 좌표를 외부 API(TomTom Routing API)로 전송하여 **실시간 교통량이 반영된 경로 선(Polyline)**, **사고/통제 정보**, **정확한 도착예상시간(ETA)**을 계산받습니다.
4. **화면에 다시 전달 (커스텀 OAP 앱 ➔ 순정 지도 & 앱 UI):**
   * **순정 지도 위 직접 렌더링:** 받아온 구간별 정체 좌표(빨강/노랑/초록)를 KML 파일로 생성해 순정 내비게이션(`MapKMLContent`)에 전달(`ctx.signals.call`)하면, **BMW 순정 3D/2D 지도 도로 위에 교통 상황이 직접 그려집니다.**
   * **도착예상시간(ETA) 표시:** 외부 API가 계산한 정확한 도착 시각, 총 소요 시간, 지연 시간을 앱의 `1600x520` 고해상도 캔버스 화면에 띄워줍니다.

---

## 2. 아키텍처 결정 배경 및 기술 검증 요약

초기 PoC 단계에서 검토했던 방식들의 시스템 제약을 검증한 결과, 최종 아키텍처를 확정했습니다.

### ❌ 폐기된 접근 방식과 사유
1. **`TrafficWidget` (`0xfb26`) 직접 Offer 방식**
   * `vsomeip_security.json` 정책(`"check_credentials": "true"`)에 의해 `uid: 0` (`root`)의 모든 SOME/IP 요청/Offer가 커널 소켓 단에서 차단됨.
   * 내비게이션 UID(`6000`대)로 전환하더라도 순정 내비게이션 데몬(`NVNavigation`)이 이미 `(0xfb26, Main_Instance)`를 선점하고 있어 `vsomeipd` 중복 등록이 불가함.
   * 순정 내비게이션 데몬을 중지(`stop`)하면 지도 렌더링 및 경로 계산 자체가 중단됨.
2. **SOME/IP 프록시 / `LD_PRELOAD` 후킹 방식**
   * 시스템 무결성 및 SMACK 보안 정책 충돌 위험이 크고 안정성이 떨어져 배제함.
3. **`RemoteHmi` 기반 스플릿 스크린(Split Screen) 위젯**
   * iDrive 7의 `RemoteHmi` 프로토콜은 전체 화면(Full-screen) 앱 및 메뉴 진입점(`EntryPoint`)만 지원하며, 우측 1/3 고정 네이티브 스플릿 스크린 위젯 영역은 지원하지 않음.

### ✅ 확정된 최종 아키텍처: `idrive7-apps` 킷 기반 `MapKMLContent` + `Canvas UI`

| 구분 | 이전 시도 (`TrafficWidget` Offer) | 현재 확정 (`MapKMLContent` Method Call) |
| :--- | :--- | :--- |
| **통신 방향** | **서버(Provider) 역할:** 서비스 등록 후 UI 구독 대기 | **클라이언트(Consumer) 역할:** 순정 내비 데몬이 열어둔 API에 데이터 전달 |
| **주입 방식** | `vsomeip` 이벤트(`fire`) 송출 | `vsomeip` RPC 메서드 호출 (`shareKMLContent`) |
| **충돌 여부** | 순정 내비 데몬 선점으로 **충돌/무시됨** | 순정 내비 데몬의 공식 외부 입력 창구이므로 **충돌 0%** |
| **권한(`vsomeip_security`)** | `uid: 0` (`root`) 차단됨 | `oap-mainapp` 런타임 계정으로 실행되므로 **정식 허용됨** |

---

## 3. 시스템 데이터 파이프라인

```text
[1. 순정 내비게이션 (NVNavigation)]
     │  운전자가 순정 내비에서 목적지 설정 및 경로 안내 시작
     ▼
[2. SOME/IP 구독 (idrive7-apps / ctx.signals.watch)]
     ├─ Guidance (Service ID: 64282, Main_Instance)
     │    └─ finalDestinationInfo (목적지 위경도, 순정 ETA) / guidanceState
     ├─ Positioning (Service ID: 64268, Main_Instance)
     │    └─ currentLocation (현재 차량 GPS 위경도, Heading)
     └─ Routing (Service ID: 64266, Main_Instance) [선택]
          └─ exportActiveRoute() -> routeExported 브로드캐스트 (순정 경로 좌표열)
     ▼
[3. 외부 교통 API 브릿지 모듈 (TomTom Routing API)]
     │  출발지(현재 위치) + 목적지(및 경유지) 좌표로 외부 API(TomTom) 호출
     │  응답 파싱: ① 구간별 혼잡도 좌표(Polyline)  ② 사고/통제 정보  ③ 실시간 ETA
     ▼
[4. 차량 화면 출력 (2-Track)]
     ├─ [순정 메인 지도] MapKMLContent (Service ID: 64277, Main_Instance)
     │    └─ 동적 KML 파일(/tmp/traffic_overlay.kml) 생성 -> shareKMLContent() 호출
     │       (순정 지도 위에 정체 구간 색상 선 및 사고 아이콘 직접 오버레이)
     └─ [OAP 앱 화면] idrive7-renderd Canvas (1600x520)
          └─ 외부 API 기준 실시간 도착예상시간(ETA), 총 소요시간, 전방 정체 요약 표시
```

---

## 4. 프로젝트 폴더 구조 및 빌드/테스트 환경 (`idrive7-apps`)

### 디렉터리 구조
`C:\Projects\idrive7\idrive7-apps\apps\traffic_guidance\` 아래에 다음 3개 파일로 구성합니다.

```text
idrive7-apps/
├── kit/                      # MGU SDK 래퍼, Canvas UI, 게이지, 테마, 빌드 도구
│   ├── mgu.js                # mgu.run({ start(ctx) { ... } }) 엔트리 런타임
│   ├── gauges.js             # MGU 순정 스타일 패널/프레임 컴포넌트
│   └── tools/
│       ├── build.py          # OAP 설치용 .tgz 패키지 빌더
│       └── emu.js            # PC 로컬 데모/에뮬레이터 실행기
└── apps/
    └── traffic_guidance/     # 신규 개발 앱 디렉터리
        ├── app.json          # 앱 메타데이터, signals 권한 선언, 화면/설정 정의
        ├── main.js           # SOME/IP 구독, 외부 API 호출, KML 생성, Canvas 렌더링
        └── icon.png          # iDrive 메뉴 아이콘
```

### 로컬 빌드 및 에뮬레이터 실행 명령어
```bash
# 1. 배포용 .tgz 패키지 빌드 (manifest.json 및 프록시 권한 자동 생성)
python3 kit/tools/build.py traffic_guidance

# 2. PC 로컬 에뮬레이터 실행 (UI 레이아웃 및 데모 데이터 검증)
node kit/tools/emu.js traffic_guidance
```

### 차량 SSH 접속 및 런타임 제약사항
* **차량 SSH 접속:**
  ```bash
  ssh -o StrictHostKeyChecking=no -i "C:\Projects\idrive7\MGU-SSH-windows\MGU-SSH\data\enrollments\5UXCR4C03L9C37394\id_rsa" root@169.254.169.47
  ```
* **원격 런타임:** Node.js `v8.16.2` (Optional Chaining `?.`, Nullish Coalescing `??` 등 최신 문법 사용 금지)
* **폰트 제약:** 차량 내장 폰트 아틀라스에 한글 글리프가 없으므로, HMI 화면 텍스트는 영문/숫자/기호(`ASCII`)로 출력해야 `"?"` 깨짐을 방지할 수 있음.

---

## 5. `app.json` 내 `signals` 권한 및 인터페이스 명세

`oap-mainapp/manifest.json`에 정식 허용되어 있으므로 `app.json`의 `"signals"`에 아래와 같이 선언하여 사용합니다. (기본 인스턴스가 `"1"`이므로 내비게이션 서비스는 반드시 `"_instances": "Main_Instance"`를 명시해야 합니다.)

| 인터페이스명 | `_instances` | 용도 및 선언 항목 (`app.json`) |
| :--- | :--- | :--- |
| `de.bmw.infotainment.navigation.guiding.Guidance` | `"Main_Instance"` | • `"finalDestinationInfo": "rs"` (목적지 위경도, 순정 ETA)<br>• `"nextDestinationInfo": "rs"` (다음 경유지)<br>• `"guidanceState": "rs"` (경로 안내 활성 여부)<br>• `"travelledDistance": "rs"`, `"travelledTime": "rs"` |
| `de.bmw.infotainment.navigation.positioning.Positioning` | `"Main_Instance"` | • `"currentLocation": "rs"` (현재 차량 GPS 위경도, Heading) |
| `de.bmw.infotainment.navigation.routing.Routing` | `"Main_Instance"` | • `"currentTrips": "rs"`<br>• `"_methods": ["exportActiveRoute"]`<br>• `"_broadcasts": ["routeExported"]` |
| `de.bmw.infotainment.navigation.mapkmlcontent.MapKMLContent` | `"Main_Instance"` | • `"_methods": ["shareKMLContent", "revokeKMLContent", "setKMLContentVisibility", "setKMLContentRenderLayer", "setKMLContentVisibleScales"]` |
| `de.bmw.infotainment.telematic.dumm.DUMM` | `"1"` | • `"_methods": ["sendHTTPRequest"]` (차량 내 네트워크 HTTP 요청 필요 시) |

---

## 6. 단계별 구현 로드맵

### Phase 1: `traffic_guidance` 앱 뼈대 구축 및 에뮬레이터 검증
- [ ] `apps/traffic_guidance/app.json` 작성 (내비게이션 `signals` 권한 및 데모 모드 설정 포함)
- [ ] `apps/traffic_guidance/main.js` 초기 UI(`1600x520` Canvas: ETA, 소요 시간, 정체 요약 패널) 작성
- [ ] `node kit/tools/emu.js traffic_guidance` 및 `python3 kit/tools/build.py traffic_guidance` 빌드 확인

### Phase 2: 순정 내비게이션 데이터 구독 연동 (`ctx.signals.watch`)
- [ ] `Guidance` (`Main_Instance`) 구독으로 `guidanceState`, `finalDestinationInfo` 추출 및 로그 검증
- [ ] `Positioning` (`Main_Instance`) 구독으로 `currentLocation` 추출 및 로그 검증
- [ ] 차량 실제 배포 후 목적지 설정 시 출발지·목적지 좌표 수신 확인

### Phase 3: 순정 지도 KML 오버레이 검증 (`MapKMLContent`)
- [ ] 경로 좌표를 색상별(정체: 빨강, 서행: 노랑, 원활: 초록) `<LineString>`으로 변환하는 KML 생성기 구현
- [ ] `sig.call(mapKmlProxy, 'shareKMLContent', ...)` 및 `setKMLContentVisibility` 호출
- [ ] 차량 순정 내비게이션 지도 화면 위에 폴리라인이 정상 렌더링되는지 확인 및 갱신(`revokeKMLContent` -> `shareKMLContent`) 주기 최적화

### Phase 4: 외부 교통 API 연동 및 ETA UI 완성
- [ ] 외부 교통 API(TomTom Routing API) 호출 및 응답 파싱 모듈 구현 (Node v8 호환)
- [ ] API 실시간 경로/혼잡도 좌표를 KML 오버레이에 실시간 반영
- [ ] 앱 메인 화면에 외부 API 기준 실시간 도착예상시간(ETA), 잔여 시간, 지연 시간 바인딩 및 실주행 테스트

---

## 7. 화면 표시 중복 처리 (지도 경로선 / ETA 위치)

시스템은 충돌하지 않지만, 운전자가 화면을 볼 때 두 가지 시각적 차이가 생길 수 있습니다. 아래는 각각의 대응 방향입니다.

### 7-1. 지도 위 경로선 중복 (순정 경로선 vs 교통 KML 선)

* **현상:** 순정 내비게이션이 안내 중인 경로선(파랑/청록) 위에 `MapKMLContent`로 띄운 빨강/노랑/초록 교통선이 올라갑니다.
* **기본 대응:** 출발지·목적지가 같으면 대부분의 도로가 겹치므로, KML 선 두께(`width`)를 순정 경로선과 비슷하거나 약간 넓게(예: 6~8) 잡고, `setKMLContentRenderLayer`로 순정 경로선보다 위 레이어에 배치합니다. 그러면 순정 경로선 위를 실시간 교통 색상 선이 덮어쓰는 형태가 됩니다.
* **우회 경로 대응:** 외부 API가 순정 내비와 다른 도로(골목길 등)를 추천해 두 선이 갈라진다면, `Routing.importRouteWaypoints`로 순정 경로의 경유지를 외부 API 경로와 맞추는 방법이 있습니다.
  * 주의: 이 방법은 운전자가 보는 순정 경로 자체를 바꿉니다. 안내 중인 경로가 바뀌는 것이므로 기본값으로 두지 않고, 설정(옵션)으로 명시적으로 켜도록 합니다. 경로가 바뀌었을 때 되돌리는 절차(원래 경유지 저장, `exportActiveRoute`로 보관)도 함께 구현해야 합니다.
  * 구현 전에 실차에서 `importRouteWaypoints` 호출 시 안내가 재계산되는지, 기존 목적지/경유지가 어떻게 남는지 확인이 필요합니다.

### 7-2. ETA 표시 위치 분리 (순정 ETA vs 실시간 API ETA)

* **현상:** 순정 내비게이션 하단 상태바에는 순정이 계산한 ETA가 표시되고, `traffic_guidance` 앱 화면에는 외부 API가 계산한 ETA가 표시됩니다. 두 숫자가 다를 수 있습니다.
* **대응:** 순정 하단 ETA 영역은 앱이 바꿀 수 없으므로, 앱 화면에서 두 값을 나란히 보여줍니다.
  * 예: `순정 ETA 14:32 | 실시간 ETA 14:44 (+12분 지연)`
  * 순정 ETA는 Guidance 구독(Phase 2)의 `finalDestinationInfo`에서, 실시간 ETA는 외부 API 응답(Phase 4)에서 가져옵니다.
  * 차이가 임계값(예: 3분) 이상이면 강조 색으로 표시하고, 그 이하이면 한 줄로 간단히 표시합니다.
* **확인할 점:** 순정 ETA가 Guidance 신호에서 실제로 어떤 필드로 들어오는지(시각 또는 잔여 시간) Phase 2 로그에서 확인한 뒤 계산 방식을 확정합니다.

### 7-3. 반영할 작업 항목

- [ ] Phase 3: `setKMLContentRenderLayer` 값과 KML `width`를 실차에서 조정 (순정 경로선 위에 교통선이 보이는지 확인)
- [ ] Phase 3: 우회 경로 발생 시 나타나는 현상을 로그로 기록 (두 선이 갈라지는 구간 비율)
- [ ] Phase 2: Guidance 신호에서 순정 ETA 계산에 쓸 필드 확정
- [ ] Phase 4: 화면에 "순정 ETA / 실시간 ETA / 지연" 비교 행 추가, 임계값 설정 항목 추가
- [ ] 보류: `Routing.importRouteWaypoints` 기반 경로 일치 기능 (옵션, 기본 꺼짐, 실차 검증 후 결정)

---

## 8. 교통 API 전환 (Google -> TomTom) 및 경로 이탈 시 재호출

### 8-1. 교통 API 제공자 변경

* **결정:** 외부 교통 API는 **TomTom Routing API**를 사용합니다. Google Routes API 계획은 폐기합니다.
* **Google 키 처리:** 이미 발급한 Google API 키는 채팅에 노출되었으므로 삭제합니다. 앱에 넣지 않습니다.
* **TomTom 키 발급 (개요):**
  1. developer.tomtom.com에서 계정을 만들고 로그인합니다.
  2. 대시보드에서 API 키를 발급받습니다.
  3. 키를 채팅에 붙여넣지 않고, 차량 앱 설정 파일에만 넣습니다.
  4. 요금 계산기로 월 호출량을 추정하고, 예산 알림과 호출 상한을 설정합니다.
* **요청 방식 (확인 필요):** TomTom 문서에는 두 가지 엔드포인트가 있습니다. 구현 전에 PC에서 한 번씩 호출해 응답 구조를 확인합니다.
  * 기존 Routing API (v1): `GET https://api.tomtom.com/routing/1/calculateRoute/{출발lat,lon}:{도착lat,lon}/json?key=...&traffic=true&routeType=fastest`
    * 응답: `routes[0].summary`의 `travelTimeInSeconds`(실시간 교통 반영 소요 시간), `trafficDelayInSeconds`(지연), `lengthInMeters`(거리). 경로 좌표는 `routes[0].legs[].points[]`의 `latitude`/`longitude`.
  * 최신 Orbis Routing API (v3): `POST https://api.tomtom.com/maps/orbis/routing/routes/calculate` (헤더 `TomTom-Api-Key`).
  * 1차 구현은 응답이 명확한 v1로 하고, 계정에서 v1이 막히면 v3로 바꿉니다.
* **Phase 4 변경점:** 파싱 대상은 TomTom 응답입니다. 좌표 배열을 그대로 쓰므로 Google처럼 polyline 디코딩이 필요 없습니다. 교통 지연은 `trafficDelayInSeconds`로 얻습니다.
* **차량 호출:** 차량에서는 `DUMM.sendHTTPRequest`로 TomTom에 요청합니다. GET 요청이라 헤더와 본문 제약이 적지만, 차량에서 실제로 응답을 받을 수 있는지 먼저 확인해야 합니다.

### 8-2. 경로 이탈 감지 후 재호출 (호출 횟수 절감)

* **문제:** 30초마다 무조건 API를 부르면 호출이 많고 비용이 듭니다.
* **방식:** 처음 받은 경로 폴리라인(좌표열)을 기준으로, 내 GPS 위치가 경로에서 일정 거리 이상 벗어났을 때만 재탐색 API를 호출합니다.
  * 이탈 기준: 기본 **50 m**. 설정으로 조정할 수 있게 합니다.
  * 거리 계산: 현재 위치에서 경로의 각 선분까지 최단 거리를 구합니다(위경도를 미터로 근사). 차량에서 계산하므로 API 호출이 없습니다.
  * 노이즈 보호: GPS가 한 번 튀었다고 바로 재탐색하지 않도록, **연속 3회** 이탈이 확인되어야 재호출합니다. 재호출 사이에는 **최소 60초** 간격을 둡니다.
* **예상 효과:** 정상 주행 중에는 재호출이 거의 없습니다. 30초 고정 호출 대비 호출 수를 크게 줄일 수 있습니다. 호출 횟수는 실제 주행 로그로 측정해서 확인합니다.

### 8-3. 주의: 이탈이 없어도 교통 정보는 바뀝니다

이탈 기반 재호출만 쓰면 **같은 경로 위에서 정체가 생기거나 풀리는 것을 반영하지 못합니다.** 따라서 다음을 함께 둡니다.

* **주기 갱신 (느린 주기):** 이탈과 무관하게 **5분마다** 같은 경로의 소요 시간만 다시 조회합니다(좌표는 처음 경로 그대로). 30초 대비 호출은 훨씬 적습니다. 주기는 설정으로 둡니다.
* **이탈 시 재탐색:** 위 8-2 방식으로 새 경로를 받고, 그 경로를 기준선으로 바꿉니다.
* 주기 갱신 간격과 이탈 기준은 실제 호출량과 화면 반응을 보고 조정합니다.

### 8-4. 반영할 작업 항목

- [ ] Google 키 삭제 (구글 콘솔에서 키 삭제 또는 제한)
- [ ] TomTom 계정과 API 키 발급, 예산 알림 설정
- [ ] PC에서 v1 calculateRoute 호출로 응답 구조 확인 (`summary`, `legs[].points`)
- [ ] 차량에서 DUMM으로 TomTom 호출 가능 여부 확인
- [ ] 이탈 감지 함수 구현 (선분까지 거리, 연속 3회, 최소 60초 간격) 및 테스트
- [ ] 주기 갱신(5분) + 이탈 재탐색 구현, 실제 호출 횟수 로그로 측정
- [ ] 7-1 경로선 KML에 TomTom 좌표열 연결

### 8-5. 구현 현황 (0.3.0)

- [x] `route.js`: TomTom v1 응답 파서(`parseRoute`). 소요 시간, 지연 시간, 거리, 전체 좌표, 기준선 좌표(연결 구간 제외)를 읽습니다.
- [x] `route.js`: 이탈 거리 계산(`distanceToPolylineM`)과 재탐색 판단(`Deviation`: 50 m, 연속 3회, 최소 60초 간격).
- [x] 테스트 데이터: 실제 TomTom 응답 두 개(샌프란시스코, 베를린 예제)를 `tests/fixtures`에 저장.
- [x] 단위: 마일(`MILE_US`) 변환 추가, 앱 설정 "Distance unit"(mi 기본, km 선택) 추가.
- [x] `tomtom.js`: 요청 URL 생성(키는 로그에서 가림), DUMM `sendHTTPRequest`로 GET 요청, 응답 코드와 본문 검사.
- [x] `traffic.js`: 경로 컨트롤러. 목적지가 바뀌면 요청, 이탈 시 재탐색, 5분마다 갱신, 실패 시 마지막 경로 유지와 30초 백오프.
- [x] KML: 경로를 `/tmp/traffic_guidance_route.kml`에 쓰고 `MapKMLContent.shareKMLContent`로 공유, 이전 핸들은 `revokeKMLContent`로 해제. 색은 지연 비율로 정합니다(5 % 미만 녹색, 15 % 미만 노랑, 그 이상 빨강).
- [x] 화면: 경로가 있으면 TomTom 값(소요·지연·거리)으로 LIVE 표시, 하단에 순정 ETA를 함께 표시(7-2).
- [x] 키 위치: 앱 데이터 폴더의 `tomtom.key` 파일. 패키지에는 넣지 않습니다. 키가 없으면 호출하지 않습니다.
- [ ] 차량 검증 필요: DUMM 요청이 실제로 응답을 돌려주는지, `appName` 값, KML 공유 응답 형식(`kmlContentHandles`), `/tmp` 파일 접근.
- [ ] 응답 본문은 약 64 KB까지만 받을 수 있습니다. 매우 긴 경로는 잘려서 실패하므로 차량에서 길이를 확인해야 합니다.
- [ ] 구간별 색(TomTom 교통 구간 정보) 적용: 지금은 경로 전체를 한 색으로 그립니다.
- [ ] 서울 좌표 응답 문제: 캘리포니아 기준으로는 정상이라 보류합니다.

테스트 위치: `idrive7-apps/tests/traffic_guidance/` (route, kml, traffic 세 개) (앱 패키지에 들어가지 않도록 앱 폴더 밖에 둡니다). 실행: `node tests/traffic_guidance/route.test.js`, `node tests/traffic_guidance/kml.test.js`, `node tests/traffic_guidance/traffic.test.js` (idrive7-apps 폴더에서)

---

## 9. 자동 실행, 유휴 모드, 상태 화면 (0.5.0 ~ 0.6.3 반영)

### 9-1. 자동 실행
* `app.json`에 `"autostart": true`를 넣어 차량 부팅 시 자동으로 실행됩니다. 빌드 도구가 패키지의 시작 방식을 `autostart`로 바꿉니다.
* 차량 검증 필요: 재부팅 후 화면을 열지 않은 상태에서 `start()`가 실행되고 로그에 `app started`가 남는지 확인합니다.

### 9-2. 유휴 모드 (목적지 없을 때 자원 최소화)
* 항상 켜 두는 것은 Guidance 신호 구독 하나뿐입니다. 안내 상태가 바뀔 때만 값이 오므로 부하가 작습니다.
* 안내가 시작되면 Positioning 구독을 켜고 경로를 관리합니다. 안내가 끝나면 Positioning 구독을 끄고, 경로를 해제하며, KML 핸들을 revoke합니다.
* 주기 확인은 10초마다 한 번(`syncMode`)이며, TomTom 호출은 안내 중에만 합니다.
* 화면은 보일 때만 그립니다(`ctx.loop`). 목적지가 없으면 5초마다, 목적지가 설정되면 1초마다 다시 그립니다(0.6.0).

### 9-3. 화면 페이지
* `BTN_PAGE` / `BTN_PREV`로 세 페이지를 넘깁니다.
  * ROUTE: 경로와 ETA. 기존과 같습니다.
  * STATUS: 앱 실행 시간, 안내 상태, 위치 수신 상태, 목적지, 키 파일 유무와 키 파일을 넣을 경로(폴더 존재 여부, 폴더 안의 파일 목록), 경로 요약, 다음 갱신까지 남은 시간, API 호출 수(전체/이번 목적지), 성공·실패 수, 마지막 호출 시각과 결과, 마지막 오류와 HTTP 코드, 호출 이유, KML 공유 성공·실패, 목적지 시작 시각.
  * LOG: 최근 14개 이벤트(안내 상태, 목적지, 경로 요청/성공/실패, KML, 위치 on/off).
* `BTN_ACTION`: ROUTE 페이지에서는 데모 전환, 다른 페이지에서는 지금 TomTom에 경로를 요청합니다(실패 후 30초 백오프 중에는 강제 갱신도 요청하지 않습니다, 0.6.0).

### 9-4. 차량에서 확인할 것
* 재부팅 후 자동 실행과 `app started` 로그
* STATUS의 "Key file"이 present인지 (앱 데이터 폴더의 `tomtom.key`), 하단에 표시되는 경로가 실제 설치 위치와 같은지
* 호출 한 번 후 Results, Last call, KML 카운터가 올라가는지
* 안내 종료 후 Position이 off가 되고 호출이 멈추는지

### 9-5. 테스트
* `node tests/traffic_guidance/traffic_status.test.js`: 호출 수 집계, 실패 기록, KML 실패 시 경로 유지, 새 목적지 시 탭 카운터 초기화, 해제 후 호출 없음, 이벤트 상한.

### 9-6. 0.6.0 ~ 0.6.3 반영 사항
* 화면 갱신: 목적지가 없으면 5초, 있으면 1초마다 그립니다(9-2).
* KML 핸들: 차량이 `revokeKMLContent`를 거절하면 핸들을 버리지 않고 보관했다가 다음 갱신 때 다시 해제합니다(최대 200개). 경로를 해제하는 중에 올라온 KML도 바로 해제합니다.
* 위치 구독: 구독이 응답하기 전에 끄거나 다시 켠 경우, 이전 구독은 응답이 오는 즉시 해제합니다.
* 이탈 거리 계산: 경로를 받을 때 평면 좌표로 한 번 변환해 두고 위치 수신마다 그 값을 씁니다(`projectPolyline`, `distanceToProjectedM`). 기존 방식과의 차이는 5 mm 이내로 수동 비교했습니다. 자동 테스트에는 아직 넣지 않았습니다.
* 강제 갱신(`BTN_ACTION`): 백오프를 무시하던 문제를 고쳤습니다. 화면 문구와 동작이 같아졌습니다.
* 응답 검사: 요약 정보가 없거나 좌표가 비어 있는 응답은 실패로 처리합니다(화면에 NaN이 나오지 않도록).
* STATUS 하단: 키 파일을 넣을 경로(앱 데이터 폴더의 `tomtom.key` 전체 경로), 폴더 존재 여부, 폴더 안의 파일 목록을 표시합니다(0.6.1). 폴더가 없으면 경로 줄이 빨간색입니다. 폴더의 쓰기 가능 여부는 표시하지 않습니다(0.6.2).
* STATUS 행 간격을 44px로 줄여 하단 경로 줄과 겹치지 않게 했습니다(0.6.2).
* 앱 시작 시 키 상태와 경로를 로그 한 줄로 남깁니다(0.6.1).
* 키 파일은 요청 직전마다 읽고 캐시하지 않습니다. 없거나 비어 있으면 요청하지 않으며, 이벤트 로그에 `no TomTom key (tomtom.key missing or empty): no request` 줄을 한 번만 남깁니다(0.6.3). 이때 호출·실패 횟수는 올라가지 않습니다.
* 측면 경고(차선 변경) 음은 이 앱에 넣지 않고 별도 앱 `lane_change_alert`(0.1.0, 진단 단계)로 분리했습니다. 그 앱이 멈춰도 내비와 교통 경로에는 영향이 없도록 하기 위해서입니다.
* 설정 라벨: "Keep last data for"를 "Mark data stale after"(min)로 바꿨습니다(0.6.4).
* STALE 표시: 설정 시간을 넘긴 것만으로는 띄우지 않습니다. TomTom 경로에서는 설정 시간을 넘고 마지막 요청이 실패했을 때만 STALE을 띄웁니다(0.6.5). 정기 갱신이 정상이면 5분 주기 사이에 STALE이 뜨지 않습니다.
* ETA 카운트다운(0.6.6): 받은 소요 시간에서 받은 뒤 경과한 시간을 뺀 값을 화면에 보입니다. TomTom 경로와 BMW 경로 모두 적용됩니다. 도착 시각은 지금 시각에 남은 시간을 더해 계산합니다.
* 네비로 ETA를 보내지 않습니다. 네비에는 KML 경로선만 전달합니다. 화면의 ETA는 우리가 계산해 보여 주는 값입니다.
* 경유지 전달(0.6.7): 순정 네비의 `Guidance.allDestinationsInfo`(읽기 전용)에서 아직 남은 경유지를 받아 TomTom 요청에 중간 지점으로 넣습니다. 순서는 `stopOverNumber`를 따르고, 최종 목적지와 같은 좌표는 뺍니다. 한 요청에 넣는 경유지는 TomTom Calculate Route의 중간 경유지 한도인 150개까지입니다(0.6.9).
* 경유지가 바뀌면(순정 네비가 경유지를 지나 목록이 줄어들면) 경로를 다시 받습니다. 출발지는 그대로 현재 GPS 위치입니다.
* 확인할 점: `allDestinationsInfo`에 최종 목적지가 들어 있는지, `stopOverNumber`의 기준이 무엇인지 앱 로그의 `allDestinationsInfo` 줄로 확인합니다.
* 좌표 검사(0.6.8): 경유지는 `position`의 `coordinatesValid`가 false이면 빼고, 목적지도 그 값이 false이면 요청하지 않습니다.
* 경유지 좌표는 WGS84 도 단위 실수(`latitude`, `longitude`)로, GPS와 같은 좌표계입니다.
* 주의: 경유지가 많으면 URL이 길어지고 응답 본문도 커집니다. 차의 DUMM 응답 본문은 약 64 KB까지만 받을 수 있으므로, 긴 경로는 잘려서 실패할 수 있습니다("answer is not JSON"으로 기록됨). 차에서 실제 경로 길이와 응답 크기를 확인해야 합니다.
* ETA 라벨(지도)(0.6.10): KML에 경로 끝 지점의 Placemark를 하나 더 넣어 "ETA N min"을 표시합니다. 이름이 글자로 보이도록 아이콘은 숨깁니다(scale 0). 글자 크기 1.4, 흰색입니다.
* 라벨은 분이 바뀔 때만 KML을 다시 공유합니다(약 1분에 한 번, `refreshLabel`). 위치 요청과는 별개입니다.
* 확인할 점: 차의 MapKMLContent가 Placemark 이름을 지도에 글자로 그리는지, 아이콘 숨김이 적용되는지 차에서 확인해야 합니다.
* 설정 "TomTom route on map"(0.6.11): off이면 TomTom 호출, KML 공유, 위치 구독을 모두 하지 않습니다. 이미 올라간 KML 핸들은 해제합니다. 이때 네비의 경로선과 BMW 신호 기반 ETA는 그대로 동작합니다. 설정을 바꾸면 바로 반영됩니다. 자동 실행 자체는 그대로입니다.
* 구간 유지(0.6.12): TomTom 응답의 `legs`(경유지 사이 구간)를 구간별 점과 합계로 나눠 보관합니다. 순정 네비가 경유지를 지나 목록이 한 개 줄면 TomTom을 다시 부르지 않고 첫 구간을 뺍니다. 남은 구간은 모두 그리고, 첫 구간은 차 위치에서 가장 가까운 점부터 그립니다. 구간 합계로 ETA를 다시 맞추고 기준 시각을 지금으로 옮깁니다.
* ETA 공개(0.6.13): 현재 ETA(분), 교통 지연(분), 가장 심한 혼잡 단계, 출처(BMW/TomTom)를 `/tmp/traffic_guidance_eta.json`에 씁니다. 값이 바뀔 때와 60초마다 다시 씁니다. 계기판 앱 `cluster_eta`가 이 파일을 읽어 계기판 오른쪽 상단 영역(x 460, y 120, 400×200)에 ETA를 그립니다. 목적지가 없으면 `active: false`를 씁니다.
* 데모/실제 전환(0.6.14): 기본은 실제 경로입니다. 데모 버튼을 누르면 데모 1 → 데모 2 → 데모 3 → 실제 경로 순서로 바뀝니다(버튼 이름: 데모 → 다음 데모 → 실제 경로로). 실제 경로가 없으면 "목적지 없음" 안내를 보입니다. 페이지 탭(ROUTE, STATUS, LOG)은 차량 헤더에 표시되며 누르면 페이지가 바뀝니다. 데모 중에는 헤더에 DEMO 표시가 뜹니다.
* 제목 위치(0.6.15): 화면 제목과 구분선을 조금 아래로 내렸습니다(차량 헤더 아래 여백을 에뮬레이터와 맞춤).
* 시간대(0.6.17): 차량의 지역 시간(Harman AutoTime `current`, 서머타임 포함)으로 UTC와의 차이를 계산합니다. 값을 읽지 못하면 설정 "Time offset (used if the car clock is unavailable)"을 씁니다. STATUS의 Clock 줄에 어느 쪽인지 표시합니다. 계기판 앱 `cluster_eta`도 같은 값을 씁니다(`/tmp/traffic_guidance_eta.json`의 tzOffsetH).
* 확인할 점: TomTom 응답의 각 구간에 `summary`가 있는지 차에서 확인해야 합니다. 없으면 한 구간으로 취급하며, 그때는 경유지를 지나도 목록을 다시 받습니다. 그 경우 구간 경계가 없어 지나간 구간이 지도에 남을 수 있습니다.
* 인터넷(0.6.22): `app.json`에 `"internet": true`를 넣어 패키지에 `mguInternet: true`가 들어갑니다. 차의 Store에서 mgu-uplink가 설치되고 온라인이면, 설치 도구가 이 앱을 uplink의 허용 목록(`apps.d`)에 넣어 TomTom 요청이 휴대폰 핫스팟 등 uplink 경로로 나갑니다. 빌드 스크립트 `kit/tools/build.py`는 `internet`이 true인 앱에 `mguInternet`을 넣습니다.
* 테스트 결과 표시(0.6.23): DUMM 테스트와 HTTPS 테스트의 시작·결과 줄을 앱 로그(QR log)와 LOG 페이지 모두에 남깁니다. 두 설정은 스위치가 켜졌다가 바로 꺼지므로, 결과는 LOG 페이지에서 바로 볼 수 있습니다.
* HTTPS 테스트의 DNS(0.6.24): 차의 기본 리졸버는 인터넷에 닿지 않아 `getaddrinfo` 오류가 납니다. 테스트는 uplink 임대 정보(앱 데이터 폴더의 `uplink.json`, 없으면 `/run/mgu-uplink/lease.json`)의 `dns` 서버로 이름을 풀고, 그 주소로 HTTPS 요청을 보냅니다. 임대 정보가 없으면 요청하지 않고 LOG에 그렇게 남깁니다.
* TomTom 경로를 DUMM에서 HTTPS(uplink)로 바꿨습니다(0.6.25). 요청은 앱이 직접 보내며, DNS는 uplink 임대 정보의 서버로 풉니다. 앱이 uplink에 허용되어 있어야 하고 차가 온라인이어야 합니다. 응답 형식은 기존 DUMM 응답과 같게 맞춰 `tomtom.js`와 테스트는 그대로입니다. DUMM 테스트 스위치는 진단용으로 남겼습니다.
* HTTPS 요청 수정(0.6.26): 차의 Node는 `https.get(url, 옵션, 콜백)` 형식을 받지 않아 `"listner" argument must be a function` 오류가 났습니다. 옵션을 한 객체로 넘기도록 고쳤습니다.
* 수정(0.6.28): TomTom 요청 함수의 인자 순서를 고쳐 `Cannot read property 'url' of undefined` 오류를 없앴습니다. DUMM 테스트 설정은 뺐습니다. HTTPS 테스트는 uplink DNS로 `http 200`을 확인했습니다(0.6.27).
* 홈 화면 위젯(0.6.33): 순정 네비 지도 옆에 놓는 위젯을 추가했습니다(384×256, 헤드 유닛이 2배로 확대). 경로의 ETA, 도착 시각, 각 경유지까지의 시간과 교통 지연(색)을 보여 줍니다. 경유지 정보는 TomTom 경로에서만 나오고, BMW 경로만 있을 때는 제목만 보입니다. 위젯 목록에서 홈 화면에 직접 추가해야 합니다.
* 빌드: 0.6.33, `dist/traffic_guidance@0.6.33.mgu`. 배포 시 이전 0.5.0~0.6.21 파일을 이 파일로 교체합니다.
* 위젯 목록 표시(0.6.34): 위젯에 경로 위 사고(TomTom Traffic Incident Details v5)를 최대 3개 보여 줍니다. 차 위치 뒤의 사고는 뺍니다. 사고 가져오기 상태는 `incState`로 표시합니다.
* 위젯 글자(0.6.35~0.6.36): 열 위치 조정, 독일어 움라우트를 `ue`/`ae`/`oe`/`ss`로 바꿔 글꼴에서 `?`가 나오지 않게 했습니다.
* 상태 화면(0.6.36): 시간대 행을 추가했고 아래 줄은 키 파일 위치 한 줄만 둡니다.
* EVENTS 탭(0.6.37): 위젯을 탭하면 EVENTS 탭이 열리고, 차 앞의 전체 사고 목록을 보여 줍니다. 손가락으로 끌거나 `Scroll down` 버튼으로 내릴 수 있고, 끝에서는 맨 위로 돌아갑니다. 탭 순서는 ROUTE, STATUS, LOG, EVENTS입니다.
* 턴바이턴 안내(0.6.38): TomTom 경로 요청에 `instructionsType=text&language=en-GB`를 넣어 `guidance.instructions`를 받습니다. 차선 변경이나 재탐색으로 경로를 새로 받으면 안내도 새로 받습니다. ROUTE 탭 하단에 다음 두 안내를 거리와 함께 보여 줍니다(`Next:`, `Then:`). 안내 문구는 `message`를 씁니다(`combinedMessage`는 쓰지 않음). 남은 거리는 차 위치를 경로에 붙여 계산하므로 오차가 조금 있을 수 있습니다. BMW 경로만 있을 때는 나오지 않습니다.
* 턴바이턴 위젯(0.6.39): 위젯 상단 ETA 줄 아래에 다음 안내(`Next 거리  문구`)를 한 줄 넣었습니다. 사고 목록은 조금 아래로 내렸습니다. 안내 문구의 움라우트는 글꼴에 맞게 바꿉니다. 빌드: 0.6.39, `dist/traffic_guidance@0.6.39.mgu`.
* 위젯 글씨와 위치(0.6.40): 차에서 위쪽 글이 흐려지고 거리 숫자가 오른쪽에서 잘려서, 글씨를 줄이고 안전 영역(상하 10%, 좌우 9%) 안으로 옮겼습니다. 거리는 오른쪽 정렬입니다. 빌드: 0.6.40, `dist/traffic_guidance@0.6.40.mgu`.
* 위젯 위아래 흐림(0.6.41): 홈 화면 위젯은 그림의 위쪽과 아래쪽 가장자리를 흐리게 처리합니다. 0.6.40에서 ETA 줄이 그 흐림 구역 안에 있었습니다. 내용을 위 y 약 55 이상, 아래 y 약 215 이하 안으로 옮겼습니다(live_data 위젯 기준 참고). 빌드: 0.6.41, `dist/traffic_guidance@0.6.41.mgu`. 차에서 흐림이 없어졌는지는 아직 확인하지 않았습니다.
* ETA 파일(0.6.42): 클러스터로 보내는 ETA는 TomTom 경로에서만 만듭니다. TomTom이 꺼져 있거나 경로를 받지 못하면 `active: false`로 씁니다. BMW 내비 데이터는 클러스터로 보내지 않습니다. 빌드: 0.6.42, `dist/traffic_guidance@0.6.42.mgu`.
* 도착 전 실시간 갱신(0.6.43): 도착 5분 전에 TomTom을 한 번 더 부르고, 3분 전에 한 번 더 부릅니다. 그 사이에는 5분 주기 갱신을 하지 않습니다. 각 호출은 한 번만 하고, 실패하면 다음 주기에 다시 시도합니다. 새 목적지를 정하면 다시 셉니다. 빌드: 0.6.43, `dist/traffic_guidance@0.6.43.mgu`.
* 빌드: 0.6.38, `dist/traffic_guidance@0.6.38.mgu`. 차량에서 안내 문구가 실제로 나오는지는 아직 확인하지 않았습니다.
* 아직 차량에서 확인하지 않은 항목: 화면 갱신 부하(`loop ... ms per frame` 로그), 메모리 상태, KML 핸들 해제 로그(`KML revoke failed, ... kept for retry`), 사고 목록과 턴바이턴 안내.


* 턴 목록과 턴 지남 갱신(0.6.78): `GuidanceEventList.queryContent`를 1초마다 불러 차 앞 첫 턴의 `uid`를 봅니다(Redline의 `navlog.js`와 같은 호출). 첫 턴의 `uid`가 바뀌면 차 위치에서 목적지와 경유지로 TomTom 경로를 다시 받습니다(20초 간격 제한). 그 결과 턴바이턴과 예상 시간이 현재 위치 기준으로 갱신됩니다. 클러스터 ETA 박스에는 턴 줄을 넣지 않습니다(0.1.48).
* 아직 차량에서 확인하지 않은 항목: 첫 턴의 `uid`가 실제로 턴을 지날 때 바뀌는지, 지나고 난 턴이 목록에 잠깐 남는지(로그 `turn passed: next turn A -> B`로 확인), 턴 목록 응답 형식이 `uid`를 어디에 두는지.

## 0.6.90

- 공용 런타임 변경(0.6.89 등)을 되돌렸습니다. 내용은 0.6.88과 같고, 스토어가 이미 올라간 버전을 업그레이드로 받도록 버전만 올렸습니다.

## 0.6.91

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.6.92

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.6.93

- 페이지 탭을 헤더에서 빼고, 앱 영역 왼쪽의 세로 메뉴(Summary, Routes, Events, Status, Log)로 옮겼습니다. 맨 위는 HU 기본 타이틀과 알람이 나오도록 비웁니다. 메뉴 위치(x 70, y 62, 167 x 393)는 mgu-store 메뉴의 비율(2880x960 설계 기준 x 126, y 114, 300 x 726)을 1600x520 앱 영역에 맞춘 값입니다.
- 페이지 내용은 메뉴 오른쪽(x 250 .. 1576)에 맞춰 가로로 줄였습니다(`mapX`, `SX`). 글자 크기는 그대로입니다.
- 메뉴 줄을 누르면 그 페이지로 가도록 `tabRects`를 채웁니다(헤더 탭과 같은 방식).
- 확인 안 됨: 차 화면에서 메뉴 위치와 HU 타이틀·알람과의 간격, 가로 축소 후 글자가 카드 밖으로 나오는지, 메뉴 터치가 실제로 페이지를 바꾸는지. 에뮬레이터/차에서 확인이 필요합니다.

## 0.6.94

- 버전을 올렸습니다. 코드 변경은 없습니다. 미리보기(`kit/tools/preview.js`)로 왼쪽 메뉴와 Summary, Status 페이지 배치를 확인했습니다.
- 확인 안 됨: 차 GPU 렌더러에서의 모습, HU 타이틀·알람과의 간격, 메뉴 터치로 페이지가 바뀌는지.

## 0.6.95

- MAIN 화면에 `"embed": true`를 넣었습니다(gpu-port 브랜치). 킷 빌드는 iDrive 7의 MAIN 상태를 `LT_State_A4A_WelcomeApp` 위젯으로 만들고, 런타임은 `RenderClient`를 `mode: 'embed'`로 엽니다. 렌더러가 embed를 제공하지 않으면 기존 layer 배치로 동작합니다.
- 킷 변경: `kit/tools/build.py`(embed 위젯), `kit/runtime/display.js`(mode 전달), `kit/runtime/renderd.js`(X_MODE 2, 제공 여부 확인 후 전환).
- 확인 안 됨: 차에서 embed가 제공되는지, HMI 페이지 안에서 배치와 터치가 맞는지, 메뉴와 페이지 위치. 빌드 결과만 확인했습니다(ID7에만 위젯 적용, ID8에는 없음).

## 0.6.96

- 메뉴 위치를 고쳤습니다. 캔버스는 화면 x 124에서 시작하므로(`kit/runtime/display.js`의 `HMI7.img`), 메뉴를 캔버스 x 70에 두면 HMI 홈·뒤로 열 오른쪽으로 70px 밀려 보였습니다. 메뉴는 캔버스 x 0, 폭 150으로 옮기고, 페이지 내용은 x 170부터 시작합니다.
- 확인 안 됨: 메뉴 터치(탭)가 에뮬레이터에서 동작하는지. 0.6.95에서 메뉴 줄을 직접 눌러도 페이지가 바뀌지 않았고, 원인은 아직 찾지 못했습니다.

## 0.6.97

- 세팅을 세로 메뉴의 마지막 줄(Summary, Routes, Events, Status, Log 아래)로 옮겼습니다. 누르면 HMI의 SETTINGS 화면(`ui.open('SETTINGS')`)이 열립니다. 헤더 탭은 이미 없고, 이제 메뉴 줄이 페이지 탭을 대신합니다.
- 확인 안 됨: 차에서 SETTINGS 화면이 열리는지, 메뉴 6줄의 간격과 글자 크기, 메뉴 터치.

## 0.6.98

- 바꾼 것: 앱 코드는 그대로입니다. 0.6.97 커밋(`ba0386a`)에 함께 들어간 킷 변경의 버전을 올립니다. `kit/runtime/renderd.js`(embed 배치 옵트인: X_MODE 2, 렌더러가 embed를 제공할 때만), `kit/runtime/display.js`(화면의 `embed` 값을 렌더러 모드로 넘김), `kit/tools/build.py`(MAIN 화면이 `embed`이면 ID7 위젯 `LT_State_A4A_WelcomeApp`), `kit/store-gpu/`(mgu-store의 GPL-3.0 소스 복사와 traffic용 RHMI 생성기).
- 이유: 킷 변경이 버전 없이 들어갔습니다. 차에서 업데이트가 뜨려면 앱 버전이 올라가 있어야 합니다.
- 확인 안 됨(차에서 해야 함): embed 배치가 실제 차의 렌더러에서 켜지는지, 메뉴 터치와 휠 조작.

## 0.6.99

- 바꾼 것: MAIN 화면의 제목을 비웠습니다(`app.json` `title: ""`). 순정 HU 타이틀이 보이도록 하기 위해서입니다. 상단 SETTINGS 버튼(`BTN_SETTINGS`)을 뺐습니다. 설정은 왼쪽 세로 메뉴의 마지막 행입니다(0.6.97). `main.js`의 헤더 주석을 맞췄습니다.
- 이유: 사용자가 상단의 "Traffic ETA" 제목과 SETTINGS 버튼이 없어야 한다고 여러 번 요청했습니다. 두 항목은 `kit/tools/build.py`의 Laptimer 타이틀바와 바 버튼에서 그려졌습니다.
- 확인 안 됨(차에서 해야 함): 레이어 배치에서는 킷 화면이 전체 화면을 덮기 때문에 순정 타이틀이 가려집니다. 타이틀이 보이려면 embed 배치가 필요합니다.

## 0.6.100

- 바꾼 것: 실험 준비입니다. `kit/tools/build.py`에 화면 옵션 `embed_host`를 추가했습니다. `"embed_host": "<이름>"`이 있는 canvas 화면마다 같은 버튼을 가진 embed 캔버스 상태(위젯 `LT_State_A4A_WelcomeApp`)를 하나 더 기술합니다. mgu-store의 호스트 상태(`ST_OnlineApps_Store*Embed*`)와 같은 구조입니다. `apps/traffic_guidance/app.json`의 MAIN 화면에 `"embed_host": "ST_OnlineApps_TrafficEmbed1"`을 넣었습니다.
- 이유: 차에서 embed가 제공되려면 HMI 기술에 호스트 상태가 있어야 합니다(mgu-store의 `store_drawn.js`가 호스트 상태가 있을 때만 embed를 고릅니다).
- 아직 안 한 것: 런타임(`kit/runtime/mgu.js`, `display.js`)은 호스트 상태를 열거나 입력을 옮기지 않습니다. 호스트 상태는 기술에만 들어갑니다. 앱의 표시와 동작은 0.6.99와 같습니다.
- 확인 안 됨(차에서 해야 함): 설치 후 차의 렌더러가 embed를 제공하는지, 순정 HU 타이틀이 보이는지. 에뮬레이터는 embed를 제공하지 않으므로 여기서는 확인할 수 없습니다.
- 되돌리기: `app.json`에서 `embed_host` 줄을 지우면 빌드가 0.6.99와 같아집니다.

## 0.6.101

- 바꾼 것: mgu-store가 차에서 쓰는 방식을 따랐습니다. 렌더러가 embed를 제공하면(X_READY 모드 비트 1) `embed_host` 상태를 그리는 상태로 씁니다. 그 밖에는 0.6.100까지와 같은 layer 배치입니다.
  - `kit/runtime/display.js`: `embedHost`, `embedOn`, `stateName()`, `_embedReady(gpu)`, `_openHost()`. 가시성과 포커스는 `stateName()`(embed면 호스트, 아니면 MAIN)으로 봅니다. 렌더러 준비(`ready`) 때 embed 여부를 정하고, MAIN이 보이면 호스트를 엽니다.
  - `kit/runtime/mgu.js`: 호스트 상태도 가시성과 포커스를 추적합니다. `onClick(name)`은 호스트의 프록시 `EMB_<이름>`에도 같은 동작을 겁니다.
  - `kit/tools/build.py`: 호스트 상태의 버튼 이름은 `EMB_` + 원래 이름입니다(RHMI 컴포넌트 이름은 겹치면 안 됩니다).
- 이유: mgu-store(`kit/store-gpu/src/store_drawn.js` `_ready`, `store.js` `_setupRhmi`)는 렌더러가 embed를 주고 HMI에 호스트 상태가 있으면 embed로, 아니면 layer로 그립니다. 같은 규칙입니다.
- 확인한 것: `node --check`(mgu.js, display.js), 빌드 성공. 에뮬레이터는 embed를 주지 않으므로 layer 경로만 확인됩니다.
- 확인 안 됨(차에서 해야 함): 차의 렌더러가 embed를 주는지, 호스트를 열었을 때 순정 HU 타이틀이 보이는지, 호스트의 프록시 버튼으로 페이지 이동과 휠 조작이 되는지. 로그에서 `display: embed in ST_OnlineApps_TrafficEmbed1` 또는 `display: layer over MAIN`을 찾으면 됩니다.
- 되돌리기: `app.json`에서 `embed_host` 줄을 지우면 embed 경로가 꺼집니다.

## 0.6.102

- 바꾼 것: mgu-store의 휠과 포커스 처리를 따랐습니다(`kit/store-gpu/src/store_drawn.js` `hostFocus`, `proxyFocus`, `proxyPress`, `frontCcu`, `_ccu`, `_dial`, `_tilt`).
  - `kit/runtime/display.js`: 호스트 프록시(`EMB_<이름>`)의 HMI 포커스는 킷의 포커스를 같은 버튼으로 옮깁니다(store `proxyFocus`). 프록시를 누르면 `embedProxies`가 켜지고, 그 뒤로는 FrontCCU 대체 입력이 멈춥니다(store `_proxyInput`). 0.6.101까지 embed일 때도 킷이 컨트롤러를 잡았던 것을 바꿔, embed에서는 전체 화면 배치라도 컨트롤러를 잡지 않습니다(HMI가 쥡니다).
  - `display.frontCcu(s)`: 렌더러에 컨트롤러 게이트가 없고(`info.controller` 없음), embed이고, 호스트가 HMI 포커스를 가졌고, 프록시를 누르지 않았을 때만 다이얼과 틸트가 포커스를 움직입니다. 틸트는 동쪽과 남쪽만 씁니다(북과 서쪽은 HMI가 씁니다, store `FRONT_TILTS`).
  - `kit/runtime/mgu.js`: FrontCCU `statusRotaryEncoderState`를 구독합니다(embed_host가 있을 때만).
  - `app.json`: `signals`에 `de.bmw.infotainment.controlelements.FrontCCU`(`statusRotaryEncoderState`: `rs`)를 추가했습니다.
- 확인한 것: `node --check`(mgu.js, display.js, main.js), 빌드 `dist/traffic_guidance@0.6.102.mgu` 성공. 에뮬레이터 실행은 하지 않았습니다.
- 확인 안 됨(차에서 해야 함): 프록시 포커스 링이 보이는지, 휠 다이얼과 틸트 동작, 프록시 누름으로 페이지가 바뀌는지, FrontCCU 구독이 권한 없이 성공하는지(로그 `FrontCCU subscribed` 또는 `FrontCCU unavailable`).
- 아직 다른 점: mgu-store는 페이지마다 프록시가 여러 개이고 각 페이지 항목이 포커스 순서로 대응합니다. 이 앱은 버튼 3개(다음 페이지, 이전 페이지, 다음 데모)만 프록시로 둡니다. 메뉴 항목 이동은 킷의 기존 포커스 링이 맡습니다.

## 0.6.103

- 변경: embed일 때 킷이 그리던 상단 헤더("Traffic ETA")와 검은 띠를 빼서, HU 기본 제목 줄이 그대로 보이게 했습니다(`kit/runtime/display.js` `_drawChrome`, `this.embedOn`일 때만). 다른 앱과 layer 배치는 바뀌지 않습니다.
- 확인한 것: `node --check`(display.js, main.js).
- 아직 못 한 것: 차량/에뮬레이터에서 embed 영역 크기와 위치는 확인하지 않았습니다. 그림이 전체 화면을 덮는 문제가 남아 있는지 다음 확인이 필요합니다.

## 0.6.104

- 변경: embed일 때 `kit/runtime/display.js` `_claimTabs`가 앱 영역 전체를 claim합니다. 0.6.103까지는 탭이 없으면 빈 claim을 보내서 렌더러가 터치를 앱에 주지 않았습니다. mgu-store는 화면이 보일 때 viewport 전체를 claim합니다(`store_drawn.js`).
- 확인한 것: `node --check`(display.js, main.js).
- 아직 못 한 것: 차에서 터치가 되는지 확인 필요.

## 0.6.105

- 변경: 화면에 `"hide_title": true`가 있으면 킷 헤더에 앱 이름("Traffic ETA")을 그리지 않습니다(`kit/runtime/display.js`). MAIN 화면에 설정했습니다. 0.6.103까지는 제목이 비어 있으면 앱 이름으로 대체되어 제목이 계속 나왔습니다.
- 확인한 것: `node --check`(display.js, main.js), 빌드 `dist/traffic_guidance@0.6.105.mgu`.
- 아직 못 한 것: 차에서 제목이 사라졌는지 확인 필요.

## 0.6.106

- 변경: iDrive 7에서도 렌더러가 알려 준 앱 영역(X_READY의 `gpu.area`, HU 제목 아래)에 그림을 놓습니다(`kit/runtime/display.js` `_place`). 0.6.105까지는 화면 전체에 그려서 HU 제목 줄이 가려졌습니다. mgu-store의 viewport 배치와 같은 방식입니다.
- 확인한 것: `node --check`(display.js, main.js), 빌드 `dist/traffic_guidance@0.6.106.mgu`.
- 아직 못 한 것: 차에서 HU 제목이 보이고 레이아웃이 맞는지 확인 필요.


## 0.6.107

mgu-store 스타일을 적용하기 전(0.6.92) 상태로 되돌렸습니다. `main.js`, `app.json`의 내용은 42ee940~1(0.6.92)과 같고, 공용 `kit/runtime/display.js`, `mgu.js`, `renderd.js`도 42ee940~1 내용으로 되돌렸습니다. 0.6.94 이후 변경(왼쪽 메뉴, embed, 터치 claim, HU 제목 숨김)은 모두 빠집니다. 차에서 터치와 휠이 동작하지 않아 되돌렸습니다. 아직 커밋하지 않았습니다.

## 0.6.108

공용 `kit/runtime/display.js`, `renderd.js`를 4c4f588(0.6.97) 내용으로 맞추고, MAIN 화면의 `embed`를 뺐습니다(layer 배치). `main.js`와 나머지 `app.json`은 0.6.92와 같습니다. lane_change_alert 0.1.135가 같은 런타임과 layer 배치로 차에서 휠과 터치가 되므로 같은 조합으로 맞췄습니다. 아직 커밋하지 않았습니다. 차에서 확인이 필요합니다.

## 0.6.109: 공용 런타임의 car.js: 데모 피드는 데모가 켜졌을 때만 돈다

- 바꾼 것: `kit/runtime/car.js`의 20Hz 데모 피드를 데모가 켜졌을 때만 돌립니다. 꺼져 있으면 1초마다 데모 설정만 확인합니다.
- 영향: 데모가 꺼진 동안 시뮬레이션의 웜업(냉각수, 오일)은 진행되지 않습니다. 데모 화면의 온도 수치에만 해당합니다.
- 확인 안 됨: 차에서 절전 진입을 방해하지 않는지, 데모 켜기/끄기가 그대로 되는지.

## 0.6.110: 설정에 "Enable Traffic Guidance" 스위치 추가

- 바꾼 것: `app.json`에 `trafficEnabled`(on/off) 설정을 넣었습니다. `main.js`에서 off이면 TomTom 호출, 위치 추적, 경로 계산, 턴 목록 조회, 클러스터(ETA) 전송을 모두 하지 않습니다. on이면 기존처럼 동작합니다(내비가 켜져 있을 때만 TomTom 경로를 씁니다).
- 영향: off에서는 `publishEta`가 아무것도 쓰지 않습니다(ETA 파일도, 소켓도). 끄는 순간의 비활성 값 한 번은 0.6.111에서 추가했습니다(아래 절).
- 확인 안 됨: 차에서 설정 화면의 스위치 동작과 끄고 켜기가 그대로 되는지.

## 0.6.111: 끄는 순간 "비활성" 값을 한 번만 보냄

- 바꾼 것: 설정을 off로 바꾸는 순간 `{active: false}` 값을 ETA 파일과 클러스터 소켓에 한 번 씁니다(`offNotice`). 그 뒤로는 off 동안 아무것도 보내지 않습니다. 끄기 전에 떠 있던 클러스터 박스가 그 한 번으로 사라집니다.
- 영향: 그 외 off 동작은 0.6.110과 같습니다(TomTom 호출, 위치, 턴 조회, 주소, 사고 조회 없음).
- 확인 안 됨: 차에서 끄는 순간 박스가 실제로 사라지는지, 다시 켰을 때 정상 값이 오는지.
