# 커밋 규칙 (x5-apps, RideAni)

커밋 전에 이 목록을 확인합니다. 사용자가 "커밋해"라고 하면 아래를 모두 한 뒤 커밋합니다.

1. 바뀐 것마다 버전을 올립니다.
   - `kit/rideani-d/`를 건드렸으면 `anid.js`의 VERSION과 `component.json`의 version을 같은 값으로 올리고, README 맨 아래에 새 섹션을 씁니다.
   - `kit/animp4/`를 건드렸으면 animp4 버전(source.py 독스트링 등)을 올리고 README에 섹션을 씁니다.
   - `apps/rideani/`를 건드렸으면 `app.json`의 version을 올리고 README에 섹션을 씁니다. 앱 코드가 안 바뀌었어도 버전은 올립니다.
2. 커밋 메시지에 바뀐 버전을 적고, 끝에 `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`과 `Claude-Session: https://claude.ai/code/session_01WuG4EQdP6t3r986Av4CqsP`를 씁니다.
3. 작성자는 `git -c user.name="Yongil" -c user.email="wjsap@wjncompany.com"`로 지정합니다.
4. push는 사용자가 요청할 때만 합니다.
5. git 잠금 파일(`index.lock`, `HEAD.lock`)은 실행 중인 git이 없을 때만 `.git` 안에서 `stale-...`로 옮깁니다. 삭제하지 않습니다.
6. `apps/rideani/icon_bak.png`, `kit/rideani-aniscaler/third_party/libva-1.8.3/`, `kit/rideani-d/test/test_skip_loading.js`, `kit/rideani-d/undefined.stdin`은 커밋에 넣지 않습니다.
