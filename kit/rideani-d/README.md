# rideani-d

## 버전 규칙 (매 커밋)

- 소스를 고치면 버전을 올립니다. 소스 쪽 버전 표기(`anid.js`의 VERSION, `source.py` 독스트링)와 `component.json`의 version을 **같은 값으로 같이** 올립니다. 둘 중 하나만 올리면 안 됩니다.
- README 맨 아래에 새 버전 절을 씁니다(왜 올렸는지, 바뀐 것, 확인 안 된 것).
- 커밋 메시지에 버전을 적습니다.
- **빌드 요청이 오면** 먼저 이 README의 "필독: 배포 방식"을 다시 읽습니다. 빌드 결과물(예: `build/anidec`, `build/anidlp.pyz`)은 `build/`에 복사해서 Git에 같이 커밋합니다. 빌드 절차(`build_wsl.sh`, `tools/build_pyz.sh`, `tools/rebuild_ov.sh` 등)는 필독 항목과 해당 README에 적힌 대로 따릅니다.

## 필독: 배포 방식 (GitHub → MGU Store → 차)

- GitHub에 올리면 MGU Store가 소스를 내려받아 **차에서 빌드하고 설치**합니다.
- 그래서 저장소에 있는 소스가 곧 배포 내용입니다. 버전(`component.json`, `VERSION`)과 README 기록을 맞춰서 올립니다.
- 네이티브 바이너리(`kit/rideani-d/build/anidec`, `build/anidlp.pyz`)를 새로 빌드했다면 `build/`에 복사하고 **Git에 커밋**합니다. 두 파일은 Git에 추적되는 파일입니다. `anidec`은 WSL에서 `kit/rideani-anidec/build_wsl.sh`로 빌드하고, `anidlp.pyz`는 `kit/rideani-d/tools/build_pyz.sh`로 빌드합니다.
- `build/anidec`과 `build/anidlp.pyz`는 Git에 추적되는 빌드 결과입니다. 바꿨으면 함께 커밋해야 Store가 같은 바이너리를 받습니다.
- **Store는 `component.json`의 `files`에 적힌 파일만 차로 보냅니다.** 새 바이너리나 파일을 넣으면 `files`에도 반드시 추가합니다. 빠지면 차에서 파일이 없습니다(0.1.52: `rideani-aniscaler`가 빠져서 `missing`이 났습니다).
- 현재 차로 가는 바이너리: `anidec`, `anidlp.pyz`, `rideani-aniscaler`(모두 버전 폴더 루트, `files` 목록에 있음).

## 작업 규칙 (모든 작업 전에 먼저 읽기)

- 코드(.cpp, .h, .js, .py, 설정 JSON)를 하나라도 고치면 **무조건 버전을 올린다**. 이 파일(README)의 맨 아래에 새 절을 쓰고 `component.json`(또는 `app.json`)의 `version`을 같이 올린다.
- 바이너리를 바꿨다면 `tools/rebuild_ov.sh`로 다시 만들고, 패키지 루트 `lane-camera-sidecar`에 복사한 뒤 `cmp`로 같은 파일인지 확인한다.
- 커밋 전에 `git status`로 바뀐 파일을 모두 확인한다. 커밋 메시지에는 버전과 변경 내용을 쓴다.
- 대화 기록이 없어도 이 규칙은 그대로 따른다. 작업을 시작하기 전에 이 README를 다시 읽는다.

The car-side daemon of RideAni (`anid.js`, Node 8, root, `rideani-d.service`), packaged as an
mgu-deploy tool with the video decoder `anidec` (built in `../anidec`). yt-dlp, search and thumbnails all
run on the car. A video played is deleted once it stops; a download (since 0.5.0, below) stays until removed and plays
with no network.

- audio: BMW MediaPlayer over SOME/IP (`/usr/lib/someip.node`), source 1046 → sink 1024,
  `playFile` on `cache/<id>/audio.m4a`. The two services' descriptions (`CommandControl` for the connection,
  `MediaPlayer` for the player), each from the first source that has it, found once at start:
  1. MainApp's `/usr/lib/oap-mainapp/src-gen/` (made from MainApp's own manifest when it was built; 2021 MainApps
     do not list these two);
  2. the unit's catalog `/etc/oap/someip/someip-interfaces.json`, through the firmware's own generator (loaded
     from MainApp's `AppManagement.js` by `kit/tools/oapgen/gen.js`, shipped as `oapgen.js`; nothing of BMW's
     ships). A child (`anid.js --someip-gen`) does it, into the root-only `state/someip.json`, at each start;
  3. a built-in description of our P18_23w44 unit's two services, limited to what `anid.js` uses.

  Logged once: `someip: CommandControl from MainApp|catalog|built-in`, MainApp's version and, when the catalog was
  read, its entries for services 0xB020 and 0xB042 (name, version, instances), then per service what goes to
  `buildProxy` (`someip: in use <service> <id> <version> <instance>=<id>`, plus `lacks ...` for a member `anid.js`
  uses that is not there: a src-gen file is used unchecked). With a built-in description and
  no answer, the log, the health check's `audio` row and the play error say `This car's software (<os-release
  VERSION>) does not offer the audio connection RideAni uses`, logged again only when the reason changes.
- video: `anidec --dir cache/<id> --rect WxH [--fill] --log /var/opt/rideani-d/log/anidec.log`, which
  writes `/dev/shm/mgu-video-rideani` for mgu-render; paced by `clock <elapsed_ms> <mono_ms>` lines.
- media: `/var/opt/rideani-d/cache/<id>/` {meta.json, thumb.rgba, audio.m4a, index.bin, video.h264, and
  `audio.head.m4a` while the rest of the audio downloads}, written on the car by the fetcher (below).

## Architecture

Every internet request runs as the daemon's fetch uid (below, "Internet: the fetch uid"), never root:

- `anifetch.py` in mgu-python (`/var/opt/mgu-python/current/bin/python3 -I`), with yt-dlp from
  `anidlp.pyz` on its `sys.path`, fetches the playing video straight into its cache dir
  (`cache/<id>/`); yt-dlp's own cache is `/var/opt/rideani-d/cache/anidlp`.
- Playable gate: a play starts once enough of the files is on disk to play, not when the download
  ends; until then the state is `preparing` and `pct` is the download progress towards playable.
- Audio (0.2.1): `playFile` needs a complete file, so the fetcher downloads the audio format yt-dlp picked
  itself, 4 parallel `Range` requests (1 MB, then 2 MB chunks, handed out in file order; googlevideo
  paces each connection), into `audio.src.m4a`; yt-dlp's own download is the fallback (no `filesize`,
  not https, or a range failing 3 times). Once the gap-free prefix holds max(60 s, 1.5 x the rest's
  estimated download time) of samples, it writes `audio.head.m4a`, a plain MP4 of just those, and says
  `audio_head {ms}`. The daemon starts on `audio_head` (or `audio_ready`) + 10 s of video, playing the head.
- Track info: BMW's MediaPlayer takes only a path (`playFile`, `setTime`: no title or artist), so the car shows
  what the file says. Both files carry iTunes tags in `moov/udta/meta/ilst`: the title (`©nam`), the channel
  (`©ART`) and the video's `mqdefault.jpg` thumbnail (`covr`), fetched alongside the audio (playback never
  waits for it; the head has it if it came in time, `audio.m4a` waits up to 5 s). No picture: no cover, no failure.
  Newer firmware's MediaPlayer reports what it read (`currentItemMetadata`, read-only: it has no setter): the daemon
  logs text values by their length only, so no title reaches a log report: `player metadata: TITLE(42 chars) ARTIST(12 chars) COVER_FILE(30 chars)` (`journalctl -u rideani-d | grep "player metadata"`).
- Head -> full: on `audio_ready` the daemon calls `playFile(audio.m4a)` on the live connection, then
  `setTime` at the clock (extrapolated from the last tick: anidec keeps running) and deletes the head; the
  player's times and states between the two are ignored, and its times below the target for 3 s after.
  Paused at that moment: `resume` does it (as after a STOP mid-file). Within 1.5 s of the head's end, or a
  seek past it, before `audio_ready`: the player and anidec pause there, the state is `playing` with
  `buffering: true` (never `ended`), and `audio_ready` resumes there. The fetcher dying with only the
  head: fetched again, twice at most (below, "Rules"), then `error`. A cached video (audio.m4a there) plays it at
  once, as before. The switch itself (a restart of the file, then the seek) may be audible: not measured on the car
  yet.
- Buffering: if playback catches up with the download, the `state` event says `buffering: true`
  until enough data is there again.
- Search: InnerTube (`/youtubei/v1/search`) from the daemon, through the same fetch helper.
- Thumbnails: `thumb.js` in jap-node22 fetches `i.ytimg.com/vi/<id>/mqdefault.jpg` (8 s, no
  redirects, ≤ 2 MB, any status but 200 fails: private videos get a 404 placeholder), decodes it
  with the vendored jpeg-js decoder (baseline and progressive; the car has no image library),
  resamples to 320x180 if needed and writes 230400 bytes RGBA on stdout. DNS: the uplink lease's
  servers (`--lease`, default `/run/mgu-uplink/lease.json`), else the system resolver.

## Videos in RAM (WP8)

Only a window of the playing video is kept, mostly in RAM, not the whole video on the head unit's flash (`/var/opt`,
about 1.1 GB an hour of 720p before). By [@7amoody1985](https://github.com/7amoody1985)
([#14](https://github.com/JustAnotherPU/ridetube/issues/14), [#20](https://github.com/JustAnotherPU/ridetube/pull/20)).

- Where: the unit mounts a tmpfs capped at 256 MB at `/run/rideani-media` (`ExecStartPre`; unmounted at stop, kept
  when busy). anid.js uses it only when that folder is itself a tmpfs mount point (never a folder on `/run` or `/dev/shm`,
  which have no such cap). The audio, `meta.json` and `stream-info.json` stay in the cache folder on flash, as before:
  the car's player needs the whole audio file anyway. Only `video.h264` and `index.bin` go to `<ram>/<id>`, or, when the
  window does not fit there, to `<cache>/<id>/win` on flash (ext4 punches holes too). The log says which at start
  (`video windows in RAM: ...` / `video windows on flash: ...`) and at each fetch.
- `anifetch.py fetch --stream 120000,45000 [--video-dir <ram>/<id> --budget N] [--start-ms N]`: the video's https format
  is read from its index, from the fragment holding `--start-ms` on: an H.264 MP4's `sidx` (after `moov`), a VP9 WebM's
  Cues (before the first Cluster, as YouTube writes them, or where the SeekHead says). Every fragment or cued cluster
  starts on a keyframe. The video comes in Range requests of 2 MiB, each only while less than the window's ahead is
  fetched past playback (anid.js writes `pos <ms>` on the fetcher's stdin, at most once a second, at once for a seek).
  `video.h264` is hole-punched (`fallocate PUNCH_HOLE`) up to the last keyframe the window's behind before it, also
  while the fetch waits for room. anidec is unchanged: it preads each frame at its own offset, and every H.264 keyframe
  carries its SPS/PPS. The index keeps the times a fetch from 0 would give.
- The window: 120 s ahead and 45 s behind, cut to about 48 MiB at the format's bitrate (16 MiB of it behind, ahead never
  under 15 s): the whole 120 s + 45 s up to about 2.4 Mbit/s (YouTube's 720p H.264 is usually well under), about
  67 s + 34 s at 4 Mbit/s. The `stream` event says what it took
  (`ahead_ms`, `behind_ms`, `dir`, `stored`, `codec`), and anid.js takes the behind from it.
- RAM or flash: in RAM when `MemAvailable` (`/proc/meminfo`) is at least 600 MB, the plan fits the budget (256 MB) and
  the tmpfs's free space, and punching frees blocks there. Else the same window on flash. While playing in RAM, the
  fetch also waits while `MemAvailable` is under 600 MB (the head unit has 5.6 GB, about 2 GB available, and zram swap,
  which gains nothing on compressed video). The flash window waits under 256 MiB free.
- The whole video, as before WP8 (`{"ev":"spill","why"}`; `stored: flash`): a format with no ranges or size, no
  duration, no usable `sidx` or Cues, or no hole punching even on flash. The play goes on from 0 to the end as a normal
  whole fetch, whatever the resume point. A download's video (`saved/<id>`) is always fetched whole, and a downloaded
  video plays from its files with no fetch. Pressing Download on a video that streams downloads it once the play stops.
- The link: each Range request is tried again for as long as anid.js feeds the window (1, 2, 4, 8 s, then every 15 s),
  with `{"ev":"net","ok":false}` once and `{"ev":"net","ok":true,"tries"}` when it is back. A 403/404/410 (the stream URL
  expired after ~6 h, or moved) looks the video up again for the same format and size: at once the first time, after
  the backoff the next ones, and the fetch fails after 3 lookups with no byte in between. Meanwhile `buffering` is true
  whenever playback is past what is fetched, with or without a fetcher running.
- The start: the first range covers 10 s past the start point (from the index, not a blind 2 MiB), and the fetcher says
  its progress before each request and each wait, so the play starts once 6 s are in.
- Restream (`--start-ms N --video-only --info <dir>/stream-info.json`, the first fetch's lookup): the video again from
  the fragment holding N, in a fresh `video.h264`/`index.bin` (RAM or flash, planned again), anidec again once its index
  starts, while the sound plays on from the whole `audio.m4a`. For: a seek before what the window surely holds or more
  than 30 s past what is fetched; playback 30 s past what is fetched (a dropped link: the video from there, not the
  gap; at most every 10 s); a fetcher that ended early (after a wait, 5 times a video at most). A newer restream while
  the last fetcher still exits waits for it, and only the newest goes on. What the window surely holds is computed by
  anid.js: the fetcher punches only below the furthest `pos` it was told minus its behind, so a seek above that bound
  (plus 2 s) never lands in a punched part, whenever the `trim` event arrives.
- Not covered: a seek in the first seconds of a play, before `audio.m4a` is whole, moves the window only (a restream
  would stop the fetch that writes the audio); nothing is punched that early.

## Updating yt-dlp

`anidlp.pyz` is built from the official yt-dlp zipapp of a pinned GitHub release
(`https://github.com/yt-dlp/yt-dlp/releases`, Unlicense), checked by sha256; no yt-dlp code is kept here.

1. Set `YTDLP_VERSION` and `YTDLP_SHA256` in `tools/build_pyz.sh` (the release's `SHA2-256SUMS`, file `yt-dlp`).
2. `./build.sh` (rebuilds `build/anidlp.pyz`, runs the tests, packs).
3. Bump `version` in `component.json`.
4. Install the new artifact through the Store; its `check` (`check.sh`) rolls back a pyz that does not load.

### On the car, between releases

YouTube changes break yt-dlp now and then, and a fixed yt-dlp is usually out within days. While the app's setting
"Update yt-dlp by itself" is on (the default; the daemon keeps it in `state/anidlp.json`), the daemon runs
`anifetch.py update --cache-dir cache/anidlp` as the fetch uid, 2 minutes after its start, then daily (an hour after a
look that failed), and after a play fails past its retries (not a refused video) once an hour has passed since the
last look; only with the uplink's lease and not while a play is preparing. `update`:

1. reads the newest release's tag from where `https://github.com/yt-dlp/yt-dlp/releases/latest` redirects, and stops
   when it is not newer than both `anidlp.pyz` and the last update;
2. downloads that release's `SHA2-256SUMS` and its `yt-dlp` zipapp (at most 32 MiB) and checks the zipapp's sha256
   against the `yt-dlp` line, and that the zipapp says that version;
3. repacks it as `tools/build_pyz.sh` does (`yt_dlp`, `yt_dlp_ejs` and `__main__.py` only, no native code, every
   module precompiled), at nice 10;
4. imports it in a fresh mgu-python (as `check.sh` does), then names it in `cache/anidlp/pyz/current.json`
   (`{version, pyz, sha256}`) and removes older updates.

`fetch`, `extract` and the spare `serve` then get `--pyz cache/anidlp/pyz/<version>/anidlp.pyz` (only a file inside
that folder); the setting off, or no update, `anidlp.pyz` as before. The update only ever runs as the fetch uid, never
as root, and `check.sh` still checks the shipped `anidlp.pyz`. The `anidlp` command (cap `anidlp`, `{auto}`) sets it, and the
`anidlp` event (`{auto, version, bundled, checking}`) answers it and follows each look. To go back by hand (root):

    rm -rf /var/opt/rideani-d/cache/anidlp/pyz

## Self-check on the car (root)

    /var/opt/mgu-python/current/bin/python3 -I /var/opt/rideani-d/current/anifetch.py check --cache-dir /var/opt/rideani-d/cache/anidlp
    U=$(sed 's/.*"fetch":\([0-9]*\).*/\1/' /var/opt/rideani-d/state/uids.json); /var/opt/mgu-python/current/bin/python3 -I -c "import os,sys;u=int(sys.argv[1]);os.setgroups([]);os.setgid(u);os.setuid(u);os.execv('/var/opt/jap-node22/current/bin/node',['node','/var/opt/rideani-d/current/thumb.js','dQw4w9WgXcQ'])" $U | wc -c    # 230400
    sh /var/opt/rideani-d/current/check.sh    # offline; exit 0

The first two need the internet, which the uplink gives the fetch uid, never root: `anifetch.py check`
drops to that uid itself (from `state/uids.json`); `thumb.js` does not, so the second line runs it
as that uid. `check.sh` is the install `check`: yt-dlp (and `yt_dlp_ejs`) import from
`anidlp.pyz` in mgu-python, and node22 loads the JPEG decoder and `thumb.js`.

## Control socket `/run/rideani-d/ctl.sock` (`<app uid>:root` 0600, below "Security notes"), JSON lines

The audio head is internal: `time.total` is the video's length, not the head's.

App → daemon (every `case` of `onLine` in `anid.js`, no more, no fewer: `test_anid.js` checks the two match):

| cmd | |
|---|---|
| `{"cmd":"hello","app":"0.4.0","lang":"ru","region":"RU"}` | → `hello` `{service, caps, clock?}`. `lang` (`^[a-z]{2}$`) and `region` (`^[A-Z]{2}$`) are optional; one that does not match is dropped (logged), never refused. Both hold for this connection only, kept for the `hl` / `gl` of its feed, search and related requests. `caps` lists only what this build really answers, from the frozen names `health`, `related`, `hist`, `anidlp`, `remote`, `proxy`, `stream`, `download`; this build: `related`, `hist`, `health`, `remote`, `anidlp`, `download`, `proxy`, and `stream` where the videos go to RAM (below, "Videos in RAM"). A service older than 0.4.0 answers `error` `unknown cmd hello`: the app reads that as no caps |
| `{"cmd":"status"}` | → `state` (and `time` when known) |
| `{"cmd":"search","q":".."}` | → `results` (InnerTube), or `error` `empty search` / `search offline` |
| `{"cmd":"thumb","id":".."}` | → `thumb` (cache `thumb.rgba` first, else `thumb.js` on the car; nothing if neither works, or if the length is neither 57600 nor 230400) |
| `{"cmd":"prefetch","id":".."}` | the stream lookup (`anifetch.py extract`) ahead of a likely play, while the controller rests on a tile; nothing is answered. Skipped when cached, being prepared or looked up in the last 25 min; one at a time (the last one asked waits) |
| `{"cmd":"play","id":"..","rect":"WxH","fill":bool,"at":ms,"quality":q,"skip":[cat],"noUpscale":bool,"next":[{"id","title","channel"}]}` | cached and ready: plays; else fetches with `anifetch.py` (`preparing` + pct, `retry` between tries), plays once playable. `at`: YouTube's own resume point (the tile's `start_s`; none: looked up in the account's History, 2.5 s at most, when signed in); `quality`: `360`, `480`, `720`, else auto (720 on Wi-Fi or no uplink known, 480 on phone data); `skip`: the SponsorBlock categories skipped (default `sponsor`, `selfpromo`, `interaction`, `intro`). Starts at the furthest of where this car left it (`positions`, unless finished) and YouTube's point (0.5.4). `noUpscale` true (app 0.6.6, service 0.5.6): anidec gets `--no-upscale` (the picture at most at the video's own size, no bars; the app draws it where the bars put it), kept over quality restarts. `next` (hud-up-next): the app's upcoming videos (the rest of its row, shelf or playlist), at most 5 kept, video ids only, kept over quality restarts; just before each `playFile` the service gives the player `createPlaylist` (this video, then those) and once `setCombiListMode` `COMPLETE_PLAYLIST`, so the instrument cluster and the head-up display list them. A player that lacks or refuses it: logged once (`cluster list: off`), not asked again until the service restarts, playback unchanged. An older service ignores `next`. The head-up display's top line ("Online source") is the car's label for this player slot: `setDeviceInfoName` was answered OK but left `deviceInfo`'s name empty (type `INT_MASS_STORAGE`, set by the player), so the service does not send it |
| `{"cmd":"pause"}` / `{"cmd":"resume"}` | `sendButtonEvent PAUSE/PLAY` + anidec `pause`/`resume` |
| `{"cmd":"seek","ms":N}` | absolute; `setTime` + anidec `seek N` |
| `{"cmd":"video","on":bool}` | anidec `video 1/0` (audio unaffected) |
| `{"cmd":"loop","on":bool}` | (0.5.5, cap `loop`) the app's Repeat, for this connection (a client replacing another mid-video keeps it for that video until it says `loop` again): at the audio's end the video plays again from 0 instead of `ended` (state stays `playing`, `time` goes back to 0). Nothing is fetched again but a stream's video window from 0: the lookup and the audio stay, and the car's audio connection is made again as a resume does |
| `{"cmd":"fill","on":bool}` | zoom while playing: anidec again at the clock with `--fill` or without; the sound plays on; the same mode: nothing |
| `{"cmd":"quality","quality":q}` | while playing, at another height (as `play`): the video fetched again from where it is (in the first 10 s too), paused if it was; the same height: nothing. A pause, resume, seek, stop or play sent during that restart is applied or cancels it |
| `{"cmd":"stop"}` | STOP, disconnect, anidec `quit` (SIGKILL after 1 s) |
| `{"cmd":"positions"}` | → `positions` |
| `{"cmd":"auth_status"}` | → `auth` |
| `{"cmd":"auth"}` | signed in, or a code still valid: → that `auth` again; else a new device code → `auth` `code`, then polled until `signed_in`, `signed_out` (expired, denied) or `error` |
| `{"cmd":"sign_out"}` | deletes the account → `auth` `signed_out` |
| `{"cmd":"feed","which":"home\|subs\|wl\|hist\|liked"}` | → `feed` (items, or error `signed out` / `feed offline` / `unknown feed`). `hist` (`FEhistory`, the watch history) and `liked` (`VLLL`) are new in 0.4.0, cap `hist`; an older service answers them `unknown feed` |
| `{"cmd":"channels"}` | → `channels` (every subscription; kept 10 min), or its error as `feed` |
| `{"cmd":"channel","id":"UC.."}` | → `channel` (its page), or its error as `feed`, or `bad channel` |
| `{"cmd":"playlists"}` | → `playlists` (the account's playlists, or error as `feed`) |
| `{"cmd":"playlist","id":".."}` | → `playlist` (its videos, or error as `feed`, or `bad playlist`) |
| `{"cmd":"send_logs","app":"0.4.0"}` | the recent log and the health check's lines, redacted, to the log relay (below, "Log reports") → `logs_sent` or `logs_error`; a second one while one is on its way is ignored |
| `{"cmd":"health"}` | 0.4.0, cap `health`: → one `{"ev":"health","key","ok","text"}` per check as each one ends, then `{"ev":"health","done":true}`, all within about 8 s. The 12 keys: `service`, `node`, `node22`, `python`, `anidlp`, `uid`, `lease`, `dns`, `tls`, `free`, `audio`, `socket` (`anidlp`, `dns` and `tls` from `anifetch.py check --json`, run as the fetch uid). Every key is answered; a check that could not run says `not checked: <why>`. `text` is one short line with no address (IP, MAC), video id or title |
| `{"cmd":"related","id":".."}` | 0.4.0, cap `related`: → `{"ev":"related","id","items":[item]}` (the TVHTML5 watch-next tiles, the video itself left out, ≤ 100; kept 10 min per video and language) or `{"ev":"related","id","error"}` (`bad id`, `related offline`) |
| `{"cmd":"comments","id":"..","sort":s}` | 0.5.9, cap `comments`: → `{"ev":"comments","id","sort","items":[{"a":author,"t":text,"l":likes,"r":replies,"w":when,"i":its id,"p":its author's picture URL}],"count"}` (`sort`: `top` (the default) or `new`, the sort menu's second item; `count`: the watch page's comment count as it shows it, "2,4 k", or ""; the watch page's comments as the WEB client reads them, anonymous, in hello's language; ≤ 40, ≤ 600 characters each; `p` only on YouTube's image hosts, else ""; kept 10 min per sort, with each thread's replies continuation) or `{"ev":"comments","id","sort","error"}` (`bad id`, `comments offline`). Only the count is logged |
| `{"cmd":"replies","id":"..","c":"..","sort":s}` | 0.5.9, cap `comments`: comment `c`'s (an `i`) first replies, from the continuation the kept comments of that sort hold (the comments asked again when they are gone) → `{"ev":"replies","id","c","items":[item]}` (the comments' item shape, ≤ 20; kept with them) or `{"ev":"replies","id","c","error"}` (`none`: it has no replies continuation, `offline`, `bad id`). Only the count is logged |
| `{"cmd":"avatar","u":".."}` | 0.5.9, cap `comments`: a comment's `p` → `thumb.js --avatar` as the fetch uid → `{"ev":"avatar","u","w":64,"h":64,"rgba"}` (kept in `cache/avatars/`, the newest 300); nothing when it fails (the app keeps the initial). Only `https://yt3`/`yt4` `.ggpht.com` or `.googleusercontent.com` URLs: anything else is logged and dropped, never fetched |
| `{"cmd":"moments","id":".."}` | 0.5.9, cap `ask`: signed in, the moments of YouTube's Ask summary (as `summary`, never the Gemini key) → `{"ev":"moments","id","items":[{"ms","text"}]}` (time order, ≤ 30, ≤ 100 characters; the app's chapters for a video that has none; kept with the summary, 1 h) or `{"ev":"moments","id","error"}` (`signin`, `noask`, `failed`, `offline`, `bad id`). Only the count is logged |
| `{"cmd":"summary","id":".."}` | 0.5.9, cap `summary`: signed in, YouTube's own Ask (TVHTML5 `/next` → the Ask panel's Summarize chip → `get_panel`, as YouTube's TV apps); else, with the user's key, Gemini (`gemini-flash-latest`) watches the video's YouTube link. Hello's language → `{"ev":"summary","id","text","from":"youtube"\|"gemini"}` (plain text, "- " points, ≤ 4000 characters; kept 1 h) or `{"ev":"summary","id","error"}` (`nokey`: signed out and no key, `noask`: YouTube does not offer it and no key, `badkey`, `quota`, `failed`, `offline`, `bad id`; kept 5 min). The user's own key (below); only lengths and HTTP statuses are logged |
| `{"cmd":"ask","id":".."}` | 0.5.9, cap `ask`: YouTube's own Ask on the signed-in account (TVHTML5 `/next`, its Ask panel, as YouTube's TV apps) → `{"ev":"ask","id","title","note","foot":[text,"Gemini"],"chips":[text]}` (YouTube's own words in hello's language: the panel's title, its AI warning, its "Ask Gemini" line, ≤ 8 suggested questions) or `{"ev":"ask","id","error"}` (`signin`, `noask`: not offered for this video, `offline`, `bad id`). The questions' continuations stay in the service. Only counts are logged |
| `{"cmd":"ask_chip","id":"..","i":n}` | 0.5.9, cap `ask`: suggested question `i` of the last `ask` (or of the last answer's follow-ups) → `get_panel` → `{"ev":"ask_answer","id","i","blocks":[block],"chips":[text]}`, block `{"text"}`, `{"text","ts","ms"}` (a moment of the video: its time as shown, its offset to seek to) or `{"videos":[item]}`; `chips`: the follow-up questions, which replace the last ones. Or `{"ev":"ask_answer","id","error"}` (`stale`: no such question here, ask `ask` again; `busy`: another question is under way; `failed`, `signin`, `offline`); on an error the last questions stay. No question or answer is logged |
| `{"cmd":"gemini_key","key":null}` | 0.5.9, cap `summary`: the app's Remove key: `state/gemini.json` deleted → `{"ev":"gemini","set":false}`. Only `null`: a key is set from the phone page, never through this socket |
| `{"cmd":"anidlp","auto":bool}` | 0.4.1, cap `anidlp` (WP6): `auto` optional (sets the self-update on or off, kept in `state/anidlp.json`) → `{"ev":"anidlp","auto","version","bundled","checking"}`, also after each look for a newer yt-dlp (above, "On the car, between releases"). `version`: the yt-dlp fetches use; `bundled`: `anidlp.pyz`'s, known after the first look |
| `{"cmd":"remote","on":bool,"lang"?}` | 0.4.1, cap `remote` (WP9): the phone remote on or off (below, "Phone remote"); `lang` the app's language for the phone page (`en fr nl de es it pt ru zh-CN`, anything else: `en`) → `{"ev":"remote","on","url","expires"}`: `url` `http://<hotspot address>:8471/#<token>` while on and the hotspot has an address, else null; `expires` the seconds left; `error` (with `on` false) when it could not be turned on. `on` not a bool: only that event. Off by default; off again after 1 hour with no phone action, when the app goes away, when its server stops and at exit |
| `{"cmd":"library"}` | 0.5.0, cap `download`: → `library` (below) |
| `{"cmd":"download","id":"..","meta":{"title","channel","duration_s"},"quality":q}` | 0.5.0, cap `download`: keeps the video on the car (`cache/saved/<id>`, root's) → `library`. Fetched one at a time by `anifetch.py fetch` as the fetch uid, into the video's folder as a play fetches it, at `quality`'s height (as `play`); never while a play starts, plays or is paused (a play stops the download, which starts again from scratch later), and only with 4 GB free in the cache's file system (else its item says `not enough space`). After 3 failures (1 for a refused video) it is given up: `download failed` (asked again: tried again). Kept until `remove`: the cleanup after a play and the thumbnails' cap skip it. A downloaded video plays from its files, with no network. `meta` (the tile's) names it until the fetch's own `meta.json` |
| `{"cmd":"remove","id":".."}` | 0.5.0, cap `download`: forgets the download, stops it if it is being fetched, deletes its files (the one playing: once it stops) and its thumbnail → `library` |
| `{"cmd":"subtitle","id":"lib-N"}` | 0.1.152, cap `subtitle`: the library item's subtitle (the server's SRT, kept as `library/<n>/subtitle.srt`, fetched when missing) → `{"ev":"subtitle","id","cues":[[startMs,endMs,text],...]}` (`cues` []: none, or the server failed); text one line of 200 at most, up to 5000 cues |
| `{"cmd":"auto_download","max":N}` | 0.5.0, cap `download`: auto-downloads (kept in `state/autodl.json`; absent: off): `max` 0 (off) to 10, the newest Subscriptions videos not watched to the end (no Shorts, live or members-only videos, up to 1 hour), looked for every 30 min while signed in and on Wi-Fi (the uplink lease's `wlan*`: never on phone data, never with no lease) → `{"ev":"auto_download","max"}`. Their items carry `auto: true`; one goes once watched, when newer videos push it out, or when `max` goes down |
| `{"cmd":"proxy","mode":"store\|off"}` | 0.5.3, cap `proxy`: the app's "Use the MGU Store's proxy" switch. `store` (the default) uses the Store's proxy when one is set there, `off` goes direct; kept in `state/proxy.json` → `{"ev":"proxy","mode","store"}` (`store`: whether the Store has a proxy set, a wrong one included; also sent when that changes, so the app's switch can follow the Store until the user flips it). Any other mode: `error` `bad proxy mode`. Only on or off: the address is the Store's alone (below, "Through the MGU Store's proxy"), so no client of the socket can send the account's traffic somewhere else |

A command not in this table: `{"ev":"error","msg":"unknown cmd <cmd>"}`. A command of the table whose package has not
landed: `{"ev":"error","cmd":"<cmd>","msg":"not implemented <cmd>"}`; the app sends none of them unless `hello` listed its cap.

Daemon → app:

- `{"ev":"hello","service":"0.4.0","caps":[..]}`: the answer to `hello` (above). `"clock":"2026-10-13"` is added
  only while the head unit's clock is wrong (below, "Security notes"): the date the head unit shows. The app then warns
  the driver.
- `{"ev":"clock","clock":"2026-10-13"|null}`: the clock went wrong, or right again (`null`), after `hello`. Checked at
  each fetch, lookup, request and health check.
- `{"ev":"state","state":"idle|preparing|playing|paused|ended|error","pct","id","title","buffering"}`; with cap
  `stream`, `"stored":"ram|flash"` too while a video is loaded: where it is held (below, "Videos in RAM").
- `{"ev":"time","elapsed","total"}` (ms, ≤ 4/s).
- `{"ev":"results","q","items":[item]}` (`meta: ["12K views"]` when there is a view count).
- `{"ev":"thumb","id","w","h","rgba":"<base64 w*h*4 bytes>"}` (320x180; 160x90 from caches older than 0.1.6; the size comes
  from the length; a 320x180 line is ~307 kB).
- `{"ev":"error","msg"}` (with `cmd` for a command not implemented yet). A play that failed carries `"offline":true` when
  the car had no uplink lease or the fetch failed for the network (the app then points to the downloads).
- 0.5.0, cap `download`: `{"ev":"library","items":[{id,title,channel,duration_s,ready,pct?,error?,auto?}]}`: the downloads,
  newest asked first, sent on each change. `ready`: on the car, playable offline; else queued, or being fetched (`pct`
  0-99), or `error` `download failed` / `not enough space`. `{"ev":"auto_download","max"}`: the setting (above).
- `{"ev":"retry","id","n","msg"}`: the fetch of the video being prepared failed (the network, not the video), tried again
  after a wait; `n` counts from 1.
- `{"ev":"extras","id","chapters":[[ms,title]],"segments":[[ms,ms,category]]}`: the playing video's chapters (yt-dlp's)
  and SponsorBlock segments (`sponsor`, `selfpromo`, `interaction`, `intro`, `outro`, `music_offtopic`), at the play and
  again when the segments come in.
- `{"ev":"skipped","category","ms"}`: a SponsorBlock segment of a `skip` category was skipped (`ms`: its length).
- `{"ev":"positions","items":[{id,ms,total,done,at,title,channel,duration_s}]}`: where each video played on this car was
  left, newest first (`at`: when, epoch ms; `done`: within 5 % or 5 s of its end), at most 300.
- `{"ev":"auth","state":"signed_out|code|signed_in|error","code","url","expires" (s left, with code),"msg" (with error)}`.
- `{"ev":"feed","which","items":[item],"shelves":[{title,items:[item]}]}` or `{"ev":"feed","which","error"}` (feed thumbs:
  `thumb`).
- `{"ev":"channels","items":[{id,title,handle}]}` or `{"ev":"channels","error"}`: the subscriptions, A-Z.
- `{"ev":"channel","id","items":[item],"shelves":[..]}` or `{"ev":"channel","id","error"}`: a channel's page (Videos,
  Popular...), as `feed`.
