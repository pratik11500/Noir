# NOIRWAVE — Multi-Source YouTube Music Player, Download Engine & 3rd-Party API Provider

NOIRWAVE is a pure-black (`#000000`) YouTube music player, resilient 7-step audio/video downloader (YouTube Innertube + `yt-dlp` + 5 audio/video mirrors), and CORS-enabled 3rd-party download API provider with a drop-in falling-text JavaScript SDK (`/sdk/noirwave.js`) and AI-scannable documentation (`/llms.txt`, `/llms-full.txt`, `/openapi.json`).

This document explains **in full technical detail** how the download function works, how each of the **7 automatic fallback steps** (plus **Browser Live Capture**) is called and scored, how files are packaged with `ffmpeg-static` so they are never corrupted, and how 3rd-party websites integrate with the live Server-Sent Events (SSE) falling-text overlay.

---

## Table of Contents

1. [High-Level Architecture](#1-high-level-architecture)
2. [End-to-End Download Pipeline](#2-end-to-end-download-pipeline)
3. [How All 7 Automatic Fallback Steps Are Called](#3-how-all-7-automatic-fallback-steps-are-called)
   - [Query Cleaning & Candidate Scoring Engine](#query-cleaning--candidate-scoring-engine)
   - [Service 1A — YouTube (Direct Innertube + Range Chunking)](#service-1a--youtube-direct-innertube--range-chunking)
   - [Service 1B — YouTube (yt-dlp) + Optional YT_COOKIES](#service-1b--youtube-yt-dlp--optional-yt_cookies)
   - [Service 2 — JioSaavn (320 kbps Studio AAC)](#service-2--jiosaavn-320-kbps-studio-aac)
   - [Service 3 — SoundCloud (Progressive & HLS)](#service-3--soundcloud-progressive--hls)
   - [Service 4 — Audius (Decentralized Direct MP3)](#service-4--audius-decentralized-direct-mp3)
   - [Service 5 — Dailymotion (HLS Audio & MP4 Video)](#service-5--dailymotion-hls-audio--mp4-video)
   - [Service 6 — Internet Archive (Archived MP3/M4A/OGG/FLAC)](#service-6--internet-archive-archived-mp3m4aoggflac)
   - [Manual Fallback — Browser Live Tab Audio Capture](#manual-fallback--browser-live-tab-audio-capture)
4. [FFmpeg Packaging & Corruption Prevention](#4-ffmpeg-packaging--corruption-prevention)
5. [Real-Time Service Trace & Error Transparency](#5-real-time-service-trace--error-transparency)
6. [3rd-Party API Provider, SSE & Falling-Text SDK](#6-3rd-party-api-provider-sse--falling-text-sdk)
7. [Security & SSRF Protections](#7-security--ssrf-protections)
8. [Running, Testing & Hosting](#8-running-testing--hosting)

---

## 1. High-Level Architecture

```
┌────────────────────────────────────────────────────────────────────────────┐
│ Client (NOIRWAVE UI  OR  Any 3rd-Party Website using /sdk/noirwave.js)    │
│  • Direct one-shot: GET /api/download or /api/v1/download                  │
│  • Real-time SSE:   GET /api/v1/prepare ──► GET /api/v1/file/:token        │
│  • Live Capture:    POST /api/convert-mp3                                  │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Express Server (server.ts) — prepareMediaDownload()                        │
│  1. Validate 11-char YouTube ID, format (mp3|m4a|webm|mp4), bitrate        │
│  2. Step 1A: YouTube Innertube (ANDROID -> IOS -> VR -> MUSIC)             │
│  3. Step 1B: YouTube (yt-dlp) — official standalone binary + Node JS       │
│              runtime + bundled ffmpeg-static + optional YT_COOKIES         │
│  4. If both YouTube steps fail (e.g., cloud IP bot-gate LOGIN_REQUIRED):   │
│     • Audio mode: JioSaavn -> SoundCloud -> Audius -> Dailymotion -> Archive│
│     • Video mode (mp4): Dailymotion HLS video + audio                      │
│  5. Emit live SSE events (start, trying, attempt, packaging, ready/failed) │
│  6. Package raw media via bundled static FFmpeg (ffmpeg-static)            │
│  7. Verify file size >= 1 KB, send exact Content-Length + Trace headers    │
│  8. Auto-clean confined temp media & cookie files in os.tmpdir()           │
└────────────────────────────────────────────────────────────────────────────┘
```

### Core Source Files

| File | Responsibility |
| --- | --- |
| `server.ts` | Express server, CORS middleware, `/api/download`, `/api/v1/prepare` (SSE), `/api/v1/file/:token`, `/api/convert-mp3`, `ffmpeg-static` runner, `sendVerifiedFile`, and static SPA serving. |
| `server/youtube.ts` | YouTube Innertube search, video metadata lookup, multi-client stream extraction, 1 MB `Range`-chunked downloader, filename/tag sanitization, and confined temp file paths. |
| `server/ytdlp.ts` | Step 1B standalone `yt-dlp` engine: lazy official GitHub binary resolver, `--js-runtimes node` & `--ffmpeg-location` wiring, optional `YT_COOKIES` `0600` temp-file lifecycle, and structured error classification. |
| `server/audioMirrors.ts` | Engines 2–6 (`JioSaavn`, `SoundCloud`, `Audius`, `Dailymotion`, `Internet Archive`), query builder, candidate scorer, SSRF/DNS public-IP validator, and progress callbacks. |
| `server/providerDocs.ts` | Generates `/llms.txt`, `/llms-full.txt`, `/openapi.json`, and the zero-dependency Shadow DOM `/sdk/noirwave.js` falling-text widget. |
| `src/App.tsx` | Client download state manager, streaming `ReadableStream` progress reader, `Content-Type` verification, and `X-Download-Source` / `X-Download-Trace` parsing. |
| `src/components/DownloadServiceTrace.tsx` | Renders the inline `✕ Failed → ✓ Winning Service` trace in both the Player Deck and Downloads tab. |

---

## 2. End-to-End Download Pipeline

When a user clicks **Download** (or a 3rd-party website invokes `Noirwave.download()` or `GET /api/v1/download`), the server executes `prepareMediaDownload()` in `server.ts`:

1. **Input Validation & Normalization**:
   - Extracts and validates the 11-character YouTube video ID (`^[a-zA-Z0-9_-]{11}$`). Full YouTube URLs (`watch?v=`, `youtu.be/`, `/embed/`, `/shorts/`) are automatically parsed down to their 11-character ID.
   - Validates `format` against `{ mp3, m4a, webm, mp4 }` (default `mp3`) and `bitrate` against `{ 128, 192, 256, 320 }` (default `192`).
   - Attaches an `AbortController` to `res.on('close')` (checking `!res.writableEnded`) so if the user cancels or closes the tab mid-download, upstream fetches and `ffmpeg` are aborted immediately and temp files are cleaned up.

2. **Engine 1 — Direct YouTube Attempt**:
   - Attempts to resolve playable media URLs directly from YouTube's Innertube `player` API across 4 mobile/embedded client profiles.
   - If a stream is resolved, downloads it via **1 MB `Range` chunks** to a confined temp file and records `{ service: "YouTube", status: "success", detail: "<client> direct stream" }`.

3. **Automatic Fallback Activation (Engines 2–6)**:
   - On datacenter/cloud IPs (such as Google Cloud Run), YouTube frequently returns `LOGIN_REQUIRED` ("Sign in to confirm you're not a bot") for official music videos.
   - When Engine 1 fails, NOIRWAVE records `{ service: "YouTube", status: "failed", detail: "Bot-gated on server" }` (or the concrete error reason).
   - If the request did not already supply `title` / `artist` / `dur`, NOIRWAVE fetches clean metadata via `fetchVideoMetadata(videoId)` (YouTube oEmbed / watch metadata) so fallback mirrors know the exact song to search for.
   - NOIRWAVE then calls `downloadFromAudioMirrors()`:
     - For **audio formats** (`mp3`, `m4a`, `webm`): runs **JioSaavn → SoundCloud → Audius → Dailymotion → Internet Archive** sequentially, stopping on the first verified download (`>= 4096 bytes`) and recording every failure reason along the way.
     - For **video format** (`mp4`): runs **Dailymotion** in `video` mode (HLS video + audio).

4. **Universal Container Packaging (`ffmpeg-static`)**:
   - The raw downloaded stream is processed through the bundled static `ffmpeg` binary into a clean, non-fragmented, universally playable file (`mp3`, `m4a`, `webm`, or `mp4`) with sanitized ID3v2 / MP4 metadata tags.

5. **Verified Delivery & Client Integrity Check**:
   - `sendVerifiedFile()` confirms the final file exists and is `>= 1024 bytes`, sets the exact `Content-Length`, `Content-Type`, `Content-Disposition` (with UTF-8 `filename*`), `X-Download-Source`, `X-Download-Engine`, and URL-encoded JSON `X-Download-Trace`.
   - On the client (`src/App.tsx`), `fetch()` checks `res.ok`, rejects any `text/html` or `application/json` error response before saving, streams chunks via `res.body.getReader()` to display real-time byte/percentage progress, verifies `receivedBytes >= 1024`, and saves the verified `Blob` to disk.

---

## 3. How All 7 Automatic Fallback Steps Are Called

### Query Cleaning & Candidate Scoring Engine

Before searching Engines 2–6, raw YouTube titles (which are notoriously noisy, e.g., `"Soni Soni Full Song | Holi Song | Mohabbatein | Shah Rukh Khan, Aishwarya Rai"`) are cleaned and scored by two pure functions in `server/audioMirrors.ts`:

#### 1. `buildAudioSearchQueries(rawTitle, rawArtist)`
- Strips bracketed noise (`[...]`), parenthetical tags (`(Official Video)`, `(Lyrics)`, `(4K Remastered)`, `(Live)`), and boilerplate words (`full video song`, `official music video`, `vevo`, `1080p`, `hd`).
- Splits pipe/bullet/dash-delimited titles (`|`, `•`, `/`, `–`, `—`) to extract the **primary song name** and an optional **album/movie hint** (ignoring generic labels like `"Holi Song"` or `"Love Song"`).
- Strips label suffixes from the artist (`- Topic`, `VEVO`, `YRF`, `T-Series`, `Sony Music`, `Zee Music`, `Tips Official`, `Saregama`).
- Produces up to 3 deduplicated queries ordered from most specific to broadest (e.g., `["Soni Soni Mohabbatein", "Soni Soni"]`).

#### 2. `scoreAudioCandidate(...)`
Every search result from JioSaavn, SoundCloud, Audius, Dailymotion, and Internet Archive is scored deterministically so NOIRWAVE grabs the **real full-length song** instead of karaoke, covers, nightcore, or 30-second previews:

| Scoring Rule | Points |
| --- | --- |
| Primary song title token overlap ratio | `0` to `+65` (returns `-80` immediately if `< 50%` overlap and `< 2` shared tokens) |
| Full target title token overlap ratio | `0` to `+25` |
| Artist token match | `+12` |
| Duration within `15s` or `10%` of target | `+30` |
| Duration within `35s` or `25%` of target | `+12` |
| Duration off by `> 65%` | `-35` |
| Short snippet/preview (`< 45s` when target `> 90s`) | `-60` |
| Unwanted variant (`karaoke`, `instrumental`, `nightcore`, `slowed`, `reverb`, `8d`, `ringtone`, `tribute`, `lullaby`, `chipmunk`, `sped up`, `bass boosted`, `piano/guitar/violin/flute cover`, `cover by`) unless requested in original title | `-65` per hit |

Early exit: if a service finds a candidate scoring **`>= 70`** (or `>= 72` on Archive), it stops querying additional fallback query strings immediately to save latency.

---

### Service 1A — YouTube (Direct Innertube + Range Chunking)

- **Scope**: Audio (`mp3`, `m4a`, `webm`) and Video (`mp4`).
- **Endpoint called**: `POST https://www.youtube.com/youtubei/v1/player?prettyPrint=false`
- **How it works**:
  1. Iterates through 4 Innertube client profiles in order (`server/youtube.ts`):
     1. `ANDROID` (`20.10.38`, Android 14)
     2. `IOS` (`20.10.4`, iPhone 16 / iOS 18)
     3. `ANDROID_VR` (`1.60.19`, Oculus Quest 3)
     4. `ANDROID_MUSIC` (`7.29.52`, Android 14)
  2. Parses both `streamingData.formats` (muxed video+audio) and `streamingData.adaptiveFormats` (audio-only `audio/mp4`, `audio/webm` Opus).
  3. Picks the best stream for the requested format via `pickStreamForFormat()` (highest bitrate AAC/Opus for audio; highest muxed MP4 for video; or exact `itag` if explicitly requested).
  4. Validates the resolved stream URL against `isSafeGoogleVideoUrl()` (`https://*.googlevideo.com` only).
  5. **1 MB Range-Chunked Download (`downloadRangeChunkedToFile`)**:
     - Plain single-GET requests to `googlevideo.com` are throttled by YouTube CDN to ~30 KB/s (taking >25 seconds for a single song and often dropping mid-stream).
     - NOIRWAVE downloads the stream in sequential **`Range: bytes=start-end`** requests of **1 MB (`1,048,576 bytes`)** each, reading `Content-Range` to confirm exact total file size and enforcing a 120 MB cap. This downloads a 3.5 MB track in under 1 second with zero mid-stream truncation.
- **When it fails**: If all 4 clients return `LOGIN_REQUIRED` / bot-check or signature-protected formats on the hosting IP, Step 1A records `"Bot-gated on server"` and immediately hands off to Step 1B (`YouTube (yt-dlp)`).

---

### Service 1B — YouTube (yt-dlp) + Optional `YT_COOKIES`

- **Scope**: Audio (`mp3`, `m4a`, `webm`) and Video (`mp4` adaptive video+audio merge up to 720p).
- **Binary Resolution (`server/ytdlp.ts`)**:
  1. Checks `process.env.YTDLP_BIN` (optional custom path), then a cached standalone executable in `os.tmpdir()/noirwave-bin/`, then system `PATH` (`yt-dlp`).
  2. On minimal containers like Google Cloud Run where `yt-dlp` is not preinstalled, lazily downloads the official standalone Linux/macOS binary (`yt-dlp_linux` on Linux x64, `yt-dlp_linux_aarch64` on arm64) from `https://github.com/yt-dlp/yt-dlp/releases/latest/download/` once per container instance, verifies redirect hosts strictly against official GitHub release domains, sets `0755`, and caches atomically.
- **Runtime Wiring**:
  - Passes `--js-runtimes node:<process.execPath>` so `yt-dlp` uses Node.js directly to solve YouTube JavaScript challenges.
  - Passes `--ffmpeg-location <FFMPEG_BIN>` so `yt-dlp` merges adaptive streams using NOIRWAVE's already-bundled `ffmpeg-static` binary.
  - Invoked with `spawn(..., { shell: false })`, `--max-filesize 120M`, a 22-second timeout, and an explicit `--` option separator before the canonical `https://www.youtube.com/watch?v=<11-char-id>` URL.
- **Optional `YT_COOKIES` Server Secret**:
  - Setting `YT_COOKIES` in server environment variables (raw Netscape `cookies.txt`, `\n`-escaped single-line string, or base64-encoded Netscape `cookies.txt`) allows `yt-dlp` to authenticate and bypass datacenter IP `LOGIN_REQUIRED` bot gates.
  - Written only to a confined `0600` temp file for the duration of the command and unconditionally deleted in `finally` on completion, error, or disconnect.
- **When it fails**: If YouTube still bot-gates the server IP without cookies, Step 1B records `YouTube (yt-dlp) (Failed: Bot-gated on server (add YT_COOKIES))` and immediately hands off to Engine 2 (**JioSaavn**) and the remaining 4 mirrors.

---

### Service 2 — JioSaavn (320 kbps Studio AAC)

- **Scope**: Audio only (especially strong for Bollywood, Desi, Punjabi, Tamil/Telugu, and mainstream global hits).
- **Minimum Match Score**: `>= 38`
- **How it works**:
  1. Searches `GET https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&q=<query>&p=1&n=6` for up to 2 cleaned queries.
  2. Scores each result using song title, `primary_artists`, `singers`, `album`, and track `duration`.
  3. Takes the highest-scoring candidate's `encrypted_media_url` and requests a signed download URL via `GET https://www.jiosaavn.com/api.php?__call=song.generateAuthToken&url=<enc>&bitrate=320&api_version=4&_format=json&ctx=web6dot0&_marker=0` (trying `320` kbps first, then `160` kbps).
  4. Rewrites the returned auth path onto the direct, non-IP-bound CDN host `https://aac.saavncdn.com<pathname>`, validates it with `isSafeSaavnMediaUrl()`, and streams the studio M4A/AAC file to disk.
- **Trace detail on success**: `"320 kbps studio audio"` or `"160 kbps studio audio"`.

---

### Service 3 — SoundCloud (Progressive & HLS)

- **Scope**: Audio only (huge catalog of global Pop, Electronic, Hip-Hop, Indie, Lo-Fi, remixes, and full tracks where JioSaavn has no match or only karaoke).
- **Minimum Match Score**: `>= 32`
- **How it works**:
  1. **Dynamic `client_id` Discovery (`getSoundCloudClientId`)**:
     - Fetches `https://soundcloud.com/`, locates recent JS bundle URLs on `https://a-v2.sndcdn.com/assets/*.js`, extracts the active public `client_id`, and caches it in memory for **30 minutes**.
  2. **Track Search**:
     - Queries `GET https://api-v2.soundcloud.com/search/tracks?q=<query>&client_id=<id>&limit=8`.
     - Automatically skips tracks with `policy === "SNIP"` (30-second Go+ previews) or `policy === "BLOCK"`.
     - Scores remaining tracks by title, uploader username, and duration.
  3. **Stream Resolution**:
     - Sorts `media.transcodings` to prefer **progressive direct MP3/AAC** first, then **HLS (`m3u8`)** streams.
     - Resolves the transcoding URL with `client_id` (validated by `isSafeSoundCloudUrl()`).
     - **Case A (Progressive)**: Streams directly to disk.
     - **Case B (HLS)**: Downloads the `.m3u8` playlist, captures any `#EXT-X-MAP:URI="..."` fMP4 initialization segment plus all media segment URLs (validating EVERY segment against `isSafeSoundCloudUrl()`), and downloads segments in parallel **batches of 4**, writing them sequentially into `destPath`.
- **Trace detail on success**: `"Direct audio stream"` or `"HLS audio stream"`.

---

### Service 4 — Audius (Decentralized Direct MP3)

- **Scope**: Audio only (Electronic, Hip-Hop, Indie, Lo-Fi, DJ mixes, covers, viral tracks).
- **Minimum Match Score**: `>= 36`
- **How it works**:
  1. Searches `GET https://api.audius.co/v1/tracks/search?query=<query>&app_name=NOIRWAVE` (validated by `isSafeAudiusApiUrl()`).
  2. Filters to streamable tracks (`is_streamable !== false`) with strict alphanumeric track IDs (`^[a-zA-Z0-9_-]{2,40}$`) and scores each candidate.
  3. Streams `GET https://api.audius.co/v1/tracks/<id>/stream?app_name=NOIRWAVE`.
  4. Because Audius redirects to decentralized creator/storage nodes, NOIRWAVE uses `fetchWithSafePublicRedirects()` (`redirect: "manual"`, max 4 hops), performing a live DNS lookup on every redirect hop and blocking any non-HTTPS or non-public IP address.
- **Trace detail on success**: `"Direct MP3 stream"`.

---

### Service 5 — Dailymotion (HLS Audio & MP4 Video)

- **Scope**: **Both Audio** (`mp3`, `m4a`, `webm`) **and Video** (`mp4` fallback when YouTube is bot-gated!).
- **Minimum Match Score**: `>= 34`
- **How it works**:
  1. Searches `GET https://api.dailymotion.com/videos?search=<query>&fields=id,title,duration,owner.screenname&limit=8`.
  2. Validates video ID (`^[a-zA-Z0-9]{4,16}$`) and scores candidates by title, channel name, and duration.
  3. Fetches player metadata from `GET https://www.dailymotion.com/player/metadata/video/<id>` and extracts the master HLS playlist URL from `qualities.auto`.
  4. **Smart Variant Selection (`pickDailymotionVariantUrl`)**:
     - In **audio mode**: selects the **lowest-bandwidth** muxed variant (same AAC audio stream, smallest video payload → fastest possible download).
     - In **video (`mp4`) mode**: selects the **highest-bandwidth variant up to 720p** for crisp video + audio.
  5. Fetches the variant `.m3u8` playlist (rejecting encrypted `AES` playlists), validates every segment URL against `isSafeDailymotionUrl()` (`*.dailymotion.com` and `*.dmcdn.net`), and downloads all MPEG-TS segments in **batches of 4** into `destPath` (`inputExt: "ts"`).
- **Trace detail on success**: `"HLS audio stream"` (audio mode) or `"HLS video + audio stream"` (MP4 video mode).

---

### Service 6 — Internet Archive (Archived MP3/M4A/OGG/FLAC)

- **Scope**: Audio only (classic rock, live concerts, soundtracks, older Bollywood/world recordings, public uploads).
- **Minimum Match Score**: `>= 42`
- **How it works**:
  1. Queries `GET https://archive.org/advancedsearch.php?q=(<query>) AND mediatype:audio&fl[]=identifier,title,creator&rows=5&output=json`.
  2. For up to 4 valid identifiers (`^[a-zA-Z0-9._-]{2,120}$`), fetches `GET https://archive.org/metadata/<identifier>`.
  3. Scans the item's `files[]` array for `.mp3`, `.m4a`, `.ogg`, and `.flac` files between `50 KB` and `120 MB`.
  4. Scores each **individual audio file** by filename/title, item creator, and actual track `length` (preventing 1-hour radio mixshows from beating a 4-minute song).
  5. Downloads the best-scoring file from `https://archive.org/download/<identifier>/<file>` via `fetchWithSafePublicRedirects()` restricted strictly to `isSafeArchiveUrl()` (`archive.org` and `*.archive.org`).
- **Trace detail on success**: `"MP3 archive audio"`, `"FLAC archive audio"`, `"M4A archive audio"`, or `"OGG archive audio"`.

---

### Manual Fallback 7 — Browser Live Tab Audio Capture

If all 6 automatic server engines cannot match an ultra-obscure or private YouTube upload, the Player Deck provides **Capture Playing Audio**:
1. Uses the browser's `navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })` to capture lossless digital tab audio directly from the playing YouTube embed via `MediaRecorder` (`audio/webm;codecs=opus`).
2. When stopped, posts the recorded audio binary to `POST /api/convert-mp3?bitrate=192&title=...&artist=...`.
3. The server transcodes it via `ffmpeg-static` into a tagged, seekable MP3 with Xing header and downloads it directly to the user's device.

---

## 4. FFmpeg Packaging & Corruption Prevention

Early naive downloaders often produce corrupted or unplayable files because:
- YouTube adaptive M4A (`itag 140`) uses fragmented DASH boxes (`major_brand=dash`) that many desktop/mobile players reject.
- Piping non-seekable streams (`pipe:0` / `pipe:1`) prevents `ffmpeg` from writing MP3 Xing duration headers or MP4/M4A `moov` atoms at the start of the file.
- Minimal cloud containers (like Cloud Run) do **not** have system `ffmpeg` installed (`spawn ffmpeg ENOENT`).

NOIRWAVE eliminates all three failure modes:

1. **Bundled Static FFmpeg (`ffmpeg-static`)**:
   - `server.ts` resolves the statically linked FFmpeg 7.0.2 binary bundled inside `node_modules/ffmpeg-static/ffmpeg` (with `libmp3lame`, `aac`, and `libopus` compiled in) and falls back to system `ffmpeg` only if needed.
   - Always spawned via `spawn(FFMPEG_BIN, args, { shell: false })` using confined temp files in `os.tmpdir()`.

2. **Format-Specific Packaging Rules**:
   - **MP3 (`128k` / `192k` / `256k` / `320k`)**:
     ```
     -i <input> -vn -ar 44100 -ac 2 -c:a libmp3lame -b:a <bitrate>k -write_xing 1 -id3v2_version 3 -metadata title=... -metadata artist=... <out.mp3>
     ```
     Guarantees standard 44.1 kHz stereo MP3 with accurate duration scrubbing (`-write_xing 1`) and universal ID3v2.3 tags.
   - **M4A (Fast AAC)**:
     ```
     -i <input> -vn [-c:a copy | -c:a aac -b:a 192k] -movflags +faststart -f ipod <out.m4a>
     ```
     Strips broken `dash` brands and moves the `moov` atom to the beginning of the file (`+faststart`).
   - **MP4 Video**:
     ```
     -i <input> -c copy [-bsf:a aac_adtstoasc for HLS .ts] -movflags +faststart -f mp4 <out.mp4>
     ```
     Remuxes YouTube MP4 or Dailymotion MPEG-TS HLS cleanly into standard fast-start MP4 playable on macOS, Windows, iOS, and Android.
   - **WebM Opus**:
     Stream-copies native YouTube WebM or encodes via `libopus` at `160k`.

3. **Two-Sided Verification**:
   - Server checks `stat.size >= 1024` before streaming and sends exact `Content-Length`.
   - Client checks HTTP status, rejects `text/html` / `application/json` bodies, and verifies received byte count before triggering file save.

---

## 5. Real-Time Service Trace & Error Transparency

Every download response exposes exactly what happened across the fallback waterfall:

- **HTTP Headers** (exposed via `Access-Control-Expose-Headers`):
  - `X-Download-Source`: Winning service (e.g., `JioSaavn`, `SoundCloud`, `Dailymotion`)
  - `X-Download-Engine`: Exact source + packaging pipeline (e.g., `SoundCloud-HLS+mp3-192k`)
  - `X-Download-Trace`: URL-encoded JSON array of every attempt:
    ```json
    [
      { "service": "YouTube", "status": "failed", "detail": "Bot-gated on server" },
      { "service": "JioSaavn", "status": "failed", "detail": "No matching studio track" },
      { "service": "SoundCloud", "status": "success", "detail": "HLS audio stream" }
    ]
    ```
- **Error Responses (HTTP 502)**:
  Returns `{ code, error, attempts: [...] }` so even failed downloads show every attempted service and exact failure reason.
- **UI Rendering**:
  `parseDownloadTraceHeader()` parses the header safely on the client, and `DownloadServiceTrace` displays the chain inline in both the **Player Deck** and every row of the **Downloads** tab:
  > `✕ YouTube (Failed: Bot-gated on server) → ✕ JioSaavn (Failed: No matching studio track) → ✓ SoundCloud (HLS audio stream)`

---

## 6. 3rd-Party API Provider, SSE & Falling-Text SDK

NOIRWAVE acts as a drop-in **3rd-party download backend & UI widget** for external websites that play music with YouTube embeds.

### Machine-Readable & AI-Scannable Endpoints (CORS Enabled)

| Endpoint | Content-Type | Purpose |
| --- | --- | --- |
| `GET /llms.txt` | `text/plain` | Concise LLM-optimized Markdown specification for instant AI agent scanning. |
| `GET /llms-full.txt` | `text/plain` | Complete integration reference (SDK config, SSE events, React/Next.js, cURL). |
| `GET /openapi.json` | `application/json` | Valid OpenAPI 3.1.0 schema dynamically bound to the active server origin. |
| `GET /sdk/noirwave.js` | `application/javascript` | Zero-dependency embeddable JS SDK with Shadow DOM falling-text overlay. |
| `GET /api/v1/status` | `application/json` | Health check, `ffmpeg` mode (`bundled-static`), active engines, formats, and doc URLs. |
| `GET /api/v1/search?q=` | `application/json` | YouTube search & URL resolution. |
| `GET /api/v1/video?v=` | `application/json` | Single track metadata lookup. |
| `GET /api/v1/download` | `audio/*` or `video/mp4` | Direct one-shot binary download (alias of `/api/download`). |
| `GET /api/v1/prepare` | `text/event-stream` | Live Server-Sent Events progress stream + prepared file token. |
| `GET /api/v1/file/:token` | `audio/*` or `video/mp4` | Downloads the verified file prepared by `/api/v1/prepare`. |

### How the Real-Time SSE + Falling-Text Flow Works

1. A 3rd-party site includes `/sdk/noirwave.js` and calls `Noirwave.init({ accent, animation: "falling-text", format: "mp3", autoAttachYouTube: true })`.
2. `autoAttachYouTube: true` scans the host page (and watches `MutationObserver`) for YouTube `<iframe>` embeds and injects a branded download bar directly below each embed.
3. Clicking Download opens an isolated **Shadow DOM** overlay featuring:
   - Ambient vertical falling-text kinetic rain (`falling-text` or `kinetic-rain` modes)
   - Staggered falling-letter status headlines (`CHECKING YOUTUBE` → `CHECKING JIOSAAVN` → `PACKAGING MP3` → `DOWNLOAD READY`)
   - Live animated audio equalizer bars and progress bar
   - Real-time falling service-trace rows driven by `EventSource("/api/v1/prepare?...")`:
     - `event: start`
     - `event: trying` (`{ service, message }`)
     - `event: attempt` (`{ service, status, detail }`)
     - `event: packaging` (`{ service, format, message }`)
     - `event: ready` (`{ token, filename, sizeBytes, sourceService, engine, attempts, downloadUrl }`)
     - `event: failed` (`{ code, error, attempts }`)
4. On `ready`, the server stores the verified file in a bounded in-memory `PreparedFileStore` (max 20 files, cryptographically random 64-hex token, automatic 5-minute TTL cleanup) and the SDK triggers the browser download from `/api/v1/file/:token`.
5. Interactive pages built right into the app:
   - **`/docs`** — Full developer documentation with **Copy AI Integration Prompt** and live tabbed code examples.
   - **`/demo`** — Interactive widget configurator + simulated 3rd-party YouTube embed website where you can test the real falling-text overlay live.

---

## 7. Security & SSRF Protections

- **Strict Video ID & Param Validation**: Video IDs must match `^[a-zA-Z0-9_-]{11}$`; formats and bitrates are checked against fixed allowlists; prepared tokens must match `^[a-f0-9]{64}$` and are resolved exclusively through an in-memory `Map` (never interpolated into filesystem paths).
- **HTTPS Host Allowlists (Anti-SSRF)**:
  - YouTube: `*.googlevideo.com`
  - JioSaavn: `*.saavncdn.com`
  - SoundCloud: `api-v2.soundcloud.com`, `*.sndcdn.com`, `*.soundcloud.cloud`, `*.soundcloud.com`
  - Audius API: `*.audius.co`
  - Dailymotion: `*.dailymotion.com`, `*.dmcdn.net`
  - Internet Archive: `archive.org`, `*.archive.org`
- **DNS + Public IP Redirect Guard (`isSafePublicIp` & `fetchWithSafePublicRedirects`)**:
  For services with redirects (Audius decentralized creator nodes & Archive CDN), redirects are followed manually (`maxRedirects: 4`), enforcing `https:`, rejecting credentials/private hostnames, resolving DNS on every hop, and blocking loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), cloud metadata (`169.254.0.0/16`), CGNAT (`100.64/10`), multicast, and IPv6 ULA/link-local/IPv4-mapped private addresses.
- **Process & Filesystem Safety**:
  - `ffmpeg` is spawned with `{ shell: false }` and sanitized metadata strings.
  - All temporary files are created inside `os.tmpdir()` via `createConfinedTempPath()` with random hex names and deleted on completion, abort, or TTL expiry.
  - Hard 120 MB download size cap across all engines.
- **XSS-Safe Embeddable SDK**:
  - `/sdk/noirwave.js` never uses `innerHTML` with dynamic data — all text nodes use `textContent`, accent colors are validated against `^#[0-9a-fA-F]{6}$`, and styling is isolated inside a Shadow DOM root.

---

## 8. Running, Testing & Hosting

### Local Development
```bash
npm install
npm run dev
# Runs Express + Vite middleware on http://localhost:3000
```

### Production Build & Start
```bash
npm run build
NODE_ENV=production npm start
```

### Running Unit Tests & Type Checking
```bash
npm run lint
npx tsx --test server/youtube.test.ts server/audioMirrors.test.ts server/providerDocs.test.ts src/utils/musicLogic.test.ts
```

### Hosting Compatibility
Because `ffmpeg-static` is bundled inside `dependencies`, NOIRWAVE runs cleanly with **zero system-level package installs** on:
- **Google Cloud Run** (fastest wakeups & `ffmpeg` performance; 1-click Publish)
- **Hugging Face Spaces (Docker)** (2 vCPU / 16 GB RAM free tier)
- **Render**, **Koyeb**, **Railway**, or any standard Node.js 20+ VPS
