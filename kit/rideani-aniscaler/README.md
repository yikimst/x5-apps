# rideani-aniscaler

## 버전 규칙 (매 커밋)

- 소스를 고치면 버전을 올립니다. 소스 쪽 버전 표기(예: `anid.js`의 VERSION, `source.py` 독스트링)와 `component.json`(또는 `app.json`, `VERSION`)의 version을 **같은 값으로 같이** 올립니다. 하나만 올리면 안 됩니다.
- README 맨 아래에 새 버전 절을 씁니다(왜 올렸는지, 바뀐 것, 확인 안 된 것).
- 커밋 메시지에 버전을 적습니다.
- **빌드 요청이 오면** 먼저 이 README의 "필독: 배포 방식"을 다시 읽습니다. 빌드 결과물(예: `build/anidec`, `build/anidlp.pyz`)은 `build/`에 복사해서 Git에 같이 커밋합니다. 빌드 절차(`build_wsl.sh`, `tools/build_pyz.sh`, `tools/rebuild_ov.sh` 등)는 필독 항목과 해당 README에 적힌 대로 따릅니다.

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

## 0.1.82: 800 kbit/s 고정 제거 (--kbps 0 = 화질 기준 CQP)

- `--kbps 0`이면 비트레이트 제한 없이 CQP(QP I 26, P 28, B 30)로 인코딩합니다. 데몬과 fetcher는 `--kbps 0`을 넘깁니다.
- 확인: 이 환경에는 MSDK 스텁이 없어서 링크하지 못했습니다. 컴파일 검사까지만 했습니다. 차에서 실행해서 속도와 화질을 확인해야 합니다.

## 0.1.83: 인코더 파이프라인 깊이 4 (AsyncDepth 4, 슬롯 4개)

- 인코더가 프레임 4개를 동시에 들고 있습니다. 이전에는 AsyncDepth 1로 프레임마다 기다렸습니다(Intel 문서: AsyncDepth 1이면 엔진이 놀 수 있음). 슬롯마다 입력 표면과 출력 버퍼를 따로 둡니다.
- 시작할 때 인코더 구현을 로그로 찍습니다(encoder implementation). 경고 4(부분 가속)가 남는지 확인합니다.
- 확인: 문법 검사(g++ -fsyntax-only -Werror)만 했습니다. 링크와 실행은 이 환경에 MSDK가 없어서 못 했습니다. 차에서 속도와 출력 프레임 수를 확인해야 합니다. 커밋하지 않았습니다.


## 0.1.84: 디코더를 스케일러 전용으로 분리 (scale_decoder), 디코드와 VPP를 깊이 4로

- 같은 `decoder_msdk.cpp`를 쓰면 재생기와 스케일러가 같은 디코더 설정(깊이 1)을 공유해서 스케일 시간이 그대로였습니다. 그래서 스케일러 전용 복사본 `src/scale_decoder.cpp/.h`를 만들었습니다.
- 복사본: 디코더와 VPP AsyncDepth 4, VPP 출력 링 4슬롯, 프레임은 제출 순서대로 나갑니다. anidec의 decoder는 깊이 1을 유지합니다.
- Makefile: `scale_decoder.o`를 빌드하고 링크합니다. `main.cpp`는 `scale_decoder.h`를 씁니다.
- 확인: `g++ -std=c++17 -Wall -Wextra -Werror -fsyntax-only`로 `scale_decoder.cpp`, `main.cpp` 통과. MSDK 스텁이 없어 링크와 실행은 못 했습니다. 커밋하지 않았습니다.

## 0.1.85: scale_decoder 디코드 큐 (깊이 4)

- `scale_decoder`에서 디코드 결과를 프레임마다 기다리지 않습니다. 디코드 4개를 큐에 두고 가장 오래된 것만 기다려 VPP에 넘깁니다. 출력은 큐 순서(표시 순서)대로 나갑니다.
- 확인: 문법 검사만 했습니다. 커밋하지 않았습니다.

## 0.1.86: 스케일러 단계별 계측을 로그에

- 디코더: 디코드 대기, VPP 제출, VPP 대기 시간(ms)과 프레임 수를 종료 때 `decoder timing`으로 찍습니다.
- 메인: 전체 벽시계 시간, 인코드 시간, 쓰기 시간을 `timing`으로 찍습니다.
- 확인: 문법 검사만 했습니다. 차에서 같은 청크로 이전 버전과 비교해야 합니다. 커밋하지 않았습니다.

## 0.1.87: VPP 출력을 인코더 입력으로 직접 (CPU 복사 제거)

- 이전에는 VPP 출력을 시스템 메모리 링에 쓰고 인코더 슬롯에 줄마다 `memcpy`했습니다. 지금은 인코더가 슬롯마다 입력 버퍼를 주고, VPP가 거기에 바로 씁니다.
- 버퍼 수명: 인코더 슬롯은 그 프레임이 인코딩되어 나올 때까지 점유합니다. 다음 슬롯은 드레인 뒤에만 쓰입니다.
- 인코더 API: `acquire`(버퍼 받기)와 `submit`(인코딩)으로 나눴습니다. `encode`는 없앴습니다.
- 디코더: `set_buffers`로 버퍼를 받습니다. VPP가 프레임을 주지 않는 경우(MORE_DATA)는 이제 실패로 처리합니다.
- 확인: 문법 검사만 했습니다. 커밋하지 않았습니다. 차에서 화면 품질(검은 띠)과 인코드 시간을 확인해야 합니다.

## 0.1.95: 빌드 확인

- `build.sh`(Docker)로 다시 빌드해 `rideani-d/build/`에 복사했습니다(cmp로 같은 파일 확인). 차에서는 아직 실행하지 않았습니다.

## 0.1.98: 죽을 때 신호와 백트레이스를 stderr에

- SIGSEGV, SIGBUS, SIGABRT, SIGFPE, SIGILL을 잡아 `rideani-aniscaler: fatal signal N`과 백트레이스를 stderr에 씁니다. 데몬이 이 줄들을 모두 로그에 남깁니다.
- 확인: 문법 검사만 했습니다. 이 환경에는 MSDK가 없어서 실행하지 못했습니다. 차에서 다시 빌드(build.sh)해야 반영됩니다. 커밋하지 않았습니다.

## 0.1.100: 실험 빌드 (kAsyncDepth 1)