- `{"ev":"playlists",..}`, `{"ev":"playlist",..}`, `{"ev":"logs_sent",..}`, `{"ev":"logs_error",..}`: below.
- 0.4.0 / 0.4.1, cap-gated: `{"ev":"health",..}`, `{"ev":"related",..}`, `{"ev":"anidlp",..}` (shapes in the table).
- 0.5.9, caps `comments`, `summary` and `ask`: `{"ev":"comments",..}`, `{"ev":"replies",..}`, `{"ev":"avatar",..}`, `{"ev":"summary",..}`, `{"ev":"ask",..}`, `{"ev":"ask_answer",..}`, `{"ev":"moments",..}` (the table); `{"ev":"gemini","set":bool}`
  after every `hello` and whenever the key is saved or removed: whether the service holds a Gemini API key. The key is the
  user's own (free at aistudio.google.com/apikey), pasted on the phone remote's page: the page's child sends
  `{"cmd":"gemini_key","key"}` on remote.sock, root checks its shape (`AIza` + 35) and keeps it in `state/gemini.json`
  (root 0600). It goes to generativelanguage.googleapis.com in a header only, through the fetch uid and the Store's proxy
  as every request; never to the app, a log line or a report.
- 0.5.3, cap `proxy`: `{"ev":"proxy","mode":"store|off","store":bool}`, the answer to `proxy` and whenever a proxy is set or cleared in the Store (the table).
- 0.4.1: `{"ev":"remote","on","url","expires"}` (above); `{"ev":"remote_do","do":"search|play","q"|"id"}`: a phone action
  the app carries out itself (the parked rule and the screen stay the app's): `q` a search (≤ 200 characters), `id` a
  video id (`ID_RE`), both checked again by root. Not yet implemented: `{"ev":"net","proxy","ok"}`.

An item is `{id,title,channel,duration_s,meta}`, plus `watched_pct` (the account's progress on the tile), `start_s` (its
resume point) and `members: true` (a members-only badge) when the tile has them; `meta` = the texts of the tile's second
line as YouTube writes them, without
the `•` and the badges (`["125K views","1 day ago"]`, `[]` when none), `short: true` for a Short (the app decides
whether it shows them), and `live: true` for a live stream or an upcoming premiere (`duration_s` null; not playable yet,
the app shows a LIVE tag and does not ask to play it). `items`: every video tile once, page order, ≤ 100 (`wl` and `liked`:
≤ 1000, read 15 a page since 0.4.3, the first page sent at once with `partial: true` and `shelves: []`, then the whole list).
`shelves`: YouTube's rows in page order (≤ 8, ≤ 12 tiles each, video tiles and Shorts only, deduped per row, empty rows
dropped); `title` is the row header, else the channel when all its tiles share one (Subscriptions' per-channel rows), else `""`.
Watch later is a playlist with no rows: `shelves: []`, use `items`.
`{"ev":"playlists","items":[{id,title,count,meta,thumb}]}` or `{"ev":"playlists","error"}`: the library page's playlists, page
order, each once, Watch later left out (`feed` `wl` has it). `count` is the tile's "N videos" (null when it shows none), `meta`
its other texts (`["Private","Updated today"]`), `thumb` the video whose picture the tile shows (ask it with `thumb`; null when
none). `{"ev":"playlist","id","title","items":[item]}` or `{"ev":"playlist","id","error"}`: a playlist's videos (≤ 1000 since 0.4.3, YouTube's next pages read 15 at a time, the first page sent at once with `partial: true`
and the whole list after it; before, the first 15), `title`
its name (`""` when the page has none).
`{"ev":"logs_sent","id":"ABC123"}`: the relay took the report, `id` is the code the user quotes in a GitHub issue.
`{"ev":"logs_error","msg":"closed|busy|offline|failed"}`: reporting switched off at the relay (410), too many reports
(429), no answer (no network, no internet uid, the relay down), anything else; never the relay's own text.

`state` carries `buffering` (bool; true while playback waits for the fetch), and `preparing`'s `pct`
is the fetch's progress to playable (0-100).

One client at a time; a new connection replaces the old one. The client going away stops
playback at once.

## Account

The car signs in itself with the TV device sign-in: the client id and secret are scraped from `https://www.youtube.com/tv` (Tizen user agent) at run time, never shipped
(once a process; again once when the device-code request is refused);
`/o/oauth2/device/code` gives the code the user enters at google.com/device; `/o/oauth2/token`
is polled, then refreshes the token when less than 5 min is left (`invalid_grant` = signed out).
Feeds: `POST /youtubei/v1/browse` as `TVHTML5`, `FEwhat_to_watch` (home), `FEsubscriptions`
(subs), `VLWL` (wl), `FEhistory` (hist), `VLLL` (liked); their video tiles, each id once (Shorts marked `short: true`; no
channels or playlists), at most 100.
Playlists: the TV Playlists page `FEplaylist_aggregation`, its playlist tiles (when it refuses: the Save to playlist list,
`playlist/get_add_to_playlist`, without counts or pictures); a playlist: `VL` + its id, as Watch later.
The account (tokens and the scraped secret) is `/var/opt/rideani-d/state/account.json`, 0600 in the
0700 state dir, written atomically; nothing secret goes on the socket or into the log (and a log report is
redacted again before it leaves, below). `sign_out` wins
over work in flight: a refresh, device-code request or poll started before it saves, shows and
re-arms nothing. Asks for a feed while its browse is in flight share that browse.

### Internet: the fetch uid

`mgu-uplink` lets out only the uids it lists, never root. Every youtube.com request runs in a child,
`node --max-http-header-size=65536 anid.js --fetch`, spawned as the daemon's own fetch uid (gid the same
number, an env holding only the Store's proxy when one is set (below), cwd `/`). The request, with the secret,
tokens and body, goes on the child's stdin (never argv: `ps` shows it); `{status, body}` or `{error}` comes back on its stdout. 10 s
timeout (a log report: 30 s; the child is killed 1 s after), 8 MiB body. Plain `http:` only to 127.0.0.1 or
localhost (the tests' fake relay); any other URL goes out over TLS. The child never touches the account file.
While the head unit's clock is wrong (below, "Security notes") the child is `anifetch.py request --no-cert-time`
instead, with the same stdin and stdout.

The uid is picked as mgu-updater's `js/uids.js` picks its own, at start and on first need:

- kept from `state/uids.json` (`{"fetch": N}`) while nothing else holds it (running processes do not
  count: they may be our own helpers);
- else the lowest number above MainApp's app uid ranges (`usableUidsAndGids` and
  `usableUidsAndGidsRse` in the `config/base.json` of `/usr/lib/oap-mainapp` or `oap-mainapp21`;
  both there: the one whose HMI, `HmiMain3D` or `Hmi8`, runs), at most 60000, inside none of them and
  not taken: a uid or gid in `/etc/passwd` or `/etc/group`, an `oap_<uid>` folder, MainApp's app
  registry and `uids.txt`, `mainAppUids`, another component's `mgu-uplink/uids.d` entry,
  mgu-updater's `state/uids.json`, a running process's uid or gid;
- no readable MainApp config and no kept uid: none. The log says why; `auth` and `feed` answer with
  the error `no internet uid on the car (see the log)`.

It is written to `state/internet-uids` (component.json `"internet": true, "uids":
"state/internet-uids"`: the deploy tool copies it into `/var/opt/mgu-uplink/uids.d/rideani-d`) and,
while the uplink is installed, straight into that drop-in (the uplink rescans every 5 s). The unit
starts node with `--max-http-header-size=65536`: the TV page's headers pass 8 kB.

### Through the MGU Store's proxy

Where YouTube is blocked or slow on the car's network, RideAni goes out through the proxy set in the MGU Store
(Settings → **Proxy**, or its phone page): `http://host:port` (HTTP `CONNECT`) or `socks5://host:port`, with
`user:password@` when it wants one. RideAni has only an on/off switch ("Use the MGU Store's proxy": until the user flips it,
it shows on when the Store has a proxy and off when not; off goes direct and leaves the Store's own proxy alone; a flip, like a Store change, applies to the next request), never an address of its own. The Store keeps it in
`/var/opt/mgu-updater/updater.local.conf` (`proxy = ...`, 0600 root), and the daemon reads that line again at each
fetch-uid spawn, so a change applies to the next request (the warm `serve` spare is dropped). `proxy.js` parses it
with the Store's own rules (`tunnel.js` in mgu-updater), so a setting the Store takes is one RideAni takes.

- Every request goes through it: sign-in, feeds, search, SponsorBlock and log reports (`ytRequest`), thumbnails
  (`thumb.js`), and in `anifetch.py` yt-dlp (its `proxy`, `socks5h://` so the proxy looks names up), the audio and
  video ranges, the RAM window, covers, yt-dlp updates and the health check (`socket.create_connection` patched).
- Names are looked up by the proxy, never on the car: with a proxy set `anifetch.py` refuses to resolve any name
  but the proxy's own. TLS runs through the tunnel to YouTube itself, with the usual certificate checks.
- Fail closed: a setting that cannot be read or parsed, or a proxy that is down or refuses, fails each request
  with an error naming the proxy by host:port (`proxy 192.168.8.1:7891: user name or password refused`). Only an
  absent or empty setting goes direct.
- The children get it as `RT_PROXY` (JSON: kind, host, port, user, password) or `RT_PROXY_ERROR` in their env:
  `/proc/<pid>/environ` is readable by the fetch uid and root only, the uid that gets the account's token on stdin
  anyway, and one value reaches every helper, stdin or not. The log says `network: through socks5 host:port` or
  `network: direct`; a log report drops the proxy's host, user name and password. The health check's DNS and TLS
  rows say `the Store's proxy`.
- Read from `/var/opt/mgu-updater/updater.local.conf` only, where the Store's Settings and phone page write it.
  shortcut: a `proxy` put by hand in the Store's version-folder `updater.conf`, or a local conf moved with
  `local_conf` / `MGU_UPDATER_CONF`, is not seen (RideAni goes direct); read those too if anyone sets it there.
- `mgu-uplink` lets the fetch uid out over IPv4 on the uplink interface: a proxy on the car's own network (a
  router, a computer running Clash) or on the internet works; an IPv6-only proxy does not.
- The tunnels come from istt1899's fork (github.com/istt1899/ridetube, `proxy.js`), the parser from the MGU Store.
  Tests: `node test/test_proxy.js`, `python3.12 -I test/test_proxy.py` (fake CONNECT and SOCKS5 proxies here).

## Log reports (`send_logs`)

The user taps "Send logs to the developer" in the app (its menu, or the playback error screen) and confirms; the
daemon then posts one report and the app shows the code the relay answers. Nothing is sent otherwise.

- Where: `POST <REPORT_URL>/v1/report`, JSON, as the fetch uid. `REPORT_URL` is one constant in `anid.js`;
  `MGU_ANI_REPORT_URL` or the `reportUrl` option override it. 30 s timeout.
- What: `{"app","service","os","log"}`: the app's version (as the app sends it, digits and dots, else
  `unknown`), the service's, the first 5 lines of `/etc/os-release` (≤ 2 KB), and a log (≤ 200 KB, the newest
  lines kept): the last 300 lines of `anidec.log`, then the daemon's last 1500 log lines (a ring in memory fed by
  every log line, so nothing extra is written to disk), then where the audio services' descriptions came from
  (`--- someip`, the lines above, under "audio"), then the health check's lines (`--- health`, one
  `health <key> ok|FAIL <text>` per check; the report waits up to 8 s for them). The `audio` row adds the sources
  and MainApp's version.
