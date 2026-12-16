# RideAni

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

## 현재 상태

- 버전 0.1.6. 한국어 빌드 전용(Language 설정 없음). 데몬은 `kit/rideani-d`, 설치 전 `kit/runtime/touchpad.js`와 `kit/runtime/i18n.js`가 필요합니다.
- 0.1.3: 옛 0.1.2 패키지가 `./kit/touchpad`를 찾지 못해 시작하지 못하던 문제를 고쳤습니다. 버전을 올린 것은 스토어가 업데이트를 건너뛰지 않게 하기 위해서입니다.
- 0.1.4: 왼쪽 메뉴(레일)에 Settings를 Now playing 아래에 추가해 별도 설정 화면(SETTINGS)을 엽니다. 상단 헤더(제목과 탭)를 없애고 RideTube처럼 화면 전체를 씁니다. MAIN 메뉴의 설정 목록은 이 화면으로 옮겼습니다.
- 0.1.5: Settings(왼쪽 메뉴)에서 AniDownloader 서버 주소와 토큰을 입력합니다. 화면 키보드로 주소, 다음에 토큰을 받아 데몬(`library_settings`)에 저장합니다. 토큰은 데몬만 보관하고 앱에 돌아오지 않습니다. 나머지 설정 목록은 다시 MAIN 메뉴에 붙였습니다(0.1.4의 SETTINGS 화면 분리는 되돌림).
- 0.1.6: 설정을 키트의 설정 목록(listSheet, 차의 Settings 시트와 같은 목록)으로 옮겼습니다. 왼쪽 메뉴 Settings를 누르면 이 목록이 열리고, 맨 아래 'AniDownloader server' 행에서 주소와 토큰을 입력합니다. 현재 주소는 행의 값으로 보입니다. MAIN 메뉴의 HMI 설정 목록은 뺐습니다.

## 0.1.7

- 키트 런타임을 RideTube의 것으로 맞췄습니다(display, canvas, gauges, mgu, record, renderd, sheet, signals, qr, fonts, parked 등 공용 파일, 새로 loop, life, toucharea). 앱 코드는 그대로이고 빌드 확인만 했습니다.

## 0.1.8

- RideTube의 키트 런타임(전체 화면 레이아웃 포함)을 `apps/rideani/runtime/`에 두고, 이 앱만 그 파일로 빌드합니다. 공용 `kit/runtime`은 되돌렸습니다(다른 앱 영향 없음).
- `kit/tools/build.py`: 앱 폴더에 `runtime/`이 있으면 그 파일들을 공용 런타임 위에 덮어씁니다(없는 앱은 그대로).
- 0.1.7의 공용 런타임 교체는 Traffic ETA(cluster_eta)를 빈 화면으로 만들어 되돌렸습니다.

## 0.1.9

- Settings: 키트 설정 목록을 열 수 없으면 주소·토큰 입력(스피커)으로 바로 들어갑니다. 목록은 전체 화면 렌더러가 켜진 때만 뜹니다.
- MAIN 메뉴에 HMI 설정 목록을 다시 붙였습니다(화질, 자막 차단, 배터리 등).
- 추가 행(AniDownloader server)이 안 보이던 원인: RideTube의 sheet.js에는 추가 행(opts.extra) 기능이 없었습니다. x5의 sheet.js(추가 행 지원)를 이 앱의 runtime/에만 넣었습니다.

## 런타임은 공용 kit/runtime과 다릅니다 (필독)