- 차에서 디코드 중 SIGSEGV(libmfxhw64)가 났습니다. 원인을 좁히려고 `kAsyncDepth`를 4에서 1로 바꿨습니다(VPP 링도 1개).
- 이 빌드는 실험용입니다. 크래시가 사라지면 파이프라인 깊이가 원인이고, 계속 나면 디코더 쪽 다른 원인입니다.
- 이 환경에는 MSDK 실행 환경이 없어서 빌드와 실행은 하지 않았습니다. PC에서 build.sh로 빌드해야 합니다.

## 0.1.101: 인코더가 디코더와 MSDK 세션을 같이 씀 (실험)

- 전에는 스케일러 프로세스 안에서 디코더(`scale_decoder.cpp`)와 인코더(`encoder.cpp`)가 각각 `MFXInitEx`로 세션을 따로 열었습니다.
- 이제 인코더는 디코더의 세션을 받아 씁니다(`Encoder::open(..., dec.msdk_session(), ...)`). 세션은 한 개입니다. 인코더는 세션을 닫지 않습니다(`owns`=false).
- 로그: `encoder shares the decoder's MSDK session`이 찍히면 공유 경로입니다.
- 확인: 문법 검사(`-fsyntax-only`)만 했습니다. 실행은 차에서 해야 합니다. 빌드는 PC에서 `build.sh`로 합니다.

## 0.1.102: 공유 세션 실험 되돌림 + VA-API FFmpeg 빌드 (정적)

- `encoder.cpp`/`scale_decoder.cpp`/`main.cpp`/`encoder.h`/`scale_decoder.h`는 0.1.100 상태(디코더와 인코더가 세션을 따로 엽니다, `kAsyncDepth` 1)로 되돌렸습니다. 0.1.101의 세션 공유는 크래시를 막지 못해서 뺐습니다.
- `ffmpeg/build.sh`를 추가했습니다. FFmpeg 4.4.2를 `--enable-vaapi`로 정적 빌드(`libavcodec.a`, `libavutil.a`, `h264_vaapi`)하고 `build/ffmpeg-root`에 둡니다. 사이드카(`lane-camera-sidecar/ffmpeg/build.sh`)와는 별도입니다.
- libva 헤더는 `third_party/libva-1.7.3`(VA-API 0.39.4, upstream 1.7.x) 입니다. 차량에 `vaSetErrorCallback`이 없어서 0.40 이전 헤더를 골랐습니다. 차량 `libva.so.1`과 심볼 이름은 `ridetube/native/ytdec/abi/libva.symbols` 기준으로 맞춰 보았습니다. 실행 검증은 차량에서 아직 안 했습니다.
- ffmpeg-root에 필요한 libva 심볼 30개는 모두 차량 목록에 있습니다.
- `build.sh`는 `ffmpeg-root`가 없으면 `ffmpeg/build.sh`를 먼저 실행하고, 단계마다 진행 상황을 출력합니다.
- 아직 스케일러 인코더는 MSDK입니다. `ffmpeg-root`는 링크하지 않았으므로 이번 바이너리 동작은 0.1.100/0.1.101 이전과 같습니다.
- 빌드: PC에서 `build.sh` 한 번(처음이면 FFmpeg 빌드 포함). 빌드 산출물 `build/ffmpeg-root`, `ffmpeg/src`, 소스 tarball은 git에서 뺍니다.

## 0.1.103: 인코더를 FFmpeg h264_vaapi로 교체 (차에서 미검증)

- `encoder.cpp`를 MSDK 인코더에서 FFmpeg `h264_vaapi`로 바꿨습니다. 인터페이스(`open`/`acquire`/`submit`/`flush`)는 그대로입니다.
- VA 디바이스는 `/dev/dri/renderD128`(없으면 `card0`)을 `vaGetDisplayDRM`으로 열어 FFmpeg VA-API 디바이스에 넘깁니다. NV12는 시스템 메모리에서 VA 표면으로 올립니다.
- 비트레이트는 `--kbps`가 0보다 크면 CBR, 0이면 CQP(qp 28)입니다. B프레임은 끕니다(`max_b_frames` 0). GOP는 250입니다.
- 링크: `build/ffmpeg-root`의 `libavcodec.a`, `libavutil.a`를 정적으로 붙입니다. libva 심볼은 차량 `libva.so.1`을 씁니다.
- 확인: 빌드와 문법 검사는 PC에서 통과했습니다. 차량에서 VA 초기화, 인코딩, 출력 바이트는 아직 확인하지 않았습니다.
- 차에서 볼 것: 로그에 `encoder:` 오류가 없는지, 출력 크기와 `timing` 로그, 그리고 `vainfo`로 `VAEntrypointEncSlice`가 H.264에 있는지입니다.

## 0.1.104: 인코더 에러 로그를 단계별로 자세히 남김

- 에러 한 줄: `encoder error: <단계> failed: rc <번호> (<FFmpeg 설명>) [frame in N, out M, device 노드]`. 어느 단계(VA 디바이스, 프레임 컨텍스트, h264_vaapi 열기, 프레임 올리기, send, receive)에서 실패했는지 나옵니다.
- 시작 로그: 연 DRM 노드(renderD128 또는 card0), fd, 해상도, CBR/CQP와 kbit/s.
- 끝 로그: `done, N frames in, M out (K IDR), B bytes`.
- 확인: PC에서 빌드와 문법 검사만 했습니다. 차량에서 로그를 보고 원인을 찾습니다.

## 0.1.105: VA 드라이버를 i965, iHD, libva 기본 순서로 시도 (차에서 미검증)

- 0.1.104의 차 로그: `vaInitialize`가 EIO(rc -5)로 실패. /dev/dri/renderD128은 열림, 커널 i915는 정상 로드.
- 차의 `/usr/lib/dri`에는 `i965_drv_video.so`, `iHD_drv_video.so`가 있고, 둘 다 `__vaDriverInit_0_32`(VA-API 0.32)를 export합니다. 우리 헤더는 0.39.4입니다.
- 이번 빌드: 드라이버를 i965, iHD, libva 기본 순서로 시도합니다(`LIBVA_DRIVER_NAME`을 설정). 각 시도의 결과를 찍고, 성공하면 `driver <이름> initialized on <노드>, vendor "..."`를 찍습니다. 모두 실패하면 `no VA driver initialized: [...] [...] [...]`로 세 시도의 이유가 한 줄에 모입니다.
- 확인: PC에서 빌드와 문법 검사만 했습니다. 차에서 로그로 확인합니다.

