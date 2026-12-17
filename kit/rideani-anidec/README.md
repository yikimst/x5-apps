# anidec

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

The video half of RideAni (BMW iDrive 7 MGU, Apollo Lake,
Intel HD 505). Reads what the car's fetcher (`jap-rideani-d/anifetch.py`) writes, decodes H.264
or VP9 (profile 0, through the unit's VP9 decoder plugin) on the GPU with the unit's Intel Media SDK, scales it with MSDK VPP and writes
I420 frames to mgu-render's video file `/dev/shm/mgu-video-rideani` (MGVF,
mgu-render `PROTOCOL.md`, "Video"), paced by the audio clock that `anid.js`
sends on stdin.

The decoder (`src/decoder_msdk.*`), the NAL reader (`src/nal_reader.*`,
`test/nal_reader_test.cpp`), the ABI tools (`tools/*.py`), the symbol lists
(`abi/*.symbols`) and `docker/Dockerfile` are copied from Robert Nisipeanu's
waze-on-cluster, GPL-3.0-or-later (`abi/libvsomeip3.so.3.symbols`: MPL-2.0),
their notices kept. Changes to the
decoder: display order (`DecodedOrder 0`) with per-access-unit timestamps,
VPP fit/fill into the output size, NV12 handed out instead of an atlas, and
MSDK GPU copy (`MFXInitEx`, `GPUCopy ON`) for the VPP output to system memory.

## Build

```sh
export TMPDIR=$HOME/tmp-docker     # macOS: Docker cannot mount /var/folders
make test      # host: NAL reader, MGYI index, MGVF writer, pacing/seek/tail/eof on a fake decoder
make target    # build/target/anidec, in the image of docker/Dockerfile
               # (Ubuntu 18.04, gcc 7.5, glibc 2.27), against stubs of the unit's
               # libmfxhw64 / libva / libva-drm (abi/*.symbols), imports and glibc checked
```

Nothing is copied from the unit: the binary links the unit's
`/usr/lib/libmfxhw64.so`, `libva.so.1`, `libva-drm.so.1` at run time.

## Interface

```
anidec --dir <folder> --rect <W>x<H> [--fill] [--no-upscale] [--log <file>]
```

- `<folder>`: `index.bin` (MGYI) and `video.h264` (Annex-B), or
  `video.h264.part` while it is still being fetched (the rename keeps the
  inode, so the open file follows). Both may grow; anidec waits for them.
  The index's u32 at offset 20 is the codec: 0 (every index before VP9, and
  every H.264 one) = H.264 Annex-B; `"VP9 "` = the same file name holding raw
  VP9 frames, one index record per frame (a superframe is one record, passed
  whole), key = a keyframe = a seek and start point.
- `--rect`: MGVF frame size, default 1280x720; even, 16..2048, `W*H*3` at most
  12 MiB. Fit (letterbox/pillarbox, black bars) by display aspect, filling instead when that crops at most 15 %; `--fill`
  crops the centre instead.
- `--no-upscale`: the frame is the picture alone, no bars, at most at the
  source's resolution (rows): a 854x480 video fitted into 1920x720 is a
  854x480 frame, filled it is the 854x320 centre band; a 1080p one is scaled
  down to 1280x720. The picture keeps the aspect it had in the rect (nearest
  even width), so the renderer's op 19, which fits the frame into the rect the
  app gives it, puts it where the bars did (within 1 px on the full layout)
  when the app draws into the rect's aspect (RideAni 0.6.6, `vbox`).
  The MGVF file is opened at `--rect` and resized to the first frame, and again
  whenever the decoder's frame size changes (`src/fit.h`, `test_fit`).
- `--log`: log file (appended); stderr otherwise.

stdin, one command a line (EOF = quit):

| Command | Effect |
|---|---|
| `clock <elapsed_ms> <mono_ms>` | media position `elapsed_ms` was true at CLOCK_MONOTONIC `mono_ms`; pos = elapsed + (now − mono) |
| `pause` / `resume` | freeze pos / re-anchor it at now; after 60 s of pause the decoder session closes, and `resume` then seeks to the paused pos first (below) |
| `seek <ms>` | restart at the last keyframe ≤ ms whose access unit has an SPS, decode without VPP up to ms; shows the target frame at once (also while paused or before any clock); re-anchors the clock to ms until the next `clock` |
| `video 0` / `video 1` | stop decoding and writing and close the decoder session (the clock still runs) / seek to the current pos and go on |
| `quit` | exit 0 |

