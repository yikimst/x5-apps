# Controller gate, Store package (mgu-inputgate)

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

The Store installs the controller gate from this folder (mgu-repo.json `tools`, id `mgu-inputgate`), on iDrive 7 and iDrive 8.
It is the Store's own preload layout (a boot guard before the HMI, a check after it, a drop-in that reads
`/run/mgu-inputgate.env`), packed here because the Store's preload entry names one HMI unit and process:

- `guard.sh` picks the HMI when it runs: `Hmi8` / `hmi8.service` on iDrive 8, `HmiMain3D` / `hmi.service` on iDrive 7.
  Two starts without the HMI coming up healthy with the gate and it is left out (`/var/opt/mgu-inputgate/strikes`).
- The units order themselves against both HMI services; the drop-in goes to both (the one for the HMI the unit
  does not have is never read).
- Same unit and drop-in names as the Store's preload package (1.0.0), and `restart` / `recmgr` empty: an update writes
  the files and reloads systemd, nothing is stopped or restarted (a stopped service reboots the head unit). It loads
  at the next head-unit start.

`mgu-inputgate.so` is a copy of `../../prebuilt/mgu-inputgate.so` (the Store reads a tool's files from its own
folder): copy it here again whenever the gate is rebuilt, and raise the version in `component.json`.

What is held (1.2.0): while an app has the controller, the gate file (`/run/mgu-renderd/inputgate`) may name parts
with the words `knob`, `press`, `tilt`; the parts not named stay the HMI's. An empty file, or one without those
words, holds all three. Renderers that only touch the file, the older gates and the apps in this repository (they
never name parts) keep holding the whole controller, as before. The library carries `mgu-inputgate-hold:` so
mgu-store's mgu-render can offer `controllerHold` to the apps that want it.

## 1.2.2

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.
