# x5-apps 필독

작업을 시작하기 전에 이 파일과 `AGENTS.md`를 먼저 읽습니다. 바꾼 프로젝트의 README 맨 위 "필독: 배포 방식"도 읽습니다.

## 배포 방식

GitHub → MGU Store → 차 순서입니다. MGU Store가 저장소의 소스를 받아 차에서 빌드하고 설치합니다. 그래서 저장소에 있는 소스가 곧 배포 내용입니다.

- 차로 보내는 파일은 `component.json`의 `files`에 적힌 것뿐입니다. 새 파일을 넣으면 `files`에도 추가합니다.
- 네이티브 바이너리(예: `kit/rideani-d/build/anidec`, `build/anidlp.pyz`)를 새로 만들었으면 `build/`에 복사해서 Git에 같이 커밋합니다.
- push는 사용자가 요청할 때만 합니다.

## 버전 규칙

코드를 하나라도 고치면 버전을 올립니다. 배포만 바꿔도 올립니다.

- `apps/*`: `app.json`의 version과 README 섹션.
- `kit/*`: `component.json`의 version 또는 `VERSION`과 README 섹션. 킷 변경은 그것을 쓰는 앱의 버전도 올려서 차에서 업데이트가 뜨게 합니다.
- `kit/rideani-d/`: `anid.js`의 VERSION과 `component.json`의 version을 같은 값으로, README 맨 아래에 새 섹션.
- `kit/animp4/`: `component.json`과 소스의 버전 표기를 같은 값으로, README에 섹션.

## 커밋 규칙

- 사용자가 "커밋해"라고 할 때만 커밋합니다. 커밋 전에 `git status`로 바뀐 파일을 모두 확인합니다.
- 작성자는 `git -c user.name="Yongil" -c user.email="wjsap@wjncompany.com"`로 지정합니다.
- 커밋 메시지에 바뀐 버전을 적고, 끝에 `Co-Authored-By`와 `Claude-Session` 줄을 씁니다.
- 아래 파일은 커밋에 넣지 않습니다: `apps/rideani/icon_bak.png`, `kit/rideani-aniscaler/third_party/libva-1.8.3/`, `kit/rideani-d/test/test_skip_loading.js`, `kit/rideani-d/undefined.stdin`.
- git 잠금 파일은 실행 중인 git이 없을 때만 `stale-...`로 옮깁니다. 삭제하지 않습니다.

## 프로젝트별 README

- `apps/traffic_guidance/README.md`: Traffic ETA (BMW 지도 앱), 현재 0.6.98.
- `kit/rideani-d/README.md`: RideAni 데몬, 현재 0.1.184. 배포 방식과 작업 규칙을 맨 위에 적어 둡니다.
- 그 밖의 `apps/*`, `kit/*`도 각자 README의 맨 위 항목을 먼저 읽습니다.
