# 커밋 규칙 (x5-apps 전체)

이 저장소의 `apps/*`(cluster_eta, lane_change_alert, rideani, traffic_guidance 등)와 `kit/*`는 모두 사용자의 작업물입니다. 아래 규칙은 저장소 전체에 적용됩니다. 커밋 전에 이 목록을 확인합니다. 사용자가 "커밋해"라고 하면 아래를 모두 한 뒤 커밋합니다.

- **빌드 요청이 오면** 먼저 이 README의 "필독: 배포 방식"을 다시 읽습니다. 빌드 결과물(예: `build/anidec`, `build/anidlp.pyz`)은 `build/`에 복사해서 Git에 같이 커밋합니다. 빌드 절차(`build_wsl.sh`, `tools/build_pyz.sh`, `tools/rebuild_ov.sh` 등)는 필독 항목과 해당 README에 적힌 대로 따릅니다.
0. 바꾼 프로젝트의 README 맨 위 "필독: 배포 방식" 항목을 먼저 읽습니다. 배포는 GitHub → MGU Store → 차 순서이고, 차에서 빌드하므로 저장소의 소스가 곧 배포 내용입니다. 빌드 결과(예: `kit/rideani-d/build/anidec`, `build/anidlp.pyz`)를 새로 만들었으면 `build/`에 복사해서 같이 커밋합니다.

1. 바뀐 프로젝트마다 버전을 올립니다. 버전 위치는 프로젝트마다 다릅니다.
   - `apps/*`: `app.json`의 version, README 섹션. 예: apps/cluster_eta 0.1.52, apps/traffic_guidance 0.6.90, apps/lane_change_alert 0.1.133.
   - `kit/*`: `component.json`의 version 또는 `VERSION`, README 섹션.
   - 앱 코드가 없고 배포만 바꿔도 버전은 올립니다.
   - `kit/rideani-d/`를 건드렸으면 `anid.js`의 VERSION과 `component.json`의 version을 같은 값으로 올리고, README 맨 아래에 새 섹션을 씁니다.
   - `kit/animp4/`를 건드렸으면 `component.json`의 version과 `source.py` 등 소스의 버전 표기를 같은 값으로 올리고, README에 섹션을 씁니다. 둘 중 하나만 올리면 안 됩니다.
   - `apps/rideani/`를 건드렸으면 `app.json`의 version을 올리고 README에 섹션을 씁니다. 앱 코드가 안 바뀌었어도 버전은 올립니다.
2. 커밋 메시지에 바뀐 버전을 적고, 끝에 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`과 `Claude-Session: https://claude.ai/code/session_01WuG4EQdP6t3r986Av4CqsP`를 씁니다.
3. 작성자는 `git -c user.name="Yongil" -c user.email="wjsap@wjncompany.com"`로 지정합니다.
4. push는 사용자가 요청할 때만 합니다.
5. git 잠금 파일(`index.lock`, `HEAD.lock`)은 실행 중인 git이 없을 때만 `.git` 안에서 `stale-...`로 옮깁니다. 삭제하지 않습니다.
7. lane_change_alert 규칙(README "작업 규칙"): 코드(.cpp, .h, .js, .py, 설정 JSON)를 하나라도 고치면 버전을 올리고, README 맨 아래에 새 절을 쓰고, `component.json` 또는 `app.json`의 version을 같이 올립니다. 바이너리를 바꿨으면 `tools/rebuild_ov.sh`로 다시 만들고 `lane-camera-sidecar`에 복사한 뒤 `cmp`로 같은 파일인지 확인합니다. 커밋 전 `git status`로 바뀐 파일을 모두 확인합니다.
6. `apps/rideani/icon_bak.png`, `kit/rideani-aniscaler/third_party/libva-1.8.3/`, `kit/rideani-d/test/test_skip_loading.js`, `kit/rideani-d/undefined.stdin`은 커밋에 넣지 않습니다.
8. 서비스(systemd unit)를 등록할 때는 `[Service]`에 `TimeoutStopSec=3`을 넣습니다. 전원 관리 워치독은 3초 안에 멈추지 않는 서비스를 절전 실패로 보고 시스템을 강제 종료합니다. 데몬이 종료 시 자체 대기 시간을 가지면 3초보다 짧게 맞춥니다.