Before the first `clock` (and while paused) anidec shows one frame (the first,
or the seek target) and holds. A frame is shown when pts ≤ pos + 8 ms, dropped
when more than 2 frame durations late; frames certain to be late are decoded
without VPP.

Idle: an open MSDK session costs ~4 % of a core with nothing to decode (one
worker thread waking ~855 times/s, car, 2026-11-24). So after 60 s of `pause`,
on `video 0`, and at `eof` (its own flush), anidec ends the session but stays up:
the MGVF file keeps its last frame on screen, and stdin and the stats stay as
they were. `resume` after an idle close seeks to the paused pos (a new session
from the keyframe before it, up to one GOP decoded unseen: ~0.3-1 s); `seek` and
`video 1` seek anyway. No command or event changed.

stdout, JSON lines:

```
{"ev":"ready","w":1280,"h":720,"fps":30.000,"src_w":1280,"src_h":720}     w,h = --rect (the MGVF size until the first frame)
{"ev":"stats","decoded":N,"shown":N,"dropped":N,"late_ms":x,"cpu_pct":x,"fps":x,"pos_ms":N}   every 2 s
{"ev":"eof"}
{"ev":"error","msg":"..."}
```

`decoded`/`shown`/`dropped` are totals since start; `fps` is frames shown a
second over the last 2 s; `late_ms` the mean (pos − pts) of the frames shown
in it (≈ −8: shown 8 ms ahead); `cpu_pct` this process, % of one core.
`eof`: every indexed frame shown or dropped, and `video.h264` exists under
its final name (the fetcher writes no other marker). A `.part` that stops
growing is a stall (anid.js shows buffering), never the end. anidec stays up after `eof` (a `seek` plays again).

Exit codes: 0 quit, 1 decoder init failed, 2 bad arguments / MGVF file, 4 the
index's codec cannot be decoded here (an `error` event first: the VP9 plugin
did not load or register, the first frame failed, or 30 records gave no
frame; anid.js then fetches the video again as H.264), 70 fatal signal or
exception.

VP9: `dlopen("/usr/lib/mediasdk/libmfx_vp9d_hw64.so")` once, then per MSDK
session `CreatePlugin(a922394d8d87452f878c51f2fc9b4131)`, `GetPluginParam`,
`MFXVideoUSER_Register(session, Type)`, as the MSDK dispatcher's
`MFXVideoUSER_Load` does (`Unregister` before `MFXClose`). Checked offline under
the unit's ld.so on the rootfs copy: `CreatePlugin` and `GetPluginParam` (type
1 = decode, codec `VP9 `, API 1.24; a VP8 UID is refused); registering it in
a software (libmfxsw64) session returns `MFX_ERR_UNSUPPORTED`. Registering on
the GPU, decoding, opaque surfaces into VPP, seeks and superframes are
car-only. A superframe is fed whole; if the plugin takes only its hidden frame
and answers MORE_DATA with the rest left in the bitstream, the decoder calls
it again on the rest.

## MGVF output

`/dev/shm/mgu-video-rideani`: created with `O_NOFOLLOW`, 0600, `fchown` to
`nobody` (a warning in the log when not root), 64-byte header + 3 slots,
BT.709 limited range. The writer fills slot (slot+1)%3, then stores slot,
then seq+1 (release). The frame size follows the decoder's frames (with
`--no-upscale` they are smaller than `--rect`): the file is truncated and
re-extended at the new size, seq carried on (a new header with seq 0 would
make the renderer read a black slot), then the frame is written. The file is left in place on exit (the app drops the
video). A restart truncates and re-extends the same inode: safe, mgu-render
reads it with `pread` (gfx.c), never `mmap`, so a shrink cannot SIGBUS it.

Running as `nobody` (anid.js): `/dev/dri/renderD128` is `root:video 0660`, so
the unit needs `SupplementaryGroups=video` or `init` fails (exit 1); a
root-owned `/dev/shm/mgu-video-rideani` left by a root run blocks a `nobody`
anidec (exit 2); `fchown` to nobody only works as root, otherwise the file
stays the caller's uid, which mgu-render also accepts.

## Crash rules

`prctl(PR_SET_DUMPABLE, 0)` and `RLIMIT_CORE 0` first; SEGV/BUS/FPE/ILL/ABRT/
QUIT/TRAP/SYS on a `sigaltstack` write one line and `_exit(70)`;
`std::set_terminate` → `_exit(70)`; `main` in try/catch; built `-DNDEBUG`.

