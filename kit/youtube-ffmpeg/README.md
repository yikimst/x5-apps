# youtube_player: ffmpeg

`build.sh` builds the `ffmpeg` command-line tool that the player uses. The build must run in the unit's image
(`kit/lane-camera-sidecar/ffmpeg/Dockerfile`, Ubuntu 18.04 / glibc 2.27). Not run yet: this VM has no Docker.

Run on the PC (Docker), from the repository root:

```sh
docker build -t mgu-ffmpeg kit/lane-camera-sidecar/ffmpeg
docker run --rm -v "$PWD/kit/youtube-ffmpeg:/w" -w /w mgu-ffmpeg sh build.sh
```

Output: `kit/youtube-ffmpeg/build/ffmpeg-bin/ffmpeg`. The `build/` folder is in `.gitignore` and is not committed.

Then copy the binary into the app, where the player reads it as `ffmpeg.wad`:

```sh
cp kit/youtube-ffmpeg/build/ffmpeg-bin/ffmpeg apps/youtube_player/ffmpeg.wad
```

This folder is outside the app on purpose: `kit/tools/build.py` packs every sub-folder of an app into a `.pack`, and the FFmpeg source and build tree (~111 MB) must not go into the package.

Licence: the build uses only LGPL parts of FFmpeg 4.4.2 (no `--enable-gpl`, no `--enable-nonfree`), linked statically.
LGPL then needs the FFmpeg source (and a way to relink) with the app: `LICENSE.ffmpeg` from the unit's tool is the text to copy.

Not verified: the ffmpeg reads a pipe with an MP4 whose `moov` atom is at the front (faststart). A stream with `moov` at the end
can't be read from a pipe. YouTube's progressive MP4 is expected to be faststart; the car test has to show it.
