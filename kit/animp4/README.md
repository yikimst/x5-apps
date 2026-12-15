# animp4

## 버전 규칙 (매 커밋)

- 소스를 고치면 버전을 올립니다. 소스 쪽 버전 표기(`anid.js`의 VERSION, `source.py` 독스트링)와 `component.json`의 version을 **같은 값으로 같이** 올립니다. 둘 중 하나만 올리면 안 됩니다.
- README 맨 아래에 새 버전 절을 씁니다(왜 올렸는지, 바뀐 것, 확인 안 된 것).
- 커밋 메시지에 버전을 적습니다.
- **빌드 요청이 오면** 먼저 이 README의 "필독: 배포 방식"을 다시 읽습니다. 빌드 결과물(예: `build/anidec`, `build/anidlp.pyz`)은 `build/`에 복사해서 Git에 같이 커밋합니다. 빌드 절차(`build_wsl.sh`, `tools/build_pyz.sh`, `tools/rebuild_ov.sh` 등)는 필독 항목과 해당 README에 적힌 대로 따릅니다.

MP4 reader for RideAni (car side, Python 3.12, no third-party packages). A video given as an HTTP(S) URL is read
with Range requests, so the file is not downloaded whole; a local file is read the same way.

## 현재 범위 (0.2.0)

- `mp4.py`: ISO BMFF의 박스를 읽어 비디오 트랙의 샘플 테이블을 만듭니다(stsz, stco/co64, stsc, stts, ctts, stss,
  avcC). moov가 파일 앞에 있든 뒤에 있든 읽습니다. Annex B 변환(`annexb`)은 키프레임 앞에 SPS/PPS를 붙입니다.
  0.2.0: 샘플 길이(`dur`), 영상 크기(`avc['w']`, `avc['h']`), 소리 트랙의 stsd 원본 바이트(`stsd`)를 함께 줍니다.
- `source.py`: `HttpSource`(Range 요청, 206이 아니면 거부), `FileSource`(같은 인터페이스).
- `animp4.py`: `open_url`/`open_file`로 `Video`를 만들고, 샘플 목록과 샘플별 Annex B, 시크용
  `keyframe_at_or_before(ms)`를 줍니다.
- 소리 트랙(AAC): 샘플 테이블과 AudioSpecificConfig(프레임 번호, 채널, 샘플레이트)를 읽습니다. 채널은 샘플 엔트리가 아니라 ASC 값을 씁니다(ffmpeg가 모노를 2로 적습니다).
- `chunks.py` (0.2.0): MP4를 anidec이 읽는 청크 파일로 받아서 분리합니다. 아래 "청크 로직"을 봅니다.
- 아직 없는 것: rideani-d(anid.js, anifetch.py)에서 이 모듈을 부르는 연결(라이브러리 항목의 mediaType에 따라 m3u8 또는 mp4 경로를 고르기), 차에서의 실행 확인, 재생 데몬.

## 청크 로직 (mp4 타입 라이브러리 항목)

RideAni가 라이브러리 항목을 재생할 때 항목의 mediaType으로 갈라집니다.

1. `m3u8`: 기존 방식 그대로 플레이리스트를 저장하고 `hls_chunks`(rideani-d anifetch.py)로 청크를 만듭니다.
2. `mp4`: 서버의 `GET api/library/items/{id}/video`(Range 지원)를 소스로 씁니다.
   1. MP4 헤더(moov)만 읽어서 청크 인덱스를 먼저 만듭니다(`chunks.plan`). 미디어 데이터는 읽지 않습니다.
   2. 청크 경계는 키프레임입니다. 청크는 키프레임에서 시작하고, 시작 후 20초(`CHUNK_MS`) 이상 지난 첫 키프레임에서 끝납니다. 그래서 마지막 청크를 빼고는 모두 20초 이상입니다.
   3. 480p로 이미 인코딩된 파일이므로 스케일러는 거치지 않습니다.
   4. 청크마다 필요한 샘플의 바이트 구간을 HTTP Range로 받습니다. 가까운 구간(간격 512 KB 이하)은 한 요청으로 합칩니다.
   5. 받은 바이트에서 소리를 분리합니다. 영상은 `video/NNNNNN.h264`(Annex B, 키프레임마다 SPS/PPS)와 `video/NNNNNN.idx`(MGYI, 시간 ms, 위치, 크기, 키프레임 여부)로, 소리는 같은 시간 구간의 AAC 샘플을 `audio/NNNNNN.m4a`(moov가 앞에 있는 평면 MP4, 원본 stsd 그대로, 재인코딩 없음)로 씁니다.
   6. 이후 처리(anidec 디코딩, 재생, 청크 교체)는 기존 hls 청크와 같습니다. 파일 형식과 `chunks.json`(`complete`, `chunks`: n, video, index, audio, file, start_ms, end_ms, dur_ms, frames, rec_end, done)이 같기 때문입니다.
   - 모든 파일은 `.part`로 쓴 뒤 이름을 바꿉니다. `chunks.json`은 계획 단계에서 `complete: false`로 먼저 쓰고, 청크가 잘릴 때마다 갱신하고, 끝나면 `complete: true`가 됩니다.
   - 시간은 영상 트랙 시작 기준 ms입니다. 소리 청크의 마지막 청크는 영상이 끝난 뒤의 소리 프레임까지 가져갑니다.

## 테스트