## Measured on the unit (2026-11-02, 30 s runs, fake clock, nothing displaying the file)

| Sample | Output | fps shown | drops | anidec CPU | RSS | system |
|---|---|---|---|---|---|---|
| 720p30 Main, no B (3 Mbit/s) | 1280x720 fit | 30.0 | 0 | 17 % of a core | 28 MB | 158 → 214 % of 400 |
| 1080p25 High, B frames | 1280x720 fit | 25.0 | 0 | 15 % of a core | 31 MB | 159 → 215 % of 400 |

Without GPU copy (`ANIDEC_GPUCOPY=2`) an MSDK thread copying VPP's output from
the tiled GPU surface takes anidec to 65 % of a core at 720p. With decoding
running, the unit's other busy processes (natp, vsomeipd, AVB, ALSA routing)
also use ~30 % more CPU than idle (they did not with anidec up and `video 0`),
so the whole-system cost is ~55 % of one core, not 15 %.

A 1080p frame at pts 20000 captured from the file after `seek 20000`
matches ffmpeg's display frame 500 (mean |ΔY| 0.3; neighbours 1.0+): display
order, timestamps and planes are right.

## Not done

- VP9 is checked on the unit only (no software VP9 to compare with): mgu-yt's anidec
  with this code played a 720p60 VP9 video for 30 s there at ~26 % CPU.
- The renderer never displayed the file (no app yet).
- No catch-up seek: a clock far ahead of the video (without `seek`) is caught
  up by decoding without VPP (~450 fps at 720p) rather than jumping.