## 0.1.106: vaInitialize를 FFmpeg 전에 직접 호출해 실제 VA 상태를 로그에 남김 (차에서 미검증)

- 0.1.105 차 로그: i965, iHD, libva 기본 세 가지 모두 `rc -5 (Input/output error)`. FFmpeg은 vaInitialize 실패를 전부 EIO로 바꿔 돌려주므로, 실제 VA 상태가 가려져 있었습니다.
- 이번 빌드: FFmpeg을 부르기 전에 드라이버마다 `vaInitialize`를 직접 호출합니다. 실패하면 `vaInitialize status <번호> (<vaErrorStr>)`를 찍고, 성공하면 `vaInitialize ok, VA-API <major>.<minor>, vendor "..."`를 찍습니다.
- 확인: PC에서 빌드와 문법 검사만 했습니다. 차에서 로그로 확인합니다.

## 0.1.107: VA 진단(probe) 로그 추가 (차에서 미검증)

- 0.1.106 차 로그: i965로 vaInitialize 성공(VA-API 0.99, vendor 16.7.4). 이후 `av_hwframe_ctx_init`에서 `Failed to create surface: 14 (the requested RT Format is not supported)`.
- 이번 빌드: vaInitialize 직후 한 번만 `va probe:` 로그를 찍습니다. H.264 Baseline/Main/High의 EncSlice 진입점 유무, RTFormat 속성 마스크, config 생성 결과, YUV420 서피스 생성(852x480, 864x480) 결과입니다. 진단용이라 결과는 쓰지 않습니다.
- 확인: PC에서 빌드와 문법 검사만 했습니다. 차에서 로그로 확인합니다.

## 0.1.108: VA 원인 확인용 진단 추가 (차에서 미검증)

- 0.1.107 차 로그: i965 `vaInitialize`는 성공. H.264 Main/High에 EncSlice 진입점이 있고 RTFormat 마스크는 0x1(YUV420)인데, `vaCreateConfig`(속성 없음)가 status 12(UNSUPPORTED_PROFILE)로 실패. YUV420 서피스는 852x480, 864x480 모두 status 14(UNSUPPORTED_RT_FORMAT).
- 이번 빌드(진단만, 인코딩 동작은 그대로):
  - 디코더를 시작하기 전에 별도 VA 디스플레이로 같은 진단을 한 번 합니다(`va probe standalone`). 디코더가 있을 때와 없을 때 결과를 비교하려는 것입니다.
  - 인코더 진단에 `vaCreateConfig`를 RTFormat YUV420 + RateControl CQP 속성과 함께 다시 호출하는 경우를 추가합니다. 성공하면 `vaQuerySurfaceAttributes`로 config가 받는 서피스 포맷(fourcc)을 모두 찍습니다.
  - 서피스는 852x480, 864x480, 320x240, 1280x720을 속성 없이 만들고, 852x480은 NV12 fourcc 속성을 붙여서도 만듭니다.
- 확인: PC에서 빌드(syntax 검사)만 했습니다. 차에서 `va probe` 줄로 확인합니다.

## 0.1.109: VA 서피스 생성 원인 확인용 진단 추가 (차에서 미검증)

- 0.1.108 차 로그(LXU2LY54): RTFormat YUV420 + CQP 속성을 붙이면 `vaCreateConfig`가 Main/High 모두 성공. 속성 누락이 config 실패 원인이었음을 확인했습니다. `vaQuerySurfaceAttributes`는 status 20(UNIMPLEMENTED). 서피스는 속성 유무, NV12 fourcc, 852x480부터 1280x720까지 모두 status 14입니다. 디코더 시작 전 standalone에서도 같습니다.
- 이번 빌드(진단만, 인코딩 경로는 그대로):
  - 성공한 config로 `vaCreateContext`(852x480)를 만든 뒤 YUV420 서피스를 만듭니다(`with context`). 서피스가 context에 묶여 있는지 확인합니다.
  - `VA_RT_FORMAT_RGB32` 서피스(852x480, 320x240)를 속성 없이 만듭니다. 이것도 14면 서피스 생성 전반이 막힌 것이고, 성공하면 YUV420만 거부된 것입니다.
- 확인: PC에서 빌드(syntax 검사)만 했습니다. 차에서 `va probe` 줄로 확인합니다.

## 0.1.110: 컨텍스트 크기와 인자 순서 진단 추가 (차에서 미검증)

- 0.1.109 차 로그(5DFMVE7E): 성공한 config로 `vaCreateContext(852x480)`는 status 19(RESOLUTION_NOT_SUPPORTED). RGB32 서피스도 status 14. 즉 YUV420만 막힌 것이 아니라 서피스 생성 전체가 막힌 상태입니다.
- 이번 빌드(진단만): 16의 배수 크기(848x480, 864x480, 640x480, 320x240)로 context를 만들고, 성공하면 그 context 아래에서 YUV420 서피스를 만듭니다. 또 `vaCreateSurfaces`를 이전 인자 순서(width, height, format, num, surfaces, attribs, num_attribs)로 한 번 호출해, 드라이버가 그 순서를 받는지 확인합니다(같은 심볼을 다른 프로토타입으로 부르는 진단입니다).
- 확인: PC에서 빌드(syntax 검사)만 했습니다. 차에서 `va probe` 줄로 확인합니다.

## 0.1.111: 차량 libva의 vaCreateSurfaces 인자 순서에 맞춘 래퍼 (차에서 미검증)

- 0.1.110 차 로그(7NC4Y3NC): context는 848, 864, 640, 320에서 성공(852는 status 19). 서피스는 0.39 순서로 부르면 status 14, 구형 순서(width, height, format)로 부르면 864x480 YUV420이 status 0으로 성공.
- 이번 빌드:
  - 스케일러가 `vaCreateSurfaces`를 0.39 순서로 정의합니다(FFmpeg과 우리 코드가 쓰는 순서). 정의가 실행 파일 안에 있으므로 FFmpeg 정적 링크 호출이 이 래퍼로 들어옵니다. LD_PRELOAD는 쓰지 않습니다.
  - 래퍼는 `dlopen("libva.so.1")`로 차의 실제 libva를 열고, 구형 순서(width, height, format, num, surfaces)로 호출합니다.
  - `vaQuerySurfaceAttributes`가 채우기 단계에서 실패하면(0.1.110 로그의 status 20) NV12 pixel format 하나를 돌려주는 대체 값을 씁니다.
  - 인코더 서피스와 프레임 컨텍스트는 16의 배수(coded size)로 만들고, 표시 크기(예: 854x480)는 그대로 둡니다. 차이만큼 FFmpeg이 SPS 크롭을 넣는지 로그와 출력 프레임 크기로 확인합니다.
  - 0.1.110의 구형 순서 진단 호출은 래퍼와 이름이 겹쳐서 제거했습니다.
