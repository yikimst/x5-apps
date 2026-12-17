# cluster_eta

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

- 버전 0.1.52

## 0.1.52

- 공용 런타임 변경(0.6.89 등)을 되돌렸습니다. 내용은 0.6.88과 같고, 스토어가 이미 올라간 버전을 업그레이드로 받도록 버전만 올렸습니다.

## 0.1.53

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.1.54

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.1.55: 공용 런타임의 car.js: 데모 피드는 데모가 켜졌을 때만 돈다

- 바꾼 것: `kit/runtime/car.js`의 20Hz 데모 피드를 데모가 켜졌을 때만 돌립니다. 꺼져 있으면 1초마다 데모 설정만 확인합니다.
- 영향: 데모가 꺼진 동안 시뮬레이션의 웜업(냉각수, 오일)은 진행되지 않습니다. 데모 화면의 온도 수치에만 해당합니다.
- 확인 안 됨: 차에서 절전 진입을 방해하지 않는지, 데모 켜기/끄기가 그대로 되는지.
