# RideAni

## 작업 규칙 (모든 작업 전에 먼저 읽기)

- 코드(.cpp, .h, .js, .py, 설정 JSON)를 하나라도 고치면 **무조건 버전을 올린다**. 이 파일(README)의 맨 아래에 새 절을 쓰고 `component.json`(또는 `app.json`)의 `version`을 같이 올린다.
- 바이너리를 바꿨다면 `tools/rebuild_ov.sh`로 다시 만들고, 패키지 루트 `lane-camera-sidecar`에 복사한 뒤 `cmp`로 같은 파일인지 확인한다.
- 커밋 전에 `git status`로 바뀐 파일을 모두 확인한다. 커밋 메시지에는 버전과 변경 내용을 쓴다.
- 대화 기록이 없어도 이 규칙은 그대로 따른다. 작업을 시작하기 전에 이 README를 다시 읽는다.

## 현재 상태

- 버전 0.1.4. 한국어 빌드 전용(Language 설정 없음). 데몬은 `kit/rideani-d`, 설치 전 `kit/runtime/touchpad.js`와 `kit/runtime/i18n.js`가 필요합니다.
- 0.1.3: 옛 0.1.2 패키지가 `./kit/touchpad`를 찾지 못해 시작하지 못하던 문제를 고쳤습니다. 버전을 올린 것은 스토어가 업데이트를 건너뛰지 않게 하기 위해서입니다.
- 0.1.4: 왼쪽 메뉴(레일)에 Settings를 Now playing 아래에 추가해 별도 설정 화면(SETTINGS)을 엽니다. 상단 헤더(제목과 탭)를 없애고 RideTube처럼 화면 전체를 씁니다. MAIN 메뉴의 설정 목록은 이 화면으로 옮겼습니다.