- 확인: PC에서 빌드(syntax 검사)만 했습니다. 차에서 `va wrapper` 줄과 인코더 결과(`done, N frames`)로 확인합니다. 출력 프레임 크기가 표시 크기와 다르면 크롭이 안 된 것입니다.

## 0.1.112: 래퍼가 인자 8개를 모두 넘김 (차에서 미검증)

- 0.1.111 차 로그(BZM7L589): 래퍼가 실제 libva를 찾았지만(`real vaCreateSurfaces found`), 같은 인자 순서로도 모든 서피스가 status 14. 0.1.110에서 성공했던 호출은 인자 8개(attribs NULL, 0)를 모두 넘겼고, 래퍼는 6개만 넘겼습니다. 나머지 두 인자는 스택에 남은 값이라 드라이버가 14로 거부한 것으로 봅니다(추정).
- 이번 빌드: 래퍼가 인자 8개를 모두 넘깁니다(attribs NULL, num_attribs 0). 인코딩 경로는 그대로입니다.
- 확인: PC에서 빌드(syntax 검사)만 했습니다. 차에서 `va wrapper` 줄의 status와 인코더 결과로 확인합니다.

## 0.1.113: 래퍼가 실제 libva 심볼 위치를 로그에 남김 (차에서 미검증)

- 0.1.112 차 로그(5Q5UDC3T): 인자 8개로 바꿔도 모든 `vaCreateSurfaces`가 status 14였습니다. 0.1.110 직접 호출과 같은 인자인데도 실패하므로, 래퍼가 가리키는 심볼이 0.1.110 호출과 다른 곳일 수 있습니다.
- 이번 빌드: `dladdr`로 래퍼가 쓰는 `vaCreateSurfaces`가 어느 라이브러리에서 왔는지 `va wrapper: vaCreateSurfaces from ...` 줄로 남깁니다. 동작은 바꾸지 않았습니다.
- 확인: PC에서는 FFmpeg 헤더가 없어 syntax 검사를 하지 못했습니다(빌드 스크립트 안의 docker에서 검사됩니다). 차에서 `va wrapper: vaCreateSurfaces from` 줄의 경로와 status를 확인합니다.

## 0.1.114: 인코더를 FFmpeg h264_qsv로 바꾸고 디코더의 MFXInit 재시도를 없앰 (차에서 미검증)

- 인코더: `h264_vaapi` 대신 FFmpeg `h264_qsv`를 씁니다. MSDK 세션(libmfxhw64)은 FFmpeg이 만들고 관리합니다. 입력은 시스템 메모리 NV12(854x480)입니다. CQP는 `global_quality` 28, CBR은 bit rate로 설정합니다.
- FFmpeg 빌드: `ffmpeg/build.sh`에 `--enable-libmfx --enable-encoder=h264_qsv`를 넣고, `libmfx.pc`를 linkstub에 만듭니다(차의 libmfxhw64 스텁을 가리킵니다).
- 디코더(`scale_decoder.cpp`): `MFXInitEx`가 실패하면 `MFXInit`을 한 번 더 부르던 재시도를 없앴습니다. 실패 상태 코드는 `MFXInitEx failed: status N` 줄로 남깁니다.
- 확인: 이 PC에는 FFmpeg 헤더와 MSDK 런타임이 없어서 컴파일 검사를 하지 못했습니다. 빌드(build.sh)의 configure와 컴파일 결과, 차의 `h264_qsv opened` 줄과 `MFXInitEx failed` 줄로 확인합니다.
- 남은 문제: 디코더와 인코더가 같은 프로세스에서 각각 MSDK 세션을 엽니다. 이 조합이 크래시의 원인인지는 아직 모릅니다.

## 0.1.115: 디코더와 인코더를 모두 FFmpeg(h264_qsv, vpp_qsv)으로 (차에서 미검증)

- 디코더(`scale_decoder.cpp`를 새로 씀): FFmpeg `h264_qsv` 디코드 → `vpp_qsv`로 854x480 NV12 스케일 → 시스템 메모리로 복사 → 인코더 입력에 복사. MSDK 직접 호출(MFXInit 등)은 없습니다.
- 인코더(`encoder.cpp`를 새로 씀): FFmpeg `h264_qsv`, 입력은 시스템 메모리 NV12. 디코더의 QSV 장치를 `av_buffer_ref`로 같이 써서 MSDK 세션을 하나로 합칩니다.
- VA 래퍼(`vaCreateSurfaces` 정의)와 VA 진단은 코드에서 뺐습니다. 시작할 때 VA 진단을 돌리지 않습니다.
- `ffmpeg/build.sh`: `--enable-decoder=h264_qsv --enable-encoder=h264_qsv --enable-avfilter --enable-filter=buffer,buffersink,vpp_qsv`. 이미 있는 `libavfilter.a`가 없으면 FFmpeg을 다시 빌드합니다.
- 바뀐 동작: vpp_qsv는 비율을 유지하지 않고 854x480으로 늘립니다. 기존 MSDK 경로는 letterbox(검은 띠)였습니다. 1280x720 원본은 찌그러져 나옵니다. 16:9 원본이면 차이가 거의 없습니다.
- `--dev` 옵션을 뺐습니다(QSV 장치는 FFmpeg이 잡습니다).
- 확인: PC에서 컴파일하지 못했습니다(FFmpeg 헤더와 libmfx가 없음). 차에서 `h264_qsv opened`, `vpp_qsv graph ready`, `done, N frames` 줄을 봅니다. 실패하면 줄 중에서 어느 단계인지 봅니다.

## 0.1.115 (링크 순서): 스텁 라이브러리를 정적 FFmpeg 뒤로 옮김