- 이 앱은 `runtime/` 폴더를 가지고 있고, `kit/tools/build.py`가 이 폴더의 파일을 공용 `kit/runtime` 위에 덮어써서 빌드합니다. 다른 앱에는 영향이 없습니다.
- `runtime/`은 RideTube의 키트 런타임입니다. 전체 화면 레이아웃(`display.js`, `canvas.js`, `loop.js`, `life.js`, `toucharea.js`)과 `gauges.js`, `mgu.js`, `record.js`, `renderd.js`, `signals.js`, `qr.js`, `fonts.js`, `parked.js`, `themes.js`, `touchpad.js`, `i18n.js`, `locale.json`, `credits.js`, `hmi-text.js`가 들어 있습니다.
- 예외: `sheet.js`는 x5의 것입니다. RideTube 것에는 추가 행(`opts.extra`)이 없어서 AniDownloader 서버 행이 안 보였기 때문입니다.
- 공용 `kit/runtime`을 바꿔도 이 앱은 바뀌지 않습니다. 반대로 이 앱의 `runtime/`을 바꾸면 이 앱만 바뀝니다. 공용 런타임을 교체하면 다른 앱(Traffic ETA 등)이 깨졌던 적이 있으니, 공용 쪽 변경은 앱별로 따로 확인하세요.
- 런타임 파일을 고칠 때도 이 README의 버전 규칙을 따릅니다.

## 0.1.10

- MAIN 메뉴(HMI 메뉴)에 'AniDownloader server' 버튼을 검색 아래에 추가했습니다. 주소·토큰 입력은 검색과 같은 HMI 메뉴 경로에서 열려서 가상 키보드가 뜹니다(RideTube 검색과 같은 방식). 설정 시트의 행도 그대로 둡니다.

## 0.1.11

- 왼쪽 메뉴 Settings는 검색 페이지를 엽니다(RideTube 검색과 같은 캔버스 페이지). 페이지의 'AniDownloader server' 타일을 누르면 주소, 다음에 토큰을 가상 키보드로 입력합니다. 다이얼 입력을 피하려고 캔버스 페이지 타일에서 엽니다.

## 0.1.12

- 검색 페이지(Settings)에 'Settings' 타일을 추가했습니다. 누르면 키트 설정 목록(화질, 자막 차단, 배터리 등 전부, 맨 아래에 AniDownloader server 행)이 열립니다.

## 0.1.13

- 주소·토큰 저장이 거절되면 설정 행에 데몬의 이유를 보여 줍니다(예: 'server: https only'). 데몬은 https 주소만 받고, 토큰은 공백 없는 한 줄이어야 합니다.

## 0.1.14

