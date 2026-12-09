# youtube_player: ffmpeg

`build.sh` builds the `ffmpeg` command-line tool that the player uses. The build must run in the unit's image
(`kit/lane-camera-sidecar/ffmpeg/Dockerfile`, Ubuntu 18.04 / glibc 2.27). Not run yet: this VM has no Docker.

Run on the PC (Docker), from the repository root:

```sh
docker build -t mgu-ffmpeg kit/lane-camera-sidecar/ffmpeg
docker run --rm -v "$PWD/apps/youtube_player/ffmpeg:/w" -w /w mgu-ffmpeg sh build.sh
```

Output: `apps/youtube_player/ffmpeg/build/ffmpeg-bin/ffmpeg`. The `build/` folder is in `.gitignore` and is not committed.

Licence: the build uses only LGPL parts of FFmpeg 4.4.2 (no `--enable-gpl`, no `--enable-nonfree`), linked statically.
LGPL then needs the FFmpeg source (and a way to relink) with the app: `LICENSE.ffmpeg` from the unit's tool is the text to copy.

Not verified: the ffmpeg reads a pipe with an MP4 whose `moov` atom is at the front (faststart). A stream with `moov` at the end
can't be read from a pipe. YouTube's progressive MP4 is expected to be faststart; the car test has to show it.