`python3 test/test_animp4.py`와 `python3 test/test_chunks.py` (exit 0이면 통과).
`test_chunks.py`는 45초 MP4(2초 GOP, AAC)를 만들어 Range 서버로 받아서 분리하고, 청크 수, 키프레임 경계, 20초 규칙, 청크별 프레임 수, 영상과 소리의 합이 원본과 같은지, 청크 영상이 오류 없이 디코딩되는지를 ffprobe/ffmpeg와 비교합니다.
`test_animp4.py`는  ffmpeg로 두 종류(moov 뒤, faststart)의 MP4를 만들고 ffprobe와
샘플 수, 키프레임 수, Annex B를 디코딩한 프레임 수를 비교합니다. HTTP는 로컬 Range 서버로 확인하고, Range를
지원하지 않는 서버는 거부하는지도 확인합니다.

## 버전 기록

### 0.1.0

- 처음 만듦: MP4 샘플 테이블 읽기, Annex B, HTTP Range 소스, 테스트.
- 확인: 로컬 테스트 통과(ffmpeg 픽스처, ffprobe 비교). 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.
### 0.1.1

- 소리 트랙(AAC) 읽기 추가: 샘플 테이블, AudioSpecificConfig(확장 길이 디스크립터 처리), 채널과 샘플레이트. 영상 트랙 코드와 같은 함수를 씁니다.
- 테스트: 픽셀과 소리가 있는 MP4로 소리 샘플 수, 샘플레이트, 채널, AAC-LC를 ffprobe와 비교합니다.
- 확인: 로컬 테스트 통과. 차에서는 아직 실행하지 않았습니다. 커밋하지 않았습니다.

### 0.2.0

- 청크 로직 추가(`chunks.py`): moov의 키프레임으로 20초 이상 청크 계획, 청크별 HTTP Range 읽기, 영상/소리 분리, `chunks.json`.
- `mp4.py`: 샘플 길이, 영상 크기, 소리 stsd 원본 추가(기존 동작은 그대로).
- 테스트: `test/test_chunks.py` 추가. 기존 `test_animp4.py`도 통과.
- 확인: 로컬 테스트 통과(ffmpeg 픽스처, ffprobe 비교). 차에서는 아직 실행하지 않았습니다. rideani-d 연결은 아직입니다. 커밋하지 않았습니다.

### 0.2.1

- `source.py`: `HttpSource(url, headers=...)`로 헤더(라이브러리 토큰)를 보내고, 리다이렉트를 거부합니다. 토큰이 다른 호스트로 리다이렉트를 따라 가지 않게 하려는 것입니다.
- rideani-d 0.1.150에 `animp4/`로 복사해 넣었습니다(`anifetch.py mp4`가 씁니다).
- 테스트: `test_animp4.py`, `test_chunks.py` 통과.

### 0.2.2

- `chunks.build_stream(video, src, dir, window)`: 재생 위치 창(`[pos - behind, pos + ahead]`) 안의 청크만 받습니다. `seek`은 창 밖이어도 그 시각의 청크를 바로 받습니다. 모든 청크를 받으면 `complete: true`가 됩니다.
- 용어: 청크를 "자른다"가 아니라 MP4의 해당 구간을 Range로 "받아서" 영상과 소리를 분리해 각각 저장합니다. 함수 이름도 `get_chunk`로 바꿨습니다.
- 테스트: `test_chunks.py`, `test_animp4.py` 통과. rideani-d의 `test/test_mp4_stream.py`로 창과 seek을 확인했습니다.

### 0.2.3

- `source.py`: `HttpSource.read_at`이 Range 요청을 최대 3번 시도합니다(사이 1초, 3초 대기; hls의 `HLS_TRIES`/`HLS_BACKOFF`와 같은 값). 네트워크 오류, 시간 초과, 5xx, 짧은 응답은 다시 요청하고, 4xx와 거부된 리다이렉트는 다시 요청하지 않습니다.
- 테스트: `test/test_source_retry.py`(503, 연결 끊김, 짧은 응답은 재시도 후 성공, 3번 실패는 오류, 404는 1번만).


## 0.2.4

HttpSource runs each Range request through `mp4get.js` (Node https) instead of urllib. The headers (the token) go in on stdin. Redirects are still refused.

## 0.2.5

- HttpSource sends each Range request through the fetch helper in `MGU_ANI_FETCH_CMD` (the list's path), instead of its own helper. Redirects are still refused.

## 0.2.6

### 왜 올렸나

- 차 로그(RideAni 로그 보고서 8WGAGFCJ)에 `urlopen` 오류가 남았습니다. 0.2.5 `source.py`의 Range 요청은 `urllib`을 쓰지 않으므로, 차에 올라간 것이 예전 `source.py`였을 가능성이 큽니다. 0.2.6은 버전만 올려서 다시 설치되게 합니다.

### 바뀐 것

- `source.py`: 독스트링 버전을 0.2.6으로 바꿨습니다. 코드 변경은 없습니다. Range 요청은 0.2.5와 같이 `MGU_ANI_FETCH_CMD`(`anid.js --fetch`)로 나갑니다.
- `component.json`: version을 0.2.6으로 올렸습니다.
- 0.2.4의 `mp4get.js` 방식은 0.2.5에서 없어졌습니다. `mp4get.js`는 저장소에 남아 있지만 `component.json`에 없고 쓰이지 않습니다.

### 확인 안 됨

- 차에서 Range 요청이 `anid.js --fetch`로 나가는지, mp4 재생이 되는지는 확인하지 못했습니다.

## 0.2.7

- 버전 규칙과 빌드 규칙을 README에 추가했습니다(모든 프로젝트 README 맨 위 섹션). 코드 변경 없음.

## 0.2.8

- 버전을 다시 올렸습니다(버전 규칙 확인). 코드 변경 없음.