- Redacted first, the whole of it (`redactLog`, tested in `test_anid.js`):
  - every value in the account file, and of a sign-in under way (client id and secret, tokens, device and user
    codes): `[secret]`; `Bearer` / `OAuth` tokens, `access_token`, `refresh_token`, `device_code`,
    `user_code`, `client_secret`, cookies: `[secret]`;
  - video ids: `v#` and 4 hex of sha256(salt + id), playlists `p#`, channels `c#`, with a new salt per report:
    one id keeps one tag through a report, and two reports can't be matched. Ids are found by what the daemon
    knows (the ids the app sent, the playing and preparing video, the cache, `positions.json`, thumbs, yt-dlp's
    info files) and by context (`v=`, `watch/`, `/vi/`, `youtu.be/`, `list=`, `[youtube] <id>`, `fetch <id>`,
    `thumb <id>`, `lru removed a,b`, paths under the cache dir as anidec's `--dir` and `dir=`), never as any
    11-character word;
  - titles and channel names the daemon knows (the cache's `meta.json`, `positions.json`, the playing video):
    `[title]`;
  - URLs cut to `scheme://host`, a path with a query but no scheme (`with url: /videoplayback?...`) to
    `/[path]`, any `ip=` value to `[ip]`; e-mail addresses `[email]`; 17-character VIN-like strings `[vin]`; public
    IP addresses `[ip]` (IPv4 but 127/8, 10/8, 172.16/12, 192.168/16; IPv6 but fe80, fc, fd).
- Known values shorter than 6 characters are not replaced word for word (they would shred ordinary words);
  the patterns above still apply.

## Rules

- Every exit path releases audio (STOP + `disconnect`): stop, end of file, playback error, app
  gone, SIGTERM, uncaught exception. At start it disconnects every connection with sourceID 1046
  left over (no other) before any play.
- anidec dies while playing → restarted once at the current clock; a second death → `error`
  `video failed, audio only`, the state stays `playing` and audio continues. No change in
  `stats.decoded` for 5 s while playing with video on → the child is killed (counts as a death).
- A buffer underrun from the player (`ITEM_BUFFER_UNDERRUN`) keeps the video: the player starts again at the clock
  after a short wait, 3 times in a rolling minute, then `error` `audio underrun: 3 recoveries in a minute, stopped`.
  On the head it waits for `audio.m4a`; during the head -> full switch, a recovery or a pause it is ignored.
- The audio start (connect + `playFile`) is tried once more after 1 s, in play, resume and recovery.
- The fetcher dying mid-play (not a refusal, not a full disk) runs again into the same folder, twice a video at
  most, while the sound plays on; anidec restarts on the new index. Then as before: `video incomplete`, or `error`
  with only the head.
- Cache: `keep` played ids by dir mtime (default 0: a video is deleted once played), never the
  playing or preparing one. anifetch stops a download when less than 256 MiB is left free.
- Never exits on its own; uncaught errors → log, release audio, idle.
- Unit: `Restart=on-failure`, `RestartSec=3`, `TimeoutStopSec=5`, `LimitCORE=1`; `recmgr`
  and `crashNames` in `component.json` (recmgr's list counts from the next boot; the unit is
  safe before that: it starts idle and stays active).

## Security notes

- The head unit's clock. TLS checks that a certificate's dates hold for the head unit's own date, so a clock that is
  weeks behind makes every certificate look not yet valid, and nothing plays. When the clock reads a date before this
  build's release day (`BUILT` in `anid.js`), the clock must be wrong. Only then does every TLS connection the
  service makes skip the certificate's validity dates (OpenSSL's `X509_V_FLAG_NO_CHECK_TIME`, through
  `anifetch.py --no-cert-time`). The certificate must still chain to a trusted CA and match the host name. This covers
  every host the service talks to: YouTube and googlevideo (yt-dlp and anifetch.py), the sign-in and the feeds,
  SponsorBlock and the log relay (in `anifetch.py request`, since Node 8 cannot skip only the dates). The risk: someone
  who holds an old, expired certificate of one of these hosts, with its private key, and can reach the car's traffic
  could pose as that host. The app says so on screen while it lasts (`hello` `clock`), and the health check's TLS line
  says the dates are skipped. A clock ahead of real time cannot be proven wrong: its errors stay ("Wrong head unit
  clock"). Thumbnails (`thumb.js`, Node 22) keep the full check, so they do not show while the clock is wrong.
- The daemon runs as root: it talks SOME/IP to BMW's MediaPlayer. Every internet request runs as the fetch uid
  instead (above).
- anidec also runs as root (accepted risk, not verified otherwise on the car). It opens the GPU's render node
  `/dev/dri/renderD128` for the Intel Media SDK and writes the frames to `/dev/shm/mgu-video-rideani` for
  mgu-render, and running it under another uid was not tested on a head unit. It reads only the video folder
  the daemon names (`--dir`) and takes commands only from the daemon's pipe. It opens no socket and fetches
  nothing.
- `/run/rideani-d/ctl.sock` belongs to RideAni's app alone: the daemon reads the app's uid (`userId`) from
  MainApp's registry (`/var/opt/public/oap/oap_12201/data/apps/rideani.json`) and makes the socket
  `<uid>:root` 0600, checked again every 5 s (a reinstall can change the uid). The uid must be an integer, inside
  MainApp's app uid ranges when those can be read, and never the fetch uid. The last good uid is kept in `state/app-uid.json`: if the
  registry later cannot be read, the socket stays locked to that uid, across restarts too. If the entry is gone from
  the registry (the app was uninstalled), the socket is root only (0600) until it comes back, because MainApp may give
  the old uid to another app. When the owner changes,
  the connected client is dropped and the app reconnects under the new owner. Only when no uid was ever known (a
  fresh install whose registry cannot be read) is the socket 0660 root:`tm_oap_app`, logged: then every app on the
  head unit shares that group, so any installed app can drive the daemon (play, search, read the feeds and the
  watch history, sign the account in or out).
- Root does not walk, chown or write below a folder the fetch uid owns (a symlink planted there could point root
  anywhere): SponsorBlock answers sit in root's `cache/.sb/` (0700), yt-dlp's `anidlp/info/` is made and pruned by
  the fetcher itself, and a video's folder is emptied by its owner (`rm -rf` as that uid; rm never runs as root, and a
  folder owned by an app's uid is refused) before root removes the empty folder. Root still touches these folders in a few places:
  - it reads `meta.json` and `thumb.rgba` there, only as regular files that are not symlinks, size-capped, opened
    non-blocking (a FIFO or a link to `/dev/zero` counts as missing);
  - it unlinks `audio.head.m4a` once the full audio is ready (unlink does not follow a symlink in the last component);
  - anidec, as root, reads `index.bin` and `video.h264` there: a known remaining surface;
  - a retried play extracts again without `--info`, so root never unlinks anything in `anidlp/info/`.
- `cache/` itself must be a real folder owned by root: the daemon refuses to start otherwise (systemd then retries
  every 3 s), and puts it back to 0711 (logged) if it was group or other writable. To recover from a refusal, remove
  the folder as root (`rm -rf /var/opt/rideani-d/cache`) and restart the service; it only holds cached videos and
  saved positions.
- The cache (`/var/opt/rideani-d/cache`) is 0711: the fetch uid reaches its own folders, and nobody else can
  list what was watched. Each video's folder is 0711: BMW's media engine (its own uid) opens the audio in it by
  name, and nobody can list it. The thumbnail folder is 0700 and `positions.json` (where each video was left, the
  watch history) 0600. The account tokens live in `state/` (0700).

## Phone remote (`remote.js`, `remote.html`, `remote-strings.json`)

A passenger's phone on the car's own Wi-Fi hotspot opens a page the car serves and sends a YouTube link (played) or a
search; nothing is hosted outside the car. The design follows the MGU Store's phone page (mgu-updater `js/web.js`).
`remote.js` has the protocol details in its header. The page and every word it shows (the server's errors too) are in
the app's language: the app sends its language (its Language setting; Auto: the car's) with `on`, root keeps it only
if it is one of RideAni's nine, and the server puts that language's words (`remote-strings.json`, English keys) in a
JSON block of the page that its script reads. The trust boundaries:

- **The hotspot to the HTTP server.** The server is a child (`node remote.js serve`) under its own **web uid**
  (`state/uids.json` `web`, picked from 60000 down, never the fetch uid nor an app's, never written for the uplink: it
  has no internet), no supplementary groups, `env {}`, cwd `/`. It listens on 127.0.0.1 and on `wlan_bridge`'s IPv4
  address only, port 8471, only while the remote is on. The unit's firewall gets one rule (`nft insert rule ip filter
  input iifname "wlan_bridge" tcp dport 8471 accept comment "rideani-d-remote"`) only while the child holds the
  port on the hotspot address; tagged rules are removed at off, at start and at exit (a failed removal, nft busy or
  timed out, is tried again every 5 s), and the rule is put back every 30 s if a ruleset load dropped it.
- **The phone to the API.** `GET /` is a static page (no external assets, CSP with its script's hash, no-store, no
  referrer). Every API call needs `Authorization: Bearer <token>`: 128 random bits, new at each on, carried in the
  QR code's URL fragment (never sent in a request line, never logged), compared in constant time (sha256 of both). The
  right token always passes; an address with 10 wrong tokens gets 429 for wrong or missing ones until the remote is off. Bodies: JSON only, 16 KiB at most; the text 2 KiB,
  a search 200 characters; a link must be a YouTube video link (parsed to its id), any other link is refused.
- **The web uid to root.** The child reaches the daemon only through `/run/rideani-d/remote.sock` (made 0600
  under umask, then `<web uid>:root`), separate from `ctl.sock` and handled by its own three-command allowlist:
  `search`, `play`, `status`. Root checks the id (`ID_RE`) and the query again; nothing else (auth, sign_out, feed,
  positions, send_logs, stop...) is answered. `status` gives the state, id, title and times only. A phone action less
  than 1 s after the last one is refused (each search costs a fetch). Queries lose control characters, zero-width and
  direction marks (they end up in the HMI's recent-search labels).
- **Root to the app.** A phone action reaches the app as `remote_do`; the app checks it again (only while on, the id,
  200 characters) and carries it out as a tap would (the parked rule, the screen).
  The remote cannot be turned on while `ctl.sock` is shared with every app (else any app could open the port).

## Build and test

    node test/test_anid.js           # fake someip, fake anidec, fake fetcher, fake youtube.com, fake nft (the phone remote)
    node test/test_thumb.js         # Node 22+: ffmpeg-made JPEGs (baseline, resampled, progressive via jpegtran); online part skipped offline
    python3.12 -I test/test_anifetch.py   # ffmpeg fixtures, local Range server (head MP4, ranged == one stream); online part skipped offline
    node test/test_proxy.js         # the Store's proxy: parse, conf, env, CONNECT and SOCKS5 tunnels, fail closed
    python3.12 -I test/test_proxy.py     # the same in anifetch.py: every connection through it, no local name lookup
    python3 -I test/test_stream.py       # WP8: window, retries, sidx and Cues, a demux from a fragment, punching, the RAM/flash/whole plan
    python3 -I test/live_stream.py $PWD/anifetch.py $PWD/build/anidlp.pyz   # WP8, online: streamed and restreamed == a whole fetch
    MGU_STORE=... ./build.sh [path/to/anidec]   # → dist/rideani-d@<version>.tgz (default ../anidec/build/target/anidec)

`build.sh`: checks anidec is an x86-64 ELF, runs `tools/build_pyz.sh` (→ `build/anidlp.pyz`),
`tools/vendor_jpeg.sh` when `vendor/jpeg-js/` is missing, the three tests, copies anidec into `build/`,
then packs with the MGU Store's `deploy/hu artifact` (`MGU_STORE`; `SOURCE_DATE_EPOCH`: the last commit).
`tools/vendor_jpeg.sh` fetches the pinned jpeg-js tarball (BSD-3-Clause) from the npm registry,
checks its sha512 and keeps only `lib/decoder.js` and `LICENSE`.

Requires (catalog `requires`, installed first): mgu-deploy 0.7.0, mgu-python 1.0.2, jap-node22 22.23.4,
mgu-render 0.6.11 (the video layer).

Overrides (tests): `MGU_ANI_SOMEIP`, `MGU_ANI_SRCGEN`, `MGU_ANI_ANIDEC`, `MGU_ANI_CACHE`,
`MGU_ANI_LOGDIR`, `MGU_ANI_SOCK`, `MGU_ANI_STATE`, `MGU_ANI_ACCOUNT`, `MGU_ANI_REPORT_URL`, or the `Daemon` constructor options.

## 0.1.1: 이름과 구성을 RideAni로 옮김

- 원본 RideTube 데몬(jap-ridetube-d)을 고치지 않고 복사해 이름을 바꾼 독립 데몬이다. id는 rideani-d다.
- 디코더는 anidec(WSL Docker 빌드, `kit/rideani-anidec/build_wsl.sh`), 받기 스크립트는 anifetch.py, 데몬은 anid.js다.
- 영상 파일은 /dev/shm/mgu-video-rideani다. 앱 쪽 VPATH와 같다.
- 신고(send_logs)는 기본으로 꺼져 있다. MGU_ANI_REPORT_URL로만 켤 수 있다.
- 받기는 아직 YouTube(yt-dlp)만 지원한다. 외부 m3u8 재생은 다음 버전에서 추가한다.
- 확인 안 됨: 차에서의 설치, 영상, 소리.

## 0.1.3: 설치 실패 수정 (oapgen.js 경로)

- 원인: 스토어 설치 화면의 "file ../tools/oapgen/gen.js is missing". `component.json`의 `from`이 컴포넌트 폴더 밖(`../tools`)을 가리켰는데, 스토어는 그 경로를 찾지 못했습니다.
- 변경: `kit/rideani-d/oapgen.js`를 `kit/tools/oapgen/gen.js`의 사본으로 두고, `from`을 `oapgen.js`로 바꿨습니다. 원본(`kit/tools/oapgen/gen.js`)은 그대로 둡니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.3으로 올렸습니다(`test_anid.js`가 두 값이 같은지 봅니다).
- 확인 안 됨: 스토어 재설치 후 설치 완료 여부.

## 0.1.4: 서버 주소 조회가 uplink에 막히던 문제 (root로 나가던 요청)

- 원인: 라이브러리(서버 주소, 토큰) 요청을 데몬 본체(root)가 직접 보냈습니다. uplink는 허용된 fetch uid에서 나가는 패킷만 통과시키므로, root의 DNS 질의와 연결이 막혔고 `queryA ECONNREFUSED`로 보였습니다. uid 등록(`uids.d/rideani-d`, `internet-uids`)은 맞았습니다(12710).
- 변경: 라이브러리 요청을 `Daemon.fetch`(fetch uid의 자식 프로세스, RideTube와 같은 방식)로 보냅니다. 썸네일(`binary`)은 자식이 base64로 돌려주고 `fetchRequest`가 바이트로 되돌립니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.4로 올렸습니다.
- 확인 안 됨: 차에서 서버 주소 저장 후 연결, 썸네일. 시계가 틀린 동안에는 썸네일이 TLS 오류로 실패합니다(기존 yt-dlp 경로와 같은 제한).

## 0.1.5: 서버 주소와 토큰을 내장

- 변경: 차에서 주소와 토큰을 입력하지 않습니다. `library.js`의 `BUILT_IN`(`https://plx.idevglobal.biz`, 토큰 `qwer1234`)을 씁니다. `state/library.json`이 있으면 그 값을 우선합니다.
- 주의: 토큰이 이 레포와 앱 패키지에 평문으로 들어갑니다. 레포가 공개라면 토큰을 바꿔야 합니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.5로 올렸습니다.
- 확인 안 됨: 차에서 서버 연결, 썸네일.

## 0.1.6: 재생 목록 파일을 플레이어가 읽을 수 있게

- 원인: `Error: playlist: [Errno 13] Permission denied: '/var/opt/rideani-d/state/library/1/playlist.m3u8'`. 재생 목록이 0600(root만 읽기)으로 써졌고, `state` 폴더는 0700이라 플레이어 uid가 경로를 따라갈 수 없었습니다.
- 변경: `playlist.m3u8`을 0644로 씁니다. `state` 폴더에 탐색 권한 0711을 줍니다. `library.json`(토큰)은 그대로 0600입니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.6으로 올렸습니다.
- 확인 안 됨: 차에서 재생 목록이 열리는지, 영상이 재생되는지.

## 0.1.7: 이미 저장된 재생 목록의 권한을 고침

- 원인: 0.1.6의 0644 저장은 새로 받는 재생 목록에만 적용됩니다. 0.1.5 때 받아 둔 `playlist.m3u8`(0600)이 그대로 남아, `Errno 13`이 계속 났습니다.
- 변경: 재생 전에 저장된 `playlist.m3u8`과 `meta.json`을 0644로 바꿉니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.7로 올렸습니다.
- 확인 안 됨: 차에서 재생이 시작되는지, "No connection" 재시도가 그치는지.

## 0.1.8: 영상 조각 요청에 API 토큰을 보냄 (HTTP 403 수정)

- 원인: 재생 목록은 받았지만, 조각(segment) 요청(`anifetch.py`의 `hls_get`)에 `X-Api-Token` 헤더가 없어서 서버가 403을 돌려줬습니다(`Error: video: segment HTTP 403`).
- 변경: 데몬이 토큰을 자식 프로세스의 환경 변수(`MGU_LIB_TOKEN`)로 넘기고, `hls_get`이 헤더에 넣습니다. 토큰은 명령줄 인자로 넘기지 않습니다.
- 버전: `component.json`과 `anid.js`의 `VERSION`을 0.1.8로 올렸습니다. `anifetch.py`도 함께 바뀝니다.
- 확인 안 됨: 차에서 재생 시작, 조각 받기 완료.

## 0.1.9: API 토큰을 라이브러리 서버 주소로만 보냄 (0.1.8 보안 수정)

- 문제: 0.1.8은 토큰을 모든 조각 요청에 보냈습니다. 그런데 재생 목록의 조각 주소는 외부 CDN(`*.ncloud6-nocdn.xyz`)이라서, 토큰이 외부 호스트로 새는 문제가 있었습니다.
- 변경: 데몬이 라이브러리 서버 주소(`MGU_LIB_ORIGIN`)를 함께 넘기고, `hls_get`은 조각 주소의 scheme과 host가 같을 때만 `X-Api-Token`을 붙입니다.
- 주의: 조각의 403은 외부 CDN이 응답한 것이므로, 토큰 헤더만으로는 해결되지 않을 수 있습니다. 0.1.9에서 재생 결과를 다시 확인해야 합니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.9로 올렸습니다.

## 0.1.10: 조각 요청에 브라우저 User-Agent 사용 (CDN 403 수정)

- 원인: PC에서 조각 주소를 `curl`로 요청하면 200이지만, Python 기본 `User-Agent`(`Python-urllib/3.12`)로 요청하면 Cloudflare가 403을 돌려줬습니다. 차에서 본 `segment HTTP 403`의 원인입니다.
- 변경: `anifetch.py`의 `hls_get`이 조각 요청에 브라우저 `User-Agent`를 붙입니다. 토큰은 0.1.9 규칙대로 라이브러리 서버 주소에만 붙습니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.10으로 올렸습니다.
- 확인 안 됨: 차에서 재생 완료.

## 0.1.11: 라이브러리 영상 파일을 재생 종료 시 삭제

- 변경: `stop()`에서, 재생 중이던 라이브러리 항목(`lib-N`)의 받은 파일(`cache/lib-N`)을 지웁니다. 저장된 다운로드(`saved`)이거나, 같은 영상이 곧 다시 재생될 때(화질 변경, 반복)는 지우지 않습니다.
- 이유: 받은 영상이 디스크에 쌓이지 않게 하기 위해서입니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.11로 올렸습니다.
- 확인 안 됨: 차에서 재생 종료 후 `cache/lib-N`이 사라지는지, 화질 변경 시 다시 받는지.
- 아직 안 한 것: 다운로드 후 재생을 조각 단위 스트리밍으로 바꾸는 작업(별도 버전 예정). 지금은 받은 뒤 재생하는 방식이 그대로입니다.

## 0.1.12: 라이브러리 소리를 조각 파일로도 씀 (재생 구조 변경의 첫 단계)

- 변경: `anifetch.py`의 MPEG-TS 경로(`hls_ts_video`)가 소리를 모아 약 12초 단위 파일 `audio/NNNNNN.m4a`로 자르고, 각 조각의 시작 시간(`start_ms`)과 길이(`dur_ms`)를 `audio/index.json`에 적습니다. 최종 `audio.m4a`는 아직 그대로 만듭니다. 데몬은 아직 조각을 쓰지 않습니다.
- 확인: 샌드박스에서 ffmpeg로 만든 30초 테스트 스트림(H.264 + AAC, 6초 조각 5개)으로 시험했습니다. 조각 3개가 모두 오류 없이 디코딩되고 길이 합이 최종 소리 파일과 같습니다(30.04초).
- 아직 안 한 것: 데몬이 조각을 재생 위치에 맞춰 바꿔 재생하는 것, 영상을 받으면서 재생하는 것, 재생 준비 조건을 바꾸는 것, 최종 `audio.m4a`를 없애는 것. 이 부분은 다음 버전에서 합니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.12로 올렸습니다.

## 0.1.13: 재생 시간에 맞는 소리 조각 고르기 (함수와 테스트)

- 변경: `anid.js`에 `chunkAt(chunks, ms)`를 추가했습니다. `audio/index.json`의 조각 목록과 영상 시간을 받아, 그 시간에 틀어야 할 조각 파일과 조각 안의 위치(`offsetMs`)를 돌려줍니다. `module.exports`에도 넣었습니다.
- 테스트: `test/test_chunks.js` (`node test/test_chunks.js`). 샌드박스 테스트 스트림의 조각 목록으로 시험했고 통과했습니다.
- 아직 연결 안 함: 재생기가 이 함수를 써서 조각을 바꾸는 부분은 아직 없습니다. 재생 쪽 연결은 차에서 확인하면서 진행합니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.13으로 올렸습니다.

## 0.1.14: 라이브러리 MPEG-TS 조각 받기를 재생 위치에 맞춤 (`--stream`, 라이드튜브 방식)

- 변경: `anifetch.py`의 `hls` 경로가 `--stream AHEAD,BEHIND`를 받으면 `Window`(라이드튜브 유튜브 스트림과 같은 클래스)로 조각 받기를 조절합니다. 재생 위치(`pos <ms>`, stdin)에서 AHEAD 이상 앞서 받지 않습니다. `--stream`이 없으면 예전처럼 전부 받습니다.
- 확인: 샌드박스의 30초 테스트 스트림으로 시험했습니다. 재생 위치 0일 때 18초분(3개 조각)에서 멈추고, 위치 10초일 때 4개, 30초일 때 5개까지 받았습니다. 마지막 결과는 전부 받은 경우와 같습니다(750프레임, 같은 바이트 수).
- 아직 안 한 것: 데몬(`anid.js`)이 라이브러리 항목에 `--stream`을 넘기고 `pos`를 보내는 것, 재생 준비 조건을 조각 기준으로 바꾸는 것, 조각 소리를 재생 위치에 맞춰 바꿔 끼우는 것, 받은 영상의 앞부분을 지우는 것.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.14로 올렸습니다.

## 0.1.15: 라이브러리 영상을 받으면서 재생 (전체를 받은 뒤 재생 방식 폐기)

- 변경(데몬, `anid.js`): 라이브러리 항목은 `hls` 작업에 `--stream`을 넘겨서 재생 위치 주변만 받습니다(라이드튜브 유튜브 스트림과 같은 방식). 소리는 전체 파일 대신 조각(`audio/NNNNNN.m4a`)으로 받고, 조각이 올 때마다 `chunk` 이벤트를 받아 목록에 넣습니다. 재생할 조각은 `audioPathFor`가 고르고, 조각 시작 위치만큼 시간을 보정합니다(`chunkBase`). 조각 끝에 오면 다음 조각으로 바꾸고, 다음 조각이 없으면 기다립니다(`waitFull`, 다음 조각이 오면 재개). 사용자가 위치를 옮기면 `seekAudio`가 조각을 골라 맞춥니다.
- 변경(조각 받기, `anifetch.py`): 영상은 `video.h264`에 바로 씁니다(재생기가 자라는 파일을 읽을 수 있게). 라이브러리에서는 전체 `audio.m4a`를 만들지 않습니다. 조각이 생기면 `audio_head`(첫 조각 길이)와 `chunk` 이벤트를 냅니다.
- 라이브러리에서 끊는 것: 재생 중 따라잡기(`catchUp`), 다시 받기(`restreamLater`, `resumeFetch`). 라이브러리 작업은 시작 위치를 받지 않아서 다시 받으면 처음부터 다시 받게 되므로 막았습니다.
- 확인(샌드박스, ffmpeg로 만든 30초 테스트 스트림): 재생 위치 0에서 조각 1개와 3개 중 재생 위치에 맞춰 나옴, 전부 받으면 조각 3개(길이 합 30.04초), 모든 조각과 영상이 디코딩 오류 없이 읽힘, `video.h264`가 완성본과 같음(242657 바이트), 전체 `audio.m4a` 없음. `test/test_chunks.js` 통과.
- 확인 안 됨(차에서 해야 함): 실제 MediaPlayer에서 조각 바꿔 끼우기가 끊김 없이 되는지, 조각 경계 시간 보정이 맞는지, anidec이 자라는 `video.h264`를 읽는지, 위치 옮기기(seek), 일시정지 후 재개, 재생 끝난 뒤 `cache/lib-N` 삭제.
- 되돌리기: 문제가 생기면 0.1.14 커밋으로 되돌릴 수 있습니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.15로 올렸습니다.

## 0.1.16: 재생이 끝나면 영상 파일 지우기 스위치 (앱 설정 `drop_after_play`)

- 변경: 앱 설정(`drop_after_play`, 기본 켜짐)을 데몬이 받습니다(`{cmd: drop_after, on}`). 값은 `state/dropafter.json`에 저장되고, 켜져 있으면 재생이 멈출 때 저장된 다운로드가 아닌 영상의 파일을 지웁니다(라이브러리와 유튜브 모두). 꺼져 있으면 아무것도 지우지 않습니다.
- 이전(0.1.11)에는 라이브러리 영상만 지웠습니다. 이제 설정으로 바꿀 수 있고, 기본값은 켜짐이라 같습니다. 유튜브 영상 폴더도 같은 설정을 따릅니다(꺼두면 기존 방식의 캐시 정리만 남습니다).
- `CAPS`에 `drop_after`를 넣었습니다(앱이 이 기능이 있는지 확인).
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.16으로 올렸습니다.
- 확인 안 됨: 차에서 설정을 끄고 켜는 것, 재생 종료 후 폴더 삭제 여부.

## 0.1.17: 설정 스위치를 버튼으로 바꿈 (캐시 비우기 명령 `clear_cache`)

- 변경: 0.1.16의 설정 스위치(`drop_after_play`)를 없앴습니다. 대신 앱 설정 아래의 버튼 "Delete all downloaded videos"가 `{cmd: clear_cache}`를 보냅니다. 데몬은 저장된 다운로드가 아니고, 지금 재생·준비·받는 중인 영상이 아닌 영상의 폴더를 모두 지우고 `cache_cleared {ok, n}`을 보냅니다(`clearCache`, 기존 정리 함수에 보관 개수 0을 준 것).
- 자동 삭제: 0.1.11과 같이 라이브러리 영상은 재생이 멈추면 받은 파일을 지웁니다. 유튜브 영상은 0.1.16의 자동 삭제를 되돌려서 예전처럼 캐시 정리(LRU)만 합니다.
- `CAPS`에 `clear_cache`를 넣었습니다.
- 버전: `anid.js`의 `VERSION`과 `component.json`을 0.1.17로 올렸습니다.
- 확인 안 됨: 차에서 버튼을 누른 뒤 캐시 폴더가 비는지, 재생 중인 영상이 남는지.


## 테스트 정리 (버전 변경 없음)

- YouTube/yt-dlp 전용 테스트 삭제: test_anid.js, live_stream.py, next_tvhtml5.json, search_tvhtml5.json, search_shorts_tvhtml5.json, test_proxy.py, test_proxy.js.
- test_anifetch.py: yt-dlp/YouTube 클래스 삭제 (Dns, ClockWrong, CertTime, NoCaptions, Playable, InfoDir, Update, Online, CheckJson, Redirect, _Release).
- test_stream.py: YouTube 기준 클래스 삭제 (FakeYt, PlanTests, Webm, FetchStream, _FileServer).
- test_hls_ts.py: 원본 audio.m4a 비교 테스트를 청크 검사(test_sound_chunks_are_contiguous_aac)로 교체. 전체 오디오를 만들지 않음.
- test_stream.py: cues_to_front 옵션이 없는 ffmpeg에서는 해당 WebM 테스트를 건너뜀 (ffmpeg_has_option).
- test_anifetch.py test_audio_flatten: 기준을 조각난 복사본(a.m4a)이 아니라 클립 원본 오디오의 평면 m4a로 바꿨습니다. 조각난 복사본은 마지막 샘플이 1024 바이트로 부풀어 보이고, 원본과 flatten 결과는 1015 바이트로 같습니다. 앱 코드는 그대로입니다.

## 0.1.18: 라이브러리 소리 조각 경계 수정

- 영상 끝: 다음 조각이 없고 모든 조각이 받아졌으면 (`fullReady`) 대기하지 않고 플레이어가 끝나게 둡니다. 전에는 대기 상태로 멈출 수 있었습니다.
- 대기 중 다음 조각이 오면 (`onChunk`) 현재 조각의 끝(`chunkEnd`)을 기준으로 봅니다. 전에는 현재 시각을 기준으로 봐서 같은 조각을 한 번 더 재생했습니다.
- 대기가 조각 끝에서 끝났으면 다음 조각의 시작(`chunkEnd`)에서 이어 재생합니다.
- `anid.js` VERSION, `BUILT` (2026-12-11), `component.json`을 0.1.18로 올렸습니다.
- `test/test_chunk_logic.js`: 대기 중 다음 조각 도착, 영상 끝 케이스로 바꾸고 통과합니다.
- 확인 안 됨: 차에서 조각 경계와 영상 끝 동작.

## build.sh: 삭제한 테스트 빼기 (버전 변경 없음)

- `build.sh`에서 `test/test_anid.js`, `test/test_proxy.js`, `test/test_proxy.py` 실행 줄 세 개를 뺐습니다. 이 파일들은 YouTube/yt-dlp 전용이라 삭제했습니다.
- 남은 테스트: `test_thumb.js`, `test_anifetch.py`(`-I`).
- 앱 코드와 버전은 바꾸지 않았습니다.

## 셸 스크립트 줄바꿈 (버전 변경 없음)

- `tools/build_pyz.sh`, `tools/vendor_jpeg.sh`, `check.sh`가 Windows 줄바꿈(CRLF)이라 WSL의 `sh`가 `set -eu` 줄에서 "Illegal option -"로 멈췄습니다. LF로 고쳤습니다. 내용은 그대로입니다.

## 0.1.19: 테스트와 빌드 스크립트 정리

- 버전 규칙에 따라 0.1.18 이후 테스트 코드(.js, .py) 변경을 0.1.19로 묶었습니다. 앱 동작은 0.1.18과 같습니다.
- YouTube 전용 테스트 삭제: test_anid.js, live_stream.py, 유튜브 JSON 3개, test_proxy.py, test_proxy.js. test_anifetch.py와 test_stream.py에서 yt-dlp/YouTube 클래스 삭제.
- test_hls_ts.py: audio.m4a 전체 비교를 청크 검사로 교체.
- test_stream.py: cues_to_front를 지원하지 않는 ffmpeg에서 해당 테스트 건너뜀.
- test_anifetch.py test_audio_flatten: 기준을 클립 원본 오디오로 변경.
- build.sh: 삭제된 테스트 실행 줄 제거. tools/*.sh 및 check.sh: CRLF를 LF로 변경.
- 앞 섹션의 "버전 변경 없음" 표시는 이 0.1.19 항목으로 대체됩니다.

## 0.1.20: 음성 조각 12초, 영상은 음성 조각이 생긴 뒤에만 기록

- `anifetch.py`: `CHUNK_MS`를 6000에서 12000으로 바꿨습니다. 음성 조각은 12~14초가 됩니다.
- 영상 프레임은 메모리에 대기시켰다가, 그 시각까지의 음성 조각이 잘린 뒤에 `video.h264`와 `index.bin`에 씁니다 (`TsVideo.flush`, `gate`). 영상이 음성보다 앞서 나가지 않습니다.
- 마지막 조각이 끝난 뒤 남은 영상을 모두 씁니다.
- 확인: 실제 세그먼트 60개로 조각 10개(12.1~13.9초), 영상 프레임 2883개(이전과 같음), 영상 끝 120246 ms, 음성 끝 120170 ms. `test_hls_ts.py` 4개, `test_hls.py` 9개, `test_anifetch.py` 17개 통과.
- `anid.js` VERSION, `component.json`을 0.1.20으로 올렸습니다. 앱 쪽(`anid.js`)의 재생 로직은 그대로입니다.
- 확인 안 됨: 차에서 12초 조각 전환, 싱크, 끊김.

## 0.1.21 (2026-12-11): 음성 조각 경계와 탐색 싱크 (미커밋)

커밋하지 않은 상태입니다. 차에서 확인하지 않았습니다.

### 변경 (`anid.js`)

- 조각 경계 전환은 조각 끝 `opts.libSwitchMs`(300 ms) 전에 시작합니다. 다음 조각의 시작 위치는 `libNext`(조각 끝, 영상 시계)로 잡고, `switchToFull`이 그 위치보다 앞으로 잡지 않습니다. 이전 구현은 조각 안에서 전환을 시작해 같은 조각을 다시 틀었습니다.
- `libBoundary`는 시계를 강제로 옮기지 않습니다(0.1.18의 강제 대입을 없앴습니다).
- 탐색(`seekAudio`)이 조각을 바꿀 때: 새 파일이 시작하기까지 걸린 시간만큼 뒤에서 플레이어를 맞추고, 시계도 그 위치로 맞춥니다. 새 파일의 첫 틱(0)이 시계를 되돌리지 않도록 `switching`으로 막습니다.
- 탐색이 조각 끝 `libSwitchMs` 안(시작 지연 포함)에 들어오면 플레이어가 틱 전에 끝까지 가서 멈추므로, 바로 다음 조각으로 넘깁니다(시뮬레이션: 조각 끝 1 ms 전 탐색에서 멈춤 8회가 있었습니다).

### 변경 (테스트)

- `test/test_sync_sim.js` (새 파일): 실제 조각 길이 10개로 앞으로 재생과 앞뒤 탐색을 시뮬레이션합니다. 시뮬레이션에서 영상 시계는 소리 시작 지연 동안에도 계속 흐르는 것으로 바꿨습니다(화면은 anidec이 계속 움직이므로). 이 가정을 바꾼 뒤 순방향 오차가 900 ms에서 0 ms가 되었고, 이 변화는 가정의 영향이므로 코드 수정과 구분해서 봐야 합니다.
- `test/test_sync_seek.js` (새 파일): 조각 경계 앞뒤 탐색 72회 + 무작위 탐색 40회. 같은 조각 재시작은 탐색 사이에서 세지 않고, 탐색과 탐색 사이에서만 셉니다. 첫 실행에서 1회가 잡혔는데, 뒤로 탐색한 뒤 다음 경계에서 같은 조각을 다시 튼 정상 재생을 탐색 경계를 넘어서 센 것이었습니다.
- `test/test_chunk_logic.js`: 0.1.18 기대값(경계에서 시계가 조각 끝으로 가는 것)을 `libNext`로 바꿨고, 경계 대기는 `libSwitchMs` 기준(`chunkEnd - 300`)으로 맞췄습니다.

### 결과

- `test_sync_sim.js`: 최대 오차 0 ms, 같은 조각 재시작 0회, 멈춤 0회.
- `test_sync_seek.js`: 최대 오차 0 ms, 같은 조각 재시작 0회, 멈춤 0회.
- `test_chunk_logic.js`: 통과.
- `anidec` 바이너리는 다시 빌드하지 않았습니다(C 소스 변경 없음).

### 확인 안 됨 / 남은 일

- 차에서의 전환, 탐색 싱크, 끊김. 시뮬레이션은 차 플레이어의 시작 지연(약 300 ms)과 틱 간격을 가정한 것입니다.
- `tools/build_pyz.sh` 18행 `python3.12: Permission denied`: 패키징(`build.sh`)이 여기서 멈춥니다. `PYTHON=python3`(3.12 이상)으로 우회할지, python3.12 경로를 고칠지 정해야 합니다.
- 커밋하지 않은 변경: `anid.js`, `anifetch.py`, `component.json`, `README.md`, `test/test_chunk_logic.js`, 새 테스트 2개. 커밋 전에 `component.json`과 `anid.js` VERSION이 0.1.21로 같은지 다시 확인합니다.

## 0.1.22: anidec 리뷰 수정 (바이너리 재빌드 필요)

- `anidec` 변경 (`kit/rideani-anidec`의 "0.1.22: 리뷰 수정" 절): 큰 화면 축소, 디코드 오류 뒤 키프레임까지 대기, GPU 동기화 실패 뒤 세션 재시작, 손상된 index 배치 읽기, video.h264 교체 시 종료(코드 5), 비블로킹 stdout, 로그 1 MiB 회전.
- `anid.js` VERSION과 `component.json`을 0.1.22로 맞췄습니다. 앱 쪽 재생 로직은 그대로입니다.
- **아직 안 된 것**: `build/anidec`(Git 추적 바이너리)은 예전 것입니다. WSL에서 `kit/rideani-anidec/build_wsl.sh`로 빌드해 `build/anidec`을 갱신하고 함께 커밋해야 합니다.
- 확인 안 됨: 차에서의 동작, 종료 코드 5 뒤 재시작, 비블로킹 stdout.

## 0.1.23: 오류 보고서에 anidec.log.1 포함

- `anid.js` `report()`: `anidec.log`의 마지막 300줄 앞에 `anidec.log.1`(anidec이 1 MiB를 넘을 때 옮겨 둔 파일)의 마지막 300줄을 붙이고, 끝 300줄만 보고서에 넣습니다. 회전 직후 현재 파일이 짧아도 직전 오류 문맥이 빠지지 않습니다.
- VERSION과 `component.json`을 0.1.23으로 올렸습니다.
- 확인 안 됨: 차에서 보고서가 `.1`을 포함해 전송되는지.

## 0.1.24: 음성 조각을 기다리는 동안의 멈춤에 끝을 둠

- 원인: 라이브러리 영상은 음성 조각(chunk)이 다음 경계까지 와야 넘어갑니다. 조각이 안 오면 `waitFull()`이 영상을 일시정지하고 STOP한 뒤 `headWait`를 켠 채 기다렸습니다. 그런데 기다리는 끝이 없었습니다. 감시(`watchdog`)는 `headWait` 중에는 아무것도 하지 않았고, fetch가 끝나도 `end()`는 "video incomplete" 오류만 보내고 대기는 그대로 두었습니다.
- 변경 (`anid.js`): 대기는 시간으로 재지 않고 이벤트로만 끝납니다.
  - 다음 조각이 오면 `onChunk` → `libBoundary`가 대기를 풉니다(기존 동작).
  - fetch가 `done`(exit 0)으로 끝났는데 소리가 안 왔으면 `headNoSound()`가 재생을 실패시킵니다("audio: no sound (the video ended)").
  - fetch가 오류로 끝나면 기존 재시도(`resumeFetch` / `restreamLater`)가 돌고, 재시도도 없으면 `failPlayback`으로 실패시킵니다(대기 중인 경우).
  - 네트워크가 멈춘 경우의 시간 제한은 `anifetch.py`의 요청 타임아웃과 재시도가 맡고, 그 결과가 오류 이벤트로 올라옵니다. 데몬에는 시계로 기다리는 타이머가 없습니다.
- 상태: 대기 중에는 여전히 `state: playing`, `buffering: true`를 보냅니다(0.1.24 이전과 같음). 실패하면 `error` 이벤트가 나갑니다.
- 테스트: `test/test_head_wait.js` 신규(대기 중 시계 타이머가 없음, 영상이 끝났는데 소리가 없으면 실패). 기존 `test_chunk_logic`, `test_sync_sim`, `test_sync_seek`, `test_chunks`, `test_library_play`도 통과했습니다.
- VERSION과 `component.json`을 0.1.24로 맞췄습니다.
- 확인 안 됨: 차에서 멈춘 뒤 복구되거나 실패 문구가 나오는지. 실제 조각 데이터로 멈춤을 재현하는 테스트는 아직 없습니다(스텁 테스트만 있습니다).

- 같은 0.1.24에 `anifetch.py`(TS 조각 경로, `hls_ts_video`)도 고쳤습니다.
  - 원인: 플레이리스트 EXTINF 합계를 창의 `fetched` 시계로 썼습니다. 실제 테스트 세그먼트(60개)에서 EXTINF 합계는 127.085 s인데 영상 프레임과 소리는 약 120.2 s였습니다(약 5 % 과대). 창이 실제보다 앞서 받았다고 판단하는 오차가 긴 영상일수록 커집니다.
  - 변경: 창의 `fetched`는 기록된 프레임의 시각(`vid.max_ms`, 게이트 통과분)으로 올립니다. 게이트 대기 중인 프레임까지 세면 창이 막혀 교착할 수 있어서 기록된 것만 셉니다.
  - 길이: 끝 시각은 마지막 프레임 시작 + 한 프레임입니다. 시작 때 낸 EXTINF 길이와 1 s 이상 다르면 `meta`를 한 번 더 냅니다(같은 제목, 보정된 `duration_s`).
  - 결과(실제 세그먼트): 메타 127.085 → 120.288 s, 영상 2883프레임(끝 120246 ms), 소리 조각 10개 끝 120170 ms. 창 20 s로 실시간 재생 중 `fetched − play`가 약 19 ~ 20 s를 유지했고 끝까지 받았습니다.
  - 테스트: `test_hls_ts.py`, `test_hls.py`, `test_stream.py`, `test_anifetch.py` 통과.
  - 확인 안 됨: 차에서 긴 영상의 정지가 사라지는지(4:43 정지의 직접 원인이라는 증거는 아직 없습니다). 데몬이 두 번째 `meta`의 길이로 재생 끝과 진행 바를 맞추는지는 차에서 확인해야 합니다(데몬의 `this.total`은 플레이어 값을 씁니다).
- 길이를 조각마다 보정합니다(같은 0.1.24). 최초 m3u8의 EXTINF 합계로 시작하고, 조각 하나가 기록될 때마다 "지금까지 잰 영상 시각 ÷ 지금까지 조각들의 EXTINF 합 × 전체 EXTINF 합"으로 전체 길이를 다시 냅니다(약 1 s 이상 바뀔 때만 `meta`를 냅니다). 끝나면 마지막 프레임 기준 값으로 한 번 더 맞춥니다. 실제 세그먼트에서 127.085 → 121.888 → 120.534 → 120.288 s로 수렴했습니다. `hls_ts_video(on_length=...)`, `hls_video(on_length=...)`를 추가했습니다.
- 청크 전환을 시계에서 떼어냈습니다(같은 0.1.24). 플레이어 시계로 `chunkEnd − 300 ms`에 전환하던 `onTime` 경로를 없애고, anidec이 보내는 `chunk_end`(영상 프레임이 조각 끝을 지나는 순간)로 전환합니다. 데몬은 조각의 끝을 `chunk <rec_end>`로 anidec에 넘깁니다. `rec_end`는 `anifetch.py`가 그 조각을 자를 때 쓴 영상 레코드 개수입니다(spawn 때 이미 있는 것 + 새 조각마다). 데몬은 길이로 끝을 계산하지 않습니다.
  - `onChunkEnd(rec)`: 재생 중이고 `rec`가 현재 조각의 `rec_end`(`chunkRec`)일 때만 `libBoundary()`를 부릅니다. 다음 조각이 있으면 바로 전환, 없으면 `waitFull`로 `onChunk`를 기다립니다.
  - 전환 때 소리 파일 교체는 `switchToFull`이 그대로 합니다. 플레이어에 파일을 넘긴 뒤의 시각은 실제로 잰 지연(`est`)으로 맞춥니다.
  - 확인: `test_chunk_logic`(시계로는 안 바뀜, 끝 보고로 바뀜, 다음 조각 없으면 대기, 엉뚱한 끝 무시), `test_sync_sim`, `test_sync_seek`(시뮬레이션에 같은 `chunk_end`를 넣음), 나머지 테스트 통과.
  - **확인 안 됨 (중요)**: 시뮬레이션에서 경계에서 바로 바꾸니 되돌아 탐색 한 번에서 플레이어가 파일 끝에서 잠깐 멈추는 경우(`dry 1`)가 생겼습니다. 전에는 300 ms 앞당기는 값이 이걸 막았습니다. 플레이어가 파일을 넘기는 데 걸리는 실제 지연 때문입니다. 그래서 이 방식은 "지연을 재서 보정"으로 해결되지 않고, 차에서 실제 지연을 잰 뒤 판단해야 합니다. 탐색 시뮬레이션 최대 오차는 0 → 200 ms로 늘었습니다(기준 300 ms 이내).
  - 남은 상수: `libSwitchMs`(300)는 탐색이 경계 가까이면 바로 다음 조각으로 보내는 판단(`seekAudio`)에만 씁니다.
  - anidec 바이너리를 다시 빌드해야 `chunk_end`가 옵니다(`kit/rideani-anidec/README.md`의 0.1.24).
- 조각 끝의 단위를 바꿨습니다(같은 0.1.24): 시작 + 길이 ms 대신 `anifetch.py`의 영상 레코드 개수(`rec_end`)를 씁니다. `anifetch.py`는 조각을 자를 때 그 시점까지 쓴 레코드 수를 `chunk` 이벤트에 넣고, 마지막 조각 전에 영상 끝까지 써서 마지막 조각의 `rec_end`가 전체가 되게 했습니다(순서 변경: `vid.flush(inf)` → `aud.cut()`).
  - 확인: `test_chunk_logic`(`rec_end` 기준 전환, 다음 조각 없으면 대기, 엉뚱한 경계 무시), `test_sync_sim`(dry 0, 최대 오차 0 ms), `test_sync_seek`(최대 오차 200 ms, 같은 조각 재시작 0), `test_hls_ts`, `test_hls`, `test_anifetch`, `test_library_play` 통과.
  - 확인 안 됨: 차에서 확인. 특히 마지막 조각 뒤 동작은 기존 문제가 남아 있을 수 있습니다(다음 조각이 없어 대기로 들어갈 때).

## 0.1.25: 차에서 1분쯤 재생 뒤 멈춤 (조각 끝 보고가 버려짐)

- 증상(차, 1분 남짓 재생 뒤 멈춤, 로딩 없음): 조각 끝 보고(`chunk_end`)가 한 번 버려지면 소리 파일이 바뀌지 않고 플레이어가 끝나며, 대기(`headWait`)로 들어가지도 않으니 로딩도 나오지 않습니다. 0.1.24의 `onChunkEnd`는 전환 중(`switching`)에 온 보고를 버렸습니다.
- 변경 (`anid.js`):
  - 전환 중에 온 보고는 `boundaryDue`에 남기고, 전환이 끝나는 자리(`switchToFull`의 끝)에서 `dueBoundary()`로 처리합니다. 전환이 끝난 뒤 같은 조각의 끝이면 바로 다음 조각으로 넘깁니다.
  - 버려지는 경우마다 데몬 로그에 `chunk_end N: ...`을 남깁니다(다른 조각, 전환 중, 일시정지, 대기, 다음 조각으로 전환). 차에서 로그 보고를 보내면 이 줄로 어디서 막혔는지 볼 수 있습니다.
- 확인: `test_chunk_logic`(전환 중 보고가 남았다가 전환 뒤 실행), 나머지 데몬 테스트 통과.
- 확인 안 됨: 이것만으로 차의 멈춤이 없어지는지는 모릅니다. 보고가 아예 오지 않는 경우(anidec이 그 프레임을 안 내보내는 경우)는 이 수정으로 해결되지 않습니다. 로그로 확인해야 합니다.
- anidec 바이너리는 이번에 바뀌지 않았습니다(재빌드 불필요).

## 0.1.26: 영상 조각 파일로 재생 (`chunkFiles`, 기본 꺼짐)

조각마다 영상 파일(`video/NNNNNN.h264`, `.idx`)과 소리 파일(`audio/NNNNNN.m4a`)을 따로 둡니다. 영상 파일 하나가 자라는 구조를 없앱니다.

- `anifetch hls --chunks`: 조각을 쓴 뒤에 `chunk` 이벤트를 냅니다(`video`, `index`, `n` 포함). `--stream`이 있으면 창 안에서만 세그먼트를 받습니다(재생 위치 `pos` 기준, 창 앞 `ahead`까지). 받은 조각은 아직 지우지 않습니다. 실제 세그먼트 60개로 `--stream 20000,5000`을 돌려 조각이 재생과 함께 나오는 것(0 → 99 s)과 전체 길이 120288 ms를 확인했습니다.
- `anid.js`: 옵션 `chunkFiles`(기본 `false`)가 켜지면 라이브러리 영상은 조각 파일로 재생합니다.
  - 조각을 열 때 `open <n> <video> <index>`를 보냅니다(anidec 0.1.26 이상 필요). 탐색은 그 시각을 가진 조각을 열고 `seek`을 보냅니다.
  - anidec이 `chunk_done <n>`을 보내면(조각 마지막 프레임을 보임) 소리 조각을 다음으로 바꾸면서 영상 조각도 다음으로 엽니다. 소리가 이미 다음 조각에 있으면(탐색으로 소리가 먼저 간 경우) 영상만 따라갑니다.
  - 다음 조각이 아직 없으면 기다립니다(기존 `waitFull`). 탐색한 곳의 조각이 아직 없으면 그 탐색을 보류했다가 조각이 오면 보냅니다.
  - 옵션이 꺼져 있으면 예전 경로(`video.h264` 하나, `chunk`/`chunk_end`)를 그대로 씁니다.
- 조각 목록(`chunks.json`)은 조각을 자를 때마다 다시 씁니다. 형식: `{"complete": false|true, "chunks": [...]}`. 각 조각은 `n`, `video`(영상), `index`(영상 색인), `audio`(소리 파일), `file`(소리 파일 이름), `start_ms`, `end_ms`, `dur_ms`, `frames`, `rec_end`(그 조각 끝까지의 영상 레코드 수)를 가집니다. 마지막에 `complete`가 `true`가 됩니다. 실제 세그먼트 60개 결과: 10개 조각, `rec_end` 마지막 값 2883(전체 레코드 수), 끝 120288 ms.
- 데몬은 재생 중에는 `chunk` 이벤트로 목록을 받고, 저장되었거나 이미 끝난 영상은 `complete`가 `true`인 `chunks.json`을 읽습니다.
- `isReady`: `complete`가 `true`이고 모든 조각의 영상, 색인, 소리 파일이 있을 때만 저장 완료로 봅니다.
- 테스트: `test/test_chunk_files.js` (새로 추가, 저장 완료 판정 포함): 조각 열기, 연속 전환, 오래된 `chunk_done` 무시, 탐색 중 전환 없이 영상만 따라감, 아직 없는 조각 탐색 보류, 대기 중 `chunk_done` 보류를 확인합니다. 나머지 기존 테스트(`test_chunk_logic`, `test_sync_sim`, `test_sync_seek`, `test_library_play`, `test_chunks`, `test_head_wait`, `test_library*`, `test_m3u8`, `test_thumb`, Python `test_anifetch`, `test_hls_ts`, `test_hls`, `test_stream`) 모두 통과.
- **아직 확인 안 됨 / 남은 일**
  - 차에서 확인 안 함. `anidec` 바이너리(`build/anidec`)를 WSL에서 다시 빌드해 커밋하기 전에는 옵션을 켜면 안 됩니다.
  - 창 밖 조각을 지우는 것(디스크 사용량 제한)은 아직 없습니다.
  - 조각은 재생 중에는 지우지 않고 모두 둡니다(되감기가 받은 조각을 그대로 씁니다). 재생이 끝나면(정지, 다음 영상) 0.1.11부터 있던 규칙으로 그 영상 폴더 전체를 지웁니다(저장된 영상은 남김).
  - 일시정지 중에 끝난 조각은 재생을 다시 시작할 때 넘겨지는지 확인하지 않았습니다(기존 `boundaryDue`와 같은 한계).

## 0.1.27: 실제 세그먼트로 전체 재생 테스트, 정지 시 삭제, 일시정지 중 조각 끝

실제로 받은 세그먼트 60개(조각 10개)로 데몬의 조각 재생을 처음부터 끝까지 돌려 보았습니다. 그 과정에서 고칠 것이 세 개 나왔습니다.

- **정지할 때 영상 폴더가 지워지지 않음** (`anid.js` `stop`): 0.1.11의 규칙(재생이 끝나면 영상 폴더를 지운다)이 실제로는 동작하지 않았습니다. 정지 때 `was`가 `this.cur`와 같아서, "같은 영상을 곧 다시 재생"하는 경우로 잘못 판단했습니다. 이제 정지 사유(`ended`, `idle`)가 있으면 지우고, 사유 없이 같은 영상을 다시 재생하는 경우(화질 변경, 반복)만 남깁니다. 저장된 영상은 그대로 둡니다.
- **일시정지 중 끝난 조각이 버려짐** (`anid.js` `onTime`): 일시정지나 전환 중에 온 `chunk_done`은 `doneDue`에 남겨 두지만, 전에는 그것을 처리하는 곳이 전환 끝뿐이라 재생을 다시 시작해도 소리 조각이 넘어가지 않았습니다. 이제 멈추지 않은 첫 시계 틱에서 처리합니다.
- **테스트 도구의 시계 오류** (`test/fake_anidec_chunks.js`): 가짜 anidec이 일시정지 때 벽시계(`Date.now`)를 써서, 정지 위치가 엉뚱한 값이 되어 조각이 한꺼번에 끝나는 것처럼 보였습니다. 실제 anidec과 같은 단조 시계(`process.hrtime`, 데몬의 `monoMs`와 같은 기준)로 고쳤습니다.

**새 테스트 `test/test_chunk_real.js`**: 받아 둔 실제 세그먼트의 `chunks.json`과 `video/`, `audio/`를 복사해 쓰고, 가짜 anidec(`fake_anidec_chunks.js`, 실제 색인 파일 사용)과 실시간으로 돌아가는 가짜 소리로 데몬을 구동합니다. 시나리오:
1. 처음부터 재생: 조각 0 → 1 → 2 경계를 지나며 소리와 영상이 함께 넘어감(`open 0`, `open 1`, `open 2`).
2. 3000 ms로 뒤로 돌리기: `open 0`, `seek 3000`, 소리는 조각 0. 이후 조각 1로 다시 넘어감.
3. 일시정지 후 재개: 소리가 멈춘 뒤 재개하면 움직이고, 잘못 넘어가지 않음.
4. 정지: 영상 폴더가 지워짐.
5. 정지 후 처음부터 다시 재생: 조각 0부터 다시 열림.
6. 조각 1의 13000 ms에서 시작.
테스트 데이터가 없으면 건너뜁니다(`CHUNK_SRC`로 경로 지정 가능, 기본 `~/hlsreal/out7`).

**확인**: 위 새 테스트와 기존 테스트(`test_chunk_files`, `test_chunk_logic`, `test_sync_sim`, `test_sync_seek`, `test_library*`, `test_chunks`, `test_head_wait`, `test_m3u8`, `test_thumb`, Python `test_anifetch`, `test_hls_ts`, `test_hls`) 모두 통과.

**확인 안 됨**: 실제 anidec(MSDK 디코드, 차의 실제 소리 장치, 실제 시계)은 여기서 돌리지 않았습니다. 가짜 anidec은 픽셀 없이 색인과 시계만 씁니다. 차에서 확인하려면 바이너리를 빌드해야 합니다. 시계 기준 차이와 소리 장치 응답 지연은 차에서만 드러납니다.


## 0.1.28: 음성 조각이 끝날 때 재생이 멈추던 문제 (데몬만 고침, 바이너리 그대로)

증상: 영상이 조각 경계(약 12 s, 25 s ...)에서 멈추고, 음성 조각이 바뀌지 않았습니다.

원인 (실제 세그먼트로 재현): 음성 조각이 끝나면 차 플레이어가 `PLAYER_STATE_STOP`을 보냅니다. 데몬은 이것을 "재생 중 멈춤"으로 보고 `held as paused`로 영상을 일시정지했습니다. 그런데 음성 조각 전환은 anidec의 `chunk_end`(화면이 경계에 도달)가 와야 시작되고, 화면이 음성보다 늦으면(디코드 지연 등) `chunk_end`는 정지 뒤에 옵니다. 이때는 이미 일시정지 상태라 `chunk_end`가 재개 때까지 보류되고, 재개되지 않으니 전환도 없습니다. 0.1.24~0.1.27에서 항상 생길 수 있는 문제입니다.

- 고침 (0.1.28, 0.1.29에서 바뀜): 처음에는 음성 정지를 조각 끝으로 보고 다음 조각을 바로 열었습니다. 0.1.29에서 이 방식을 뺐습니다 (아래 0.1.29 참고).
- 버전 0.1.28. 기존 `anidec` 바이너리(0.1.24, `chunk_end` 방식)로 동작합니다. 빌드를 기다리지 않아도 됩니다.
- 테스트 `test/test_chunk_legacy.js` (새로 추가): 실제 스트림 출력(60개 세그먼트, `video.h264`, `index.bin`, 음성 조각, `rec_end`)으로 `chunk_end` 방식을 돌립니다. `fake_anidec_legacy.js`는 C++ 플레이어의 `chunk_end` 규칙(표시 프레임이 경계 pts에 닿으면 한 번 보고, 탐색 뒤 다시 보고)을 따릅니다. 자동차 재현 조건을 넣었습니다: 새 파일 시작 지연 600 ms, 옛 파일이 끝나면 STOP, 재생 시작 때 PLAY. `LEGACY_LAG_MS`로 화면 지연을 줍니다. 0 / 400 / 900 ms에서 모두 통과(경계 두 번 전환, 3000 ms 되감기, 일시정지와 재개, 정지). 고치기 전에는 400 ms에서 `held as paused`로 실패했습니다.
- 확인 안 됨: 차의 실제 STOP 시점과 새 파일 시작 지연은 차에서만 알 수 있습니다. 로그에서 `the sound chunk ended`(새 동작)와 `held as paused`(예전 동작)를 찾으면 확인할 수 있습니다.

## 0.1.29: 음성 정지는 영상을 건드리지 않음 (영상 제어는 영상 쪽에서만)

요구: 음성 파일 재생이 끝났다는 신호로 영상을 멈추거나 일시정지하면 안 됩니다. 영상 제어는 영상(anidec) 쪽 신호만 따릅니다.

- 고침 (`anid.js` `onPlayerState`): 라이브러리 재생 중 `PLAYER_STATE_STOP`이 오면 로그만 남기고 돌아갑니다 (`audio: the sound stopped at <elapsed> (chunk end <chunkEnd>): the video is not touched; the chunk_end moves the sound on`). 일시정지하지 않고, 정지하지 않고, `libBoundary`도 부르지 않습니다. 음성 조각 전환은 anidec의 `chunk_end`로만 일어납니다. 라이브러리가 아닌 재생의 STOP 처리는 그대로입니다.
- 0.1.28의 "정지를 조각 끝으로 보고 다음 조각을 바로 연다" 방식은 이 규칙에 어긋나서 되돌렸습니다.
- 버전 0.1.29 (`component.json`도 0.1.29). 기존 anidec 바이너리(0.1.24)로 동작합니다.
- 테스트: `test/test_chunk_legacy.js`를 `LEGACY_LAG_MS` 0 / 400 / 900 ms로 실행했습니다. 셋 다 통과 (경계 두 번 전환, 3000 ms 되감기, 재생 이어가기, 일시정지와 재개, 정지). `held as paused`와 `audio ended`는 0번. 400 ms와 900 ms에서 차의 STOP은 모두 로그에만 남고 영상에는 영향이 없었습니다.
- 확인 안 됨: 차의 실제 STOP 시점과 새 파일 시작 지연. 차 앱 로그에서 `the sound stopped at`(새 동작)과 `held as paused`(예전 동작)가 있는지 보면 확인할 수 있습니다.
- 남은 일: `onPlaybackError`(ITEM_BUFFER_UNDERRUN)의 복구 경로와 `waitFull`이 음성 쪽 이벤트로 영상을 멈추는지 아직 검토하지 않았습니다.

## 0.1.30: 라이브러리 음성 언더런은 음성만 다시 시작 (영상은 건드리지 않음)

검토 결과: 라이브러리 재생 중 `ITEM_BUFFER_UNDERRUN`이 오면 예전에는 `recover()`가 영상을 일시정지하고 `anidecSeek`로 영상을 되감았고, 1분에 3번 넘으면 `failPlayback`으로 재생 자체를 멈췄습니다. 음성 이벤트가 영상을 제어하는 것이라 0.1.29 규칙에 어긋났습니다. (라이브러리는 head 파일이 거의 없어 `waitFull` 경로는 드물지만, 같은 원칙으로 라이브러리에서는 타지 않게 했습니다.)

- 고침 (`anid.js` `onPlaybackError`, `libSoundRestart`): 라이브러리에서 언더런이면 `libSoundRestart`만 탑니다. 음성 플레이어를 놓고, `underrunWaitMs`(500 ms) 뒤 현재 영상 시각의 음성 조각을 다시 시작하고, 첫 틱을 기다린 뒤 그 시각으로 탐색합니다. 영상에는 pause, resume, seek, open 명령을 보내지 않고, 재생을 실패시키지 않습니다. 언더런이 여러 번 와도 실패하지 않습니다. 일시정지 중이거나 다른 전환 중이면 예전처럼 무시합니다.
- 라이브러리가 아닌 재생의 언더런 처리(`recover`, `waitFull`, 1분 3회 실패)는 그대로입니다.
- 음성 조각 전환은 여전히 영상 쪽 `chunk_end`로만 일어납니다.
- 버전 0.1.30 (`anid.js`, `component.json`). 기존 anidec 바이너리로 동작합니다.
- 테스트: `test/test_underrun_lib.js` (새로 추가). 언더런 한 번: 영상 명령 0개, 음성 재시작 1번, 탐색은 영상 시각 근처. 다섯 번 연속: 실패 0번. 일시정지 중: 무시. 다른 오류: 예전처럼 실패.
- (0.1.31에서 처리: 아래 참고.)
- 확인 안 됨: 차에서 실제 언더런이 어떤 형태로 오는지, 재시작 후 음성 싱크가 맞는지는 차에서만 확인할 수 있습니다. 차 앱 로그에서 `underrun at ... the sound starts again there`를 찾으면 됩니다.

## 0.1.31: 라이브러리의 모든 음성 오류는 음성만 다시 시작 (영상은 건드리지 않음)

0.1.30 검토 결과: 라이브러리에서는 `ITEM_UNPLAYABLE`이 `retryUnplayable`(영상 일시정지 포함)에 닿지 않고 `failPlayback`으로 빠졌습니다. `this.total`이 라이브러리에도 설정돼 있어서입니다. 즉 음성 오류 하나가 영상을 멈췄습니다.

- 고침 (`anid.js` `onPlaybackError`): 라이브러리 재생의 음성 오류(언더런, ITEM_UNPLAYABLE, ITEM_NO_DATA 등 모두)는 `libSoundRestart`로만 갑니다. 영상에는 일시정지, 재개, 탐색, 열기 명령을 보내지 않고, 재생을 실패시키지 않습니다. 일시정지 중이거나 전환 중이면 무시합니다.
- 음성 재시작은 1분에 10번까지입니다. 넘으면 음성은 다음 `chunk_end`를 기다리고, 영상은 계속 갑니다. 음성 파일이 계속 재생되지 않는 경우에 재시작이 끝없이 이어지지 않게 한 상한입니다.
- 라이브러리가 아닌 재생의 오류 처리(`retryUnplayable`, `recover`, `waitFull`, 실패)는 그대로입니다.
- 버전 0.1.31 (`anid.js`, `component.json`).
- 테스트 `test/test_underrun_lib.js`: 언더런 한 번(영상 명령 0, 재시작 1), 다섯 번 연속(실패 0), 일시정지 중 무시, ITEM_UNPLAYABLE(영상 실패 0), ITEM_NO_DATA 15번(재시작 10번에서 멈춤, 실패 0, 영상 명령 0).
- 확인 안 됨: 차에서 실제 오류 형태와 재시작 후 싱크. 차 앱 로그에서 `error at ... the sound starts again`(0.1.31 재시작)과 `sound restarts in a minute`(상한)를 찾으면 됩니다.

## 0.1.32: 조각 계획을 처음에 만들고, 앞으로 가기는 그 조각부터 받음

요청: EXTINF로 12초 단위 조각 목록(인덱스)을 처음에 만들고, 조각마다 `영상파일 / 음성파일 / 완료여부`를 둡니다. fetcher는 조각 하나를 다 받아 음성까지 나눈 뒤에만 완료 여부를 세우고, 데몬은 완료 여부를 보고 다음 조각을 틀거나 기다립니다. 앞으로 가기를 하면 그 위치의 조각부터 받습니다.

근거: 테스트 세그먼트 60개는 모두 키프레임으로 시작합니다(`ffprobe`로 확인). 그래서 세그먼트 경계를 조각 경계로 쓰고, 경계의 첫 프레임이 키프레임이 아니면 오류로 멈춥니다.

- 조각 계획 (`anifetch.py` `plan_chunks`): EXTINF를 누적해서 12초 이상이 되는 세그먼트에서 조각을 끊습니다. 실제 테스트 플레이리스트는 조각 10개가 됩니다.
- 처음 계획 (`plan` 이벤트, `chunks.json` complete false): 모든 조각의 영상/인덱스/음성 파일 이름, 예상 시각, `done: false`. 조각이 잘리면 실제 시각, 프레임 수, `rec_end`, `done: true`로 고칩니다. 아직 안 받은 조각의 예상 시각은 잘린 조각 길이에 맞춰 비례로 다시 계산합니다(EXTINF는 약 5% 깁니다).
- 조각 자르기: TS 분리기가 각 PES가 시작한 세그먼트 번호를 기록합니다(`take_seg`). 계획된 경계 세그먼트를 다 읽고 나면 그 세그먼트의 첫 프레임에서 자릅니다.
- 앞으로 가기 (`seek <ms>` 줄, 데몬 `fetchSeek`): 데몬은 영상이나 음성이 필요한 조각이 아직 없을 때(`anidecSeek`, `libBoundary`, `seekAudio`, `spawnYtdec`) fetch에 `seek`를 보냅니다. fetch는 그 조각의 첫 세그먼트로 옮겨 받고, 앞서 모은 것은 버립니다(`reset_to`). 받던 조각이 아니면 그 조각으로 옮깁니다.
- 빈 조각 채우기: 끝까지 받은 뒤에도 완료되지 않은 조각이 있으면 그중 가장 앞의 것부터 채웁니다.
- 데몬 (`anid.js`): `onPlan`(계획 보관, 완료된 조각은 유지), `onChunk`(같은 번호의 계획을 완료로 바꿈), `chunkCovers`/`chunkIndexAt`/`openVideo`는 완료된 조각만 봅니다. 완료되지 않은 다음 조각이면 기존처럼 `waitFull`로 기다리고, `onChunk`가 오면 이어서 재생합니다.
- 버전 0.1.32 (`anid.js`, `component.json`).

테스트:
- `test/test_plan.js` (새로 추가): 계획은 모두 대기, 1번 조각이 끝나면 2번 조각을 기다리고 도착하면 전환, 다시 보낸 계획은 완료된 조각을 유지, 아직 없는 조각으로의 seek은 기다렸다가 seek을 보냄, 다음 조각 요청은 `seek <chunkEnd>` 한 줄.
- `test/test_plan.py` (새로 추가): 계획 함수 (합성 데이터와 실제 플레이리스트 10조각).
- 실제 세그먼트 스트리밍(`drive_chunks.py`): 조각 10개, 프레임 2883, 끝 120288 ms (이전과 같음).
- 실제 세그먼트 앞으로 가기(`drive_seek.py`): 3초 뒤 재생 위치 90 s와 `seek 90000`. 조각 6, 7, 8, 9를 먼저 받고 나머지 1~5를 채움. 결과 표는 정상 실행과 같음(`verify_out.py`: 모든 조각 완료, 키프레임 시작, 프레임과 `rec_end` 일치, 빈틈 없음).
- 기존 테스트(chunk 파일, chunk 로직, head 대기, 싱크, 라이브러리, 실제 세그먼트, 언더런, 레거시 chunk_end 지연 0/400/900 ms, anifetch/HLS Python)는 픽스처에 `done: true`를 넣은 뒤 모두 통과.

알려진 한계:
- 앞으로 가기 목표는 EXTINF 기준 계획으로 고르므로 조각 경계 근처면 한 조각 옆을 받을 수 있습니다. 데몬은 실제 시각으로 기다리므로 그 조각도 뒤이어 옵니다.
- 빈 조각을 채울 때 이미 받은 뒤쪽 조각을 다시 씁니다(같은 내용). 낭비지만 결과는 같습니다.
- 조각 번호로 된 `rec_end`는 완료된 앞 조각들이 다 있을 때만 셉니다. 현재 재생 경로(`chunk_done`)는 이 값을 쓰지 않고, 레거시 경로에서만 씁니다.
- 실제 차에서 앞으로 가기 시 받는 시간과 음성 전환 싱크는 확인되지 않았습니다. 차 로그에서 `fetch` 관련 줄과 `chunk` 줄의 `n` 순서를 보면 확인할 수 있습니다.

## 0.1.33: 영상 seek이 조각을 기다리는 동안 로딩 표시

- 증상: 앞으로 가기로 아직 받지 않은 조각이 필요할 때, 음성 쪽 대기(`headWait`)만 로딩으로 보였습니다. 영상 seek이 `videoSeekPending`으로 기다리는 경우는 로딩이 나오지 않았습니다.
- 고침 (`anid.js` `isBuffering`): `videoSeekPending`이 있으면(재생 중) 로딩으로 봅니다. UI는 기존 `buffering` 표시(`Loading...`, 로딩 원)를 그대로 씁니다.
- 버전 0.1.33 (`anid.js`, `component.json`).
- 테스트: `test/test_plan.js`에 항목 8 추가 (seek 대기 없음 → 로딩 아님, 대기 있음 → 로딩).
- 확인 안 됨: 차 화면에서 실제 표시. 로그에서 `buffering`이 true로 바뀌는 시점으로 확인할 수 있습니다.


## 0.1.34: 설정 화면에 서비스와 anidec 버전 표시

- 요청: 차 설정 화면에서 anidec 컴포넌트의 해시와 버전을 볼 수 있게 합니다.
- anidec (`anidec --version`): 빌드의 버전을 한 줄로 출력하고 끝납니다. 버전은 빌드 때 `git describe`로 정해지므로 커밋 해시가 들어갑니다(`ANIDEC_VERSION`).
- 데몬 (`anid.js` `anidecVersion`): 처음 상태를 보낼 때 `anidec --version`을 한 번 실행해 저장합니다(3초 제한). 옛 바이너리(옵션 없음)나 없는 파일이면 `null`입니다. 상태 메시지에 `daemon`(이 서비스의 VERSION)과 `anidec`을 넣습니다.
- 앱 (`apps/rideani`): 상태 메시지의 두 값을 `model.versions`에 보관하고, 설정 목록 아래에 "RideAni service", "anidec" 두 줄을 보입니다. 값이 없으면 `-`.
- 버전 0.1.34 (`anid.js`, `component.json`, 앱은 `app.json` 0.1.26).
- 테스트: `test/test_plan.js` 항목 9 (실행 파일 출력, 옛 바이너리, 없는 파일).
- 확인 안 됨: 차에서 값이 보이는지. 새 anidec 바이너리를 빌드해 올려야 해시가 보입니다(지금 `build/anidec`은 옛 빌드라 `-`로 보입니다).

## 0.1.35

- 데몬의 로그 줄(최근 10줄)을 앱에 `{ev:'log', line}` 이벤트로 보냅니다. 로그가 찍히는 순간 바로 나갑니다.
- 앱의 재생 화면 왼쪽 위에 그 줄들을 작게 표시합니다. 영상이 어디서 멈추는지 화면에서 바로 볼 수 있습니다.
- 로그 줄은 120자까지만 보냅니다. 기존 로그 파일과 로그 보내기 동작은 그대로입니다.
- 테스트: test_plan.js, test_chunk_logic.js, test_underrun_lib.js 통과. 차에서는 아직 확인하지 않았습니다.

## 0.1.36

- 로딩 판단 수정: 재생 위치가 이미 완성된 조각 안에 있으면 로딩을 띄우지 않습니다. 앞으로 건너뛰어 받은 뒤 뒤로 가면, 받아 둔 구간인데도 "Loading..."이 남던 문제를 고쳤습니다(`isBuffering`의 `fetchedMs` 비교를 `chunkCovers`로 보완).
- 차에서 아직 확인하지 않았습니다. 30초에서 10초 뒤로 갔을 때 로딩이 사라지는지 확인해야 합니다.

## 0.1.37

- component.json과 anid.js VERSION을 0.1.37로 맞췄습니다(0.1.36 로딩 수정과 함께 묶음).
- anidec 빌드 해시는 `f608259-dirty`로 나옵니다. 작업 트리에 커밋되지 않은 변경이 있던 상태에서 빌드되었기 때문입니다.

## 0.1.38

- 보고서 주소를 ani-downloader 서버(`http://localhost:5132`)로 설정했습니다. `MGU_ANI_REPORT_URL`로 바꿀 수 있습니다.
- 보고서 요청에 `X-Api-Token` 헤더를 `MGU_ANI_REPORT_TOKEN` 환경변수 값으로 보냅니다(없으면 보내지 않음).
- 차에서 `localhost`는 차 자체를 가리키므로, 차에서 닿는 서버 주소를 `MGU_ANI_REPORT_URL`로 넣어야 합니다.

## 0.1.39

- 보고서 주소와 토큰을 라이브러리 서버 설정(library.js: 내장 서버 주소와 토큰, 또는 library.json)과 같은 것으로 바꿨습니다. 보고서는 `<서버>/v1/report`로 `X-Api-Token` 헤더와 함께 갑니다.
- 환경변수 `MGU_ANI_REPORT_URL`, `MGU_ANI_REPORT_TOKEN`이 있으면 그 값을 씁니다.
- 0.1.38의 `localhost` 기본값은 없앴습니다.

## 0.1.40

- 보고서에 fetch(조각 받기) 로그를 넣었습니다: 앞으로 가기·seek 요청, 소리 head/ready, 5초마다 받은 영상 위치, 완료.
- 앱이 보내는 명령(play, pause, resume, seek, stop, quality, video, fill, loop 등)도 `app: <명령> ...` 줄로 기록합니다. 상태 조회(status, thumb, positions, auth_status)는 빼서 로그가 넘치지 않게 했습니다.
- 목적: 멈춘 순간에 무엇을 받고 있었는지, 그때 앱이 무엇을 했는지 보고서로 확인하기 위함입니다.
- 차에서 아직 확인하지 않았습니다.

## 0.1.41

- 1:04(64초) 멈춤의 원인을 찾아 고쳤습니다. 보고서 U9WGZPEY에서, 데몬은 64,383ms(이미 받은 조각의 끝)로 seek를 보냈는데 anifetch.py는 그 위치가 이미 완성된 조각이라서 무시했습니다. 그래서 다음 조각(64,384ms부터)이 한 번도 만들어지지 않았고, 소리가 기다리는 동안 영상이 멈췄습니다(영상 받기는 191초까지 계속 진행).
- anifetch.py: seek 위치가 완성된 조각이면 그다음 조각을 받도록 했습니다.
- 차에서 아직 확인하지 않았습니다. 테스트 `test_plan.py`는 통과했습니다.

## 0.1.42

- 소리 조각이 전부 잘려 나오면(모든 chunk done) 그 순간부터 소리는 조각 파일로만 간다. 전체 audio.m4a를 기다리지 않는다 (`onChunk`: `chunks: all N split`, `fullReady`).
- 영상은 소리를 기다려 멈추지 않는다는 원칙은 아직 `waitFull`에 남아 있다 (다음 버전에서 바꾼다).
- 검증: 차에서 아직 안 함.

## 0.1.43

- 청크 경계에서 fetch에 seek를 보내지 않는다 (`libBoundary`). 다음 청크가 아직 없으면 fetch는 순서대로 계속 받는 중이므로 seek가 필요 없다. 0.1.32 이후 경계 seek가 끝난 청크 안을 가리켜 정지를 만들었다. 사용자 seek만 fetch에 위치를 요청한다.
- 검증: 차에서 아직 안 함.

## 0.1.44

- 변경 없음(코드). anidec 바이너리를 다시 빌드해 `build/anidec`을 새로 넣었다 (0.1.43 소스와 같은 C++).
- 검증: 차에서 아직 안 함.

## 0.1.45

- 0.1.42의 "조각 전부 잘림" 검사가 계획 전체가 아니라 그때까지 받은 조각 수로 판단했다. 01:12:12 로그에서 `chunks: all 1 split`이 떴고, 그 결과 fullReady가 일찍 true가 되어 `libBoundary`가 다음 조각을 기다리지도 않고 return했다 (01:13:17 이후 소리가 64383에서 멈춤). 이제 계획의 조각 수(`planN`)와 같아야 한다.
- 검증: 차에서 아직 안 함.

## 0.1.46

- `chunkFiles`를 기본 켜짐으로 바꿨습니다. 0.1.45까지는 꺼져 있어서 fetcher가 `--chunks` 없이 돌았고, `plan` 이벤트가 없었고, 조각별 영상/인덱스 파일을 쓰지 않았습니다. 그래서 0.1.26 이후의 조각 재생 코드가 차에서 실행되지 않았습니다.
- anidec 바이너리는 `open`, `chunk`, `chunk_done`을 처리합니다(`kit/rideani-anidec/src/player.cpp`).
- 검증: 스텁 테스트만 통과했습니다. 차에서 재생은 아직 안 했습니다.

## 0.1.47

- 조각 모드에서는 seek가 restream(fetch 중단 후 처음부터 다시 받기)을 하지 않는다 (`outsideRam`이 chunkMode에서 false). 조각 모드 fetch는 `seek <ms>` 줄로 옮긴다. 0.1.46 점검에서 발견: 조각 모드에서도 seek마다 restream이 돌아 fetch가 0부터 다시 받고 anidec이 재시작됐다.
- 검증: 스텁 테스트와 실제 fetcher 테스트(test_chunk_real)는 아래에 기록.

## 0.1.48

- 조각 모드에서 다음 조각이 아직 없으면 `waitFull`(소리를 기다리며 영상과 소리를 함께 멈춤)을 쓰지 않는다. `nextWait`를 세우고 로딩으로 보이며, 조각이 잘리면(`onChunk`) 경계를 다시 실행한다. 소리는 그 조각을 받을 때까지 멈춘 상태로 둔다.
- 조각 모드 밖(옛 경로)은 바뀌지 않았다.
- 검증: 스텁 테스트와 실제 fetcher 테스트(test_chunk_real) 결과는 아래 확인.


## 0.1.49

- 라이브러리 영상의 청크 파일(video/, audio/, chunks.json)을 RAM 폴더 `ramDir/<id>`(기본 `/run/rideani-media`)에 둔다. 플래시(SSD)에는 쓰지 않는다. RAM 폴더가 없으면 캐시 폴더로 대신하고 로그에 한 번 남긴다.
- 청크 읽기 경로(chunks.json, anidec `open`, 소리 파일 재생)를 모두 청크 폴더로 맞춘다 (`chunkDirFor`).
- `hlsJob`: `--chunks --chunk-dir <RAM 폴더>` 와 `--scaler build/rideani-aniscaler`(480p, 800 kbit/s 재인코딩 헬퍼)를 넘긴다. rideani-aniscaler 가 없으면 원본 크기로 두고 로그를 남긴다.
- 확인 안 된 것: 차에서의 재생, rideani-aniscaler 실행 (kit/rideani-aniscaler 는 아직 링크/실행 안 함), 첫 청크 60초 때문의 시작 지연.

## 0.1.50

- 0.1.49의 "RAM 폴더가 없으면 캐시 폴더로 대신"은 바뀌었다: 조각 모드의 라이브러리 영상은 RAM 폴더가 없으면 재생하지 않고 `library: no RAM folder ...` 오류로 멈춘다(플래시에는 쓰지 않는다).
- 라이브러리 영상이 시작될 때 RAM 폴더의 라이브러리 조각 폴더(`lib-N`)를 모두 지운다(`clearChunkRoots`). 이전 영상의 조각은 남기지 않는다.
- 확인 안 된 것: 차에서의 재생, 재생 중 교체할 때 이전 조각을 읽고 있던 anidec 정리 순서.

## 0.1.51

- 480p 조각 변환 헬퍼의 이름을 `aniscaler`에서 `rideani-aniscaler`로 바꿨다: 폴더 `kit/rideani-aniscaler`, 실행 파일 `build/rideani-aniscaler`. 동작은 같다.

## 0.1.52

- 검증 테스트 추가: `test/test_scale_chunk.py`(가짜 스케일러로 `scale_chunk`의 교체, 프레임 수, 실패 시 원본 유지 검사)와 `test/test_chunk_ram.js`(RAM 조각 폴더: `chunkRootFor`, `clearChunkRoots`, `scalerArgs`).
- 코드 동작은 0.1.51과 같다. MSDK 인코딩 자체는 차에서만 확인할 수 있다.

## 0.1.53

- build.sh: rideani-aniscaler(build/rideani-aniscaler)을 패키지에 넣는다. 0.1.52 차 로그에서 `rideani-aniscaler missing`이 났다: 저장소의 build/ 복사본만 있고 패키지에는 빠져 있었다. 없으면 build.sh가 실패한다.
- 원인: Store는 `component.json`의 `files`에 적힌 파일만 차로 보낸다. aniscaler가 거기 없어서 차의 버전 폴더에 빠졌다. `files`에 `rideani-aniscaler`(from `build/rideani-aniscaler`, 0755)를 추가했다.
- 위치: anid.js는 aniscaler를 데몬 옆(버전 폴더 루트, anidec과 같은 위치)에서 찾는다. `build/` 아래가 아니다.

## 0.1.54

- 건너뛰기 로그: 데몬은 `fetch: seek <ms> -> chunk <n> done <bool>`을 남긴다. fetcher는 `note` 이벤트로 seek 목표 조각(완료 여부, 이전 위치), 세그먼트별 다운로드 시간, 조각 480p 변환 시간을 보내고, 데몬이 `fetch: ...`로 로그에 쓴다.

## 0.1.55

- seek 규칙(fetcher): 목표 청크가 이미 완료되었으면 아무것도 바꾸지 않는다(데몬이 디스크에서 보낸다). 목표가 지금 받고 있는 청크면 계속한다. 아직 안 받은 청크면 진행 중인 작업을 멈추고 그 청크로 간다.
- 480p 변환(`scale_chunk`)은 `Popen`으로 바꿔 seek 판단을 주기적으로 본다. 목표가 아직 안 받은 청크면 변환 프로세스를 죽이고 임시 파일을 지운 뒤 목표 청크로 간다(`SeekMoved`).
- 세그먼트 다운로드는 한 세그먼트가 끝난 뒤에 seek를 본다(소켓 중간 취소는 아님, 수 초 이내).

## 0.1.56

- rideani-aniscaler를 glibc 2.27 툴체인(anidec과 같은 Docker 이미지)으로 다시 빌드하도록 `kit/rideani-aniscaler/build.sh`를 바꿨다. 0.1.55 차에서 aniscaler가 `GLIBC_2.34`/`GLIBCXX_3.4.29 not found`로 죽어서 모든 조각 변환이 실패했다(fetch exit 1, 재시도 반복). 인터넷과 다운로드는 정상이었다.
- 주의: `build/rideani-aniscaler`(Git 추적 파일)는 아직 이전 빌드다. 새 `build.sh`로 빌드해 커밋해야 차에서 고쳐진다.

## 0.1.57

- aniscaler(480p 변환)는 이제 데몬(root, anidec과 같이 GPU 접근)이 실행한다. 0.1.56 차 로그: fetch 사용자로 실행하니 `/dev/dri/renderD128: Permission denied`.
- 흐름: fetcher가 조각 파일을 RAM에 쓰고 `{"ev":"scale","n","vpath","ipath"}`를 보낸다 → 데몬이 root로 aniscaler를 실행해 `.s`를 만든 뒤 제자리로 바꾸고 fetcher의 stdin에 `scaled <n> <frames>` 또는 `scale_fail <n> <msg>`를 쓴다. fetcher는 답을 기다린다.
- 건너뛰기: 목표가 아직 안 받은 조각이면 fetcher가 `scale_cancel`을 보내고, 데몬이 변환 프로세스를 죽인다.
- 데몬은 fetcher가 준 경로를 검사한다: 이 영상의 조각 폴더 안 `video/NNNNNN.h264`와 `.idx`만 받는다.
- 확인 안 됨: 차에서의 실행.

## 0.1.58

- 유튜브 기능을 데몬에서 뺐습니다. 라이브러리(`lib-N`) 재생에 필요 없는 것을 지웠습니다: 계정 로그인, 피드, 검색, 연관 영상, 댓글, 요약·Ask, SponsorBlock, 시청 위치, 유튜브 다운로드와 `download`·`remove`·`library` 목록, 원격 페이지(remote.js), yt-dlp 업데이트와 `anidlp.pyz`.
- 라이브러리 요청 경로의 이름을 중립으로 바꿨습니다: `ytRequest` → `httpRequest`, `Daemon.prototype.fetch` → `httpFetch`, `ytTimeoutMs` → `httpTimeoutMs`. 라이브러리 서버 요청은 같은 동작입니다.
- `anifetch.py`는 `hls`(라이브러리)만 남겼습니다. 유튜브용 `fetch`, `extract`, `serve`, `check`, `request`, `update`와 yt-dlp 코드를 지웠습니다. 프록시 코드는 라이브러리 요청이 쓰므로 남겼습니다.
- `health.js`에서 yt-dlp, youtube.com DNS, TLS 확인을 지웠습니다.
- `CAPS`는 `health`, `proxy`, `loop`, `library`, `clear_cache`만 답합니다.
- 패키징: `component.json`에서 `anidlp.pyz`, `remote.js`, `remote.html`, `remote-strings.json`을 뺐습니다. `build.sh`에서 yt-dlp 빌드와 `test_anifetch.py`를 뺐고, `tools/build_pyz.sh`와 `build/anidlp.pyz`를 지웠습니다.
- 테스트: 라이브러리와 청크 관련 node·python 테스트는 통과했습니다(`test_library*`, `test_chunk_*`, `test_plan`, `test_sync_seek`, `test_hls*`, `test_scale_chunk`, `test_m3u8`, `test_chunks`, `test_head_wait`, `test_underrun_lib`, `test_sync_sim`, `test_thumb`). 차에서는 아직 확인하지 않았습니다.
- 남은 것: 스트림 모드 코드(`fetchVideo`의 `stream` 분기, `restream`, `feedPos`의 잔여 함수)는 라이브러리에서 호출되지 않지만 아직 파일에 남아 있습니다. 다음 정리 때 지웁니다.

## 0.1.59

- 0.1.58에서 빠뜨린 `anifetch.py request`(라이브러리의 HTTP 요청, 시계가 틀릴 때 쓰는 경로)를 되살렸습니다. `request_cmd`, `clock_wrong`, `bot_check`, `BOT_MSG`, `REQUEST_MAX`를 0.1.57 파일에서 가져왔습니다.
- 0.1.58 `anifetch.py`의 `choices`는 `hls`뿐이어서 데몬이 `request`를 호출하면 실패했습니다. 이제 `hls`, `request` 두 개를 받습니다.
- 확인: 로컬 HTTP 서버에 대고 `request`를 실행해 POST 본문과 응답을 확인했습니다. 테스트 스위트(JS 17개, Python 4개)는 모두 통과했습니다. 차에서는 아직 실행하지 않았습니다.
- 남은 것: `anid.js`의 yt-dlp 관련 잔여 설정(`anidlp*Ms`, `anidlpRun`)과 `cache/anidlp` 폴더 이름은 기능에 영향이 없어 이번에는 두었습니다.

## 0.1.60

- rideani-aniscaler 0.1.60을 묶었습니다: 인코더 초기화의 양수 상태(MFX 경고, status 4)를 실패로 보지 않습니다. 차 로그에서 `lib-3` 13번 조각과 `lib-1` 31번 조각이 같은 이유로 실패했습니다.
- 빌드: `kit/rideani-aniscaler/build/rideani-aniscaler`를 다시 만들었고(glibc 최대 GLIBC_2.14), 이 파일을 `build/`에 복사했습니다.
- 확인: `make check` 통과, 바이너리에 새 경고 문구가 들어 있음을 확인했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.61

- 청크 변환 응답이 60초 동안 없으면 같은 변환 요청을 다시 보냅니다. 데몬은 같은 청크의 이전 변환을 끊고 새로 시작합니다.
- 확인: anifetch.py 문법 검사, anid.js 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.
- 원인 미확정: 영상 끄기(video off)가 가져오기를 멈추는 코드는 없었지만, 두 번째 청크 변환 응답이 오지 않는 이유는 로그로 확인하지 못했습니다.
- 로그 추가: 패처가 변환을 요청할 때, 기다리는 중 60초마다, 취소될 때(seek 대상 포함), 데몬이 답할 때마다 로그를 남깁니다. 데몬 쪽은 `scale N: request`, `scale N: answer to the fetcher` 줄이 찍힙니다.

## 0.1.62

- 준비 중 퍼센트: 라이브러리 영상은 받은 세그먼트 수 / 첫 청크에 필요한 세그먼트 수로 계산합니다(패처가 `seg` 이벤트를 보내고 데몬이 퍼센트에 반영). 이전에는 0
## 0.1.62

- 준비 중 퍼센트: 라이브러리 영상은 받은 세그먼트 수 / 첫 청크에 필요한 세그먼트 수로 계산합니다. 패처가 `seg` 이벤트를 보내고 데몬이 퍼센트에 반영합니다. 이전에는 0%에 머물렀습니다.
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.63

- 다음 청크를 기다릴 때도 처음 준비 때와 같은 로딩 원(가운데 퍼센트, "Preparing… N %")을 보입니다. 퍼센트는 다음 청크 구간을 받은 만큼으로 계산합니다(60초 기준).
- 데몬 내부 상태는 그대로 playing이고, 앱에는 preparing으로 보냅니다. 다음 청크가 준비되면 playing으로 돌아갑니다.
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.64

- 청크 변환은 한 청크당 한 번만 돌립니다. 패처가 같은 요청을 다시 보내도 이미 도는 변환을 끊지 않고 로그만 남깁니다(0.1.61의 재요청 방식은 변환을 겹쳐 돌려 `index: cannot write` 실패를 냈습니다).
- 변환이 150초 안에 끝나지 않으면 강제로 끊고 `scale_fail`로 답합니다. 변환 시작과 종료, 강제 종료를 로그에 남깁니다.
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.65

- 청크 변환(rideani-aniscaler)의 stderr 한 줄 한 줄을 로그에 남깁니다(경고, 에러 포함): `scale N: ...`.
- 변환 진행률: aniscaler가 30 레코드마다 `progress <done> <total>`을 찍고, 데몬이 이를 로그(10%마다)와 로딩 원에 반영합니다. 로딩 원은 세그먼트 받기 0~60%, 변환 60~99%입니다.
- 주의: `kit/rideani-aniscaler/build/rideani-aniscaler` 바이너리는 아직 다시 빌드하지 않았습니다. 진행률 줄은 새 바이너리에서만 나옵니다. 배포 전에 `kit/rideani-aniscaler/build.sh`(Docker)로 다시 빌드해야 합니다.
- 확인: aniscaler `make check` 통과, anid.js 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.66

- 원인: 스트리밍 가져오기는 재생 위치(`pos`)보다 120초 앞까지만 받습니다. 데몬이 `pos`를 보내지 않아서 위치가 0으로 남았고, 가져오기는 121998 ms에서 멈췄습니다. 두 번째 청크(60~120초 뒤)를 변환할 세그먼트가 남았는데도 받지 못해서 다음 청크가 오지 않았습니다.
- 수정: 데몬이 재생 시계(onTime)의 틱을 따라 5초마다 `pos <ms>`를 가져오기에 보냅니다. 영상이 켜져 있든 꺼져 있든 같습니다(영상 끄기 중에도 소리 시계가 돌아갑니다). 가져오기를 새로 시작할 때, 탐색할 때, 다음 청크를 기다리기 시작할 때도 보냅니다. 별도 타이머는 없습니다.
- 테스트: `test/test_fetch_pos.js`(영상 켜기, 중간에 영상 끄기, 60~180초 구간에서 pos가 5초 간격 이내로 계속 간다).
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.67

- 건너뛰기(seek)나 다음 청크를 기다릴 때, 재생 중인데 화면이 기다리는 상태(isBuffering)면 처음 준비 때와 같은 로딩 원과 퍼센트를 보입니다. 이전에는 "Loading..."만 나왔습니다.
- 퍼센트는 기다리기 시작한 위치부터 받은 만큼(60초 기준)과 변환 진행률입니다.
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.68

- 건너뛰기(seek)마다 로그를 남깁니다: 상태, 재시작 대기, 다음 청크 대기, 머리 대기, 가져오기/anidec 유무. 무시되면 이유(`dropped`)를 남깁니다.
- 가져오기가 없어서 탐색을 보내지 못하면 `fetch: seek N not sent (no fetcher)`를 남깁니다. 이전에는 조용히 넘어가서 로딩만 계속 보였습니다.
- 확인: 문법 검사 통과. 차에서는 아직 실행하지 않았습니다. 이 로그로 건너뛰기가 어디서 멈추는지 확인합니다.
- 0.1.68 추가: 가져오기가 없는 상태에서 건너뛰기하면 그 위치에서 가져오기를 새로 시작합니다(이전에는 조용히 무시되어 로딩만 남았습니다). 새 가져오기의 첫 줄로 seek을 보냅니다.

## 0.1.69

- 청크 전환 중 건너뛰기(seek)가 뒤 청크를 가리키면 같은 청크 스케일 요청을 0.0초 만에 취소하고 다시 보내는 무한 루프를 고쳤습니다. 원인: `anifetch.py`의 `emit_chunk` 안 내부 `while`에서 `except SeekMoved: continue`가 바깥 루프가 아니라 내부 루프를 다시 돌았습니다. 이제 `break`로 나가서 바깥 루프 맨 위에서 건너뛰기를 처리합니다.
- 로그: 루프가 생기면 `scale N: request from the fetcher`와 `cancelled after 0.0 s`가 반복됩니다. 이 줄이 다시 보이면 이 버전이 아닙니다.
- 확인: `anifetch.py` 문법 검사 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.70

- 건너뛰기로 아직 안 받은 청크를 기다릴 때 퍼센트가 0%로 고정되던 것을 고쳤습니다. 원인: 퍼센트를 건너뛴 위치 기준으로 계산해서, 받은 위치가 그보다 앞이면 음수가 되었습니다. 이제 가져오기가 보내는 청크의 시작과 끝(`frm`, `to`) 기준으로 계산합니다.
- 확인: 문법 검사만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.71

- 가져오기가 다음 구간을 기다리는 이유를 로그로 남깁니다(`room: waiting ...`, `room: going on ...`). 이전에는 대기 중에 아무 줄도 남지 않아 멈춘 것처럼 보였습니다. 기능은 바꾸지 않았습니다.
- 확인: 문법 검사만 했습니다. 차에서는 아직 실행하지 않았습니다.
- 0.1.71 추가: 구간 다운로드가 실패해서 다시 시도할 때마다 `segment try N of M failed`를 남깁니다. 이전에는 재시도가 조용해서 가져오기가 멈춘 것처럼 보였습니다.
- 0.1.71 추가: 구간마다 `segment N of M: fetching`(시작)을 남깁니다. 시작은 있는데 `segment N in ...`(끝)이 없으면 다운로드에서 멈춘 것이고, 시작 줄 자체가 없으면 그 전 대기에서 멈춘 것입니다.
- 0.1.71 추가: 가져오기가 20초 동안 아무 말도 없으면 `STALL`을 남깁니다. 멈춰 있는 코드 위치(파일:줄 함수), 구간 번호, 받은 위치, 재생 위치, 건너뛰기 값을 함께 찍고 20초마다 반복합니다. 이 줄이 멈춘 원인을 가리킵니다.

## 0.1.72

- 건너뛰기 뒤 대기 퍼센트가 바로 59%로 찍히던 것을 고쳤습니다. 원인: 데몬의 fetchedMs가 건너뛰기 전 옛 값이라 청크 끝에 가까운 값으로 계산됐습니다. 이제 가져오기가 보내는 자기 위치(`at`)로 계산합니다.
- 확인: 문법 검사만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.73

- 건너뛰기 뒤 가져오기가 영원히 대기하던 멈춤을 고쳤습니다. 원인: `fetchSeek`가 건너뛴 위치 대신 옛 재생 위치를 가져오기에 보냈습니다(`pos 10952` 후 `seek 901374`). 가져오기는 재생 위치보다 120초 넘게 앞서 받으려 하지 않으므로, 재생이 청크를 기다리는 동안 영원히 멈췄습니다. 이제 건너뛴 위치를 `pos`로 바로 보냅니다.
- 로그 확인: `room: waiting (fetched ..., play ...)`에서 play 값이 건너뛴 위치와 다르면 이 문제입니다.
- 확인: 문법 검사와 기존 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.74

- 청크 길이를 1분(60초)에서 30초로 줄였습니다(`CHUNK_MS` 60000 → 30000). 건너뛰기 뒤 기다리는 분량이 절반이 되고, 청크 하나를 트랜스코딩하는 시간도 줄어듭니다.
- 확인: 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.75

- 청크 길이를 30초에서 20초로 줄였습니다(`CHUNK_MS` 30000 → 20000).
- 확인: 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.76

- 건너뛰기 뒤 가져오기 재생 위치가 옛 재생기 시계(예: 26799 ms)로 되돌아가 영원히 대기하던 멈춤을 고쳤습니다. 원인: 건너뛴 위치를 기다리는 동안 재생기 시계 값이 5초 기준으로 계속 `pos`로 전송되었습니다. 이제 건너뛰기 목표 위치가 정해져 있는 동안에는 목표 위치를 보냅니다.
- 로그 확인: `room: waiting (... play ...)`의 play가 건너뛴 위치와 같아야 정상입니다.
- 확인: 문법 검사와 기존 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.77

- 준비 퍼센트 100%를 트랜스코딩과 인덱스 완료 시점으로 맞췄습니다. 이전에는 99%에서 멈춰 있어서 완료 전에 준비된 것처럼 보이지 않았습니다. 이제 완료 순간에 100%를 찍습니다.
- 확인: 문법 검사만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.78

- 청크 모드에서 재생 대기(로딩) 판단을 다운로드 위치가 아니라 청크 완료 여부로 바꿨습니다. 이전에는 다운로드가 재생보다 앞서 있으면 다운스케일 중인 청크를 준비된 것으로 보고 재생에 들어갔습니다.
- 확인: 문법 검사와 전체 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다.

## 0.1.79

- 청크 모드 로딩 판단을 고쳤습니다. 0.1.78은 청크 완료 여부만 보아서, 완료된 청크의 기록된 끝을 재생 위치가 넘는 빈틈에서 영원히 로딩에 머물렀습니다(예: 15:05). 이제 재생 위치가 속한 청크가 아직 완료되지 않았을 때만 로딩합니다.
- 확인: 문법 검사와 전체 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.

## 0.1.80

- 청크 모드 이름과 동작을 청크 기준으로 맞췄습니다. `waitFull`은 `waitChunk`로, `switchToFull`은 `switchToChunk`로 바꿨습니다. 건너뛰기 위치의 청크가 아직 없으면 `waitChunk`로 그 청크를 기다리고, 청크가 done이 되면(다운로드, 480p 스케일, 소리 분리 완료) 대기를 풀고 그 청크의 소리 파일로 재생합니다.
- 이전 원인: 건너뛰기 대기가 전체 소리(65개 청크 모두 분할 뒤에만 준비되는 `fullReady`)를 기다려서, 긴 영상에서 청크가 완료되어도 영원히 로딩이 남았습니다.
- 테스트: 전체 `test/` 실행 결과 실패 0. `test_chunk_files.js`는 건너뛰기 직후 비동기 소리 전환이 끝난 뒤 8단계를 확인하도록 고쳤습니다.
- 확인: 문법 검사와 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.

## 0.1.81: 480 이하 원본은 그대로 청킹, 480 초과는 480으로 다운스케일

- 원본 해상도가 480 이하이면(예: 852x480) 스케일하지 않고 그대로 청킹합니다. 480을 넘으면(예: 1920x1080) 480으로 다운스케일합니다. 판단은 `anifetch.py`의 `emit_chunk`에서 `vid.h`로 합니다.
- 이유: 원본이 이미 480p인데도 다시 인코딩해서 청크 하나에 22~23초가 걸렸고, 재생이 따라가지 못해 끊겼습니다.
- 확인: 문법 검사와 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.

## 0.1.82: 800 kbit/s 고정 제거

- 480 초과 원본을 480으로 내릴 때 비트레이트를 800 kbit/s로 고정하지 않습니다(`--kbps 0`, CQP). 480 이하 원본은 0.1.81대로 그대로 청킹합니다.
- 확인: 컴파일 검사와 테스트만 했습니다. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.

## 0.1.83: 480 스케일러 인코더 파이프라인 깊이 4

- rideani-aniscaler의 인코더가 프레임 4개를 동시에 처리합니다(AsyncDepth 4). 이전에는 AsyncDepth 1로 프레임마다 기다렸습니다.
- 시작할 때 인코더 구현을 로그(encoder implementation)로 남깁니다.
- 확인: 스케일러는 문법 검사만 했습니다. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.


## 0.1.84: 스케일러 디코더를 따로 분리 (scale_decoder), 디코드와 VPP를 깊이 4로

- `decoder_msdk.cpp`를 스케일러용으로 복사해 `rideani-aniscaler/src/scale_decoder.cpp/.h`로 뒀습니다. anidec의 `decoder_msdk.cpp`는 건드리지 않았습니다(재생기는 깊이 1 그대로).
- 스케일러 복사본: 디코더와 VPP의 AsyncDepth 4, VPP 출력 링 4슬롯, 프레임은 큐 순서대로(표시 순서) 나갑니다. 디코드는 기다린 뒤 VPP를 넣고, VPP는 링이 찰 때 기다립니다. 그래서 VPP와 인코딩이 겹칩니다.
- 프레임 버퍼는 cb가 돌아올 때까지만 유효합니다. 스케일러의 `encode()`가 cb 안에서 복사하므로 괜찮습니다.
- 확인: 문법 검사(g++ -fsyntax-only -Werror)만 했습니다. MSDK 스텁이 없어 링크와 실행은 못 했습니다. 차에서 20초 청크 스케일 시간을 확인해야 합니다. 커밋하지 않았습니다.

## 0.1.85: 스케일러 디코드를 큐로 (동기 대기 없이 깊이 4)

- 디코드 결과를 바로 기다리지 않습니다. 디코드 작업 4개를 큐에 쌓고, 가장 오래된 것만 기다린 뒤 VPP에 넘깁니다. 그래서 디코더가 다음 화면을 계속 풀면서 VPP와 인코딩이 돕니다.
- 플래그와 타임스탬프는 디코드가 끝난 뒤에 읽고, 그 표면은 VPP가 끝날 때까지 우리 것입니다.
- 확인: 문법 검사만 했습니다. 차에서 스케일 시간을 확인해야 합니다. 커밋하지 않았습니다.

## 0.1.86: 스케일러 계측 로그

- rideani-aniscaler가 디코드 대기, VPP 제출/대기, 인코드, 쓰기 시간을 stderr로 찍습니다. 확인: 문법 검사만 했습니다. 커밋하지 않았습니다.

## 0.1.87: 스케일러 VPP 출력을 인코더 입력으로 직접

- 스케일러의 줄 단위 복사를 없앴습니다(rideani-aniscaler 0.1.87). 확인: 문법 검사만 했습니다. 커밋하지 않았습니다.

## 0.1.88: 청크 인덱스의 시간을 누적으로, 전체 재생시간은 인덱스 합으로

- 계획할 때 인덱스(chunks.json)에 EXTINF로 계산한 청크 길이를 씁니다. 청크가 잘려 스케일러를 지나면 그 청크는 실제 길이로 바뀝니다.
- 각 청크의 시작은 앞 청크 길이의 합입니다. 청크가 잘릴 때마다 시작 시간을 다시 맞추고, 계획 이벤트(plan)를 다시 보냅니다. 전체 재생시간은 인덱스 길이의 합입니다.
- 탐색: 인덱스의 누적 시간으로 청크를 고릅니다(chunk_index_at). 청크를 고른 뒤 그 위치로 이동합니다.
- 데몬: 계획의 total_ms로 길이를 정하고, 청크 영상은 플레이어가 보고한 길이 대신 그 길이를 씁니다.
- 확인: 테스트만 돌렸습니다. 차에서 확인해야 합니다. 커밋하지 않았습니다.

## 0.1.89: 데몬의 청크 시간은 인덱스(plan)를 그대로

- 인덱스가 영상마다 하나뿐인 기준표입니다. 데몬은 plan 이벤트가 올 때마다 모든 청크의 시작과 길이를 인덱스 값으로 맞춥니다. 받은 청크도 예외가 아닙니다. 이전에는 받은 청크의 옛 시간을 그대로 두었습니다.
- 탐색(seek)과 건너뛰기는 이 인덱스 기준으로 청크를 고릅니다.
- 확인: 테스트만 돌렸습니다. 차에서 확인해야 합니다. 커밋하지 않았습니다.

## 0.1.90: 다운로드 쪽 시간도 인덱스 기준

- 청크를 고른 뒤 받기 시작 위치(window.fetched)와 진행률 계산(frm/to/at)이 EXTINF 계획 시간(p_start, p_dur)을 쓰던 것을 인덱스의 start_ms, end_ms로 바꿨습니다.
- 쓰지 않는 plan_index_at 함수를 지웠습니다.
- 확인: 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.91: 인덱스에 청크별 다운로드 목록(segs)

- 인덱스(chunks.json)의 각 청크에 `segs`를 넣었습니다. 그 청크를 만들려고 받아야 할 세그먼트 주소를 순서대로 담습니다.
- EXTINF는 인덱스를 처음 만들 때 청크 길이를 계산하는 데만 씁니다.
- 아직 받기 루프는 같은 계획의 세그먼트 번호 범위로 받습니다. 인덱스의 `segs`로 받는 쪽은 다음 단계입니다.
- 확인: 문법 검사와 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.92: 인덱스를 만든 뒤에는 EXTINF를 읽지 않음

- EXTINF는 인덱스(chunks.json)를 처음 만들 때만 씁니다.
- 지운 것: 받지 않은 청크의 길이를 계획 값으로 다시 쓰던 부분(cumulate), 받는 중 퍼센트를 EXTINF 총시간으로 계산하던 부분, 끝날 때 EXTINF와 비교해 총시간을 고치던 부분(청크 모드).
- 퍼센트는 계획 이벤트에서 받은 인덱스 총시간으로 계산합니다. 그 전에는 0입니다.
- 남긴 것: 일반(비청크) 경로의 EXTINF 계산(hls_video, hls_ts_video)과 인덱스 만들기 자체, 그리고 인덱스 만들기 전에 쓰는 meta.json의 길이.
- 확인: 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.93: 청크 모드만 남김

- 모든 영상이 청크 모드입니다. 비청크 경로(hls_video, hls_ts_video, demux_video)를 지웠습니다. 청크 파일이 없는 재생목록은 실패로 처리합니다.
- 이 경로에만 있던 EXTINF 길이 계산(길이 보정, 받는 중 길이 알림)도 같이 없어졌습니다.
- 남긴 것: 인덱스를 만들 때의 EXTINF 계산, 그리고 인덱스를 만들기 전에 쓰는 meta.json의 길이.
- 확인: 문법 검사와 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.94: 길이는 인덱스 합으로만 (meta.json 포함)

- 시작할 때 EXTINF 길이로 meta.json을 쓰던 것을 없앴습니다. 인덱스를 만든 뒤 그 합(total)으로 meta.json과 meta 이벤트를 씁니다. 청크가 잘릴 때마다 다시 씁니다.
- EXTINF는 인덱스를 만드는 계산에만 남았습니다.
- 확인: 문법 검사와 청크 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.95: 시크 시뮬레이션 테스트, 스케일러 빌드(0.1.94 바이너리)

- `test/test_index_seek.py`: 청크를 순서를 섞어 자르고 실제 길이가 EXTINF와 다를 때, 시크가 인덱스 기준으로 같은 청크를 고르는지 확인합니다(anifetch와 anid.js 비교, 9,595개 확인 통과).
- `build/rideani-aniscaler`를 `kit/rideani-aniscaler/build.sh`(Docker, glibc 2.27)로 다시 빌드해 넣었습니다. 디코드 큐, 인코더 직접 쓰기, 단계별 계측이 들어 있습니다.
- 확인: 테스트 통과. 차에서는 아직 실행하지 않았습니다.

## 0.1.96: SeekMoved 클래스 복구 (0.1.90 편집 실수)

- 0.1.90에서 plan_index_at을 지울 때 그 바로 뒤에 있던 `class SeekMoved`까지 같이 지워졌습니다. 그래서 차에서 `NameError: name 'SeekMoved' is not defined`로 fetch가 죽었습니다(0.1.95 로그).
- 고친 것: SeekMoved 클래스를 되살렸습니다.
- 아직 모르는 것: 스케일러가 첫 프레임(progress 0) 뒤에 신호로 죽었습니다(exit null, 0 s). 이 로그만으로는 원인을 특정할 수 없습니다. 차에서 스케일러 stderr 전체가 필요합니다.

## 0.1.97: 로그 시각을 Los Angeles 시간으로

- 데몬 로그(console, 링 버퍼, 앱으로 가는 로그)가 UTC(`toISOString`)와 기기 로컬 시간이 섞여 있었습니다. 지금은 모두 Los Angeles 시간(PST/PDT, 미국 규칙)으로 `YYYY-MM-DD HH:MM:SS`를 찍습니다.
- Node 8(차)에는 Intl 시간대가 없어서 `laOffsetHours`에서 오프셋을 직접 계산합니다.
- anidec 로그 시각도 같은 규칙으로 맞추려면 anidec을 다시 빌드해야 합니다(아래 rideani-anidec 0.1.97 참고).
- 확인: 테스트만 돌렸습니다. 커밋하지 않았습니다.

## 0.1.98: 스케일러가 신호로 죽으면 이름과 마지막 줄을 로그에

- 스케일러 종료 로그에 신호 이름(`signal SIGSEGV` 등)을 넣고, 실패 이유는 `killed by SIGSEGV: <마지막 stderr 줄>`로 남깁니다. 이전에는 `exit null`만 찍히고 실패 이유가 경고 줄이었습니다.
- 확인: 문법 검사만 했습니다. 커밋하지 않았습니다.

## 0.1.99: 스케일러/anidec 재빌드 반영

- 스케일러(`rideani-aniscaler`)와 anidec을 다시 빌드해 `build/`를 갱신했습니다(0.1.98 소스 기준, 빌드 결과 cmp로 같은 파일 확인).
- 차에서는 아직 실행하지 않았습니다. 다음 재생 로그에서 스케일러가 죽으면 `killed by SIG…`와 백트레이스가 남아야 합니다.

## 0.1.100: 실험 빌드 (스케일러 kAsyncDepth 1)

- 스케일러 소스의 kAsyncDepth를 1로 바꿨습니다. 차 크래시 원인 분리용입니다. 바이너리는 아직 다시 빌드하지 않았습니다.

## 0.1.101: 스케일러 세션 공유 (실험)

- 스케일러 인코더가 디코더의 MSDK 세션을 같이 씁니다. 바이너리는 아직 다시 빌드하지 않았습니다.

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

## 0.1.108: 스케일러 VA 진단 강화 (차에서 미검증)

- 스케일러 0.1.108은 디코더 시작 전 VA 진단(`va probe standalone`)과, 속성을 붙인 config 및 서피스 포맷 진단을 로그에 남깁니다. 인코딩 동작은 바뀌지 않습니다.
- 확인: 차에서 로그의 `va probe` 줄로 확인합니다.

## 0.1.109: 스케일러 VA 서피스 진단 추가 (차에서 미검증)

- 스케일러 0.1.109는 VA 서피스 생성 진단(context 위 YUV420, RGB32)을 로그에 남깁니다. 인코딩 동작은 바뀌지 않습니다.
- 확인: 차에서 로그의 `va probe` 줄로 확인합니다.

## 0.1.110: 스케일러 VA 진단 추가 (차에서 미검증)

- 스케일러 0.1.110은 16의 배수 크기 context와 서피스, 이전 인자 순서 호출 결과를 로그에 남깁니다. 인코딩 동작은 바뀌지 않습니다.
- 확인: 차에서 로그의 `va probe` 줄로 확인합니다.

## 0.1.111: 스케일러 VA 래퍼 (차에서 미검증)

- 스케일러 0.1.111은 차의 libva가 받는 `vaCreateSurfaces` 인자 순서에 맞춘 래퍼를 넣습니다. 인코딩 크기는 16의 배수로 만들고 표시 크기는 그대로 둡니다.
- 확인: 차에서 로그의 `va wrapper` 줄과 인코더 결과로 확인합니다.

## 0.1.112: 스케일러 VA 래퍼 인자 수정 (차에서 미검증)

- 래퍼가 차의 libva를 부를 때 인자 8개를 모두 넘깁니다. 인코딩 동작은 그대로입니다.
- 확인: 차에서 `va wrapper` 줄과 인코더 결과로 확인합니다.

## 0.1.113: 스케일러 VA 래퍼 진단 로그 추가 (차에서 미검증)

- 스케일러가 쓰는 libva 심볼의 출처를 로그에 남깁니다. 인코딩 동작은 그대로입니다.
- 확인: 차에서 `va wrapper: vaCreateSurfaces from` 줄로 확인합니다.

## 0.1.114: 스케일러 인코더를 FFmpeg h264_qsv로 바꿈 (차에서 미검증)

- 스케일러 인코더가 `h264_vaapi`에서 `h264_qsv`(FFmpeg이 MSDK를 관리)로 바뀌었습니다. 디코더의 MFXInit 재시도도 없어졌습니다. 인코딩 결과 형식은 그대로입니다.
- 확인: 차에서 `h264_qsv opened` 줄과 인코더 결과(`done, N frames`), 그리고 `MFXInitEx failed` 줄이 있는지 봅니다.

## 0.1.115: 스케일러 디코더와 인코더를 FFmpeg(h264_qsv, vpp_qsv)으로 (차에서 미검증)

- 스케일러가 MSDK를 직접 쓰지 않고 FFmpeg의 QSV를 씁니다. 디코드, 스케일, 인코드가 한 QSV 장치를 나눠 씁니다.
- 스케일 결과가 letterbox 대신 늘린 화면입니다(원본 비율이 854:480과 다르면 찌그러짐).
- 확인: 차에서 `vpp_qsv graph ready`, `h264_qsv opened`, 인코더 결과(`done, N frames`) 줄로 확인합니다.

## 0.1.116: h264_qsv CQP와 링크 순서 (차에서 미검증)

- 스케일러 인코더: CQP는 `qscale` 코덱 플래그와 `global_quality` 28로 설정합니다(플래그가 없으면 `global_quality`는 ICQ를 고릅니다).
- 스케일러 빌드: 스텁 라이브러리를 정적 FFmpeg 뒤로 옮겨서 링크가 되게 했습니다.
- 확인: 차에서 `h264_qsv opened`, `vpp_qsv graph ready`, `done, N frames` 줄을 봅니다.

## 0.1.117: QSV 장치 생성 진단 (차에서 미검증)

- 0.1.116 차 로그(CBJNX6GP): `av_hwdevice_ctx_create (QSV) failed: rc -12`. 디코더 첫 단계에서 실패해서 디코드까지 가지 못했습니다.
- 이번 빌드: 장치 경로를 `/dev/dri/renderD128`로 명시하고, FFmpeg의 자세한 로그(AV_LOG_VERBOSE)를 stderr로 남깁니다. FFmpeg이 실패 이유를 찍으면 로그에 그 줄이 보입니다.
- 0.1.117 갱신: 스케일러 장치를 VA-API에서 먼저 만들고 QSV를 파생합니다. 실패 단계가 로그에 나옵니다.

## 0.1.118: 스케일러의 VA 디스플레이를 직접 만듦 (차에서 미검증)

- FFmpeg의 장치 열기가 차에서 `No VA display found`로 실패해서, 스케일러가 VA 디스플레이를 직접 만들어 넘깁니다.
- 확인: 차에서 `vaInitialize ok` 줄과 인코더 결과를 봅니다.

## 0.1.119: QSV 파생 실패 단계 진단 로그 (차에서 미검증)

- 스케일러 쪽 변경: 디코더 init에서 QSV 파생 전후의 단계별 진단 로그(`diag:`)를 추가했습니다. 동작은 0.1.118과 같습니다.
- 확인: 차 로그에서 `diag:` 줄로 -12가 나는 단계를 확인합니다.
- 원인: 0.1.118 차 바이너리의 FFmpeg에는 QSV 코드가 없었습니다(`CONFIG_QSV 0`). 빌드 스크립트가 기존 FFmpeg을 재사용해서 생긴 문제입니다. 0.1.119에서 빌드 스크립트가 QSV 심볼을 검사하고, 없으면 FFmpeg을 다시 빌드합니다.

## 0.1.120: 스케일러 디코더가 QSV 프레임을 내도록 수정 (차에서 미검증)

- 0.1.119 차 로그: QSV 파생과 인코더는 성공했지만 디코더가 시스템 메모리로 나와 스케일 실패. 0.1.120은 스케일러 디코더 `get_format`을 QSV로 지정합니다.
- 확인: 차 로그에서 스케일 완료 줄이 나오는지 봅니다.

## 0.1.121: 스케일러 디코더 QSV 프레임 컨텍스트 생성 (차에서 미검증)

- 0.1.120 차 로그: get_format은 QSV를 골랐지만 프레임 컨텍스트가 없어 시스템 메모리로 나왔습니다. 0.1.121은 get_format에서 QSV 프레임 컨텍스트를 만듭니다.
- 확인: 차 로그에서 `QSV frames context ready`와 스케일 완료 줄을 봅니다.

## 0.1.122: 스케일러 디코더 QSV 프레임 컨텍스트를 직접 만듦 (차에서 미검증)

- 0.1.121 차 로그: `avcodec_get_hw_frames_parameters`가 ENOENT를 내고 디코더 초기화 중 SIGSEGV. 0.1.122는 QSV 프레임 컨텍스트를 직접 만듭니다.
- 확인: 차 로그에 신호 11이 없고 스케일이 완료되는지 봅니다.

## 0.1.123: 스케일러 VA 표면 생성 수정 (차에서 미검증)

- 0.1.122 차 로그: iHD 드라이버가 FFmpeg의 표면 속성을 거부(status 14)해서 디코더 프레임 풀 생성 실패, 이후 신호 11. 0.1.123은 VA 드라이버 quirk로 속성을 생략합니다.
- 확인: 차 로그에 `Failed to create surface`가 없고 스케일이 완료되는지 봅니다.

## 0.1.124: 스케일러를 시스템 메모리 NV12 파이프라인으로 변경 (차에서 미검증)

- 디코더 출력은 NV12 시스템 메모리입니다. vpp_qsv를 빼고, 크기가 다를 때만 swscale로 리사이즈합니다.
- 확인: 차 로그에서 스케일 완료 줄과 신호 11 없음을 봅니다.

## 0.1.125

- rideani-aniscaler 0.1.125: hardware scaling (vpp_qsv) restored with the iHD surface-attribute quirk fix, and per-stage timing logs (`decoder timing: ...`). See kit/rideani-aniscaler/README.md 0.1.125.

## 0.1.126

- rideani-aniscaler 0.1.126: vpp_qsv in system-memory NV12 mode (hardware scaling, no VA surfaces). See kit/rideani-aniscaler/README.md 0.1.126.

## 0.1.127

- rideani-aniscaler 0.1.127: vpp_qsv sink forced to NV12 and per-step error text. See kit/rideani-aniscaler/README.md 0.1.127.

## 0.1.128

- rideani-aniscaler 0.1.128: build fix only (libavutil/opt.h inside extern "C"). See kit/rideani-aniscaler/README.md 0.1.128.

## 0.1.129

- rideani-aniscaler 0.1.129: vpp_qsv needs a frame rate on the buffersrc (fixes "invalid video parameters (-15)"). See kit/rideani-aniscaler/README.md 0.1.129.

## 0.1.130

- rideani-aniscaler 0.1.130: adds decode (send_packet) and buffersrc timers to the log. No processing change. See kit/rideani-aniscaler/README.md 0.1.130.

## 0.1.131

- rideani-aniscaler 0.1.131: diagnostic luma logging for the black picture reported on 0.1.129. No processing change. See kit/rideani-aniscaler/README.md 0.1.131.

## 0.1.132

- rideani-aniscaler 0.1.132: CPU-time timers and async_depth 8 on the QSV decoder and encoder. See kit/rideani-aniscaler/README.md 0.1.132.

## 0.1.133

- rideani-aniscaler 0.1.133: encoder keyframe NAL diagnostics (SPS/PPS per keyframe, extradata size) and chunk byte/record counts in the log. No change to the output. See kit/rideani-aniscaler/README.md 0.1.133.

## 0.1.134

- rideani-aniscaler 0.1.134: the decoder calls the Intel Media SDK directly (as anidec does) instead of FFmpeg's h264_qsv decoder and vpp_qsv. The encoder is unchanged. See kit/rideani-aniscaler/README.md 0.1.134.

## 0.1.135

- rideani-aniscaler 0.1.135: log of every keyframe in the scaled chunk (index record, pts, pos, size, NAL types incl. SPS/PPS). No change to the output. See kit/rideani-aniscaler/README.md 0.1.135.

## 0.1.136

- rideani-aniscaler 0.1.136: encoder repeat_pps 1 (SPS/PPS before every IDR), 10 input slots, decoder fixes (feed after flush, VPP without sync is an error), FFmpeg log level WARNING. See kit/rideani-aniscaler/README.md 0.1.136.

## 0.1.137

- rideani-aniscaler 0.1.137: each keyframe without SPS/PPS gets the encoder's extradata (SPS/PPS) in front; keyframes that have them are unchanged. See kit/rideani-aniscaler/README.md 0.1.137.

## 0.1.138

- rideani-aniscaler 0.1.138: decoder log of the Media SDK status (session version, stream info, surfaces, init statuses, first decode calls, warnings, counters). No change to the output. See kit/rideani-aniscaler/README.md 0.1.138.

## 0.1.139

- rideani-aniscaler 0.1.139: VPP runs asynchronously (4 pictures in flight) to cut the scaling time; a per-chunk input line for comparison with the output. See kit/rideani-aniscaler/README.md 0.1.139.

## 0.1.140

- rideani-d 0.1.140: the scaler's output is held to 800 kbit/s (CBR), as its 0.2.0 design said: the daemon and the fetcher pass `--kbps 800` (were `--kbps 0`, CQP qp28, which made 20 s chunks 22-60 MB, 5-10x the source). See kit/rideani-aniscaler/README.md 0.1.140.

## 0.1.141

- 라이브러리 재생에서 head/full 오디오 경로를 없앴습니다. 소리는 chunk 파일(`audio/NNNNNN.m4a`)만 씁니다. `audio.head.m4a`, `audio_head`, `audio_ready` 이벤트, `fullReady`, `onFullAudio`, `headFile`을 제거했습니다.
- 건너뛰기로 아직 받지 않은 chunk를 고르면 플레이어를 멈추고 그 chunk가 끝날 때까지 기다립니다(`seekWait`). 그 뒤 chunk 완료 시 그 자리부터 재생합니다. 이전에는 헤드 대기(`headWait`)로 같은 동작을 했습니다.
- 영상 마지막 chunk의 끝은 `cur.allSplit`(모든 chunk가 나뉨)으로 판단합니다. 이전 `fullReady`의 역할을 옮긴 것입니다.
- 디스크 부족 검사 문구를 "storage nearly out"으로 바꾸고, 재시도 판단 정규식도 같이 바꿨습니다.
- 테스트: `test_head_wait.js`를 `test_seek_wait.js`로 바꾸고, `test_chunk_files.js`, `test_chunk_logic.js`를 chunk 기준으로 고쳤습니다. 전체 하네스 중 chunk·library·seek·sync·plan·m3u8·thumb·index 테스트는 모두 통과합니다. `test/test_hls.py`와 `test_hls_ts.py`는 0.1.92 이전의 `hls_video`/`demux_video` 함수를 테스트하므로 이 변경 이전부터 실패하던 테스트입니다.

## 0.1.142

- 반복 재생(`loop`)과 화질 변경(`quality`) 기능을 데몬에서 뺐습니다. `CAPS`에서 `loop`를 뺐고, `loopAgain()`, `requality()`, `loop` 상태, `loop`/`quality` 명령, hello 때 반복 상태 이월을 제거했습니다.
- 앱(`apps/rideani`)의 반복 버튼·화질 버튼·반복 설정·`ani.js`의 `loop()`/`quality()`도 같이 뺐습니다.
- `refetch()`는 VP9 실패 시 H.264로 다시 받는 경로가 쓰므로 남겼습니다(화질 변경과 무관).

## 0.1.143

- A seek to a chunk that is not fetched yet now ends its wait when that chunk arrives. `onChunk` read `videoSeekPending` after the block that opens the chunk had already cleared it, so the wait-end check never ran and the picture stayed on the loading state until a timeout. The pending seek is read first now, and the sound is started once.
- The seek log line's label `head` (left from the removed head file) is now `seekWait`.
- `test/test_skip_synth.js`: a synthetic library (made-up video, MGYI index and audio files for 20 chunks), several skips in a row to chunks not fetched yet, with the rest arriving in the background. Counts the seek waits per skip (must be at most 1, under 1 s).

## 0.1.144

- A seek far ahead of the playing chunk went to the next chunk instead of its own: the check for a seek near the end of the playing chunk used that chunk's end without checking that the seek was inside it, so a seek to chunk 18 from chunk 4 started chunk 5's sound while the picture was on chunk 18. The check now needs the seek inside the playing chunk.
- The chunk boundary waits seen in the synthetic test (`nextWait` after a skip) were the test's fake index (record count left at 0), not the daemon; the test index is fixed.

## 0.1.145

- A seek that ended a wait for a chunk left `stoppedAt` set to that seek, so every later seek only moved `stoppedAt` and the sound stayed put. The wait end now clears it (the sound plays from the seek).

## 0.1.146

- 재생이 첫 소리 청크(`audio/000000.m4a`)가 없는 채 시작했습니다. 0.1.141에서 `audio_head`/`audio_ready` 신호를 없애면서, 시작 조건이 영상 6초만 보게 되었습니다. 이제 첫 소리 청크가 나와야 시작합니다. 차 로그에서 `audio: 000000.m4a (? B)` 뒤 `ITEM_UNPLAYABLE`로 실패했습니다.

## 0.1.147

- 테스트 추가: `test/test_start_sound.js`. 재생 시작이 첫 소리 청크보다 먼저 나오면 실패합니다. 0.1.145 코드에서는 시작 32 ms, 첫 소리 청크 1535 ms로 실패하고, 0.1.146 이후에는 통과합니다. 가짜 fetcher는 `test/fake_fetch_sound.js`입니다.
- 코드 변경은 없고 버전만 올렸습니다.

## 0.1.148

- 건너뛰기 뒤 영상이 멈춘 채 있었습니다. `waitChunk`가 anidec에 `pause`를 보내는데, 0.1.143부터 도는 대기 끝 처리(`onChunk`)가 `seekWait`만 풀고 anidec에 `resume`을 보내지 않았습니다. 이제 대기가 끝나면 일시정지 상태가 아니면 `resume`을 보냅니다. 데몬 상태는 재생 중인데 화면은 멈춰 있던 증상입니다.

## 0.1.149

- 로그 용량을 줄이려고 상세 로그 줄을 주석 처리했습니다. 소스에서 `VERBOSE 0.1.149`를 검색하면 세 곳이 나옵니다. 다시 켜려면 해당 줄의 `//`를 지우면 됩니다.
  - 트랜스코드(aniscaler) stderr의 진행 줄이 아닌 모든 줄 (`scale N: ...`, 경고 `MFX_WRN_VIDEO_PARAM_CHANGED` 포함). 진행률 10% 단위 줄과 종료 줄은 그대로 남깁니다.
  - anifetch.py stderr의 모든 줄 (`anifetch: ...`). 실패 원인은 `fetch: ...` 줄과 종료 줄로 계속 남습니다.
  - 건너뛰기 때의 `fetch: seek N -> chunk I done ...` 상세 줄. `fetch: seek ... not sent` 줄은 남깁니다.
- 이 줄들은 데몬 로그(journal)와 `send_logs` 보고서의 링버퍼에 들어가지 않습니다. 보고서에 실패 원인이 덜 남으면 위 줄을 다시 켜 보세요.
- anidec의 `anidec.log`(1 MiB에서 `.1`로 롤링)는 바꾸지 않았습니다.
- 버전만 올렸습니다: `anid.js`의 `VERSION`과 `component.json`을 0.1.149로 맞췄습니다.

## 0.1.150

- mp4 라이브러리 항목을 재생할 수 있게 했습니다. 서버의 항목 상세(`GET api/library/items/{id}`)에 `mediaType`("m3u8" | "mp4" | null)이 들어가고, 데몬은 그 값으로 경로를 고릅니다.
  - `m3u8`: 0.1.149까지와 같습니다. 플레이리스트를 저장하고 `hls --chunks`로 청크를 만듭니다.
  - `mp4`: 플레이리스트를 받지 않고 `meta.json`(`mediaType: "mp4"`)만 저장합니다. 재생할 때 `anifetch.py mp4`가 `GET items/{id}/video`(Range)로 MP4를 읽습니다.
- `anifetch.py mp4 <id> <dir> --url <video URL> --chunks --chunk-dir <root> [--title T]` (새 명령). Range 요청은 animp4 0.2.3대로 최대 3번까지 다시 요청합니다(5xx·끊김·짧은 응답만, 4xx는 안 함):
  1. MP4 헤더(moov)만 읽어 키프레임 기준 청크 계획을 세웁니다. 청크는 키프레임에서 시작하고, 20초 이상 지난 첫 키프레임에서 끝납니다.
  2. 청크마다 필요한 바이트를 HTTP Range로 받고, 영상은 `video/NNNNNN.h264` + `.idx`(MGYI)로, 소리는 `audio/NNNNNN.m4a`(원본 stsd 그대로, 재인코딩 없음)로 나눕니다.
  3. 파일과 이벤트(`plan`, `chunk`, `video`, `done`, `meta`)는 `hls --chunks`와 같으므로 anidec과 데몬은 바꾸지 않은 방식으로 읽습니다. 480p이므로 스케일러는 거치지 않습니다.
  - 토큰(`MGU_LIB_TOKEN`)은 `MGU_LIB_ORIGIN`(라이브러리 서버)으로 가는 요청에만 붙고, 리다이렉트는 거부합니다. 주소가 서버 origin이 아니면 실패합니다.
  - `--stream AHEAD,BEHIND`(hls와 같은 값, 데몬의 `streamAheadMs`/`streamBehindMs`)를 주면 재생 위치 근처의 청크만 받습니다. 표준 입력의 `pos <ms>`로 재생 위치를 받고, 구간 `[pos - BEHIND, pos + AHEAD]`에 걸치고 아직 없는 첫 청크를 받습니다. `seek <ms>`는 그 시각을 포함한 청크를 창 밖이어도 바로 받습니다. 할 일이 없으면 기다리고, 표준 입력이 닫히면 끝납니다. 모든 청크가 있으면 `done`을 보냅니다.
  - `--stream`이 없으면 모든 청크를 차례로 받습니다(`chunks.build`).
  - 테스트: `test/test_mp4_stream.py`(45 s MP4, `pos 0`에서 청크 0, 1만 받고 청크 2는 기다립니다. `seek 40000`에 청크 2를 받고 `done`이 나옵니다).
- `anid.js`: `libraryReady`는 mp4 항목이면 플레이리스트를 기다리지 않고, `fetchJob`이 mediaType으로 `hlsJob`/`mp4Job`을 고릅니다.
- `library.js`: `prepare`가 `mediaType`을 보고 mp4면 `meta.json`만, m3u8이면 기존대로 씁니다.
- `animp4/`: kit/animp4 0.2.1의 `animp4.py`, `chunks.py`, `mp4.py`, `source.py`를 복사해 넣었습니다. 패키지에 함께 실립니다(`component.json` `files`). kit/animp4를 고치면 여기도 같이 복사해야 합니다.
- 확인(이 PC): `anifetch.py mp4`를 로컬 Range 서버(토큰 검사 포함)에 대고 실행했습니다. 45초 MP4에서 청크 3개(20 s, 20 s, 5 s), 영상 1080프레임, 청크 파일 형식과 이벤트가 hls와 같은 모양으로 나왔습니다. animp4 테스트(`test_animp4.py`, `test_chunks.py`) 통과.
- 확인 안 됨: 차에서의 재생(anidec 디코딩, 소리 재생), 건너뛰기 동작, 서버 쪽 빌드(.NET은 이 환경에 없음), 큰 파일(수 GB)의 Range 읽기 시간. 커밋하지 않았습니다.

## 0.1.151

- 자막: 라이브러리 항목의 자막(서버가 가진 SRT)을 차로 가져와 앱이 재생 위치에 맞춰 텍스트로 그립니다.
- `library.js`: `subtitle(id)`가 `items/<n>/subtitle`을 받아 `stateDir/library/<n>/subtitle.srt`로 저장합니다. 서버에 없으면(404) null이고 저장된 파일은 그대로 둡니다.
- `anid.js`: 앱의 `{cmd:"subtitle", id}`에 `{ev:"subtitle", id, cues:[[startMs, endMs, text], ...]}`로 답합니다. SRT를 읽어 한 줄 200자까지, 최대 5000개 큐입니다. 실패해도 큐는 []입니다.
- 확인 안 됨: 차에서 자막이 영상 위에 맞는 시간에 나오는지, 한국어 글꼴 표시, 컨트롤(일시정지 막대)과 겹치는지. 서버 엔드포인트(`GET api/library/items/{id}/subtitle`)는 아직 .NET으로 빌드하지 않았습니다. 커밋하지 않았습니다.

## 0.1.152

- 자막 명령 `subtitle`을 추가했습니다(위 표). `CAPS`에 `subtitle`을 넣어 앱이 `can('subtitle')`로 확인합니다.
- 확인 안 됨: 차에서의 자막 표시(앱 0.1.38). 커밋하지 않았습니다.


## 0.1.153

The MP4 Range requests (animp4) now go through `mp4get.js`, a Node https helper, instead of Python urllib. The series, episode and thumbnail requests already used Node, so the MP4 path now uses the same trust. The car-side CA file is no longer needed for MP4.

## 0.1.154

- MP4 Range requests now use the same fetch helper as the series and episode list (`anid.js --fetch`, Node https, proxy env, fetch uid). The daemon passes the command in `MGU_ANI_FETCH_CMD`.
- The helper now also returns `range` (Content-Range) for the MP4 Range reads.
- `mp4get.js` is no longer used; the file stays in the folder (it could not be deleted here) and is no longer listed in component.json.

## 0.1.155

### 왜 올렸나

- 차 로그(RideAni 로그 보고서 8WGAGFCJ, 2026-12-15 20:56 UTC)에서 mp4 가져오기가 계속 `urlopen` 오류로 실패했습니다(`CERTIFICATE_VERIFY_FAILED ... unable to get local issuer certificate`, 12:55:41, 12:55:47, 12:55:57). 0.1.154의 mp4 Range 경로(`anid.js --fetch`)였다면 `urlopen` 오류가 나올 수 없습니다. 차에 올라간 `animp4/source.py`가 예전 버전(urllib)이었을 가능성이 큽니다. 어느 파일이 차에 있는지는 차에서 확인하지 못했습니다.
- 그래서 버전을 올려 패키지를 다시 설치하게 합니다. 이 버전이 설치돼야 animp4 0.2.6(`source.py`)이 차에 들어갑니다.

### 바뀐 것

- `anid.js`의 VERSION과 `component.json`의 version을 0.1.155로 올렸습니다. 코드 변경은 없습니다.
- `animp4`는 0.2.6입니다(`animp4/component.json`, `animp4/source.py`). 자세한 내용은 `kit/animp4/README.md`의 0.2.6 절입니다.

### 필요한 것

- MP4 Range 요청은 `anid.js --fetch`로 나갑니다. 데몬이 `MGU_ANI_FETCH_CMD`에 그 명령을 넣어 `anifetch.py`에 넘깁니다.
- 이 버전을 차에 설치한 뒤 mp4 재생을 다시 해야 합니다.

### 확인 안 됨

- 차에서 mp4 재생이 되는지는 확인하지 못했습니다. 설치 후 로그에 `urlopen` 오류가 더 나오지 않는지가 확인 기준입니다.

## 0.1.156

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.1.157

- `build/anidec`, `build/rideani-aniscaler`는 이 데몬의 부품이라 따로 버전이 없습니다. 두 README에 버전 규칙을 추가하면서(커밋 `f32d792`) 데몬 버전을 올렸습니다.
- 코드 변경 없음.

## 0.1.158

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.

## 0.1.159

- 슬립(Suspend) 대응: `TimeoutStopSec`를 3초로 줄였습니다(`systemd/rideani-d.service`). 전원 관리 워치독은 3초 안에 멈추지 않는 서비스를 절전 실패로 봅니다.
- `anid.js`의 종료 대기를 4초에서 2초로 줄였습니다. systemd가 SIGKILL을 보내기 전에 스스로 끝나게 하려는 것입니다.
- 확인 안 됨: 차에서 절전 진입이 성공하는지.

## 0.1.160

- mp4 가져오기: 차에 설치되는 animp4 파일을 `animp4/source2.py`로 바꿨습니다(kit/animp4/source.py 0.2.8과 같은 내용). `animp4.py`와 `anifetch.py`의 import와 `component.json`의 files 항목도 같이 바꿨습니다.
- 옛 `animp4/source.py`(urllib 경로, 0.2.3)는 삭제했습니다. 차에서 urlopen 오류가 나던 파일입니다.
- 확인 안 됨: 차에서 mp4 재생이 되는지.

## 0.1.161

- mp4 인덱스: 재생 시작 때 moov를 한 번만 읽어 `chunks.json`을 만듭니다. 청크마다 시작·끝 바이트, 프레임 번호, 재생 시간(fps는 파일에서 읽음)과 프레임별 오프셋·크기를 담습니다. 샘플 전체 목록은 담지 않습니다.
- 다음 재생부터는 `chunks.json`을 재사용해 moov를 다시 받지 않습니다. 파일 크기(total)가 같을 때만 재사용합니다.
- `animp4/mp4.py`: 샘플 계산의 O(n²) 스캔을 포인터 방식으로 바꿔 moov 파싱 시간을 줄였습니다(로컬 실측 14.4초 → 0.65초, 샘플 목록 동일).
- 로컬 검증: 실제 KonoSuba 파일(68청크)을 Range 서버로 빌드해 옛 코드 결과와 파일 바이트가 모두 같았습니다. 재시작은 요청 1회, 스트림 pos/seek 청크 순서(0, 28·29, 57)도 맞았습니다.
- 확인 안 됨: 차에서 mp4 재생이 끝까지 되는지.

## 0.1.162

- mp4 로그: `chunks.json`을 만든 시간(moov 읽기, 인덱스 만들기, 저장, 합계)을 `note`로 남깁니다. 재사용하면 읽는 시간을 남깁니다.
- 로컬 확인: 처음 빌드 1.53 s, 재사용 0.037 s.
- 확인 안 됨: 차에서 로그가 찍히는지.

## 0.1.163

- 자막이 안 나오던 문제를 고쳤습니다. mp4만 있는 회차는 데몬의 `state/library/<n>/` 폴더가 아직 없어서, 자막(`subtitle.srt`)을 쓸 때 ENOENT로 실패했고 앱에는 자막 없이 전달됐습니다(로그: `subtitle 1: ENOENT ... subtitle.srt.tmp`). 자막은 이제 RAM 폴더 바로 아래 `subtitle-<n>.srt`에 씁니다(청크 폴더는 청크 받기 때 지워지므로 같은 폴더에 두지 않습니다). RAM이 없으면 `state/library/<n>/subtitle.srt`에 씁니다.
- 확인 안 됨: 차에서 자막이 나오는지.

## 0.1.164

- 플래시(SSD)에 아무것도 쓰지 않습니다. 라이브러리 항목의 playlist(`playlist-<n>.m3u8`)와 meta(`meta-<n>.json`)도 RAM 폴더 바로 아래에 씁니다(자막과 같은 방식). RAM 폴더가 없으면 재생하지 않습니다(`library: no RAM folder`).
- `library.js`의 `prepare(id, dir)`와 `subtitle(id, dir)`는 dir이 없으면 아무것도 쓰지 않습니다.
- 확인 안 됨: 차에서 재생과 자막이 나오는지.

## 0.1.165

- 자막 진단 로그를 더했습니다(동작은 그대로). `subtitle N: start`(RAM 폴더), `server ...`(서버가 보낸 자막 글자 수 또는 404), `file ..., N chars, cues K`(읽은 파일과 파싱된 큐 수, 첫 큐 또는 파일 앞 80자)를 로그에 남깁니다.
- 확인 안 됨: 차에서 자막이 화면에 나오는지.

## 0.1.166

- 재생 시작 진단 로그: `start gate: ...`(시작을 기다리는 이유: 사운드 준비 여부, 받은 위치, 기준 위치, 이어보기 여부, 시작 위치), `chunk N: start ..., dur ...`(사운드 청크가 올 때마다). 동작은 그대로입니다.
- 확인 안 됨: 차에서 이어보기 99%의 원인이 로그에 나오는지.

## 0.1.167

- 이어보기에서 99 %에서 멈추던 문제를 고쳤습니다. 재생 시작은 0번 사운드 청크를 기다렸는데, 이어보기는 재생 위치 근처(예: 248 s)의 청크부터 받아서 0번이 오지 않았습니다. 이제 처음 도착한 사운드 청크로 시작합니다. 처음부터 재생은 그대로 0번이 먼저 옵니다. m3u8 항목도 같은 경로입니다.
- 확인 안 됨: 차에서 이어보기 시작과 m3u8 항목 재생.
- 알려진 문제(미수정): 이어보기 로그에 `start gate ... at 0 ms`로 시작 위치가 0으로 잡힙니다. 재생 위치는 pos로 전달되어 영상은 맞게 받지만, 시작 위치 값은 정리가 필요합니다.

## 0.1.168

- mp4 재생의 청크 색인(chunks.json)을 차에서 만들지 않고 서버에서 받습니다. 서버가 `GET /api/library/items/<n>/chunks`로 내려주며, MP4 변환이 끝날 때 만들어 MP4와 같은 이름(토렌트키_파일명.json)으로 저장해 둡니다. 없으면 처음 요청 때 만듭니다. 차는 RAM 폴더에 받아 쓰고, 서버가 없거나 응답이 맞지 않으면 지금처럼 차에서 만듭니다(moov 약 6 s + 색인 약 1 s).
- 로그: `mp4 chunks.json from the server: N chunks, B B, S s` 또는 `mp4 chunks.json: the server has none (...), made here`.
- 확인 안 됨: 서버 빌드 후 실제 차에서 시작 시간이 줄었는지, 그리고 서버 색인이 차 색인과 같은지(같은 MP4에 대해 서버 출력과 차 출력이 바이트 단위로 같아야 합니다).

## 0.1.169

- 청크 색인을 서버에서 gzip으로 받습니다(`/chunks?gz=1`). JSON 약 1.8 MB가 약 0.5 MB로 줄어 전송 시간이 줄어듭니다. 서버가 압축 없이 보내도 그대로 읽습니다.
- 확인 안 됨: 차에서 받는 시간이 실제로 얼마나 줄었는지(로그의 `from the server ... s`).

## 0.1.170

- 로딩 링의 퍼센트가 재생 직전까지 0 %에 머물던 문제를 고쳤습니다. 이제 1 % (시작), 1~8 % (색인 받기), 10~60 % (첫 청크 받기: 영상과 소리 바이트 비율), 70 % 이후 (디코더와 재생 준비)로 계속 올라갑니다.
- 바뀐 파일: `animp4/chunks.py`(청크 받기 진행 콜백), `anifetch.py`(진행 이벤트를 퍼센트로), `anid.js`(진행 이벤트를 로딩 링에 반영).
- 확인 안 됨: 차 화면에서 링이 끊김 없이 올라가는지.

## 0.1.175: 청크 받기 진행률 99 %, 재생 시작에 100 %

- 변경: 청크를 받는 동안의 진행률(`anifetch.py`의 progress)을 10~60 %에서 10~99 %로 넓혔습니다. 데몬이 버퍼링 중 받는 진행률(`bufPct`)의 상한도 59에서 99로 올렸습니다.
- 변경: 재생이 시작될 때(`preparing` 상태에서 `playing`으로 바뀌기 직전) 로딩 링에 100 %를 한 번 보낸 뒤 재생 상태로 넘깁니다(`anid.js`의 시작 경로).
- 바뀌지 않은 것: HLS의 `seg` 진행률(0~59)과 버퍼링의 다른 경로.
- 확인 안 됨: 차 화면에서 링이 99 %에서 멈췄다가 시작 때 100 %로 찍히는지.

## 0.1.174

- 0.1.172와 0.1.173은 커밋 전이었고, 이번 커밋에 함께 들어갑니다. 버전만 올렸고 동작은 0.1.173과 같습니다.
- 상한은 100 MB로 고정합니다(`CACHE_MAX`). 데몬의 `BUILT` 날짜를 2026-12-16으로 맞췄습니다.

## 0.1.173

- 청크 파일(`video/`, `audio/`)의 전체 크기를 100 MB(`CACHE_MAX`) 이하로 유지합니다. 다음 청크를 받기 전에, 그 청크가 들어갈 만큼의 자리를 만듭니다. 필요한 크기는 mp4는 인덱스의 바이트 범위(5 % 여유 + 64 KB), HLS는 지금까지 받은 청크 중 가장 큰 크기입니다.
- 자리를 만들 때는 재생 창(뒤 `behind`, 앞 `ahead`) 밖의 가장 오래된 done 청크부터 지웁니다. 창 밖 청크가 없으면 재생 위치에서 가장 먼 done 청크를 지웁니다. 지금 재생 중인 청크는 지우지 않습니다.
- 지운 청크는 영상(`.h264`, `.idx`)과 소리(`.m4a`) 파일을 지우고 done = false가 됩니다. 프레임 수는 남겨서, 다시 받았을 때 `rec_end`가 맞게 됩니다. 데몬은 `evict` 이벤트를 받으면 해당 청크를 done = false로 바꾸고 `allSplit`을 끕니다.
- HLS 경로(`hls_chunks`)도 같은 제한을 씁니다. 세그먼트를 받기 전에 확인하며, 끝난 뒤 남은 청크를 채울 때는 지웠던 청크를 다시 받지 않습니다(seek로 찾아갈 때만 받습니다). 마지막 `chunks.json`의 complete는 모든 청크가 done일 때만 true입니다.
- 재생 창 밖 청크는 `window`가 있을 때(`--stream`)만 지웁니다. `window`가 없으면 제한을 걸지 않습니다.
- 바뀐 파일: `animp4/chunks.py`(`CACHE_MAX`, `_dir_bytes`, `_chunk_size`, `_span_need`, `_room`, `_recount`의 known), `anifetch.py`(`evict` 이벤트, HLS의 `_room`, 끝 처리), `anid.js`(`evict` 처리, `allSplit`, 버전), `component.json` 버전.
- 테스트: `~/refidx/test_evict.py`, `test_evict2.py`(로컬, mp4 청크 조각 모의): 디스크가 상한을 넘지 않고, 창 안에서도 지우고, seek 뒤에도 프레임 수가 유지되는 것을 확인했습니다. HLS 경로의 실제 세그먼트 흐름은 테스트하지 않았습니다.
- 확인 안 됨: 차에서 실제 청크 크기와 상한, 건너뛰기 뒤 다시 받기, HLS 경로 전체 흐름.

## 0.1.172

- 재생 중 다음 청크를 기다릴 때(버퍼링) 로딩 링에 진행률이 안 나오던 문제를 고쳤습니다. 0.1.170/0.1.171의 mp4 `progress` 이벤트는 처음 재생 전 상태(`preparing`)에만 반영됐고, 버퍼링 중에는 `bufPct`가 안 올라갔습니다. 이제 버퍼링 중이고 기다리는 청크가 현재 청크이면 같은 진행 이벤트를 `bufPct`에 반영합니다(0..59 %, 완료 시 기존처럼 청크가 붙으면 버퍼링이 끝남).
- 바뀐 파일: `anid.js`(progress 분기), `component.json` 버전.
- 확인 안 됨: 차에서 실제 버퍼링 때 링이 올라가는지.

## 0.1.171

- 차의 Range 요청이 헬퍼를 요청마다 새로 띄우지 않습니다. fetch 작업 하나마다 `anid.js --fetch-serve`를 한 번 띄우고, 한 줄 요청 / 한 줄 응답으로 계속 씁니다. 헬퍼 안의 HTTPS 연결도 keep-alive로 재사용합니다. 헬퍼가 죽으면 다음 요청에서 다시 띄우고, 그래도 안 되면 재시도 로직이 기존처럼 처리합니다.
- 청크 받기를 256 KB 조각 단위 Range 요청으로 나눴고, 조각마다 받은 바이트 비율을 진행률로 보냅니다(`chunks.py` PIECE, `_fetch_span`). 로딩 링은 청크 받기 구간(10~60 %)에서 조각 단위로 올라갑니다.
- 목록, 썸네일 등 다른 경로는 기존 `--fetch` 한 번짜리 헬퍼를 그대로 씁니다.
- 개발 PC 테스트 (127.0.0.1 Range 서버, 샘플 MP4): 지속 헬퍼 응답 바이트가 원본과 같음, 4개 Range 0.11 s (한 번짜리 헬퍼 0.64 s), 청크 하나를 조각으로 받은 결과 파일이 파일 원본 기준과 바이트 단위로 같음, 진행률 0→1.
- 확인 안 됨: 차(Node v8.16.2)에서 요청당 시간이 얼마나 줄었는지, 그리고 조각 크기 256 KB가 적당한지. 차 로그로 확인할 것.

## 0.1.176: 256 KB 조각 Range 요청을 동시에 보낸다

- 배경: 0.1.171 이후 조각 요청은 헬퍼(`anid.js --fetch-serve`)가 한 번에 하나씩 처리해서, 조각마다 왕복 지연이 그대로 쌓였다. 진행률을 보이려고 256 KB 단위는 유지한다.
- `anid.js --fetch-serve`: 최대 `FETCH_INFLIGHT`(4)개를 동시에 처리한다. 응답은 요청 `id`로 돌아오므로 순서가 바뀌어도 된다. keep-alive 연결은 그대로 유지한다.
- `animp4/source2.py`: `_Helper.request_many()`가 여러 요청을 한꺼번에 보내고 `id`로 응답을 맞춘다. 한 번의 read에 여러 줄이 들어와도 남은 바이트를 `rbuf`에 보관한다(이전에는 첫 줄 뒤를 버렸다). `HttpSource.read_many()`는 조각마다 206과 길이를 확인하고, 실패한 조각만 `read_at`(재시도 포함)으로 다시 읽는다.
- `animp4/chunks.py`: `_fetch_span`은 `FETCH_PARALLEL`(4)개 조각 단위로 읽고, 조각이 들어올 때마다 `on_piece`를 부른다. 진행률 갱신 단위는 256 KB 그대로지만 배치 안의 조각은 한꺼번에 도착한다. FileSource 경로는 바뀌지 않는다.
- 확인된 것: `node --check anid.js`, `py_compile` 통과.
- 확인 안 된 것: 차에서 실제 지연 개선 폭(로그로 청크당 시간 비교 필요), 서버가 동시 Range를 제대로 처리하는지(ani-downloader는 `enableRangeProcessing`으로 동시 요청 처리 가능하나 디스크 I/O 부하는 미측정), Node 8.16.2에서의 동작(`process.stdout.write` 콜백과 keep-alive 동시 소켓 수).

## 0.1.177: 라이브러리 영상의 끝을 마지막 청크 끝으로 판단한다

- 증상: 영상이 끝나면 로딩 창이 0 %로 남았습니다(앱 0.1.51 로그에서 done 카운터가 42/68에서 멈춤).
- 원인: 끝 처리가 `allSplit`(모든 청크가 done)을 기다렸습니다. seek로 건너뛴 청크는 앞으로 재생할 때 다시 받아지지 않고, 100 MB 상한으로 지운 청크(`evict`)도 다시 받아지지 않아서 `allSplit`이 끝까지 true가 되지 않았습니다. 그래서 `libBoundary`가 다음 청크를 기다리며 `bufPct = 0`으로 멈춥니다.
- 바꾼 것: `libAtEnd(ms)`(계획된 마지막 청크의 끝에 도달했는지, 계획 전체가 있을 때만)를 추가했습니다. 청크 경계(`libBoundary`)와 소리 끝(`audio` stop)에서 이 판단이 참이면 `libEnded()`가 일반 영상과 같은 `stop('ended')`를 보냅니다. 앱은 `ended`에서 Finished와 다시재생 버튼을 보입니다(앱 0.1.52).
- 확인 안 됨: 마지막 청크에서 anidec이 `chunk_end`를 실제로 보내는지(안 보내면 소리 끝 경로로만 끝납니다), 다시재생 뒤 `model.id`가 남아 있는지, 차에서 끝 지점에 정확히 `ended`가 찍히는지.

## 0.1.178: 라이브러리 소리 청크 전환을 경계 300 ms 전에 시작한다

- 증상: 청크가 바뀔 때 소리가 아주 잠깐 끊겼습니다.
- 원인: 전환은 비디오 쪽 `chunk_done`(libBoundary)에서만 시작했습니다. 0.1.21이 정한 "경계 `libSwitchMs`(300 ms) 전에 시작"은 실제로는 돌지 않았습니다. 그래서 소리 파일이 끝(EOF)까지 가서 멈춘 뒤에야 `playFile`로 다음 파일을 열었고, 그 사이가 무음입니다(앱 0.1.51 로그 12:06:22: "sound stopped at 774018 (chunk end 774023)" 다음에 "chunk switch").
- 바꾼 것: `onTime`(플레이어 시간 이벤트)에서 청크 끝까지 3초 이하로 남으면 `armLibSwitch()`가 타이머를 겁니다. 타이머는 청크 끝 `libSwitchMs`(300 ms) 전에 울리고, 울릴 때 청크가 그대로인지, 전환 중·일시정지·seek 대기가 아닌지, 다음 청크가 받아져 있는지 다시 확인합니다. 시간 이벤트가 1초 간격이라 이벤트만으로는 300 ms 구간을 놓치기 때문입니다.
- 주의: 비디오 전환도 같이 300 ms 먼저 일어납니다(0.1.21 설계와 같습니다).
- 확인 안 됨: 차에서 경계 무음이 사라졌는지, 이벤트 시점이 `time` 주기(약 1초)에 따라 실제로 얼마나 앞서는지. 로그의 시각은 1초 단위라 ms 측정이 안 됩니다.

## 0.1.179: 소리 전환이 실패해도 재생을 멈추지 않는다

- 바꾼 것: 라이브러리 소리 전환(`switchToChunk`)의 `replay`와 `seek`가 실패하면 3번까지 300 ms 간격으로 다시 시도합니다. 끝까지 실패하면 `failPlayback`으로 재생을 끝내지 않고, 그 청크의 소리만 포기하고 로그를 남깁니다. 영상은 계속 가고, 다음 경계에서 소리 전환을 다시 시도합니다.
- 이유: 소리 실패(파일 없음, 차 오디오 서비스 바쁨, 응답 없음)가 영상 재생 전체를 끊으면 안 됩니다.
- 주의: 소리가 포기된 구간은 무음입니다. 영상 시계는 마지막 `clock`에서 anidec이 늘려 가며 그리므로, 다음 전환에서 `elapsed + (now - lastTickAt)`로 다시 맞춥니다.
- 확인 안 됨: 차에서 실제 실패가 났을 때 재시도로 소리가 돌아오는지, `given up` 로그가 나오는 빈도.

## 0.1.180: 라이브러리 소리 전환에서 영상 시간을 기준으로 맞춘다

- 바꾼 것: 청크를 열 때(`openVideo`) 영상의 기준점(청크 시작 ms, 그 순간의 벽시계)을 저장합니다(`vidAnchor`). 소리 전환(`switchToChunk`)은 소리 파일을 연 뒤 `videoPos()`(= 기준 ms + 경과 시간)로 소리를 맞춥니다. 소리 플레이어의 시간이 아니라 영상이 실제로 열린 뒤 흐른 시간으로 정합니다.
- 주의: 영상이 열린 뒤 디코더가 첫 프레임을 내는 데 걸리는 시간은 기준점에 들어 있지 않습니다. 그 시간만큼 소리와 영상이 어긋날 수 있습니다.
- 아직 안 한 것: 평상시 `clock`은 여전히 소리 플레이어의 시간에서 나갑니다. 일시정지 중에는 `videoPos()`가 멈추지 않습니다. 영상 시계 전체를 영상 기준으로 바꾸는 작업은 나중입니다.
- 확인 안 됨: 차에서 경계 싱크가 맞는지, 어긋남이 디코더 시작 시간과 맞는지.

## 0.1.181: 라이브러리 재생의 시계를 영상 기준으로 바꾼다

- 바꾼 것(라이브러리 청크 재생만):
  - 시간 기준은 `videoPos()`입니다. 영상을 열 때 잡은 기준점(`vidAnchor`)에서 흐르고, 일시정지는 그 자리에서 멈추고 재개하면 다시 흐릅니다(`vidPause`, `vidRun`).
  - `onTime`에서 소리 플레이어의 시간은 `elapsed`를 덮어쓰지 않습니다. `clock`(anidec에 보내는 값)도 영상 시간입니다.
  - seek는 영상 기준점을 seek 위치로 옮기고, 그 안에서 열리는 청크는 그 위치를 기준점으로 씁니다(`vidSeek`).
  - 소리는 청크 전환 때만 영상 위치에 맞춥니다(0.1.180).
- 알려진 한계:
  - 소리는 청크 전환 사이에 자기 속도로 갑니다. 전환 전까지 소리와 영상이 조금씩 벌어질 수 있고, 최대 한 청크(약 20초)만큼 쌓입니다.
  - 디코더가 첫 프레임을 내는 시간은 기준점에 들어 있지 않습니다.
  - 일시정지·재개가 아주 빠르게 반복될 때와 청크 안 seek 직후의 기준점은 차에서 확인해야 합니다.
- 확인 안 됨: 차에서 싱크, 일시정지 뒤 튐, seek 뒤 위치.

## 0.1.182: 소리 파일 열기 시간을 잰다

- 바꾼 것: `replay`(playFile)의 로그에 걸린 시간(ms)을 남깁니다. 청크 경계의 무음이 이 시간입니다.
- 이유: anidec은 청크를 열 때 별도의 "시작됨" 신호를 보내지 않습니다(`ready`는 플레이어당 한 번). 그래서 소리는 청크를 여는 순간(`openVideo` 직후)에 넘기고 있고, 남은 무음은 플레이어가 파일을 여는 시간입니다.
- 확인 안 됨: 이 시간이 얼마인지. 차 로그의 `replay {...} in N ms`로 확인합니다.

## 0.1.183: 라이브러리 영상은 SSD를 쓰지 않는다 (spawnYtdec → spawnAnidec)

- 바꾼 것: 라이브러리 영상(`lib-N`)의 `meta.json`, 청크(video/, audio/, chunks.json), 창(`win`)은 모두 RAM 폴더 `ramDir/<id>`에 둡니다. `play()`는 `cache/lib-N`을 쓰지 않고, `fetchVideo`는 그 폴더를 만들거나 지우지 않습니다(RAM 폴더가 `dir`이 됨).
- `hlsJob`/`mp4Job`의 `--cache-dir`에 `ytc()`(`cache/anidlp`, SSD) 대신 같은 RAM 폴더를 넘깁니다. fetcher의 hls/mp4 경로는 이 인자를 읽지 않습니다(인자 파싱만 있음), 그래서 동작은 같습니다.
- 이름: `spawnYtdec`는 yt 기능이 아니라 우리 디코더 `anidec`을 띄우는 함수이므로 `spawnAnidec`으로 바꿨습니다. 호출부와 테스트도 함께 바꿨습니다. 로직은 그대로입니다.
- 바뀌지 않은 것: `cache/` 안의 저장된 다운로드(`saved/`), 썸네일, 재생목록 조회(`library.js`의 `stateDir`)는 이번 변경 범위가 아닙니다. 유튜브 요청(`request`)의 `anidlp` 캐시도 그대로 SSD에 있습니다(라이브러리 재생 경로가 아님).
- 검증(스텁): `test_chunk_ram`, `test_chunk_logic`, `test_chunk_files`, `test_chunk_legacy`, `test_library_cache`, `test_skip_synth`, `test_seek_wait`, `test_underrun_lib` 통과. `test_library_play`(기대값을 RAM 폴더로 갱신), `test_chunk_real`, `test_library_prepare`는 수정 전 원본 복사본에서도 같은 이유로 실패합니다(기존 실패).
- 확인 안 됨(차에서 해야 함): 재생 중 `/var/opt/rideani-d/cache/lib-N`이 생기지 않는지(`ls`), 소리 끊김이 줄었는지.

## 0.1.184: 소리 청크마다 실제 길이와 전환 시점을 로그에 남긴다

- 바꾼 것: 소리 청크를 바꿀 때(`switchToChunk`의 `replay` 뒤) 로그에 `sound <파일>: planned <dur_ms> ms, real <m4a 실제 길이> ms, switch wanted at <ms>, the chunk ends at <ms>`를 남깁니다. 실제 길이는 m4a의 `moov/mvhd`에서 읽습니다(`m4aMs`). 읽지 못하면 `null`로 남깁니다.
- 이유: 청크 경계의 소리 끊김이 "계획 길이와 실제 소리 길이가 다른지"인지, "전환이 청크 끝보다 일찍 요청되는지"인지 로그로 가려내기 위해서입니다. 재생 동작은 바뀌지 않습니다(로그 추가만).
- 검증: 합성 m4a(`mvhd` v0/v1)로 길이 계산을 확인했습니다(20020, 19488 ms). 스텁 테스트 `test_skip_synth`, `test_seek_wait`, `test_underrun_lib`, `test_chunk_ram`, `test_chunk_logic`는 통과했습니다(`test_chunk_legacy`는 끝까지 실행됨).
- 확인 안 됨(차에서 해야 함): 실제 소리 청크 길이가 `dur_ms`와 얼마나 다른지, 끊김이 그 차이와 맞는지.

## 0.1.185: 소리 청크 전환을 청크 끝 20 ms 전에 시작한다 (소리 튐)

- 바꾼 것: `opts.libSwitchMs` 기본값 300 → 20 (anid.js). 버전 0.1.185.
- 이유: 0.1.184 차 로그(보고서 4DUCHCWK)에서 전환 요청이 매 경계마다 청크 끝보다 약 0.3초 일찍 나왔습니다(청크 1: 시작 20020 ms, 전환 요청 19727 ms). 새 파일의 재생 시작(`replay`)은 7~36 ms였으므로 300 ms는 실제 필요량보다 훨씬 큽니다. 그 차이만큼 앞 청크의 끝부분이 잘려서 경계마다 소리가 튀었습니다. 청크 길이(계획 `dur_ms`와 실제 m4a 길이)는 거의 같았습니다(±20 ms), 그래서 원인이 아닙니다.
- 검증: 기본값이 쓰이는 실제 데몬은 스텁 테스트로 확인되지 않습니다. 스텁 테스트(`test_chunk_logic`, `test_sync_sim`, `test_seek_wait`, `test_underrun_lib`, `test_chunk_ram`, `test_skip_synth`, `test_chunk_files`)는 각자 300을 넘기므로 통과 결과는 변경을 직접 확인하지 않습니다.
- 확인 안 됨(차에서 해야 함): 경계에서 소리가 튀지 않는지, 전환 로그의 `switch wanted`가 청크 끝 근처(약 20 ms 전)에 오는지(`sound ... switch wanted at ... the chunk ends at ...` 줄).

## 0.1.186: libSwitchMs 20 → 5

- 바꾼 것: `opts.libSwitchMs` 기본값 20 → 5 (anid.js). 버전 0.1.186. 0.1.185 절의 "20 ms"는 이 변경 전 값입니다.
- 이유: 전환을 청크 끝 5 ms 전에 시작하라는 요청에 따름. 새 파일 재생 시작이 7~36 ms이므로 남는 차이는 그 시간뿐입니다.
- 확인 안 됨(차에서 해야 함): 경계 소리 튐이 줄었는지, 전환 로그의 `switch wanted`가 청크 끝 근처에 오는지.

## 0.1.187: 다음 소리 청크를 두 번째 플레이어에 미리 연결 (시험)

- 바꾼 것 (anid.js):
  - 소리 청크가 바뀔 때, 다음 청크를 두 번째 `Audio`(자기 `connect`)로 미리 `playFile`한 뒤 `PAUSE`해 둡니다(`Daemon.preloadNext`, `Audio.preload`). 연결을 정리하는 `dropLeftovers`는 타지 않습니다.
  - 경계에서는 미리 준비된 플레이어에 `PLAY`만 보내고, 이전 플레이어는 `noStop`으로 끊습니다(`Daemon.promotePre`). 이전 플레이어의 STOP이 새 플레이어를 멈추지 않게 하기 위해서입니다.
  - 플레이어마다 이벤트 게이트를 둬서, 살아 있는 플레이어의 시간 이벤트만 시계에 들어가게 했습니다(`Daemon.playerHandlers`).
  - 정지/끊김 경로의 `this.audio.release()`는 모두 `releaseAudio()`로 바꿔 미리 준비한 플레이어도 함께 끊습니다.
  - 미리 준비가 실패하거나 준비된 파일이 다르면 기존처럼 한 플레이어에서 `replay`합니다.
  - `opts.preloadSound === false`면 이 기능을 끕니다.
- 버전 0.1.187 (`anid.js`, `component.json`).
- 로그로 확인할 것: `preload connect`(두 번째 연결이 E_OK인지), `preload playFile`, `preload paused in N ms`, `preload: ... ready (paused)`, `preload: ... plays (PLAY in N ms)`, `preload failed`.
- 첫 청크는 미리 준비되지 않습니다(재생 시작 경로를 건드리지 않았습니다). 두 번째 경계부터 적용됩니다.
- 확인 안 됨(차에서 해야 함): 두 번째 연결이 열리는지, `PAUSE`가 실제로 멈추는지(멈추지 않으면 두 소리가 겹칩니다), 경계 공백이 줄었는지.
- 위험: 첫 번째 플레이어가 살아 있는 동안 두 번째 `connect`를 차량이 거부하면(`E_ALREADY_EXISTS`) 미리 준비는 실패하고 기존 방식으로 돌아갑니다.

## 0.1.188: BUILT 날짜 되돌림

- 바꾼 것: `BUILT`를 2026-12-17 → 2026-12-16으로 되돌렸습니다(anid.js). 버전 0.1.188.
- 이유: 0.1.187에서 BUILT를 올렸더니, 차 시계가 2026-12-17 이전이면 "clock wrong"으로 판단되어 보내기가 인증서 날짜 검사를 끈 경로(`--no-cert-time`)로 나갔고, 그 뒤 로그 보내기가 "Sending..."에서 멈췄습니다. BUILT는 빌드 날짜를 뜻하므로 함부로 올리면 안 됩니다.
- 확인 안 됨(차에서 해야 함): 로그 보내기가 다시 성공하는지.

## 0.1.189: 미리 연결하는 소리 전환을 기본 꺼짐

- 바꾼 것: `preloadSound`가 `true`일 때만 다음 청크를 두 번째 플레이어로 미리 연결합니다(anid.js). 기본값은 꺼짐입니다. 버전 0.1.189.
- 이유: 0.1.187의 두 번째 연결이 같은 소스(`SOURCE_ID`)로 열리면서 재생 중인 연결을 끊었고, 차에서 재생 시간이 약 19초에서 멈췄습니다(코드상의 추정, 차 로그로는 아직 확인 못 함).
- 확인 안 됨(차에서 해야 함): 재생이 첫 청크 경계를 넘어서 계속되는지.

## 0.1.190: 미리 연결하는 플레이어를 다른 소스로 연결

- 바꾼 것 (anid.js): 다음 청크를 미리 연결하는 플레이어는 `PRE_SOURCE_ID`(1047)로 `connect`합니다. 재생 중인 연결은 그대로 `SOURCE_ID`(1046)입니다. 시작할 때 두 소스의 남은 연결을 모두 정리합니다. 버리는 미리 연결 플레이어는 `noStop`으로 끊어 재생 중인 소리를 멈추지 않게 했습니다. `preloadSound: false`로 끌 수 있고, 기본값은 켜짐입니다.
- 주의: 1047은 시험 값입니다. 차가 이 소스를 거부하면(`preload connect` 로그가 E_OK가 아님) 기존 방식으로 돌아갑니다.
- 확인 안 됨(차에서 해야 함): 1047 연결이 열리는지, 두 번째 청크 경계를 넘어서도 재생과 시계가 멈추지 않는지.

## 0.1.191: 0.1.186 소리 전환으로 되돌림

- 바꾼 것: `anid.js`를 0.1.186(90d0dac)의 내용으로 되돌렸습니다. 0.1.187~0.1.190의 미리 연결하는 소리 전환(`preload`, `promotePre`, `releaseAudio`, `playerHandlers`, `PRE_SOURCE_ID`)은 빠졌습니다. 버전은 0.1.191입니다.
- 이유: 미리 연결하는 전환이 재생을 19초 부근에서 멈추게 했고, 그 뒤 로그 보내기가 실패했습니다. 이 기능은 차에서 확인되기 전까지 쓰지 않습니다.
- 유지: 0.1.188의 `BUILT` 2026-12-16 (빌드 날짜는 되돌리지 않음).
- 확인 안 됨(차에서 해야 함): 재생이 19초 부근에서 멈추지 않는지, 로그 보내기가 되는지.


## 0.1.192: PCM 소리 백엔드의 전환 뼈대 (1단계)

- 바꾼 것: `pcm_audio.js`를 새로 추가했습니다(`PcmAudio`). 아직 소리를 내지 않고 모든 호출을 거절합니다. `anid.js`는 `opts.audioMode`가 `'pcm'`일 때만 이 백엔드를 씁니다. 기본값은 `'mediaplayer'`이고 기존 `Audio`(MediaPlayer)를 그대로 씁니다. 켜는 방법은 `MGU_ANI_AUDIO=pcm`입니다. `component.json`에 `pcm_audio.js`를 `files`로 추가했습니다. 버전은 0.1.192입니다.
- 이유: MediaPlayer 대신 CarLife 입력(소스 287, 싱크 1024, ALSA `plug:smartx:CarLifeMedia_CF_48_STEREO`)으로 PCM을 흘려 보내는 방식을 나중에 붙일 수 있게 자리를 먼저 만들었습니다.
- 동작 변화: 없습니다(기본값 `mediaplayer`). `pcm`으로 바꾸면 재생이 되지 않고 "PCM sound is not built yet" 메시지가 나옵니다.
- 확인 안 됨(차에서 해야 함): 기본값에서 재생이 0.1.191과 같은지. 2단계 전에는 PCM 모드를 쓰지 마세요.

## 0.1.193: AAC를 ADTS 스트림으로 바꾸는 도구 (PCM 2단계 준비)

- 바꾼 것: `animp4/adts.py`를 새로 추가했습니다. 오디오 청크(`audio/NNNNNN.m4a`)의 AAC 프레임마다 7바이트 ADTS 헤더를 붙여 한 줄로 이어 쓸 수 있는 스트림을 만듭니다. `python3 adts.py <file.m4a> > out.aac` 로 실행합니다.
- 이유: 재생기(tidal-player)는 청크마다 다시 열지 않고 한 스트림으로 입력을 받아야 청크 경계에서 끊기지 않습니다. MP4는 여러 개를 이어 붙일 수 없지만 ADTS는 프레임마다 헤더가 있어 이어 붙일 수 있습니다.
- 동작 변화: 없습니다. 재생 경로(`anid.js`)는 이 파일을 아직 쓰지 않습니다. `component.json`의 `files`에 `animp4/adts.py`를 추가했습니다. 버전은 0.1.193입니다.
- 확인한 것(개발 PC, ffmpeg): 48kHz 스테레오 AAC 5초짜리를 ADTS로 바꿔 ffmpeg로 디코드했을 때 236프레임이 나왔고, 원본 m4a 디코드보다 4096바이트(1024 샘플, 스테레오 16비트) 더 길었습니다. 원본 MP4의 edit list가 인코더 지연(priming) 1024샘플을 잘라내기 때문입니다. ADTS에는 edit list가 없어 이 지연이 남습니다. 청크끼리 이어 붙일 때는 청크마다 이 앞부분이 들어가므로, 2단계에서 청크 시작 지점을 맞출 때 이 1024샘플 차이를 고려해야 합니다.
- 확인 안 됨: 차(head unit)의 Python 3.12에서 실행, 실제 청크 파일 대상 검증.

## 0.1.194: PCM 소리 백엔드 (2단계, 차에서 아직 안 해봄)

- 바꾼 것: `pcm_audio.js`가 실제로 동작합니다. CommandControl로 소스 287(CarLife 입력)을 싱크 1024(메인 스피커)에 연결하고, `tidal-player`(FFmpeg 디코드 포함)를 띄워 ALSA `plug:smartx:CarLifeMedia_CF_48_STEREO`로 PCM을 씁니다.
- 청크 흐름: 재생 한 번에 재생기 한 개를 띄우고, 같은 폴더의 `index.json` 순서대로 청크를 `animp4/adts.py`로 ADTS로 바꿔 재생기 stdin에 이어 넣습니다. 다음 청크로 넘어갈 때(`replay`)는 이미 스트림에 들어 있으므로 재생기를 다시 띄우지 않습니다. 탐색(`seek`)은 재생기를 새로 띄워 그 위치부터 다시 씁니다.
- 데몬과의 연결: 재생기의 `tick`/`end`를 MediaPlayer와 같은 모양(`time` {elapsed,total}, `PLAYER_STATE_PLAY/STOP`)으로 바꿔 넘기므로 기존 청크 전환과 끝 처리가 그대로 돕니다.
- 설정: `MGU_ANI_AUDIO=pcm`일 때만 씁니다. 기본값은 `mediaplayer`이고 변하지 않습니다. 재생기는 `MGU_RUN_AS=nobody`, `MGU_GROUPS=mgu_alsa,audio`로 실행됩니다.
- `component.json`: 버전 0.1.194, `tidal-player` 바이너리(build/tidal-player, 0755)를 `files`에 넣었습니다.
- 아직 안 된 것: 다른 앱의 287 점유 규칙(tidal의 car_audio.js A1)은 없습니다. 우리 연결만 끊습니다. 청크 이음매의 시간 추정과 청크마다 생기는 인코더 지연(priming, 약 21ms)은 차에서 확인해야 합니다. 재생기는 Python 3가 필요합니다(`adts.py`).
- 확인 안 됨: 차에서 소리가 나는지, 19초 이후 청크 전환, 탐색. 개발 PC에서는 `tidal-player --version`(/lib64 로더)만 확인했습니다.

## 0.1.195: PCM 백엔드에 다른 앱과의 287 점유 규칙을 옮김

- 바꾼 것: `pcm_audio.js`에 tidal `car_audio.js`의 규칙을 옮겼습니다. 원래 폴더 `/tmp/aurelm-287`을 같이 씁니다. 재생을 시작하면 `rideani.json`을 쓰고, 끝나면 지웁니다.
- 연결 전: 287에 있는 연결이 다른 앱의 것이면 끊지 않고 기다립니다(최대 30초, `pcmTakenWaitMs`). 어떤 앱도 주장하지 않는 287 연결(차가 되살린 것)은 한 번씩 끊습니다.
- 빼앗김: 재생 중 더 새로운 주장이 있으면(2초마다 확인) 재생기를 멈추고 연결을 끊은 뒤 `onYield(앱 이름)`을 부릅니다. 287이 비고 더 새로운 주장이 없을 때 다시 연결합니다.
- 확인한 것(개발 PC, 가짜 CommandControl): 다른 앱이 쥔 연결 7은 끊지 않고 연결을 거절함 / 주장이 없는 연결 7은 끊고 우리 연결 9를 만듦 / 해제 시 주장 파일이 지워짐.
- 아직 안 된 것: 차에서의 확인, 연결이 차에서 끊긴 경우(`onLost`) 처리, 청크 경계 시간 추정. 버전 0.1.195.

## 0.1.196: 이전 영상의 대기 중 탐색 위치가 새 영상의 가져오기 위치로 쓰이던 문제

- 증상: 에피소드를 열면 8%(가져오기 첫 단계)에서 멈춤. 08:28 이후 세 번 모두 같은 곳에서 멈췄고, 그 전 재생은 정상이었음.
- 원인(로그와 코드로 추정, 차에서 확인 전): 이전 영상을 끝내며 남은 `videoSeekPending`(예: 1506549 ms)이 새 영상을 열 때 지워지지 않았습니다. `sendFetchPos`는 이 값을 가져오기 위치로 보내므로, 새 영상에서는 범위 밖 위치가 되어 `_pick`이 청크를 하나도 고르지 못하고 조용히 기다렸습니다. 시작 대기(start gate)는 0 ms 청크를 기다리므로 끝나지 않았습니다.
- 바꾼 것: 새 영상을 시작하는 곳(`elapsed = 0` 바로 옆)에서 `videoSeekPending = null`. 버전 0.1.196.
- 확인 안 됨: 차에서 에피소드를 바꿔 가며(탐색 뒤에) 다시 열어 8%를 넘는지.

## 0.1.197: 새 영상을 열 때 이전 영상의 값을 모두 되돌리는 루틴

- 바꾼 것: `resetVideoState()`를 추가했고, `play()`가 새 영상을 열 때 호출합니다. 0.1.196의 `videoSeekPending` 한 줄을 이 루틴으로 옮겼습니다.
- 되돌리는 값: `videoSeekPending`, `videoBehind`, `anidecKnew`, `videoChunk`, `audioIdx`, `chunkBase`, `chunkEnd`, `playingFile`, `doneDue`, `vidSeek`, `vidAnchor`, `posSent`, `bufPct`, `bufFrom`, `buffering`, `nextWait`, `seekWait`, `switching`, `replaying`, `settle`, `lastTimeEv`. 진행 중인 480p 변환(`scaling`)이 있으면 취소합니다.
- 그대로 두는 값: `ram`, 코덱 설정, `codecRetry`(영상 id별 가드), 데몬 설정.
- 확인한 것: 코드 대조(개발 PC)와 `node --check`만 했습니다.
- 확인 안 됨: 차에서 탐색 뒤 다른 에피소드를 여는 경우, 청크 전환과 8% 멈춤이 없는지.

## 0.1.198: 앱의 소리 스위치를 데몬이 받아 백엔드를 고름

- 바꾼 것: 앱이 `hello`(연결 때)와 `audio`(스위치를 바꿀 때)로 `pcm`을 보내면, 데몬이 소리 백엔드를 고릅니다. 꺼짐(기본)은 MediaPlayer, 켜짐은 PCM(tidal-player)입니다.
- 적용 시점: 재생 중이 아니면 바로 바꿉니다. 재생 중이면 다음 재생부터 바뀝니다(`audioNext`). 바꿀 때는 이전 백엔드를 먼저 놓습니다.
- 환경 변수 `MGU_ANI_AUDIO=pcm`은 시작할 때 기본값으로 그대로 씁니다.
- 확인 안 됨: 차에서 스위치 전환(꺼짐 → 켜짐 → 꺼짐)과 재생이 되는지.

## 0.1.199: 워치독은 재생 중에만 돈다

- 바꾼 것: 1초마다 도는 `watchdog` 타이머를 시작할 때 만들지 않고, 상태가 `playing`이 될 때 시작하고 다른 상태로 바뀌면 멈춥니다(`setState`). 유휴 상태에는 이 타이머가 없습니다.
- 시작할 때 `lastProgress`와 `played`를 0으로 맞춰, 쉬고 있던 시간이 멈춤으로 잘못 잡히지 않게 했습니다.
- 그대로 둔 것: `lockSocket` 5초 타이머는 앱 uid 변경을 확인하므로 유지합니다.
- 확인 안 됨: 차에서 재생/정지를 반복할 때 워치독이 정상 동작하는지, 그리고 절전 진입이 쉬워졌는지.

## 0.1.200: PCM 소리 피드가 차의 python3를 못 찾던 문제

- 증상: 소리 스위치를 PCM으로 켜면 재생기는 열리지만 소리가 나지 않음. 로그 보고서 `CF6H6VQC`(2026-12-17 19:43 UTC, 앱 0.1.56, 데몬 0.1.199)에서 청크마다 `pcm: feed: spawn python3 ENOENT`가 찍혔고, 재생기는 `input: ended after 0 bytes`로 끝나 `pcm: player exit 4`가 났습니다.
- 원인: `pcm_audio.js`의 `feed()`가 `python3`(PATH 검색)로 `animp4/adts.py`를 띄웠습니다. 차의 데몬 PATH에는 `python3`가 없습니다. `anid.js`의 fetcher는 이미 `/var/opt/mgu-python/current/bin/python3`를 씁니다.
- 바꾼 것: `pcm_audio.js`의 기본 파이썬을 `/var/opt/mgu-python/current/bin/python3`로 바꿨습니다(`opts.pythonCmd`로 덮어쓸 수 있음). 버전 0.1.200(`anid.js` VERSION, `component.json`). BUILT 날짜는 그대로 둡니다.
- 확인 안 됨(차에서 해야 함): 소리 스위치 PCM에서 `pcm: feed: spawn python3` 오류가 사라지는지, 재생기가 청크를 끝까지 받는지(`input: ended` 대신 청크 진행), 소리가 나는지. 화면이 멈춘 원인은 이 수정으로 같이 풀리는지 확인되지 않았습니다.

## 0.1.201: 전체화면(Zoom) 버튼에서 화면 싱크가 깨지던 문제

- 증상: 재생 중 Zoom(전체화면) 버튼을 누르면 화면 싱크가 깨짐. 다른 앱에 갔다 돌아온 뒤에는 싱크가 맞음.
- 원인(코드로 추정, 로그로는 아직 확인 못 함): `setFill()`은 `anidec`을 죽였다가 `this.elapsed + (Date.now() - this.lastTickAt)` 위치에서 다시 띄웁니다. 이 값은 소리 쪽 추정치입니다. 라이브러리 청크 모드에서는 0.1.181에 따라 영상 위치(`videoPos()`)가 기준인데, 재시작은 소리 추정치를 썼기 때문에 두 값이 어긋나면 재시작 뒤 화면이 소리와 맞지 않습니다.
- 바꾼 것: `setFill()`에서 청크 모드이고 `vidAnchor`가 있으면 `videoPos()`로 다시 띄웁니다. 그 밖에는 기존 계산을 그대로 씁니다. 버전 0.1.201(`anid.js` VERSION, `component.json`). BUILT는 그대로 둡니다.
- 확인 안 됨(차에서 해야 함): Zoom 버튼을 눌러 전환한 뒤 화면과 소리가 맞는지, 여러 번 눌러도 유지되는지, 청크 경계 근처에서 눌러도 맞는지. 이 수정이 실제 원인인지도 차 로그의 `anidec ... (restart at ...)` 줄과 `clock` 줄로 확인해야 합니다.

## 0.1.202: 0.1.201 되돌림 (Zoom 재시작을 소리 쪽 추정치로)

- 바꾼 것: `setFill()`을 0.1.201 이전 코드로 되돌렸습니다. 재시작 위치는 다시 `this.elapsed`(정지·seek 중)또는 `this.elapsed + (Date.now() - this.lastTickAt)`입니다. 버전 0.1.202(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 이유: 0.1.201 수정이 Zoom 싱크를 고쳤는지 차에서 확인되지 않았고, 원래 코드를 기준으로 다시 확인하기로 했습니다.
- 확인 안 됨(차에서 해야 함): 이 되돌린 코드에서 Zoom 뒤 싱크가 깨지는지, 그리고 로그의 `anidec ... (restart at ...)` 값과 직전 `clock` 값이 어떻게 다른지.

## 0.1.203: Zoom 재시작 뒤 영상이 청크 시작 위치에서 흐르던 문제 (몇 초 어긋남)

- 증상: 미디어플레이어 소리로 재생 중 Zoom(전체화면)을 누르면 화면과 소리가 몇 초 어긋남. 다른 앱에 갔다 와서는 맞음.
- 원인 (코드): `spawnAnidec()`은 청크 모드에서 `openVideo(at, true)`로 청크를 열지만 `vidSeek`을 설정하지 않았습니다. `openVideo()`는 영상 시계(`vidAnchor`)를 `vidSeek`(없으면 청크 시작 시각)으로 잡습니다. 그래서 `anidec`은 `seek <위치>`를 받는데, 영상 시계는 청크 시작으로 돌아가고 `clock` 줄(`videoPos()`)도 그 기준으로 나갑니다. 소리는 원래 위치에 있으므로 어긋남은 청크 안의 거리만큼(몇 초) 생깁니다. 일반 seek(`seek()`)은 `vidSeek`을 설정하므로 영향이 없었습니다.
- 0.1.201(취소된 시험)의 `videoPos()` 기준 재시작은 이 잘못된 영상 시계를 읽었으므로 효과가 없었습니다.
- 바꾼 것: `spawnAnidec()`에서 청크 모드일 때 `this.vidSeek = want`를 먼저 넣습니다. 청크가 바로 열리면 `openVideo()`가 소비하고, 아직 없으면 나중에 청크가 열릴 때 소비합니다. `setFill()`은 0.1.202와 같은 원래 코드입니다. 버전 0.1.203(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 확인 안 됨(차에서 해야 함): Zoom 뒤 화면과 소리가 맞는지, 청크 경계 근처와 여러 번 누른 뒤에도 맞는지, 그리고 `anidec ... (restart at ...)` 직후 `clock` 값이 그 위치에서 시작하는지.

## 0.1.204: PCM 소리가 안 나던 문제 (CarLife 소스 287을 사용 가능으로 표시하지 않음)

- 증상: PCM 소리 모드에서 소리가 아예 나지 않음. 보고서 `P4EKNAJC`에서 재생기는 열리고 디코드도 됐고(`decoded 317 frames, 0 errors`), CommandControl 연결도 `E_OK`였지만 소리는 없음. 미디어플레이어 소리 모드는 정상.
- 원인 (tidal 앱 코드와 비교): tidal의 `car_audio.js`는 연결 전에 `RoutingControlObserver.hookSourceAvailablityStatusChange`로 소스 287을 `A_AVAILABLE`로 표시하고, 해제할 때 `A_UNAVAILABLE`로 되돌립니다. 이 주석에는 "287은 CarLife 폰이 없으면 A_UNAVAILABLE이고, 그 상태에서 연결하면 CS_CONNECTING에 머문다"고 적혀 있습니다. 우리 포팅(0.1.195)에는 이 단계가 없었습니다.
- 바꾼 것 (`pcm_audio.js`):
  - `routing(on)`: `RoutingControlObserver` 프록시를 MainApp src-gen의 설명 파일(`org_genivi_am_routinginterface_RoutingControlObserver.json`)로 만들어 `hookSourceAvailablityStatusChange`를 호출합니다. 설명 파일이 없으면 이유를 로그에 남기고 아무것도 바꾸지 않습니다. 카탈로그는 아직 쓰지 않습니다.
  - `connect()`: 연결 전에 `routing(true)`를 호출합니다.
  - 연결 직후 `listOfMainConnections`를 읽어 로그에 남깁니다(연결 상태 확인용).
  - `disconnect()`: 끝에 `routing(false)`를 호출합니다.
- 버전 0.1.204 (`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 미디어플레이어 모드 코드는 바꾸지 않았습니다.
- 차에서 로그로 확인할 것: `routing: source 287 available {...}`(성공 여부 또는 `no description of ... in ...`), `connection state [...]`에서 상태가 CONNECTED인지. 설명 파일이 없다는 로그가 나오면 카탈로그 경로를 추가해야 합니다.
- 확인 안 됨: 차에서 소리가 나는지.

## 0.1.205: RoutingControlObserver 설명을 차의 카탈로그에서 읽음

- 원인: 0.1.204는 `RoutingControlObserver` 설명 파일을 MainApp src-gen에서만 찾았습니다. 차에는 그 파일이 없어서 `no description ... availability not set`로 끝났고, 소스 287은 계속 CS_CONNECTING이었습니다(보고서 `LKNGQQHF`에서 확인).
- 설명은 차의 카탈로그(`/etc/oap/someip/someip-interfaces.json`)에 있습니다: 서비스 ID 45090(0xB022), 인스턴스 `1`, 메서드 `hookSourceAvailablityStatusChange`(ID 22).
- 바꾼 것:
  - `anid.js`: `IFACES`에 `RoutingControlObserver`를 추가했습니다(`optional: true`, 카탈로그에만 있고 내장 설명은 없음). 카탈로그에 없어도 CommandControl, MediaPlayer에는 영향이 없습니다.
  - `anid.js` `Audio.resolve()`: optional 서비스는 카탈로그에서 못 찾으면 `from: none`이 되고 내장 설명으로 바꾸지 않습니다. 상태 줄(`sources()`)에서는 optional 서비스를 뺐습니다.
  - `pcm_audio.js` `routing()`: 설명을 `this.base.descriptions()`(MainApp src-gen → 카탈로그 순)에서 가져옵니다. 로그에 `routing: description of ... from <출처>`를 남깁니다.
- 버전 0.1.205(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 로그로 확인할 것: `someip: RoutingControlObserver from catalog`, `routing: description of ... from catalog`, `routing: source 287 available {...}`, `connection state [...]`에서 287이 CS_CONNECTED인지.
- 확인 안 됨: 차에서 소리가 나는지. 설명 생성(IFConfigGenerator)이 이 서비스에서 실패하면 로그에 `none`과 `no description`이 남습니다.

## 0.1.206: 카탈로그 설명 생성 오류 (oapgen이 `load`를 내보내지 않음)

- 증상: 0.1.205 로그(`K48SZ5V9`)에서 `someip: MainApp ..., catalog db v0.1.0, require(...).load is not a function`. 카탈로그는 읽었지만 설명을 만들지 못해서 `RoutingControlObserver from none`, `lacks instance 1 hookSourceAvailablityStatusChange`로 끝났습니다. 그래서 PCM 소리는 여전히 나지 않았습니다(`no description ...`, 소스 287 CS_CONNECTING).
- 원인: `anid.js`의 `someipGen()`은 `require(oapgen).load(...)`를 호출하는데, `oapgen.js`는 `main`만 내보냈습니다.
- 바꾼 것: `oapgen.js`가 `load`도 내보냅니다(`module.exports = { main, load }`). 버전 0.1.206(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 로그로 확인할 것: `someip: RoutingControlObserver from catalog`, `routing: description of ... from catalog`, `routing: source 287 available {...}`, `connection state`에서 287이 CS_CONNECTED인지.

## 0.1.207: tidal과 비교해 RoutingControlObserver 프록시가 제공자를 기다리도록 함

- tidal `car_audio.js`와 비교한 차이: tidal은 프록시를 만든 뒤 제공자가 나타날 때까지 최대 5 s 기다립니다(주석: 새 프록시는 제공자를 찾기 전까지 "Service unavailable"을 돌려줌). rideani-d 0.1.205/0.1.206은 `init()` 직후 바로 `hookSourceAvailablityStatusChange`를 호출했습니다.
- 바꾼 것: `pcm_audio.js` `routing()`에서 `init()` 뒤에 `isAvailable()`/`subscribeToAvailability()`로 최대 5 s 기다리고, 로그에 `routing: provider available` 또는 `not available after 5 s`를 남깁니다.
- 설명 출처(카탈로그 → `hookSourceAvailablityStatusChange`, 인스턴스 `1`)는 tidal app.json의 `_methods`/`_instances`와 같습니다.
- 버전 0.1.207(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 확인할 것: `routing: provider available`, `routing: source 287 available {...}` 또는 오류 메시지, `connection state`에서 287이 CS_CONNECTED인지.

## 0.1.208: PCM 화면 진단 로그 (소리는 0.1.207에서 나옴, 화면은 아직 멈춤)

- 로그 `3R8E5E2N`(0.1.207): 소리 정상(`source 287 available undefined`, `connection state`에서 287 CS_CONNECTING이 두 개, 재생 중 `tidal-player: decoded ... 0 errors`). 화면은 `video: chunk 0 open`과 `frame 854x480` 뒤에 시계 줄 없이 멈춘 것으로 보입니다.
- 원인은 아직 확정하지 않았습니다. tidal-player의 `tick`(500 ms)은 `pcm_audio.js` `onLine()`에서 `emitTime`으로 시계가 되지만, 현재 로그에는 tick이 도착했는지 남지 않습니다.
- 바꾼 것(진단만): `pcm: open event, duration ...`, `pcm: first tick pos ... PLAYER_STATE_PLAY` 로그. 재생 로직은 바꾸지 않았습니다.
- 버전 0.1.208(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.

## 0.1.209: 틱과 시계 진단 로그 (재생 동작은 그대로, 로그만 추가)

- 목적: 화면이 멈추는 원인을 한 번의 로그로 확인. 틱이 오는지, 오면 어디서 버려지는지, 시계가 anidec로 나가는지.
- 추가된 로그:
  - `pcm: tick #n pos ... session ... chunk at ... dur ... state ...`: tidal-player 틱이 올 때 1번째와 20번째마다(약 10 s). 청크가 없으면 `pcm: tick not sent to the daemon`.
  - `tick in #n: ticking ..., elapsed ..., total ..., state ...`: `onTime()`이 받은 틱마다 1번째와 20번째.
  - `tick dropped: <이유> (first time)`: `onTime()`이 버린 이유를 종류별로 처음 한 번씩(ticking off, total <= 1, tickWaiter, replaying, switching, paused, seekWait, settle).
  - `tick: restart at ... the first 3 s of times are settled`: 재시작 위치에서 3 s 동안 시간을 무시할 때.
  - `clock out #n: elapsed ..., child ...`: anidec로 `clock`을 보낼 때 1번째와 20번째.
- 재생 로직은 바꾸지 않았습니다. 버전 0.1.209(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 이 로그를 보고 확인할 것: `tick #1`이 찍히는지, `tick in #1`이 찍히는지, `tick dropped`에 어떤 이유가 나오는지, `clock out #1`이 찍히는지.

## 0.1.210: PCM 화면이 멈추던 원인 (청크 길이가 0이라 시계가 데몬으로 가지 않음)

- 로그 `MG9YU7PE`(0.1.209): 틱은 도착합니다(`pcm: tick #1 pos 0.459 s`, 재생 중 계속). 그런데 `pcm: tick not sent to the daemon: no chunk (or dur <= 1)`이 계속 찍혔고, `chunk at 0 dur 0`이었습니다. 청크 길이가 0이면 `emitTime()`을 부르지 않으므로 데몬은 시계를 받지 못하고, 화면은 첫 프레임에서 멈춥니다.
- 원인: `pcm_audio.js` `feedList()`가 청크 길이를 `audio/index.json`에서만 읽었는데, 그 파일을 찾지 못하거나 파일 이름이 맞지 않으면 길이를 0으로 남겼습니다. 데몬은 같은 청크 길이를 `chunks.json` 표(`this.cur.chunks`, `start_ms`, `dur_ms`)로 이미 알고 있습니다.
- 바꾼 것:
  - `anid.js` `startAudio()`: PCM 백엔드에 라이브러리 청크 표(`this.cur.chunks`)를 넘깁니다.
  - `pcm_audio.js` `feedList()`: 길이는 데몬 표를 먼저 쓰고, 없으면 `index.json`을 씁니다. 로그 `pcm: chunk lengths from daemon|index.json: ...`에 어느 쪽을 썼는지 남습니다.
- 버전 0.1.210(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 확인할 것: `pcm: chunk lengths from table daemon: 000000.m4a 20020 ms`, `tick #20`과 `pcm: tick ... dur 20020`(이전의 `no chunk` 줄이 없어야 함), `clock out #1`, 화면이 움직이는지.

## 0.1.222: 로그를 촘촘하게 (tick마다, 청크 feed의 시각과 양)

- PCM 로그에 tick을 매번 찍습니다(이전에는 1번째와 20번째만). 줄마다 벽시계 시각, 플레이어 pos, 직전 tick과의 pos 차이(ms)와 벽시계 차이(ms), state(playing/buffering/paused), buffered, dropped가 들어갑니다.
- 청크를 플레이어로 넣을 때 시작 시각, 끝 시각, 넘긴 바이트 수, 걸린 시간, exit 코드를 찍습니다.
- 플레이어 입력이 찼다가 다시 비는 순간(drain)을 찍습니다.
- 사용자의 seek가 다른 청크로 갈 때(seekAudio) `audio.replay(file, { userSeek: true })`로 부릅니다. 이때 replay()는 실행 중인 스트림에 join하지 않고 새 플레이어를 띄웁니다. 이전에는 청크 join이 되어 이전 청크의 소리가 계속 나오고 seek가 안 되는 것처럼 보였습니다.
- 데몬의 자연스러운 청크 전환(switchToChunk)은 flag 없이 불러 기존 join 동작을 그대로 씁니다.
- 로그만 늘었고, 위 seek 분기 외에는 동작을 바꾸지 않았습니다. 차에서 seek 재현 확인이 필요합니다. 시뮬레이션은 test_pcm_scenario, sim_pcm_pause, sim_pcm_cuts로 확인합니다.
- tidal-player 쪽 쓰기 시각은 네이티브 빌드가 필요해서 이번 변경에 없습니다.

## 0.1.221: 일시정지된 PCM 스트림이 소리를 다시 내지 않던 문제 (처음 재생에서 소리가 늘어지며 끊김)

- 로그: ZKL9LKWV (PCM, 0.1.220). 첫 재생에서 seek 94659를 기다리는 동안 데몬이 `STOP`으로 플레이어를 멈췄습니다. 청크 4가 준비되자 데몬은 `resume`(화면)만 보내고 소리는 되살리지 않았습니다. 그 뒤 청크 4를 스트림에 이어 붙였는데, 스트림은 4.9초에 멈춘 채였습니다. 다음 seek들이 플레이어를 여러 번 새로 띄우며 끊김이 이어졌습니다.
- 수정: (1) `control`이 일시정지 상태를 기록합니다. (2) 청크 이어 붙이기는 달리는 스트림이고 청크가 스트림 위치에서 한 청크(25초) 안에 있을 때만 합니다. 멈춘 스트림이나 너무 앞선 청크는 새 플레이어를 띄웁니다. (3) 이어 붙인 seek가 일시정지된 스트림이면 재개합니다.
- 검증: `test/sim_pcm_pause.js` — 0.1.220에서 P1/P2 FAIL, 0.1.221에서 PASS. `sim_pcm_cuts.js` A/B/C PASS, `test_pcm_scenario` 11/11 통과.
- 주의: 시뮬레이션은 가짜 플레이어와 피더입니다. 차에서 확인해야 합니다.
- 버전 0.1.221(`anid.js` VERSION, `component.json`, `pcm_audio.js`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.220: PCM 소리 끊김 세 가지 (시작 무음, 재개 때 플레이어 두 번 시작, 청크 전환 때 재시작)

- 로그: 58EQGU5Y, RV4XFS2J (PCM, 0.1.218). 시작 직후 큐 1.5초뒤 다음 청크를 기다려 약 2~3초 무음, 재개 때 `play` 후 `seek`로 플레이어 두 번 시작, 청크 1로 넘어갈 때 `joined` 직후 `seek`가 4.7초 차이로 새 플레이어를 띄움.
- A (시작): `startSessionNow`가 다음 청크(2개)가 준비될 때까지 최대 8초 기다린 뒤 플레이어를 띄웁니다 (`waitFirstChunks`). 준비가 안 되면 로그 `start anyway`.
- B (재개): 시작을 기다리는 중인 플레이어가 있으면 `seek`가 그 시작 위치만 바꿉니다. 새 플레이어를 띄우지 않습니다.
- C (청크 전환): `replay`가 청크를 스트림에 이어 붙이면 `joined` 표시를 남기고, 바로 이어지는 청크 시작 `seek`(1.5초 이내)는 재시작하지 않습니다.
- 검증: `test/sim_pcm_cuts.js` — 0.1.219(커밋 c0132a5 파일)에서는 A/B/C 모두 FAIL, 0.1.220에서는 모두 PASS. `test/test_pcm_scenario.js` 11/11 통과.
- 주의: 시뮬레이션은 가짜 플레이어와 피더입니다. 실제 차에서 무음이 사라졌는지는 로그로 확인해야 합니다. 시작은 다음 청크를 기다리는 만큼 늦어집니다(최대 8초).
- 버전 0.1.220(`anid.js` VERSION, `component.json`, `pcm_audio.js`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.219: PCM을 기본 소리 방식으로

- 바꾼 것: `MGU_ANI_AUDIO`가 `mediaplayer`가 아니면 PCM(tidal-player over CarLife)을 씁니다. 기본값이 MediaPlayer에서 PCM으로 바뀌었습니다.
- 되돌리기: `MGU_ANI_AUDIO=mediaplayer`로 MediaPlayer를 씁니다.
- 주의: PCM 재생 중 청크 대기와 재개 때 재시작에서 생기는 끊김(0.1.218 로그 58EQGU5Y, RV4XFS2J)이 기본 경로에 그대로 남아 있습니다. 이 버전에서는 수정하지 않았습니다.
- 버전 0.1.219(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.218: 새 영상의 가져오기 시작 위치 (두 번째 영상이 청크 65/66을 먼저 받던 문제)

- 증상: 두 번째 영상(lib-11)이 청크 0보다 먼저 청크 65/66을 받았습니다 (로그: `fetch from 1380003`).
- 원인: `play()`는 가져오기(`fetchVideo`) 뒤에야 시계를 0으로 되돌립니다. `fetchVideo`가 `sendFetchPos()`를 인자 없이 불러 이전 영상의 시계(`this.elapsed`)를 가져오기에 보냈습니다.
- 수정: `sendFetchPos(startMs)`로 가져오기 시작 위치를 직접 보냅니다. 새 재생은 0, 재시도/복구는 기존 위치입니다.
- 검증: `test/sim_fetch_pos.js`. 0.1.217에서 FAIL(`pos 1419859`), 0.1.218에서 PASS(`pos 0`).
- 버전 0.1.218(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.217: 청크가 아직 없을 때의 seek 위치 (소리 틱이 옛 위치로 되돌리던 문제)

- 증상: 영상 시작 직후(아직 청크가 열리지 않음) 아직 가져오지 않은 곳으로 skip하면, 소리 플레이어의 옛 위치 틱이 시계를 옛 위치로 되돌리고 화면을 그 위치에서 다시 시작했습니다 (시뮬레이션 `test/sim_seek_unfetched.js` 변형: 옛 위치 틱 5000 ms → spawnAnidec 5000).
- 원인: 화면 시계(`vidAnchor`)는 청크를 연 뒤에야 생깁니다. 그 전에는 `onTime`이 소리 틱의 위치를 그대로 시계로 씁니다.
- 수정: 청크를 기다리는 seek(`videoSeekPending`)가 있고 화면 시계가 없으면 `onTime`이 틱을 버립니다. 청크가 열리면 `openVideo`가 seek 위치로 화면 시계를 맞춥니다.
- 검증: `sim_seek_unfetched.js`(화면 시계 있음)와 변형(화면 시계 없음) 모두 PASS 목표. 0.1.216에서 변형은 FAIL.
- 버전 0.1.217(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.216: 새 영상이 기다리는 동안의 시계 (자막이 이전 영상 시계를 읽던 문제)

- 증상: 두 번째 영상(74Z8N53U, lib-11)의 자막 로그가 `clock 1419858 ms`(이전 영상 끝)를 보고, 자막이 어긋났습니다.
- 원인: `play()`가 `this.cur`를 먼저 세우고, 시계(`elapsed`, `stoppedAt`, `heldAt`)는 청크 준비/가져오기가 끝난 뒤에야 0으로 초기화했습니다. 그 사이 온 자막 요청은 `cur.id === id`라서 0 초기화를 건너뛰고 이전 값을 읽었습니다.
- 수정: `this.cur`를 세운 바로 다음에 시계를 0으로 초기화합니다. 이후 기존 초기화는 그대로입니다.
- 검증: 시뮬레이션 `test/sim_subtitle_during_play.js` (기다리는 중 자막 요청). 0.1.215에서는 FAIL(1419858), 0.1.216에서는 PASS(0).
- 버전 0.1.216(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.

## 0.1.215: 새 영상의 시계와 멈춘 위치를 초기화 (이전 영상 값이 남던 문제)

- 로그 `74Z8N53U`(0.1.214): 두 번째 영상(lib-11)이 이전 영상(lib-10)의 끝 위치 근처 청크(65, 66)부터 받았고, 자막 시계가 `1419858 ms`(이전 영상 끝)였습니다. 소리는 `000000.m4a`를 넣으며 `ITEM_UNPLAYABLE`로 실패했습니다.
- 원인 (코드 근거): `resetVideoState()`가 `elapsed`, `stoppedAt`, `heldAt`을 지우지 않았습니다. 그래서 0.1.197의 "이전 영상 값 초기화"는 이 값들을 빠뜨린 상태였습니다. 자막은 `play()` 전에 시작해서 이전 영상의 시계를 읽었습니다.
- 바꾼 것: `resetVideoState()`에서 `elapsed`, `stoppedAt`, `heldAt`을 0 또는 null로 지웁니다. `subtitleCmd()`는 재생 중인 영상과 다른 영상의 자막이면 시계를 0으로 시작합니다.
- 아직 확인하지 않은 것: fetcher가 이전 영상의 재생 위치(`sendFetchPos`)를 쓰고 있었는지. 로그상 lib-11의 fetch가 1380003 ms부터 시작했는데, 이 값이 어디서 왔는지는 확정하지 못했습니다.
- 버전 0.1.215(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 테스트는 아직 없습니다. 커밋은 하지 않았습니다.

## 0.1.214: 두 번째 영상에서 소리가 안 나던 문제 (플레이어 중복 시작, ALSA busy, 위치 이중 계산)

- 로그 `GGMVWMK4`(0.1.213): 두 번째 영상(lib-9) 시작 때 `new player for 000000.m4a`와 `player start`가 같은 시각에 두 번 나왔습니다(seek과 replay가 동시에 시작). 옛 플레이어가 ALSA를 잡고 있어 `snd_pcm_open ... Device or resource busy`가 반복되고 소리가 안 났습니다. 옛 feed는 지워진 lib-8 파일을 읽어 `adts exit 1`이 났습니다.
- 바꾼 것 (`pcm_audio.js`):
  - `startSession()`은 시작을 한 줄로 세웁니다(`startChain`). 동시에 두 플레이어가 뜨지 않습니다.
  - `stopSession()`은 플레이어가 끝날 때까지(최대 3 s, 그 뒤 SIGKILL) 기다립니다. ADTS 자식 프로세스도 같이 끊습니다.
  - 틱의 위치를 `pos`만으로 계산합니다. 플레이어의 `pos`는 이미 파일 안의 위치라서, 시작 위치(`startMs`)를 한 번 더 더하던 것을 뺐습니다. 이 이중 계산 때문에 seek 뒤 소리가 화면보다 시작 위치만큼 앞섰습니다.
  - `play()`/`replay()`는 파일 이름을 바로 바꿉니다. 그 뒤에 온 `seek()`가 옛 파일(앞 영상의 마지막 청크)을 잡아 앞 영상 소리를 다시 틀던 문제를 막습니다. 대기 중인 같은 위치 시작이 있으면 `seek()`는 그 시작에 합칩니다.
  - 일부러 멈춘 ADTS 피더의 실패는 오류로 기록하지 않습니다.
- 테스트: `test/test_pcm_scenario.js` (영상 A가 끝나고 영상 B가 재생되는 흐름, 가짜 플레이어·ADTS 사용). 11개 항목 모두 통과(`node test/test_pcm_scenario.js`). 차에서의 소리는 확인하지 않았습니다.
- 버전 0.1.214(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.
- 차에서 확인할 것: 영상을 바꾸거나 껐다 켜도 `Device or resource busy`가 없는지, `player did not quit in 3 s` 줄이 있는지, 소리가 화면과 맞는지.

## 0.1.213: 청크 전환에서 seek()가 플레이어를 다시 띄우던 문제

- 원인 (코드 근거): `anid.js` `switchToChunk()`는 청크가 바뀔 때 `audio.replay()` 뒤에 `audio.seek(청크 안 위치)`를 또 부릅니다. `PcmAudio.seek()`는 항상 새 플레이어를 띄워서, 0.1.212의 `replay()` 이어 넣기만으로는 막히지 않았습니다. 로그의 `control: quit` + `starting at 0.022 s`가 이 seek입니다.
- 바꾼 것: `pcm_audio.js` `seek()`: 같은 폴더의 세션이 돌고 있고, 목표 위치가 스트림의 현재 위치와 1.5 s 안이면 재시작하지 않습니다. 틱마다 `s.lastMs`를 갱신합니다. 진짜 되감기(다른 위치)는 그대로 새 플레이어입니다.
- 로그 추가: `pcm: seek to ... : the stream is there ... no restart` / `... new player`.
- 버전 0.1.213(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다. 커밋은 하지 않았습니다.
- 차에서 확인할 것: 청크 경계에서 `control: quit`/`starting at`이 없고 `the stream is there` 줄이 나오는지. 되감기는 여전히 새 플레이어(의도된 것)입니다.

## 0.1.212: PCM 청크 전환에서 플레이어를 다시 띄우지 않음 (이어 넣기)

- 로그 `XJNBV333`(0.1.210): 청크 경계(예: 18:06:46)와 되감기·재개 때마다 `control: quit` 후 `starting at 0.0xx s`, `playing: 1.6 s queued`가 나서 1.5~2 s 공백이 생겼습니다.
- 바꾼 것: `pcm_audio.js` `replay()`: 다음 청크가 세션의 청크 목록(`s.list`)에 있으면 플레이어를 건드리지 않고 그대로 이어 넣습니다. 목록 밖(세션 시작 앞, 다른 폴더)일 때만 새 플레이어를 띄우고, 이유를 로그에 남깁니다.
- 로그 추가: `pcm: chunk ... is in the running stream: joined, no restart`, `pcm: new player for ... : <이유>`, `pcm: player start at ... ms`.
- 아직 남은 것: 되감기(seek)는 ADTS 스트림 중간으로 갈 수 없어서 새 플레이어를 띄웁니다(프리버퍼 1.5 s 공백). 
- 버전 0.1.212(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 확인할 것: 청크 경계에서 `control: quit`가 없는지, `joined, no restart` 줄이 나오는지.

## 0.1.211: PCM 청크 경계에서 소리가 끊기던 문제 (다음 청크를 기다리지 않음)

- 로그 `LHX4DJAM`(0.1.210): 화면은 청크를 넘어 움직입니다(`clock out #20`, `#60`, `#140`). 소리는 청크마다 끊깁니다.
- 원인 (로그 근거): 세션이 청크 목록을 다음 청크까지 한꺼번에 받는데, 아직 받지 않은 청크 파일이 있으면 `adts: FileNotFoundError ... 000001.m4a`로 `feed: adts exit 1`이 나고, 플레이어 입력이 끝납니다. 그 뒤 청크 경계에서 플레이어가 `control: quit` 후 `starting at 0.0xx s`로 다시 시작해 1.5 s 가량 공백이 생깁니다.
- 바꾼 것: `pcm_audio.js` `feed()`: 각 청크는 파일이 있고 표(`chunkTable`)에서 `done`이 될 때까지 기다린 뒤 넣습니다(최대 180 s, 5 s마다 상태를 로그에 남김).
- 버전 0.1.211(`anid.js` VERSION, `component.json`). BUILT는 그대로입니다.
- 차에서 확인할 것: `pcm: waiting for 00000N.m4a (...)` 줄, `adts: FileNotFoundError`가 사라졌는지, 청크 경계에서 `control: quit` / `starting at`이 줄었는지, 소리가 끊기지 않는지.