- 링크 에러: `libavutil.a`의 `hwcontext_vaapi.o`가 `vaGetImage`, `vaMapBuffer` 등을 찾지 못했습니다. 공유 스텁(`libva.so.1`)이 정적 라이브러리보다 앞에 있어서 심볼이 안 풀린 것입니다. 스텁을 정적 FFmpeg 뒤로 옮겼습니다. 심볼은 스텁에 다 있습니다(확인함).

## 0.1.116: h264_qsv CQP와 링크 순서 (차에서 미검증)

- 인코더: CQP는 `qscale` 코덱 플래그와 `global_quality` 28로 설정합니다(플래그가 없으면 `global_quality`는 ICQ를 고릅니다).
- 빌드: 스텁 라이브러리를 정적 FFmpeg 뒤로 옮겨서 링크가 되게 했습니다.
- 확인: 차에서 `h264_qsv opened`, `vpp_qsv graph ready`, `done, N frames` 줄을 봅니다.

## 0.1.117: QSV 장치 생성 진단 (차에서 미검증)

- 0.1.116 차 로그(CBJNX6GP): `av_hwdevice_ctx_create (QSV) failed: rc -12`. 디코더 첫 단계에서 실패했습니다.
- 이번 빌드: 장치 경로를 `/dev/dri/renderD128`로 명시하고, FFmpeg의 자세한 로그를 stderr로 남깁니다.
- 0.1.117 갱신: 장치를 VA-API(`/dev/dri/renderD128`)로 먼저 만들고, 거기서 QSV를 `av_hwdevice_ctx_create_derived`로 파생합니다. 로그 레벨은 DEBUG입니다. 실패하면 `VA-API` 또는 `QSV from VA-API` 중 어느 단계인지 로그에 나옵니다.

## 0.1.118: VA 디스플레이를 직접 만들어 VA-API 장치에 넣음 (차에서 미검증)

- 0.1.117 차 로그(VU46Y9JS): FFmpeg이 `/dev/dri/renderD128`를 열 때 `No VA display found`(rc -22)로 실패했습니다. FFmpeg 내부 열기가 차에서 안 됩니다.
- 0.1.107에서 차의 `vaGetDisplayDRM(fd)` + `vaInitialize`는 성공했습니다. 이번 빌드는 같은 방법으로 디스플레이를 만들어 `AVVAAPIDeviceContext.display`에 넣고, 그 장치에서 QSV를 파생합니다.
- 확인: 차에서 `vaInitialize ok` 줄과 `h264_qsv`/`vpp_qsv` 줄, 인코더 결과를 봅니다.

## 0.1.119: QSV 파생 실패 단계 진단 로그 (차에서 미검증)

- 0.1.118 차 로그(GPHLWAJH): VA-API 장치는 성공, `av_hwdevice_ctx_create_derived(QSV from VA-API)`가 rc -12(ENOMEM)로 실패했습니다.
- FFmpeg 4.4.2 소스 확인: MFX 실패는 `AVERROR_UNKNOWN`으로 반환되므로 -12는 MFX 상태 코드가 아닙니다. `av_hwdevice_ctx_create_derived_opts`의 메모리 할당 경로에서 나옵니다.
- 이번 빌드는 코드 동작을 바꾸지 않고, 단계별 로그만 추가합니다: `av_hwdevice_ctx_alloc(QSV)` 결과, `av_buffer_ref(VA-API 장치)` 결과, derive 호출 전후 rc.
- 확인: 차에서 `diag:` 줄 세 개를 보고, 어느 단계에서 NULL/-12가 나오는지 확인합니다.
- 원인 확인: `ffmpeg/build/ffmpeg-root`의 `libavutil.a`, `libavcodec.a`, `libavfilter.a`에 QSV 심볼(`ff_hwcontext_type_qsv`, `ff_h264_qsv_encoder`, `ff_vf_vpp_qsv`)이 없습니다. `ffmpeg-4.4.2-broken/config.h`에 `CONFIG_QSV 0`, `CONFIG_LIBMFX 0`이 있습니다. 즉 차에서 받은 FFmpeg은 QSV 없이 빌드된 오래된 결과물입니다.
- 따라서 `av_hwdevice_ctx_alloc(QSV)`가 NULL을 반환하고, 파생 래퍼가 이를 -12로 돌려줬습니다. OOM이 아닙니다.
- `ffmpeg/build.sh`: 설정 전에 기존 트리를 `make distclean`으로 정리하고, 빌드 뒤에 QSV 심볼 세 개를 검사해 없으면 실패하도록 했습니다.
- `build.sh`: 기존 `ffmpeg-root`에 QSV 심볼이 없으면 FFmpeg을 다시 빌드합니다. 이전에는 `libavfilter.a`만 있으면 건너뛰었습니다.
- 확인: 빌드 로그에 `QSV symbols present` 줄이 나와야 합니다. 차에서는 `diag:` 줄의 alloc 결과가 ok가 되어야 합니다.
- 빌드 수정 (FFmpeg 빌드 중 `va/va_drm.h` 없음): FFmpeg `libavcodec/qsv_internal.h`가 `<va/va_drm.h>`를 include하는데, 벤더링된 libva 1.7.3 헤더에 이 파일이 없었습니다. `third_party/libva-1.7.3/va/va_drm.h`를 추가했습니다(`vaGetDisplayDRM` 선언만 있음, 스케일러의 선언과 호환).
- 링크 수정 (FFmpeg 빌드 성공 후 `MFXVideoUSER_Load` 미정의): FFmpeg `qsv.o`가 `MFXVideoUSER_Load`를 참조하는데, 차 libmfxhw64 심볼 목록에 없어 링크가 실패했습니다. `qsv_load_plugins()`는 `load_plugins` 옵션이 있을 때만 호출되므로 이 빌드에서는 호출되지 않습니다. `src/mfx_user_stub.cpp`에 실행 파일 쪽 정의(MFX_ERR_UNSUPPORTED를 반환)를 넣어 링크를 맞췄습니다.
- 확인: 차에서 스케일러가 기동하는지(`undefined symbol` 오류가 없는지)와 `h264_qsv opened` 줄을 봅니다.

## 0.1.120: 디코더가 QSV 프레임을 내도록 get_format 지정 (차에서 미검증)