- 주소에 스킴(https://)이 없으면 앱이 https://를 붙입니다. 예: plx.idevglobal.biz → https://plx.idevglobal.biz

## 0.1.15

- 이 페이지(Settings)에서 'Type a search'와 'Menu' 타일을 뺐습니다. 검색은 HMI 메뉴의 검색 버튼으로 합니다. 남은 타일: AniDownloader server, Settings, 최근 검색.

## 0.1.16: 서버 주소/토큰 입력 제거 (내장값 사용)

- 변경: 설정의 "AniDownloader server" 행, MAIN의 `BTN_SERVER`, 검색 페이지의 서버 타일을 없앴습니다. 주소와 토큰은 데몬(`rideani-d` 0.1.5)에 내장돼 있습니다.
- 설정 목록은 kit 설정 목록만 남습니다.
- 버전: `app.json`을 0.1.16으로 올렸습니다.
- 확인 안 됨: 차에서 설정 화면과 서버 연결.

## 0.1.17: 세팅을 누르면 설정 화면을 바로 연다

- 변경: 왼쪽 메뉴의 세팅은 타일 페이지 대신 설정 목록(`openSettings`)을 바로 엽니다.
- 버전: `app.json`을 0.1.17로 올렸습니다.
- 확인 안 됨: 차에서 세팅 화면이 바로 뜨는지.

## 0.1.18: 진단 (에피소드 제목이 안 보이는 원인 찾기)

- 증상: 라이브러리 에피소드의 한글 제목이 빈칸으로 보입니다. RideTube의 한글 영상 제목은 정상입니다. 서버 응답과 데몬 디코딩은 UTF-8입니다.
- 변경: 에피소드 타일 위에 노란 진단 문구(`DBG len= c0= lines= w=`)를 찍습니다. 제목 길이, 첫 글자 코드, 줄 수, 폭을 보여 줍니다.
- 주의: 진단이 끝나면 이 줄을 지웁니다. 커밋 전 임시 코드입니다.
- 확인 안 됨: 차에서 진단 문구의 값.

## 0.1.19: 한글 제목이 빈칸인 원인 수정 (빌드 언어)

- 원인: 진단(0.1.18)에서 제목 길이와 첫 글자는 맞았지만 폭이 거의 0이었습니다. 빌드 기본 언어가 `en`이라 한글 아틀라스(`korean.json`)가 패키지에 없었습니다.
- 변경: `kit/tools/build.py`에 앱별 기본 언어(`APP_LANGUAGE`)를 두고, RideAni는 `ko`로 빌드합니다. 0.1.18의 진단 문구는 지웠습니다.
- 확인 안 됨: 스토어 재설치 후 한글 제목이 보이는지.

## 0.1.20: 0.1.19 설치 실패 후 다시 올림

- 원인: 스토어가 0.1.19 설치를 "more than the expected 67108864 bytes"로 실패시켰습니다. 코드 변경은 0.1.19와 같습니다(한국어 기본 빌드).
- 변경: 버전만 0.1.20으로 올렸습니다. 스토어가 새로 받도록 합니다.
- 확인 안 됨: 스토어 설치, 한글 제목.

## 0.1.21: 한국어 기본 빌드를 되돌림 (크기 오류 확인용)

- 원인 확인: 0.1.19/0.1.20이 스토어에서 "more than the expected 67108864 bytes"로 빌드 뒤 다운로드 단계에서 계속 실패했습니다. 한국어 기본 빌드를 되돌려, 이 오류가 한국어 빌드 때문인지 확인합니다.
- 변경: `kit/tools/build.py`의 앱별 기본 언어(`APP_LANGUAGE`)를 없앴습니다. RideAni 기본 빌드는 다시 `en`입니다.
- 주의: 한글 제목 문제(영문 빌드에는 `korean.json`이 없음)는 다시 남습니다. 크기 오류가 사라지면 그 원인을 따로 고칩니다.
- 확인 안 됨: 스토어 설치가 되는지.

## 0.1.22: 한글 폰트를 항상 넣기 (RideTube와 같은 방식)

- 원인: RideTube는 빌드 때 `korean.json`을 항상 넣고, 앱 안에서 언어를 고릅니다. RideAni 공용 빌드는 한국어 빌드에서만 넣어서, 기본 빌드의 에피소드 제목(한글)이 빈칸이었습니다.
- 변경: `kit/tools/build.py`에서 RideAni 패키지에 `korean.json`과 `OFL-NotoSansKR.txt`를 항상 넣습니다. 빌드 기본 언어는 영문 그대로입니다.
- 확인 안 됨: 스토어 설치 (0.1.19/0.1.20의 "64MiB 초과" 오류와의 관계), 한글 제목 표시.

## 0.1.23: 설정 "재생이 끝나면 영상 파일 지우기" (drop_after_play)

- 변경: 설정 목록(`app.json`)에 `drop_after_play`(기본 켜짐)를 추가했습니다. 켜면 재생이 끝날 때 저장된 다운로드가 아닌 영상의 파일을 지웁니다. 꺼면 파일을 남깁니다.
- 연결: `main.js`가 설정 값을 읽고 바뀔 때마다 `ani.js`의 `setDropAfter`로 데몬에 보냅니다. 데몬이 `drop_after` 기능을 알려줄 때 연결 시에도 보냅니다.
- 버전: `app.json`의 version을 0.1.23으로 올렸습니다. 데몬은 rideani-d 0.1.16이 필요합니다.
- 확인 안 됨: 차에서 설정을 바꿨을 때 데몬에 전달되는지, 끄면 파일이 남는지.

## 0.1.24: 설정 스위치 대신 "Delete all downloaded videos" 버튼

- 변경: 0.1.23의 스위치(`drop_after_play`)를 없앴습니다. 설정 목록 아래에 버튼 "Delete all downloaded videos"를 넣었습니다. 누르면 확인 카드가 뜨고, Delete를 누르면 `clear_cache`를 데몬에 보냅니다.
- 결과: 데몬이 `cache_cleared`를 보내면 화면 아래에 "Deleted videos: N"을 띄웁니다(실패하면 실패 문구).
- `ani.js`: `clearCache()`(명령 보내기)와 `ev_cache_cleared`(결과 받기)를 넣었습니다. 0.1.23의 `setDropAfter`는 없앴습니다.
- 버전: `app.json`의 version을 0.1.24로 올렸습니다. 데몬은 rideani-d 0.1.17이 필요합니다.
- 확인 안 됨: 차에서 버튼이 보이는지, 확인 카드가 뜨는지, 데몬이 지우고 응답하는지.

## 0.1.25: 기다리는 중에는 "Loading..."(일시정지 표시 없음)

- 원인: 데몬이 음성을 기다리는 동안(`buffering: true`)을 UI가 읽지 않아서, 재생 상태로 보이는 동안에도 멈춘 것처럼 보이지 않았습니다.
- 변경: `ani.js`가 `state` 이벤트의 `buffering`을 저장합니다. `main.js`는 재생 중이고 `buffering`이면 가운데 글자에 "Loading..."을 띄우고, 재생/일시정지 버튼에는 일시정지 막대 대신 로딩 호(arc)를 그립니다. 오류 상태는 그대로 "Error: ..."를 보입니다.
- 버전: `app.json`을 0.1.25로 올렸습니다. 데몬은 rideani-d 0.1.24(멈춤 시간 제한과 실패 전달)가 필요합니다.
- 확인 안 됨: 차 화면에서 "Loading..."과 로딩 호가 보이는지, 멈춘 뒤 "Error: ..."가 뜨는지.


## 0.1.26: 설정 화면에 서비스와 anidec 버전

- 설정 목록 아래에 "RideAni service"(데몬 VERSION)와 "anidec"(빌드의 커밋 해시) 두 줄을 보입니다.
- 값은 데몬 상태 메시지(`daemon`, `anidec`)에서 옵니다(`ani.js` `versions`). 없으면 `-`.
- 버전 0.1.26 (`app.json`). 짝이 되는 데몬은 `rideani-d` 0.1.34입니다.

## 0.1.27

- 세팅 화면에 "Send logs to the developer" 줄을 추가했습니다. 누르면 로그 화면(메뉴의 로그와 같은 화면)이 열리고, 거기서 보내기를 누르면 전송됩니다. 코드는 `openLogs()`를 그대로 씁니다.
- 세팅 화면의 줄 순서: 로그 보내기, 캐시 삭제, RideAni service 버전, anidec 해시.
- 차에서 아직 확인하지 않았습니다. 로그 화면이 세팅 시트 위에 제대로 뜨는지 확인해야 합니다.

## 0.1.28

- 재생 화면 왼쪽 위에 데몬의 최근 로그 줄 10개를 작게 표시합니다(`ev:'log'`, 0.1.35 데몬 필요).
- 세팅 화면의 "Send logs to the developer" 줄은 0.1.27에서 추가되었습니다.
- 차에서 아직 확인하지 않았습니다. 0.1.35 데몬과 함께 설치해야 줄이 보입니다.

## 0.1.29

- 0.1.27~0.1.28의 설정 화면 로그 보내기, 재생 화면 로그 줄, 로딩 판단 수정을 함께 묶은 버전입니다. 데몬은 0.1.36, anidec은 `--version`(커밋 해시)을 가진 새 빌드입니다.
- 차에서 설치 후 확인이 필요합니다.

## 0.1.30

- 보고서 전송 후 화면 문구를 "Sent. Report code:"로 바꿨습니다(ridetube의 GitHub issue 문구 제거).


## 0.1.31

- 재생 화면 상단의 Gemini(Ask) 버튼과 댓글(Comments) 버튼을 껐다. `main.js`의 `PANE_BUTTONS = false`로 막았고, 다시 켜려면 `true`로 바꾸면 된다. 댓글과 요약 기능 코드는 그대로 남아 있다.

## 0.1.32

- 세팅에서 유튜브 관련 항목 6개를 지웠습니다: 회원 전용 영상 보기(`members`), Shorts 보기(`shorts`), SponsorBlock 6개(`sb_*`), 구독 새 영상 Wi-Fi 다운로드(`auto_download`), yt-dlp 자동 업데이트(`anidlp_auto`), MGU Store 프록시 사용(`store_proxy`).
- 고정 동작으로 바꿨습니다: 회원 전용 영상과 Shorts는 항상 숨깁니다. SponsorBlock 건너뛰기, 구간 표시, 다음 영상 건너뛰기 기능을 지웠습니다. yt-dlp 자동 업데이트는 항상 켭니다. MGU Store에 프록시가 있으면 항상 그것을 씁니다. 구독 자동 다운로드는 끕니다.
- `app.json`, `main.js`, `ani.js`, `search.js`를 고쳤습니다. 설정 화면 검색 설명에서 SponsorBlock 문구를 뺐습니다.
- 데몬은 0.1.58에서 유튜브 기능을 뺐습니다(`kit/rideani-d`). 그래서 앱의 유튜브 화면(홈, 구독, 검색, 댓글, 요약, Ask, 원격)은 데몬이 기능을 안 알려 주면 숨겨지거나 비어 보입니다. 앱 쪽 유튜브 화면 코드는 아직 남아 있습니다.
- 확인: `node --check`로 `main.js`, `ani.js`, `search.js` 문법을 확인했습니다. 차에서 아직 실행하지 않았습니다.

## 0.1.33

- 유튜브 화면을 지웠습니다: 홈, 구독, 찜한 동영상, 재생목록, 채널, 검색(`search.js`), 원격(`remote.js`), 계정 로그인 화면, 댓글·Ask·요약 패널, 관련 영상 이어 재생(watch-next), 유튜브 QR 카드.
- `speller.js`를 지웠습니다. 그 파일은 검색어 입력에만 쓰였습니다.
- `app.json`의 HMI 버튼 14개를 지웠습니다: BTN_SEARCH, BTN_RESULTS, BTN_HOME, BTN_SUBS, BTN_WL, BTN_PL, BTN_S1~S6, BTN_ACCOUNT, BTN_REMOTE.
- 남긴 화면: 라이브러리(TV, 영화, 이어 보기, 차 안 다운로드), 재생, 세팅, 로그 보내기, 상태(health)입니다.
- `ani.js`에서 피드·채널·재생목록·댓글·요약·Ask·관련 영상·유튜브 계정 모델 코드를 지웠습니다. 남은 모델은 재생, 라이브러리(TV, 영화, 이어 보기), 상태, 로그, 세팅용입니다.
- `news.js`(새 소식 화면)를 지웠습니다. 옛 유튜브 시절 문구를 담고 있었습니다.
- 확인: `node --check`로 `main.js`, `ani.js`, `health.js` 문법을 확인했고, 정의되지 않은 식별자 검사를 통과했습니다. 차에서 아직 실행하지 않았습니다.

## 0.1.34

- 0.1.33의 나머지 정리를 마쳤습니다: `ani.js`의 피드·채널·댓글·요약 모델 코드, `news.js`(새 소식 화면)를 지웠습니다. 자세한 목록은 0.1.33을 봅니다.
- 데몬 0.1.59(`anifetch.py request` 복구)와 함께 설치해야 라이브러리 HTTP가 동작합니다.
- 확인: `node --check`와 정의되지 않은 식별자 검사를 통과했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.35

- 반복재생(`Repeat`)과 화질 변경(`ov:q`, 재생 설정의 화질)을 앱에서 뺐습니다. 설정 `repeat`, 버튼 `BTN_REPEAT`, `ani.js`의 `loop()`·`quality()`와 `main.js`의 관련 함수를 함께 지웠습니다.
- 데몬은 rideani-d 0.1.145가 필요합니다(건너뛰기 로딩과 청크 전용 재생 수정).

## 0.1.36

- 버전만 올렸습니다(0.1.35 이후 앱 코드 변경 없음). 데몬은 rideani-d 0.1.145가 필요합니다.

## 0.1.37

- 재생 화면에 자막을 텍스트로 그립니다. 재생 중인 라이브러리 항목이면 `subtitle`을 데몬에 요청하고, 받은 큐에서 현재 재생 위치의 줄을 영상 아래쪽 어두운 띠 위에 표시합니다.
- 데몬은 rideani-d 0.1.151 이상이 필요합니다.
- 확인 안 됨: 차에서의 표시 위치와 글꼴, 일시정지 막대와 겹침. 커밋하지 않았습니다.

## 0.1.39

- 버전만 올렸습니다(앱 코드 변경 없음). mp4 재생 경로 변경(rideani-d 0.1.154, animp4 0.2.5)과 함께 설치합니다. 데몬은 rideani-d 0.1.154 이상이 필요합니다.
- 확인 안 됨: 차에서 mp4 재생.

## 0.1.40

- 앱 아이콘을 바꿨습니다(`icon.png`). 앱 코드 변경 없음. 데몬은 rideani-d 0.1.154 이상이 필요합니다.
- 확인 안 됨: 차에서 새 아이콘 표시.

## 0.1.41

- 앱 아이콘을 140 x 140으로 줄였습니다(`icon.png`). 0.1.40의 1024 x 1024 원본은 차 화면에서 크게 나왔습니다. 다른 앱 아이콘과 같은 크기입니다.
- 앱 코드 변경 없음. 데몬은 rideani-d 0.1.154 이상이 필요합니다.
- 확인 안 됨: 차에서 아이콘 표시.

## 0.1.42

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.1.43

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.1.44

- 재생 실패 표시: 데몬이 anidec를 두 번 잃으면 `video failed, audio only` 에러를 보냅니다. 앱은 이 에러를 받으면 가운데 문구를 `Error: the picture failed - sound only`로 바꾸고, 로딩 스피너 대신 재생 아이콘을 보입니다(`ani.js`의 `videoFailed`, `main.js`의 재생 화면 두 곳). 새 재생이 시작되면 표시를 지웁니다.
- 확인 안 됨: 차에서 이 문구가 뜨는지.

## 0.1.45

- 자막 디버그 표시: 영상 왼쪽 위에 `subs <개수> t=<재생 위치 ms>`를 노란 글자로 띄웁니다(영상이 나올 때만). 자막 데이터가 앱에 있는지, 재생 위치가 맞는지 사진으로 확인하기 위한 임시 표시입니다. 원인을 찾으면 지웁니다.
- 확인 안 됨: 차에서 표시가 보이는지.

## 0.1.46

- 원인: 차 화면의 전체화면 재생(`drawFull`)에는 자막 그리기가 없었습니다(자막은 `drawPlayer`에만 있었습니다). 그래서 데몬이 자막을 보내도 화면에 안 나왔습니다. `drawFull`에 자막 띠를 넣었습니다(영상 위, 장치 픽셀 기준).
- 0.1.45의 디버그 줄을 `drawFull`에도 넣었습니다(`subs <개수> t=<ms>`, 노란 글씨, 임시).
- 확인 안 됨: 차에서 자막이 나오는지.