- An IDR without its own SPS is not a seek point (h264_mp4toannexb repeats
  SPS/PPS before every IDR, so this does not happen with the fetcher's streams).
- Colour matrix is always BT.709 limited (YouTube's); the stream's VUI is not read.

## Dockerfile 줄바꿈 (버전 변경 없음)

- `docker/Dockerfile`이 Windows 줄바꿈(CRLF)이라 Docker 빌드의 RUN 줄이 깨질 수 있어 LF로 고쳤습니다. 내용은 그대로입니다.

## 0.1.22: 리뷰 수정 (영상 처리, 종료, 자원)

코드 리뷰(2026-12-11)에서 나온 항목을 고쳤습니다. 차에서는 아직 확인하지 않았습니다. 이 절을 쓴 시점에 `build/anidec`은 예전 바이너리이므로, `build_wsl.sh`로 다시 빌드해서 `../rideani-d/build/anidec`에 복사한 뒤 함께 커밋해야 합니다.

- **큰 화면에서 종료하지 않음** (`fit.h`, `mgvf.cpp`, `player.cpp`): `--no-upscale`에서 원본이 MGVF 한도(변 2048, w*h*3 12 MiB)를 넘으면 한도 안으로 줄입니다. 이전에는 프레임을 거부해서 anidec이 종료했습니다. `Mgvf::open`은 크기를 검사한 뒤에야 예전 매핑을 닫고, `is_open()`으로 닫힌 상태를 알 수 있게 했습니다. 리사이즈 실패는 그 프레임만 버리고 다음 프레임에 다시 시도합니다(이전에는 `fatal`로 종료).
- **디코드 오류 뒤 키프레임까지 대기** (`player.cpp`): 디코드 실패 뒤에는 `resync_`가 켜져서, 다음 키프레임 전의 프레임은 디코더에 넣지 않습니다. 참조가 깨진 프레임이 계속 나오지 않습니다.
- **GPU 동기화 실패 뒤 세션 다시 열기** (`decoder_msdk.cpp`): `SyncOperation`이 1초 안에 끝나지 않으면 `reset_pending`을 세우고, 세션을 닫은 뒤 다시 엽니다. GPU가 아직 쓰고 있는 VPP 출력 버퍼와 디코더 표면을 다음 호출이 재사용하지 않습니다.
- **손상된 index와 record** (`index.cpp`, `player.cpp`): `refresh()`는 개수를 4096개씩 나눠 읽습니다(헤더 개수가 실제보다 크면 그만큼만 읽음, 이전에는 개수만큼 버퍼를 만들었습니다). record 크기가 32 MiB를 넘으면 건너뛰고 키프레임까지 대기합니다.
- **video.h264 교체 감지** (`player.cpp`): 열린 파일의 inode가 `video.h264`(또는 `.part`)와 다르면 종료 코드 5(`kVideoReplaced`)로 끝납니다. 이전에는 지워진 파일의 디스크립터를 계속 읽었습니다. `.part`에서 `video.h264`로 이름을 바꾼 경우는 같은 inode라 바뀌지 않습니다.
- **stdout이 막혀도 멈추지 않음** (`main.cpp`): stdout을 비블로킹으로 쓰고, 못 쓴 줄은 `poll(POLLOUT)`이 열릴 때 씁니다. 대기 줄이 1 MiB를 넘으면 그 이벤트를 버리고 로그에 남깁니다. 종료 전 `drain_out()`으로 마지막 오류 줄을 짧게 기다립니다.
- **로그 회전** (`main.cpp`): `--log` 파일이 1 MiB를 넘으면 `<file>.1`로 옮기고 새로 씁니다(한 개만 보관).
- **테스트 추가** (`test/player_test.cpp`): 큰 화면의 축소 범위와 손상된 index 개수를 검사합니다. 빈 파일 `fwrite`의 UBSan 경고(테스트만)를 고쳤습니다.

확인: 호스트 `make test`와 ASan/UBSan(`-fsanitize=address,undefined`) 모두 통과. `main.cpp`, `decoder_msdk.cpp`, `nal_reader.cpp`는 `-fsyntax-only -Werror`로 확인했습니다. 확인 안 됨: 하드웨어 경로(CAR-ONLY), 재연결 시 종료 코드 5 처리(anid.js가 다시 시작하는지), 비블로킹 stdout의 실제 동작, 로그 회전.

## 0.1.24: 음성 조각의 끝을 화면이 알림 (`chunk` / `chunk_end`, 프레임 개수 기준)

- 데몬이 `chunk <rec_end>`를 보냅니다. `rec_end`는 그 조각까지 `index.bin`에 쓴 영상 레코드의 개수입니다(길이나 시간을 계산하지 않습니다). 같은 값은 한 번만 받고, 오름차순이어야 합니다.
- 플레이어는 레코드 0 ~ `rec_end-1`의 가장 큰 pts(`bound_pts_`)를 구합니다. 화면에 그 이상의 프레임이 나가는 순간 `{"ev":"chunk_end","rec_end":N,"pts":P}`를 한 번 보냅니다. 시계가 아니라 프레임이 기준입니다.
- 레코드는 색인이 가진 것만 셉니다. 아직 색인에 없는 레코드까지의 경계는 그 레코드가 들어온 뒤에 풀립니다.
- 탐색(`seek`)은 탐색 위치 이전에 끝난 경계를 건너뜁니다. 건너뛴 경계는 다시 보고하지 않습니다.
- `test/player_test.cpp`의 `test_chunk_end`: 한 번씩 보고, 중복 무시, 탐색 뒤 보고, 새 경계 보고를 확인합니다. `make test` 통과.
- **바이너리**: `build/anidec`은 아직 예전 것입니다. WSL에서 `build_wsl.sh`로 다시 빌드해 `build/anidec`을 커밋해야 데몬이 이 이벤트를 받습니다.
- 확인 안 됨: 차에서 화면 경계와 소리 파일 교체가 맞는지, 마지막 조각 뒤의 동작.

## 조각 파일 열기 (`open` / `chunk_done`, 아직 데몬이 쓰지 않음)

- 영상을 조각마다 따로 둡니다(`video/NNNNNN.h264`, `video/NNNNNN.idx`). 데몬이 `open <id> <video> <index>`를 보내면 플레이어가 입력을 그 조각 파일로 바꿉니다. 프로세스는 다시 시작하지 않고, 디코더를 비우고 큐와 색인을 버립니다. 경로에는 공백이 없어야 합니다(마지막 공백으로 두 경로를 나눕니다).
- 조각 파일은 다 쓴 뒤에 이름이 붙으므로 자라는 파일을 기다리지 않습니다. 그래서 조각이 바뀌어도 `video.h264` 교체 검사(종료 5)는 하지 않습니다.
- 조각의 마지막 프레임까지 나가고 큐가 비면 `{"ev":"chunk_done","id":N}`를 한 번 보냅니다(한 파일의 `eof`에 해당). 이후 데몬이 다음 조각을 `open`하거나 끝냅니다.
- 조각을 연 뒤 첫 프레임은 항상 보입니다(`still_`). 시계 위치와 맞추려면 데몬이 `seek <ms>`를 보냅니다. 조각 파일의 pts는 영상 전체 시간(ms)이므로 시계를 바꿀 필요가 없습니다.
- 조각 파일을 열 수 없거나 색인이 없으면 `error`를 보내고 종료 코드 6(`kChunkFailed`)으로 끝납니다.
- `test/player_test.cpp`의 `test_chunks`: 두 조각을 차례로 재생하고(`chunk_done` 1, 2), 두 번째 조각에서 탐색하고, 첫 조각으로 되돌아가고, 없는 파일을 열면 종료 6인지 확인합니다. `make test` 통과.
- **바이너리**: 0.1.32 빌드에서 `open`/`chunk_done`이 들어간 `build/anidec`을 다시 만들었습니다(아래 0.1.32 절).
- 데몬(`rideani-d` 0.1.26)이 이 명령을 씁니다. 옵션 `chunkFiles`가 켜져 있을 때만 쓰므로, 이 바이너리를 빌드해 차에 올린 뒤에 켭니다.
- 조각은 재생 중에는 지우지 않습니다. 재생이 끝나면 데몬이 영상 폴더를 지웁니다(기존 규칙).

## 0.1.32: 바이너리 다시 빌드 (`open` / `chunk_done` 포함)

- 소스 변경은 위 "조각 파일 열기" 절과 같습니다(`Player::open_chunk`, `Index::reset`, `chunk_done`, `test_chunks`). 이번 절에서 소스를 더 바꾸지 않았습니다.
- 버전 표기: 이 바이너리의 버전은 빌드 때 `git describe`로 정해집니다(`Makefile`의 `VERSION`, `-DANIDEC_VERSION`). 코드 상수는 없어서 이번 커밋이 버전입니다.
- 빌드: WSL에서 `build_wsl.sh`로 만들어 `kit/rideani-d/build/anidec`에 복사했습니다. 이 바이너리를 쓰는 데몬은 `rideani-d` 0.1.32입니다(`chunkFiles` 옵션을 켜야 `open`을 씁니다).
- 확인: `make test`(`nal_reader_test`, `player_test`)는 소스가 같을 때 통과했습니다.


## 0.1.34: `--version` (설정 화면에 해시 표시)

- `anidec --version`은 `ANIDEC_VERSION`(빌드 때 `git describe`, 커밋 해시)을 한 줄로 출력하고 끝납니다. 재생 인자는 받지 않습니다.
- 데몬이 이 값을 읽어 설정 화면에 보입니다(`rideani-d` 0.1.34). 이 줄을 쓰려면 새로 빌드해야 합니다. 옛 빌드는 `--version`을 모르므로 설정에 `-`가 나옵니다.
- 확인: `g++ -fsyntax-only -Werror` 통과.

## 0.1.97: 로그 시각을 Los Angeles 시간으로

- `log_line`이 TZ를 `PST8PDT,M3.2.0,M11.1.0`으로 맞춰 Los Angeles 시간으로 찍습니다. 차에서 쓰려면 `build_wsl.sh`로 다시 빌드해 `rideani-d/build/anidec`을 바꾸고 커밋해야 합니다.
- 확인: 이 환경에서는 컴파일하지 않았습니다(MSDK 스텁 없음). 빌드 후 로그 한 줄로 확인하세요.

## 0.1.98: 영상이 꺼졌거나 세션이 닫히면 명령이 올 때까지 깨지 않는다

- 바꾼 것: `player.cpp`의 `step()`이 영상이 꺼졌거나(`video_on_` false) 세션이 닫혔을 때(`closed_`) 100ms 대신 -1을 돌려줍니다. 그러면 메인 루프의 `poll`이 명령(stdin)이 올 때까지 기다립니다. 영상 켜기, 재개, 탐색 명령은 모두 stdin으로 오므로 그때 깨어납니다.
- 그대로 둔 것: 입력 파일이 아직 없을 때(`open_inputs` 실패)의 100ms 대기는 파일이 생기기를 기다리는 것이므로 유지합니다.
- 주의: 통계 출력(`stats`)은 깨어날 때만 찍히므로, 유휴 중에는 통계 줄이 늦게 나올 수 있습니다.
- 확인 안 됨: 소리만 나는 재생에서 영상을 다시 켰을 때 바로 이어지는지, 일시정지 60초 뒤 세션이 닫힌 뒤 재개가 되는지.
- 버전: 이 폴더에는 `component.json`이나 `VERSION`이 없어서 README 절 번호로만 표시합니다.