- 0.1.119 차 로그(SMMQQ4HT): QSV 파생 rc 0, `h264_qsv` 인코더 열림(CQP qp28), 디코더는 `Format nv12 chosen by get_format()`로 시스템 메모리 NV12를 냈고, 스케일러가 `decoded frame has no hardware frames context`로 실패했습니다.
- 원인: `get_format` 콜백을 지정하지 않아 기본값(NV12)이 골랐습니다.
- 수정: 디코더 `get_format`에서 `AV_PIX_FMT_QSV`를 고르게 했습니다. vpp_qsv가 QSV 프레임을 받습니다.
- 확인: 차 로그에서 `Format qsv chosen`(또는 hardware frames 오류 없음), `vpp_qsv` 그래프 준비, `done` 줄을 봅니다.

## 0.1.121: 디코더 QSV 프레임 컨텍스트 생성 (차에서 미검증)

- 0.1.120 차 로그(CZKZ57QN): `Format qsv chosen by get_format()`인데도 `Decoder: output is system memory surface`, 그리고 `decoded frame has no hardware frames context`로 실패했습니다.
- 원인: FFmpeg 4.4 `qsvdec.c`는 `avctx->hw_frames_ctx`가 없으면 `MFX_IOPATTERN_OUT_SYSTEM_MEMORY`로 엽니다. get_format이 QSV를 골라도 프레임 컨텍스트를 만들지 않았습니다.
- 수정: `qsv_get_format`이 QSV를 고른 뒤 `avcodec_get_hw_frames_parameters` + `av_hwframe_ctx_init`으로 `avctx->hw_frames_ctx`를 만듭니다.
- 확인: 차 로그에서 `QSV frames context ready`, `output is video memory`(또는 시스템 메모리 출력 줄이 없어짐), 스케일 완료 줄을 봅니다. 실패하면 `get_format:` 오류 줄에 rc가 찍힙니다.

## 0.1.122: QSV 프레임 컨텍스트를 직접 만듦 (차에서 미검증)

- 0.1.121 차 로그(SDFNR5NK): `avcodec_get_hw_frames_parameters failed: rc -2 (ENOENT)` 다음에 `MFXVideoDECODE_Init`에서 SIGSEGV(139)로 죽었습니다. 프레임 컨텍스트가 없는 상태로 디코더를 초기화했기 때문입니다.
- 원인: `h264_qsv`에는 hwaccel `frame_params`가 없어서 `avcodec_get_hw_frames_parameters`가 ENOENT를 냅니다. FFmpeg 소스 확인 결과 이 함수는 hwaccel이 있는 디코더 전용입니다.
- 수정: `qsv_get_format`에서 `av_hwframe_ctx_alloc(device)`로 직접 만듭니다. format QSV, sw_format NV12, 디코더 크기를 16 배수로 맞춘 값, `initial_pool_size` 32. FFmpeg의 QSV 초기화가 VAAPI 자식 프레임과 디코더 대상 메모리 종류를 채웁니다.
- 확인: 차 로그에서 `get_format` 오류 줄이 없고, `MFXVideoDECODE_Init` 뒤에 신호 11이 없으며, 스케일 완료 줄이 나오는지 봅니다.

## 0.1.123: VA 드라이버 quirk로 표면 속성 생략 (차에서 미검증)

- 0.1.122 차 로그(ZCMCEPPA): QSV 파생과 인코더는 열렸지만 디코더 프레임 풀 생성에서 `Failed to create surface: 14 (the requested RT Format is not supported)` → `av_hwframe_ctx_init failed: rc -12` → 다음 `MFXVideoDECODE_Init`에서 신호 11.
- 원인: 차의 iHD 드라이버 quirk(`Intel iHD` → 0x4, `ATTRIB_MEMTYPE`)만 적용되어, FFmpeg이 `VASurfaceAttribPixelFormat` 속성을 붙인 채 표면을 만듭니다. 이 드라이버(16.7.4)는 그 속성을 가진 호출을 status 14로 거부합니다. 0.1.110에서 속성 없이 같은 크기(864x480)로 만든 호출은 status 0이었습니다.
- 수정: 디코더 VA-API 장치의 `driver_quirks`를 `USER_SET | SURFACE_ATTRIBUTES`로 지정해서, FFmpeg이 속성을 붙이지 않게 합니다.
- 확인: 차 로그에서 `Failed to create surface`가 없고 `QSV frames context ready`(또는 `get_format` 오류 없음), 신호 11 없음, 스케일 완료 줄을 봅니다.

## 0.1.124: 시스템 메모리 NV12 파이프라인 (vpp_qsv 제거, swscale 사용) (차에서 미검증)

- 근거: 0.1.122 차 로그(ZCMCEPPA)에서 QSV 비디오 메모리 프레임 풀이 VA status 14(`RT Format is not supported`)로 실패했습니다. 0.1.119/0.1.120 로그에서는 디코더가 NV12 시스템 메모리로 출력했고 `MFXVideoDECODE_Init`이 통과했으며, 인코더가 시스템 메모리 입력으로 열렸습니다.
- 수정 1: `qsv_get_format`이 NV12를 고릅니다. QSV 프레임 컨텍스트를 만들지 않습니다.
- 수정 2: `build_graph`, `frame_in`, `pull_out`과 vpp_qsv 그래프를 제거했습니다. 디코더 출력 검사는 `format == NV12`로 바뀌었습니다.
- 수정 3: 디코더 크기가 출력 크기와 같으면 그대로 복사하고, 다르면 `sws_scale`(NV12→NV12, bilinear)로 리사이즈합니다. `libswscale.a`를 링크에 추가했습니다.
- 확인: 차 로그에서 `decoder: h264_qsv, NV12 system memory`, 신호 11 없음, `encoder: h264_qsv opened`, 스케일 완료 줄(`chunk N done`)을 봅니다. 크기가 다르면 `swscale NV12 WxH -> ...` 줄이 나옵니다.

## 0.1.125

- Hardware scaling again: h264_qsv decode (video memory) -> vpp_qsv scale to out_w x out_h NV12 -> system NV12 copy -> h264_qsv encode. The CPU swscale path is removed from the link.
- VA-API device: `driver_quirks = USER_SET | SURFACE_ATTRIBUTES`, so FFmpeg does not add surface attributes the car's iHD (16.7.4) rejects (VA status 14 in 0.1.122).
- Per-stage timing printed at the end of each chunk: `decoder timing: frames N, decode X ms, vpp+sink Y ms, transfer Z ms, copy W ms, encoder callback V ms`. Encoder timing is still printed by the encoder.
- Log check after build: `vpp_qsv graph ready`, no `Failed to create surface`, no SIGSEGV, and `decoder timing` per chunk.

