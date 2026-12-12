# rideani-aniscaler

1분 청크(Annex-B H.264, 원본 해상도)를 받아 480p, 800 kbit/s H.264로 다시 인코딩하는 헬퍼입니다. 디코드는 anidec과 같은 `decoder_msdk.cpp`(MSDK VPP로 854x480에 맞춤), 인코드는 MSDK 인코더(`encoder.cpp`, 시스템 메모리 입출력)입니다. 소리는 건드리지 않습니다(fetcher가 원본 AAC를 그대로 자릅니다).

## 현재 단계: 1단계 (헬퍼 한 개, 청크 한 개)

- `src/encoder.cpp`: MSDK 인코더. 청크의 첫 프레임은 IDR로 만들고, 모든 I 프레임을 IDR로 둡니다(`IdrInterval 1`). B 프레임은 없습니다(`GopRefDist 1`). CBR 800 kbit/s.
- `src/main.cpp`: `rideani-aniscaler <in.h264> <out.h264> [--h 480] [--kbps 800] [--dev /dev/dri/renderD128]`. 입력 전체를 디코더에 넣고, 나온 프레임을 인코더에 넣어 출력 파일에 씁니다.
- `include/mfx/`: Intel Media SDK 헤더(API 1.35, 공식 저장소에서 가져옴). 차의 런타임은 1.24이고, 여기서 쓰는 호출은 두 버전에 다 있습니다.

## 확인한 것

- 문법 검사(`make check`): `encoder.cpp`, `main.cpp` 모두 `-Wall -Wextra -Werror`로 통과.
- 링크와 실행은 아직 안 했습니다. 링크하려면 anidec을 먼저 빌드해서 `../rideani-anidec/build/target/stub`(MSDK 스텁 라이브러리)이 있어야 합니다. 이 환경에는 없습니다.
- 차에서의 인코딩 속도와 화질은 아직 모릅니다. 예상치는 1분 청크에 약 5초입니다.

## 남은 단계 (2단계)

- 출력 인덱스(프레임별 위치)를 만들어 anidec이 읽는 형식과 맞춤.
- fetcher(`anifetch.py`)가 1분 청크마다 rideani-aniscaler를 호출하고, 결과를 `/run/rideani-media`(램 디스크)에 씀. SSD에는 쓰지 않음.
- 데몬(`anid.js`)의 라이브러리 경로를 램 디스크 기준으로 바꾸고, 재생이 끝난 조각을 지우는 규칙을 정함.
- 차에서 속도와 재생을 확인.

## 주의

- `decoder_msdk.cpp`는 anidec 것을 그대로 씁니다. 인코더 쪽 헤더(1.35)와 디코더 쪽 헤더(1.24)가 같은 구조체 이름을 쓰므로, 두 파일을 따로 컴파일하고 헤더 구조체를 한 파일에서 섞지 않도록 했습니다.

## 빌드

`sh build.sh` 한 번이면 된다. 이전 산출물(이 폴더의 `build/`와 anidec의 스텁 `build/target/stub`)을 지우고 새로 만든다. 결과는 `build/rideani-aniscaler`.

## 빌드 (0.1.56)

- `sh build.sh`는 이제 Docker의 빌드 이미지(anidec과 같은 Ubuntu 18.04, glibc 2.27)에서 빌드한다. WSL 호스트 툴체인으로 빌드하면 차에서 `GLIBC_2.34 not found`로 실패한다(0.1.55 차 로그).
- libstdc++는 정적으로 링크한다(`-static-libstdc++ -static-libgcc`).
- 빌드 후 glibc 심볼 검사: 2.27보다 새 심볼이 있으면 실패한다.
- 빌드 결과는 `../rideani-d/build/rideani-aniscaler`로 복사된다. 이 파일을 커밋해야 Store가 차로 보낸다.

## 0.1.60: 경고 상태를 실패로 보지 않음

- 차 로그(21:03, 21:06)에서 13번 청크가 `MFXVideoENCODE_Init: status 4`로 매번 실패했습니다.
- MSDK에서 status 4는 `MFX_WRN_PARTIAL_ACCELERATION`(SW 사용)이고 양수, 즉 경고입니다. 코드는 `!= MFX_ERR_NONE`로 검사해서 경고도 실패로 처리했습니다.
- 고친 것: `MFXInitEx`, `MFXVideoENCODE_Init`에서 음수만 실패로 보고, 양수는 stderr에 경고를 남기고 진행합니다.
- 확인: `make check`(-Wall -Wextra -Werror) 통과. 실제 바이너리는 아직 빌드하지 않았습니다. `sh build.sh`(Docker)로 빌드한 뒤 rideani-d를 0.1.60으로 묶어 차에 설치해야 합니다.
- 차에서 아직 확인하지 않았습니다. 13번 청크가 SW 인코딩으로 넘어가면 속도가 느려질 수 있습니다.

## 0.1.65

- 진행률 줄을 추가했습니다: 30 레코드마다 `rideani-aniscaler: progress <done> <total>`을 stderr에 찍습니다.
- 주의: 바이너리(build/rideani-aniscaler)는 아직 다시 빌드하지 않았습니다. Docker 빌드(build.sh)로 다시 만들어야 차에서 진행률이 보입니다.
- 확인: make check 통과.