## 0.1.126

- Scaling moved to vpp_qsv in system-memory mode: h264_qsv decodes to system NV12 (get_format returns NV12), vpp_qsv gets NV12 system frames (no hw_frames_ctx on the input link, FFmpeg qsvvpp.c), scales to out_w x out_h, and the output is copied to the encoder buffers. No QSV surfaces and no VA surface creation in this path (the 0.1.125 video-memory path is dropped).
- vpp_qsv's filter context gets `hw_device_ctx` (the QSV device) so its MFX session is created from it.
- Still printed: `decoder timing` per chunk (decode / vpp+sink / transfer / copy / encoder callback). The transfer counter stays 0 in this path.
- Log check after build: `vpp_qsv graph ready (system NV12 in/out`, no `Failed to create surface`, and the vpp_qsv init or config error text if it fails.

## 0.1.127

- vpp_qsv graph per the reference layout: buffersrc NV12 (system memory, no hw_frames_ctx), vpp_qsv with hw_device_ctx set after alloc and before init, buffersink forced to NV12 via av_opt_set_int_list(pix_fmts). Output is always NV12.
- Failure text now names the step: `buffersink init failed (pix_fmts rc N)`, `vpp_qsv init failed`, `avfilter_graph_config (vpp_qsv) failed: rc N`.
- If the car log shows `Failed to create surface: 14` again inside avfilter_graph_config, FFmpeg's vpp_qsv forces hw frames for this iHD; the fallback is a direct MFXVideoVPP_Init/RunFrameVPPAsync wrapper with system-memory IOPattern (not done yet).

## 0.1.128

- Build fix (0.1.127 failed to link): `#include <libavutil/opt.h>` had been placed before the `extern "C"` block, which made av_strerror/av_log_set_level get C++ linkage. It is now inside the block.
- Otherwise identical to 0.1.127.

## 0.1.127 (build failed to link; see 0.1.128)

- 0.1.127 build fix: `#include <libavutil/opt.h>` had been placed before the `extern "C"` block, which made av_strerror/av_log_set_level get C++ linkage (undefined reference at link). It is now inside the block.

## 0.1.129

- Fix for the 0.1.128 failure (log H9UQ9RLF, 17:34:21 local): `vpp_qsv` failed with `Failed to create a qsvvpp: invalid video parameters (-15)`. The buffersrc had `fr:0/1` (no frame rate), and MSDK VPP needs a frame rate. buffersrc now sets frame_rate 24000/1001 (the stream's 23.976 fps).
- The VA surface error is gone in this build (the system-memory vpp path works up to the VPP config step).

## 0.1.130

- Log DDEW8ZZD (0.1.129, car, 17:38 local) finished: exit 0, 691 frames, wall 34 s. `vpp_qsv graph ready (system NV12 in/out, source 1920x1080 -> 852x480)`. `decoder timing: frames 691, decode 50 ms, vpp+sink 17704 ms, transfer 0 ms, copy 336 ms, encoder callback 726 ms`. encoder `encode 748 ms`.
- Reading of that log: the "decode 50 ms" figure only timed avcodec_receive_frame, not the decode work itself (done in avcodec_send_packet). So the decode time was not measured. The 17.7 s is the vpp_qsv pull (MSDK VPP per frame, about 24 ms per frame) plus sink.
- 0.1.130 adds the missing timers: `decoder timing 2: send_packet (decode) X ms, buffersrc_add Y ms`. No change to the processing path.

## 0.1.131

- Car report: the picture is black with 0.1.129 (log DDEW8ZZD ran to exit 0 and 691 frames, so the failure is in the picture data, not in the process).
- Diagnostic only: every 60 frames the scaler logs the mean luma of the decoder output (`diag luma IN frame N`) and of the vpp_qsv output as encoded (`diag luma OUT frame N`). Black is about 16. If IN is normal and OUT is about 16, the vpp_qsv system-memory output is black. If both are normal, the problem is after the encoder copy.

## 0.1.132

- Analysis (log DC9RSFCZ, 0.1.131): luma IN and OUT match, so vpp_qsv does not darken the picture. Per 691 frames: send_packet (decode) 15.5 s, vpp+sink 17.6 s, encoder 0.74 s. The scaled chunk was not decoded by the player (anidec watchdog, video 0).
- CPU time next to wall time: `decoder timing 2: send_packet (decode) wall X ms cpu Y ms`, `decoder timing 3: vpp pull wall X ms cpu Y ms` (process CPU, all threads). CPU close to wall means the CPU is busy; CPU far below wall means waits on the hardware or MSDK.
- Step 1 of the plan: `async_depth` 8 on the h264_qsv decoder and the h264_qsv encoder, set before avcodec_open2 (FFmpeg 4.4 default is 4). The log prints the rc.
- vpp_qsv: FFmpeg 4.4 has no async_depth option for it. qsvvpp.c sets AsyncDepth = 1 and calls MFXVideoCORE_SyncOperation after every RunFrameVPPAsync, so VPP is synchronous per frame. Not changed here.
- Step 2 (zero-copy via anidec's allocator) is not started.

## 0.1.133

- Diagnostic only (no change to the output). Why: the player (anidec) decodes no video from scaled chunks (log F9Z36ZQB, video 0). Its seek_point (index.cpp) starts only from a keyframe whose access unit carries an SPS (NAL 7), and the MSDK decoder needs SPS/PPS to start. The scaler does not set AV_CODEC_FLAG_GLOBAL_HEADER, so SPS/PPS should be in-band, but that was not verified.
- encoder.cpp: the first 3 keyframes are logged with their NAL types (SPS, PPS, IDR) and their first 5 bytes; close() logs the keyframe count, how many keyframes carry SPS and PPS, and the extradata size.
- main.cpp: logs the chunk byte count and the index record count, to compare with the file size.
- Not done yet: the MSDK decode/VPP port (planned as 0.1.134 after the diagnosis).
- Next: build, run one chunk, and send the log. If keyframes lack SPS, the fix is to put SPS/PPS before each IDR in the encoder output.

## 0.1.134

- Decoder: the Intel Media SDK is called directly, as anidec does (rideani-anidec src/decoder_msdk.cpp), instead of FFmpeg's h264_qsv decoder and vpp_qsv filter. Decode uses opaque surfaces with GPU copy (MFXInitEx GPUCopy on, MFXVideoCORE_SetHandle with the VA display); VPP takes the opaque surfaces and writes system-memory NV12 at align16(out_w) x align16(out_h), with the crop set to out_w x out_h; the picture is copied into the encoder's input as before.
- Decode AsyncDepth 4 (anidec uses 1): frames in flight inside MSDK. VPP AsyncDepth 1, one output surface, each run synchronised.
- Kept: the VA display (vaGetDisplayDRM + vaInitialize), FFmpeg's VA-API device on it, and the QSV device derived from it for the encoder (device()). The encoder (FFmpeg h264_qsv, async_depth 8) is unchanged.
- Makefile: -I$(ANIDEC)/abi/include for scale_decoder.o (mfx/mfxvideo.h).
- Not changed: the encoder output. The 0.1.133 keyframe NAL diagnostics stay in place.
- Limit: a picture size change inside a chunk stops the chunk with an error (anidec restarts the stream; the scaler does not).
- Not built or run here (no FFmpeg headers and no QSV on this machine). Check: build, then the timing lines (decode, vpp) and the keyframe lines.

## 0.1.135

- Log only (no change to the output). After the chunk is written, main.cpp reads each keyframe's bytes back from the chunk file, using its index record (pos, size). For each keyframe it logs the record number, pts, pos, size, the bytes it could read, and the NAL types (SPS 7, PPS 8, IDR 5). A summary line gives the keyframes in the chunk and how many carry an SPS or a PPS.
- Why: the player (anidec) starts only from a keyframe that carries an SPS (index.cpp seek_point). This log shows whether the encoder's keyframes do.

## 0.1.136

- Encoder: repeat_pps 1 (FFmpeg default 0 = MSDK RepeatPPS off). SPS and PPS are put in front of every IDR, so each keyframe can start a stream. Found by reading FFmpeg 4.4.2 qsvenc.c and qsvenc_h264.c: the option defaults to 0 and is passed as RepeatPPS. Check: the 0.1.135 keyframe lines should show SPS on every keyframe.
- Encoder: 10 input slots (was 4), more than async_depth 8, so a slot is no longer still referenced by the encoder when it comes round (av_frame_make_writable copied the picture before).
- Decoder: feed() checks the VA display, not the session. Before, a feed after flush() failed with "not initialised".
- Decoder: a VPP run without a sync point is an error. Before, the frame was dropped silently and the sink's time queue went one frame short.
- Decoder: FFmpeg log level WARNING (was DEBUG).
- main.cpp: comment corrected to 852 x 480 (the value was already 852).
- Not checked: a leak in the encoder's drain() on an error path. There is none: the packet is freed after the loop.

## 0.1.137

- Encoder: after encoding, each keyframe (IDR) is checked for SPS and PPS in its own bytes. If one is missing, the encoder's extradata (SPS and PPS) is put in front of that keyframe, and its index record counts the added bytes. A keyframe that already has both is not changed. If the extradata is not usable (not Annex-B, or without SPS and PPS), the encode fails with an error instead of writing a keyframe the player cannot start from.
- The close line gives the number of keyframes that got the prefix ("prefixed").
- Why conservative: the check runs on each keyframe, so nothing is duplicated where the encoder already put SPS and PPS in.
- Not verified yet: that the encoder's extradata is Annex-B with both parameter sets (the code checks it at run time and fails loudly if not).

## 0.1.138

- Log only (no change to the output). The decoder now logs what the Media SDK does, to find the first failure:
  - the session's API version and implementation (MFXQueryVersion, MFXQueryIMPL);
  - the stream as DecodeHeader read it: status, codec, profile, level, picture size, crop, frame rate, chroma, FourCC, aspect ratio, DecodedOrder, the access unit's size and NAL types;
  - the surface counts (decode and VPP suggestions, pool size), and the status of MFXVideoDECODE_Init and MFXVideoVPP_Init with the VPP output rect;
  - the first 20 DecodeFrameAsync calls (status, output and sync present, bytes left), then any call that fails or returns a warning;
  - decode warnings (first 20), and the first 5 frames (pts, corrupted flag, crop, pitch, mean luma);
  - at flush, counters: access units, decode calls, MORE_DATA, MORE_SURFACE, device busy, warnings, VPP MORE_DATA.
- Every MSDK error now carries the status name, not only the number.

## 0.1.139

- Decoder: VPP runs asynchronously into a ring of 4 NV12 pictures (was one picture, synchronised after every frame). The sync is taken in submission order; a picture is copied into the encoder's buffer and handed on then. Why: VPP wall time was 3.4 to 4.1 s per chunk with about half of that CPU, so the decoder waited for VPP each frame. The pool has 4 more surfaces so decode can run ahead of VPP.
- Decoder: stop() waits for pictures still in VPP before the session closes; flush() delivers them first.
- main.cpp: an input line per chunk: bytes, access units, keyframes, duration, bitrate, mean access unit size. Compare with the output line (bytes, frames, bitrate).
- Not verified: that MSDK keeps an input surface locked while VPP still reads it (the decode loop picks only unlocked surfaces). Check the frame lines and the luma of the first frames.

## 0.1.140

- 데몬(`anid.js`)과 fetcher(`anifetch.py`)가 스케일러를 `--kbps 800`으로 부릅니다(이전: `--kbps 0`, CQP qp28). 0.1.82 이후 CQP였던 탓에 20초 chunk가 22~60MB(약 9~24 Mbit/s)가 되어 원본(약 4.7MB)의 5~10배였습니다. 800 kbit/s CBR이면 20초 chunk는 약 2MB입니다.
- 스케일러 코드는 바뀌지 않았습니다. `--kbps 800`은 기존 CBR 경로(`encoder.cpp`의 `bit_rate`)입니다.
- 차에서 검증 전입니다. 확인할 것: chunk 크기(약 2MB 안팎), 화질, 재생.

## 0.1.141

- rideani-d 0.1.141 (anid.js, anifetch.py)과 함께 나갑니다. 스케일러 코드는 바뀌지 않았습니다.

## 0.1.143

- No aniscaler change. The version is bumped with the rideani-d daemon (the seek wait end fix in `anid.js`).

## 0.1.144

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(맨 위 섹션). 코드 변경 없음.
