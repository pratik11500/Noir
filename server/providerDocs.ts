export function sanitizePublicOrigin(rawOrigin: string): string {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'http://localhost:3000';
    }
    return parsed.origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function buildLlmsTxt(rawOrigin: string): string {
  const origin = sanitizePublicOrigin(rawOrigin);
  return `# NOIRWAVE Audio Download API & Embeddable Widget

> Turn any website with YouTube embeds into a resilient multi-source audio & video downloader with live falling-text animations and transparent service fallback tracing.

## Base URL
${origin}

## Machine-Readable Resources
- Quick LLM Spec: ${origin}/llms.txt
- Full LLM Integration Guide: ${origin}/llms-full.txt
- OpenAPI 3.1 Schema: ${origin}/openapi.json
- Embeddable Drop-In JS SDK: ${origin}/sdk/noirwave.js
- Interactive Docs UI: ${origin}/docs
- Live 3rd-Party Demo & Configurator: ${origin}/demo

## 1-Minute Drop-In Integration (For Websites Playing YouTube Embeds)
Add these two script tags to any HTML page or React app that renders YouTube \`<iframe>\` embeds:

\`\`\`html
<script src="${origin}/sdk/noirwave.js"></script>
<script>
  Noirwave.init({
    apiBase: "${origin}",
    accent: "#FF4D00",
    animation: "falling-text", // "falling-text" | "kinetic-rain" | "minimal-slide"
    format: "mp3",             // "mp3" | "m4a" | "webm" | "mp4"
    bitrate: "192",            // "128" | "192" | "256" | "320"
    showServiceTrace: true,
    autoAttachYouTube: true    // Automatically attaches a Download bar below every YouTube iframe
  });
</script>
\`\`\`

Programmatic trigger from your own play/download button:
\`\`\`js
Noirwave.download({
  videoId: "a5uQMwRMHcs",      // 11-char YouTube ID or full YouTube URL
  title: "Daft Punk - Instant Crush",
  artist: "Daft Punk",
  format: "mp3",
  bitrate: "192"
});
\`\`\`

## REST & SSE Endpoints (CORS Enabled: Access-Control-Allow-Origin: *)
- \`GET /api/v1/status\` — Health check, active fallback engines, supported formats.
- \`GET /api/v1/search?q=<query_or_youtube_url>\` — Search YouTube tracks or resolve a pasted YouTube URL.
- \`GET /api/v1/video?v=<videoId_or_url>\` — Lookup clean track metadata (title, artist, duration, thumbnail).
- \`GET /api/v1/prepare?v=<videoId>&format=mp3&bitrate=192&title=...&artist=...\` — Server-Sent Events (SSE) stream emitting real-time \`start\`, \`trying\`, \`attempt\`, \`packaging\`, \`ready\`, and \`failed\` events as each fallback engine runs.
- \`GET /api/v1/file/:token\` — Download the verified, ffmpeg-packaged file prepared by \`/api/v1/prepare\` (single-use 64-hex token, 5-minute TTL).
- \`GET /api/v1/download?v=<videoId>&format=mp3&bitrate=192&title=...&artist=...\` — Direct one-shot binary download (alias of \`GET /api/download\`).

## Automatic 7-Step Fallback Order
Audio (\`mp3\`, \`m4a\`, \`webm\`):
1. YouTube (direct multi-client Innertube stream)
2. YouTube (yt-dlp) (standalone yt-dlp engine with Node JS challenge solver & optional server-side \`YT_COOKIES\`)
3. JioSaavn (320 kbps studio AAC/M4A)
4. SoundCloud (progressive MP3/AAC & HLS)
5. Audius (decentralized direct MP3 stream)
6. Dailymotion (HLS audio stream)
7. Internet Archive (archived MP3/M4A/OGG/FLAC)

Video (\`mp4\`):
1. YouTube direct MP4
2. YouTube (yt-dlp) adaptive MP4 + M4A merge
3. Dailymotion HLS video + audio remuxed to fast-start MP4

## Response Headers (Exposed via Access-Control-Expose-Headers)
- \`X-Download-Source\`: Winning service name (\`YouTube\`, \`YouTube (yt-dlp)\`, \`JioSaavn\`, \`SoundCloud\`, \`Audius\`, \`Dailymotion\`, \`Internet Archive\`)
- \`X-Download-Engine\`: Detailed encoder/pipeline identifier (e.g. \`yt-dlp+mp3-192k\`, \`JioSaavn-320k+mp3-192k\`)
- \`X-Download-Trace\`: URL-encoded JSON array of \`{ service, status: "success" | "failed", detail }\`
`;
}

export function buildLlmsFullTxt(rawOrigin: string): string {
  const origin = sanitizePublicOrigin(rawOrigin);
  return `${buildLlmsTxt(origin)}

## Detailed SSE Event Contract (\`GET ${origin}/api/v1/prepare\`)
Connect with standard browser \`EventSource\`:
\`\`\`js
const params = new URLSearchParams({
  v: "a5uQMwRMHcs",
  format: "mp3",
  bitrate: "192",
  title: "Daft Punk - Instant Crush",
  artist: "Daft Punk"
});
const es = new EventSource("${origin}/api/v1/prepare?" + params.toString());

es.addEventListener("trying", (e) => {
  const { service, message } = JSON.parse(e.data);
  console.log("Checking", service, message);
});

es.addEventListener("attempt", (e) => {
  const { service, status, detail } = JSON.parse(e.data);
  console.log(status === "success" ? "OK" : "FAILED", service, detail);
});

es.addEventListener("packaging", (e) => {
  const { service, message } = JSON.parse(e.data);
  console.log("Packaging from", service, message);
});

es.addEventListener("ready", (e) => {
  const payload = JSON.parse(e.data);
  // payload: { token, filename, sizeBytes, contentType, sourceService, engine, attempts, downloadUrl }
  es.close();
  window.location.href = "${origin}" + payload.downloadUrl;
});

es.addEventListener("failed", (e) => {
  const { error, attempts } = JSON.parse(e.data);
  es.close();
  console.error("Download failed:", error, attempts);
});
\`\`\`

## Declarative HTML Data Attributes (Zero JavaScript Required)
Once \`Noirwave.init()\` is called, any button or element with \`data-noirwave-video\` triggers the falling-text download overlay automatically:
\`\`\`html
<button
  data-noirwave-video="a5uQMwRMHcs"
  data-noirwave-title="Daft Punk - Instant Crush"
  data-noirwave-artist="Daft Punk"
  data-noirwave-format="mp3"
  data-noirwave-bitrate="192"
>
  Download MP3
</button>
\`\`\`

## React / Next.js Integration Example
\`\`\`tsx
import { useEffect } from "react";

declare global {
  interface Window {
    Noirwave?: {
      init: (config: Record<string, unknown>) => void;
      download: (opts: { videoId: string; title?: string; artist?: string; format?: string; bitrate?: string }) => void;
    };
  }
}

export function YouTubeSongCard({ videoId, title, artist }: { videoId: string; title: string; artist: string }) {
  useEffect(() => {
    if (document.getElementById("noirwave-sdk")) return;
    const script = document.createElement("script");
    script.id = "noirwave-sdk";
    script.src = "${origin}/sdk/noirwave.js";
    script.onload = () => {
      window.Noirwave?.init({
        apiBase: "${origin}",
        accent: "#FF4D00",
        animation: "falling-text",
        format: "mp3",
        bitrate: "192",
        showServiceTrace: true,
        autoAttachYouTube: false
      });
    };
    document.head.appendChild(script);
  }, []);

  return (
    <div>
      <iframe
        src={\`https://www.youtube.com/embed/\${videoId}\`}
        width="560"
        height="315"
        allow="autoplay; encrypted-media"
        allowFullScreen
      />
      <button onClick={() => window.Noirwave?.download({ videoId, title, artist, format: "mp3", bitrate: "192" })}>
        Download MP3
      </button>
    </div>
  );
}
\`\`\`

## cURL Example (Server-to-Server / CLI)
\`\`\`bash
curl -fL -D - \\
  "${origin}/api/v1/download?v=OpLD97fG9Hw&format=mp3&bitrate=192&title=Soni+Soni" \\
  -o "Soni Soni.mp3"
\`\`\`

## SDK Configuration Schema (\`Noirwave.init(config)\`)
| Option | Type | Default | Description |
| --- | --- | --- | --- |
| apiBase | string | script origin | Base URL of your hosted NOIRWAVE server |
| accent | string (hex) | "#FF4D00" | Accent color for animations, progress bar, and buttons |
| animation | "falling-text" \\| "kinetic-rain" \\| "minimal-slide" | "falling-text" | Overlay animation style shown while preparing & downloading |
| format | "mp3" \\| "m4a" \\| "webm" \\| "mp4" | "mp3" | Default output container |
| bitrate | "128" \\| "192" \\| "256" \\| "320" | "192" | MP3 target bitrate in kbps |
| showServiceTrace | boolean | true | Display every failed fallback and winning service |
| autoAttachYouTube | boolean | true | Automatically detect YouTube iframes on the page and attach a Download button below them |
| buttonLabel | string | "Download Audio" | Label shown on auto-attached YouTube embed buttons |
`;
}

export function buildOpenApiSpec(rawOrigin: string) {
  const origin = sanitizePublicOrigin(rawOrigin);
  return {
    openapi: '3.1.0',
    info: {
      title: 'NOIRWAVE Music Download & Embed Provider API',
      version: '1.1.0',
      description:
        'Multi-source YouTube audio & video download API with 7 automatic fallback steps (YouTube Innertube, YouTube yt-dlp, JioSaavn, SoundCloud, Audius, Dailymotion, Internet Archive), real-time SSE progress events, and a drop-in falling-text JavaScript SDK.',
    },
    servers: [{ url: origin, description: 'Active NOIRWAVE API Server' }],
    paths: {
      '/api/v1/status': {
        get: {
          summary: 'API status and supported engines',
          responses: {
            '200': {
              description: 'Operational status payload',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      service: { type: 'string' },
                      version: { type: 'string' },
                      ffmpeg: { type: 'string' },
                      ytDlp: { type: 'string' },
                      ytCookiesConfigured: { type: 'boolean' },
                      engines: { type: 'array', items: { type: 'string' } },
                      formats: { type: 'array', items: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/api/v1/search': {
        get: {
          summary: 'Search playable YouTube tracks or resolve a pasted YouTube URL',
          parameters: [
            {
              name: 'q',
              in: 'query',
              required: true,
              schema: { type: 'string' },
              description: 'Search query, YouTube URL, or 11-character video ID',
            },
          ],
          responses: {
            '200': { description: 'Array of matching tracks with IDs, titles, artists, durations, and thumbnails' },
          },
        },
      },
      '/api/v1/video': {
        get: {
          summary: 'Lookup metadata for a single YouTube video ID or URL',
          parameters: [
            {
              name: 'v',
              in: 'query',
              required: true,
              schema: { type: 'string' },
              description: '11-character YouTube video ID or full YouTube URL',
            },
          ],
          responses: {
            '200': { description: 'Track metadata object' },
          },
        },
      },
      '/api/v1/prepare': {
        get: {
          summary: 'Prepare a verified audio/video download with real-time Server-Sent Events (SSE)',
          description:
            'Streams start, trying, attempt, packaging, ready (with single-use download token), and failed events as each fallback service is evaluated.',
          parameters: [
            { name: 'v', in: 'query', required: true, schema: { type: 'string' }, description: 'YouTube video ID or URL' },
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['mp3', 'm4a', 'webm', 'mp4'], default: 'mp3' } },
            { name: 'bitrate', in: 'query', schema: { type: 'string', enum: ['128', '192', '256', '320'], default: '192' } },
            { name: 'title', in: 'query', schema: { type: 'string' } },
            { name: 'artist', in: 'query', schema: { type: 'string' } },
            { name: 'dur', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            '200': {
              description: 'text/event-stream emitting live fallback progress and a ready download URL',
              content: { 'text/event-stream': { schema: { type: 'string' } } },
            },
          },
        },
      },
      '/api/v1/file/{token}': {
        get: {
          summary: 'Download a verified media file produced by /api/v1/prepare',
          parameters: [
            { name: 'token', in: 'path', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
          ],
          responses: {
            '200': {
              description: 'Verified audio or video binary stream',
              headers: {
                'X-Download-Source': { schema: { type: 'string' }, description: 'Winning service name' },
                'X-Download-Engine': { schema: { type: 'string' }, description: 'Source + encoder pipeline' },
                'X-Download-Trace': { schema: { type: 'string' }, description: 'URL-encoded JSON attempt trail' },
              },
            },
            '404': { description: 'Token expired or already consumed' },
          },
        },
      },
      '/api/v1/download': {
        get: {
          summary: 'One-shot direct audio/video download with automatic 7-step fallback',
          parameters: [
            { name: 'v', in: 'query', required: true, schema: { type: 'string' }, description: 'YouTube video ID or URL' },
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['mp3', 'm4a', 'webm', 'mp4'], default: 'mp3' } },
            { name: 'bitrate', in: 'query', schema: { type: 'string', enum: ['128', '192', '256', '320'], default: '192' } },
            { name: 'title', in: 'query', schema: { type: 'string' } },
            { name: 'artist', in: 'query', schema: { type: 'string' } },
            { name: 'dur', in: 'query', schema: { type: 'integer' } },
          ],
          responses: {
            '200': { description: 'Verified MP3, M4A, WebM Opus, or MP4 binary stream' },
            '502': { description: 'JSON error with per-service attempts trace' },
          },
        },
      },
      '/sdk/noirwave.js': {
        get: {
          summary: 'Drop-in zero-dependency JavaScript SDK with Shadow DOM falling-text download animation',
          responses: {
            '200': { content: { 'application/javascript': { schema: { type: 'string' } } } },
          },
        },
      },
    },
  };
}

export function buildClientSdkScript(rawOrigin: string): string {
  const defaultOrigin = sanitizePublicOrigin(rawOrigin);
  return `/* NOIRWAVE Embeddable Music Download SDK v1.0.0 — ${defaultOrigin}/llms.txt */
(function (global) {
  "use strict";

  var DEFAULT_ORIGIN = ${JSON.stringify(defaultOrigin)};
  var HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  var YT_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
  var VALID_FORMATS = { mp3: true, m4a: true, webm: true, mp4: true };
  var VALID_BITRATES = { "128": true, "192": true, "256": true, "320": true };
  var VALID_ANIMATIONS = { "falling-text": true, "kinetic-rain": true, "minimal-slide": true };

  function detectScriptOrigin() {
    try {
      var cur = document.currentScript;
      if (cur && cur.src) {
        return new URL(cur.src).origin;
      }
    } catch (_) {}
    return DEFAULT_ORIGIN;
  }

  function sanitizeHex(color, fallback) {
    return typeof color === "string" && HEX_COLOR_RE.test(color.trim()) ? color.trim() : fallback;
  }

  function sanitizeOrigin(url, fallback) {
    try {
      var parsed = new URL(String(url || ""));
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch (_) {}
    return fallback;
  }

  function extractYouTubeId(input) {
    var trimmed = String(input || "").trim();
    if (YT_ID_RE.test(trimmed)) return trimmed;
    try {
      var normalized = /^https?:\\/\\//i.test(trimmed) ? trimmed : "https://" + trimmed;
      var u = new URL(normalized);
      var host = u.hostname.toLowerCase().replace(/^www\\./, "");
      if (host === "youtu.be") {
        var seg = u.pathname.split("/").filter(Boolean)[0] || "";
        return YT_ID_RE.test(seg) ? seg : null;
      }
      if (
        host === "youtube.com" ||
        host === "m.youtube.com" ||
        host === "music.youtube.com" ||
        host === "youtube-nocookie.com"
      ) {
        var qv = u.searchParams.get("v");
        if (qv && YT_ID_RE.test(qv)) return qv;
        var parts = u.pathname.split("/").filter(Boolean);
        if (parts.length >= 2 && ["embed", "shorts", "live", "v"].indexOf(parts[0]) !== -1) {
          return YT_ID_RE.test(parts[1]) ? parts[1] : null;
        }
      }
    } catch (_) {}
    return null;
  }

  function formatBytes(bytes) {
    var n = Number(bytes || 0);
    if (!isFinite(n) || n <= 0) return "0 B";
    var units = ["B", "KB", "MB", "GB"];
    var idx = 0;
    while (n >= 1024 && idx < units.length - 1) {
      n /= 1024;
      idx += 1;
    }
    return idx === 0 ? Math.round(n) + " B" : n.toFixed(n >= 100 ? 0 : 1) + " " + units[idx];
  }

  var state = {
    config: {
      apiBase: detectScriptOrigin(),
      accent: "#FF4D00",
      animation: "falling-text",
      format: "mp3",
      bitrate: "192",
      showServiceTrace: true,
      autoAttachYouTube: true,
      buttonLabel: "Download Audio"
    },
    hostEl: null,
    shadow: null,
    activeSource: null,
    previewTimers: [],
    observer: null,
    attachedBars: [],
    clickHandlerBound: false
  };

  function clearPreviewTimers() {
    while (state.previewTimers.length) {
      clearTimeout(state.previewTimers.pop());
    }
  }

  function closeActiveStream() {
    clearPreviewTimers();
    if (state.activeSource) {
      try { state.activeSource.close(); } catch (_) {}
      state.activeSource = null;
    }
  }

  function getContrastInk(hex) {
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    var luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.62 ? "#000000" : "#FFFFFF";
  }

  function buildOverlayStyles(accent, animMode) {
    var ink = getContrastInk(accent);
    return [
      ":host { all: initial; position: fixed; inset: 0; z-index: 2147483646; font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif; color: #F4F2EC; }",
      "* { box-sizing: border-box; }",
      "@keyframes nwFadeIn { from { opacity: 0; } to { opacity: 1; } }",
      "@keyframes nwDropCard { from { opacity: 0; transform: translateY(-28px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }",
      "@keyframes nwLetterFall { 0% { opacity: 0; transform: translateY(-42px) rotate(-6deg); filter: blur(4px); } 70% { opacity: 1; transform: translateY(3px) rotate(1deg); filter: blur(0); } 100% { opacity: 1; transform: translateY(0) rotate(0); filter: blur(0); } }",
      "@keyframes nwSlideIn { from { opacity: 0; transform: translateY(-14px); } to { opacity: 1; transform: translateY(0); } }",
      "@keyframes nwRainFall { 0% { transform: translateY(-120%); opacity: 0; } 12% { opacity: 0.42; } 85% { opacity: 0.28; } 100% { transform: translateY(115vh); opacity: 0; } }",
      "@keyframes nwEqPulse { 0%, 100% { transform: scaleY(0.28); } 50% { transform: scaleY(1); } }",
      "@keyframes nwProgressIndet { 0% { transform: translateX(-60%); } 100% { transform: translateX(180%); } }",
      ".nw-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, 0.88); backdrop-filter: blur(10px); display: flex; align-items: center; justify-content: center; padding: 20px; animation: nwFadeIn 180ms ease-out; overflow: hidden; }",
      ".nw-rain-layer { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }",
      ".nw-rain-col { position: absolute; top: -40px; font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; writing-mode: vertical-rl; color: rgba(255,255,255,0.16); white-space: nowrap; animation-name: nwRainFall; animation-timing-function: linear; animation-iteration-count: infinite; }",
      ".nw-rain-col.accent { color: " + accent + "; opacity: 0.3; }",
      ".nw-panel { position: relative; z-index: 2; width: 100%; max-width: 540px; background: #090908; border: 1px solid #242420; border-radius: 14px; padding: 24px; box-shadow: 0 28px 90px rgba(0, 0, 0, 0.85); animation: nwDropCard 260ms cubic-bezier(0.22, 1, 0.36, 1); }",
      ".nw-top { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; }",
      ".nw-brand { font-size: 11px; font-weight: 700; letter-spacing: 0.2em; text-transform: uppercase; color: " + accent + "; display: flex; align-items: center; gap: 8px; }",
      ".nw-eq { display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; }",
      ".nw-eq span { width: 2.5px; height: 12px; background: " + accent + "; border-radius: 2px; transform-origin: bottom; animation: nwEqPulse 0.75s ease-in-out infinite; }",
      ".nw-eq span:nth-child(2) { animation-delay: 0.15s; }",
      ".nw-eq span:nth-child(3) { animation-delay: 0.3s; }",
      ".nw-eq.done span { animation: none; transform: scaleY(0.5); background: #4ADE80; }",
      ".nw-close { background: #141412; border: 1px solid #262622; color: #A8A8A2; border-radius: 6px; width: 30px; height: 30px; cursor: pointer; font-size: 15px; line-height: 1; display: inline-flex; align-items: center; justify-content: center; }",
      ".nw-close:hover { color: #F4F2EC; border-color: #3E3E39; }",
      ".nw-headline { font-size: 26px; font-weight: 800; letter-spacing: -0.02em; line-height: 1.15; margin: 0 0 8px 0; min-height: 32px; color: #F4F2EC; display: flex; flex-wrap: wrap; }",
      ".nw-letter { display: inline-block; " + (animMode === "minimal-slide" ? "animation: nwSlideIn 260ms ease-out both;" : "animation: nwLetterFall 460ms cubic-bezier(0.22, 1, 0.36, 1) both;") + " }",
      ".nw-space { width: 0.32em; display: inline-block; }",
      ".nw-track { font-size: 13px; color: #B8B6AF; margin: 0 0 16px 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
      ".nw-bar-track { height: 5px; width: 100%; background: #171715; border-radius: 999px; overflow: hidden; margin-bottom: 16px; position: relative; }",
      ".nw-bar-fill { height: 100%; background: " + accent + "; border-radius: 999px; transition: width 260ms ease, background 200ms ease; width: 22%; }",
      ".nw-bar-fill.indet { width: 42%; animation: nwProgressIndet 1.2s ease-in-out infinite; }",
      ".nw-bar-fill.ok { width: 100%; background: #4ADE80; animation: none; }",
      ".nw-bar-fill.err { width: 100%; background: #F87171; animation: none; }",
      ".nw-feed { display: flex; flex-direction: column; gap: 7px; max-height: 210px; overflow-y: auto; padding-right: 4px; margin-bottom: 18px; }",
      ".nw-step { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11.5px; line-height: 1.45; padding: 8px 10px; border-radius: 7px; background: #11110F; border: 1px solid #1E1E1B; display: flex; align-items: baseline; gap: 8px; animation: nwSlideIn 260ms cubic-bezier(0.22, 1, 0.36, 1) both; }",
      ".nw-step.trying { color: #C9C7C0; border-color: #2A2A25; }",
      ".nw-step.success { color: #4ADE80; border-color: rgba(74, 222, 128, 0.35); background: rgba(74, 222, 128, 0.06); }",
      ".nw-step.failed { color: #FCA5A5; border-color: rgba(248, 113, 113, 0.25); background: rgba(248, 113, 113, 0.04); }",
      ".nw-step-svc { font-weight: 700; color: #F4F2EC; white-space: nowrap; }",
      ".nw-step-msg { color: inherit; word-break: break-word; }",
      ".nw-actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; border-top: 1px solid #1C1C19; padding-top: 14px; }",
      ".nw-meta { font-family: 'JetBrains Mono', ui-monospace, monospace; font-size: 11px; color: #8E8E89; }",
      ".nw-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 9px 15px; border-radius: 7px; font-size: 12.5px; font-weight: 700; cursor: pointer; border: none; background: " + accent + "; color: " + ink + "; text-decoration: none; }",
      ".nw-btn:hover { filter: brightness(1.08); }",
      ".nw-btn.ghost { background: #161614; color: #D4D2CC; border: 1px solid #2A2A26; }",
      ".nw-btn.ghost:hover { color: #F4F2EC; border-color: #40403A; }",
      "@media (prefers-reduced-motion: reduce) { .nw-letter, .nw-rain-col, .nw-eq span, .nw-bar-fill.indet { animation: none !important; } }"
    ].join("\\n");
  }

  function renderFallingHeadline(el, text) {
    while (el.firstChild) el.removeChild(el.firstChild);
    var chars = String(text || "").split("");
    for (var i = 0; i < chars.length; i += 1) {
      var ch = chars[i];
      var span = document.createElement("span");
      if (ch === " ") {
        span.className = "nw-space";
        span.textContent = "\\u00A0";
      } else {
        span.className = "nw-letter";
        span.textContent = ch;
        span.style.animationDelay = Math.min(i * 26, 420) + "ms";
      }
      el.appendChild(span);
    }
  }

  function populateRain(layer, animMode, formatLabel) {
    while (layer.firstChild) layer.removeChild(layer.firstChild);
    if (animMode === "minimal-slide") return;
    var tokens = [
      "NOIRWAVE API",
      "YOUTUBE STREAM",
      "YT-DLP ENGINE",
      "JIOSAAVN 320K",
      "SOUNDCLOUD HLS",
      "AUDIUS MP3",
      "DAILYMOTION",
      "ARCHIVE AUDIO",
      formatLabel.toUpperCase(),
      "44.1KHZ ID3V2",
      "FALLBACK ENGINE"
    ];
    var count = animMode === "kinetic-rain" ? 16 : 9;
    for (var i = 0; i < count; i += 1) {
      var col = document.createElement("div");
      col.className = "nw-rain-col" + (i % 3 === 0 ? " accent" : "");
      col.textContent = tokens[i % tokens.length] + "   ·   " + tokens[(i + 3) % tokens.length];
      col.style.left = Math.round(((i + 0.5) / count) * 96) + "%";
      col.style.animationDuration = (5.5 + (i % 5) * 1.4) + "s";
      col.style.animationDelay = "-" + ((i * 0.9) % 5).toFixed(1) + "s";
      layer.appendChild(col);
    }
  }

  function appendStep(feedEl, kind, service, message) {
    var row = document.createElement("div");
    row.className = "nw-step " + kind;

    var icon = document.createElement("span");
    icon.textContent = kind === "success" ? "✓" : kind === "failed" ? "✕" : "↓";

    var svc = document.createElement("span");
    svc.className = "nw-step-svc";
    svc.textContent = service;

    var msg = document.createElement("span");
    msg.className = "nw-step-msg";
    msg.textContent = message;

    row.appendChild(icon);
    row.appendChild(svc);
    row.appendChild(msg);
    feedEl.appendChild(row);
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  function openOverlay(options) {
    closeActiveStream();
    if (state.hostEl && state.hostEl.parentNode) {
      state.hostEl.parentNode.removeChild(state.hostEl);
    }

    var accent = sanitizeHex(options.accent, state.config.accent);
    var animMode = VALID_ANIMATIONS[options.animation] ? options.animation : state.config.animation;
    var format = VALID_FORMATS[options.format] ? options.format : state.config.format;
    var bitrate = VALID_BITRATES[String(options.bitrate)] ? String(options.bitrate) : state.config.bitrate;
    var formatLabel = format === "mp3" ? "MP3 " + bitrate + "k" : format.toUpperCase();

    var host = document.createElement("div");
    host.setAttribute("data-noirwave-overlay", "true");
    var shadow = host.attachShadow({ mode: "open" });

    var styleEl = document.createElement("style");
    styleEl.textContent = buildOverlayStyles(accent, animMode);
    shadow.appendChild(styleEl);

    var backdrop = document.createElement("div");
    backdrop.className = "nw-backdrop";

    var rainLayer = document.createElement("div");
    rainLayer.className = "nw-rain-layer";
    populateRain(rainLayer, animMode, formatLabel);
    backdrop.appendChild(rainLayer);

    var panel = document.createElement("div");
    panel.className = "nw-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "NOIRWAVE Audio Downloader");

    var top = document.createElement("div");
    top.className = "nw-top";

    var brand = document.createElement("div");
    brand.className = "nw-brand";
    var eq = document.createElement("span");
    eq.className = "nw-eq";
    for (var b = 0; b < 3; b += 1) eq.appendChild(document.createElement("span"));
    var brandText = document.createElement("span");
    brandText.textContent = "NOIRWAVE API · " + formatLabel;
    brand.appendChild(eq);
    brand.appendChild(brandText);

    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "nw-close";
    closeBtn.setAttribute("aria-label", "Close download overlay");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", function () {
      closeActiveStream();
      if (host.parentNode) host.parentNode.removeChild(host);
    });

    top.appendChild(brand);
    top.appendChild(closeBtn);
    panel.appendChild(top);

    var headline = document.createElement("h2");
    headline.className = "nw-headline";
    renderFallingHeadline(headline, "RESOLVING AUDIO");
    panel.appendChild(headline);

    var trackLine = document.createElement("p");
    trackLine.className = "nw-track";
    trackLine.textContent = options.title || ("YouTube Track · " + (options.videoId || ""));
    panel.appendChild(trackLine);

    var barTrack = document.createElement("div");
    barTrack.className = "nw-bar-track";
    var barFill = document.createElement("div");
    barFill.className = "nw-bar-fill indet";
    barTrack.appendChild(barFill);
    panel.appendChild(barTrack);

    var feed = document.createElement("div");
    feed.className = "nw-feed";
    panel.appendChild(feed);

    var actions = document.createElement("div");
    actions.className = "nw-actions";
    var meta = document.createElement("span");
    meta.className = "nw-meta";
    meta.textContent = "Live multi-service fallback active";
    var btnGroup = document.createElement("div");
    btnGroup.style.display = "flex";
    btnGroup.style.gap = "8px";
    actions.appendChild(meta);
    actions.appendChild(btnGroup);
    panel.appendChild(actions);

    backdrop.appendChild(panel);
    backdrop.addEventListener("click", function (ev) {
      if (ev.target === backdrop) {
        closeActiveStream();
        if (host.parentNode) host.parentNode.removeChild(host);
      }
    });

    shadow.appendChild(backdrop);
    document.body.appendChild(host);
    state.hostEl = host;
    state.shadow = shadow;

    return {
      host: host,
      eq: eq,
      headline: headline,
      trackLine: trackLine,
      barFill: barFill,
      feed: feed,
      meta: meta,
      btnGroup: btnGroup,
      format: format,
      bitrate: bitrate,
      formatLabel: formatLabel,
      showTrace: options.showServiceTrace !== undefined ? Boolean(options.showServiceTrace) : state.config.showServiceTrace
    };
  }

  function triggerFileDownload(url, filename) {
    var a = document.createElement("a");
    a.href = url;
    a.download = filename || "track.mp3";
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  function startDownload(opts) {
    var options = opts || {};
    var videoId = extractYouTubeId(options.videoId || options.url || "");
    if (!videoId) {
      var errUi = openOverlay({
        title: "Invalid YouTube ID or URL",
        accent: options.accent,
        animation: options.animation
      });
      renderFallingHeadline(errUi.headline, "INVALID LINK");
      errUi.barFill.className = "nw-bar-fill err";
      errUi.eq.className = "nw-eq done";
      appendStep(errUi.feed, "failed", "Input", "Pass a valid 11-character YouTube videoId or YouTube URL.");
      return;
    }

    var ui = openOverlay({
      videoId: videoId,
      title: options.title || ("YouTube · " + videoId),
      accent: options.accent,
      animation: options.animation,
      format: options.format,
      bitrate: options.bitrate,
      showServiceTrace: options.showServiceTrace
    });

    var apiBase = sanitizeOrigin(options.apiBase || state.config.apiBase, DEFAULT_ORIGIN);
    var qs = new URLSearchParams({
      v: videoId,
      format: ui.format,
      bitrate: ui.bitrate
    });
    if (options.title) qs.set("title", String(options.title).slice(0, 120));
    if (options.artist) qs.set("artist", String(options.artist).slice(0, 80));
    if (options.durationSeconds) qs.set("dur", String(options.durationSeconds));

    var sseUrl = apiBase + "/api/v1/prepare?" + qs.toString();
    var es = new EventSource(sseUrl);
    state.activeSource = es;

    es.addEventListener("start", function (ev) {
      try {
        var data = JSON.parse(ev.data);
        if (data.title) {
          ui.trackLine.textContent = data.artist ? data.title + " — " + data.artist : data.title;
        }
      } catch (_) {}
    });

    es.addEventListener("trying", function (ev) {
      try {
        var data = JSON.parse(ev.data);
        renderFallingHeadline(ui.headline, "CHECKING " + String(data.service || "SOURCE").toUpperCase());
        if (ui.showTrace) {
          appendStep(ui.feed, "trying", data.service || "Engine", data.message || "Checking stream...");
        }
        ui.meta.textContent = "Active: " + (data.service || "Resolving");
      } catch (_) {}
    });

    es.addEventListener("attempt", function (ev) {
      try {
        var data = JSON.parse(ev.data);
        if (ui.showTrace) {
          appendStep(
            ui.feed,
            data.status === "success" ? "success" : "failed",
            data.service || "Engine",
            data.status === "success" ? data.detail : "Failed: " + data.detail
          );
        }
        if (data.status === "success") {
          renderFallingHeadline(ui.headline, "MATCHED " + String(data.service || "").toUpperCase());
        }
      } catch (_) {}
    });

    es.addEventListener("packaging", function (ev) {
      try {
        var data = JSON.parse(ev.data);
        renderFallingHeadline(ui.headline, "PACKAGING " + ui.format.toUpperCase());
        appendStep(ui.feed, "trying", data.service || "FFmpeg", data.message || "Encoding clean audio file...");
        ui.meta.textContent = "Packaging verified " + ui.formatLabel + "...";
      } catch (_) {}
    });

    es.addEventListener("ready", function (ev) {
      closeActiveStream();
      try {
        var data = JSON.parse(ev.data);
        var fileUrl = apiBase + data.downloadUrl;
        renderFallingHeadline(ui.headline, "DOWNLOAD READY");
        ui.barFill.className = "nw-bar-fill ok";
        ui.eq.className = "nw-eq done";
        ui.meta.textContent =
          "Saved " +
          ui.formatLabel +
          " · " +
          formatBytes(data.sizeBytes) +
          (data.sourceService ? " · from " + data.sourceService : "");

        while (ui.btnGroup.firstChild) ui.btnGroup.removeChild(ui.btnGroup.firstChild);
        var dlLink = document.createElement("a");
        dlLink.className = "nw-btn";
        dlLink.href = fileUrl;
        dlLink.download = data.filename || ("track." + ui.format);
        dlLink.textContent = "Save File Again";
        ui.btnGroup.appendChild(dlLink);

        triggerFileDownload(fileUrl, data.filename);

        if (typeof options.onComplete === "function") {
          options.onComplete(data);
        }
      } catch (_) {}
    });

    es.addEventListener("failed", function (ev) {
      closeActiveStream();
      var message = "All automatic fallback sources failed for this track.";
      try {
        var data = JSON.parse(ev.data);
        if (data.error) message = data.error;
      } catch (_) {}
      renderFallingHeadline(ui.headline, "FALLBACK EXHAUSTED");
      ui.barFill.className = "nw-bar-fill err";
      ui.eq.className = "nw-eq done";
      appendStep(ui.feed, "failed", "Error", message);
      ui.meta.textContent = "Try another format or use Live Capture on NOIRWAVE";
      if (typeof options.onError === "function") {
        options.onError(new Error(message));
      }
    });

    es.onerror = function () {
      if (state.activeSource !== es) return;
      closeActiveStream();
      renderFallingHeadline(ui.headline, "CONNECTION LOST");
      ui.barFill.className = "nw-bar-fill err";
      ui.eq.className = "nw-eq done";
      appendStep(ui.feed, "failed", "Network", "Could not reach " + apiBase + "/api/v1/prepare");
      ui.meta.textContent = "Check API server availability";
    };
  }

  function previewAnimation(opts) {
    var options = opts || {};
    var ui = openOverlay({
      videoId: options.videoId || "a5uQMwRMHcs",
      title: options.title || "Daft Punk - Instant Crush (Official Video)",
      accent: options.accent,
      animation: options.animation,
      format: options.format,
      bitrate: options.bitrate,
      showServiceTrace: options.showServiceTrace
    });

    var timeline = [
      { delay: 200, fn: function () { renderFallingHeadline(ui.headline, "CHECKING YOUTUBE"); appendStep(ui.feed, "trying", "YouTube", "Connecting to direct stream..."); } },
      { delay: 750, fn: function () { appendStep(ui.feed, "failed", "YouTube", "Failed: Bot-gated on server"); } },
      { delay: 1100, fn: function () { renderFallingHeadline(ui.headline, "CHECKING YT-DLP"); appendStep(ui.feed, "trying", "YouTube (yt-dlp)", "Trying YouTube via yt-dlp engine..."); } },
      { delay: 1700, fn: function () { appendStep(ui.feed, "failed", "YouTube (yt-dlp)", "Failed: Bot-gated on server (add YT_COOKIES)"); } },
      { delay: 2050, fn: function () { renderFallingHeadline(ui.headline, "CHECKING JIOSAAVN"); appendStep(ui.feed, "trying", "JioSaavn", "Searching 320 kbps studio catalog..."); } },
      { delay: 2600, fn: function () { appendStep(ui.feed, "failed", "JioSaavn", "Failed: No matching studio track"); } },
      { delay: 2950, fn: function () { renderFallingHeadline(ui.headline, "MATCHED SOUNDCLOUD"); appendStep(ui.feed, "success", "SoundCloud", "HLS audio stream locked"); } },
      { delay: 3600, fn: function () { renderFallingHeadline(ui.headline, "PACKAGING " + ui.format.toUpperCase()); appendStep(ui.feed, "trying", "FFmpeg", "Writing ID3v2 tags & Xing header..."); } },
      { delay: 4300, fn: function () {
          renderFallingHeadline(ui.headline, "DOWNLOAD READY");
          ui.barFill.className = "nw-bar-fill ok";
          ui.eq.className = "nw-eq done";
          ui.meta.textContent = "Preview complete · 7.5 MB · from SoundCloud";
          var runReal = document.createElement("button");
          runReal.type = "button";
          runReal.className = "nw-btn";
          runReal.textContent = "Run Real Download";
          runReal.addEventListener("click", function () {
            startDownload(options);
          });
          ui.btnGroup.appendChild(runReal);
        }
      }
    ];

    for (var i = 0; i < timeline.length; i += 1) {
      state.previewTimers.push(setTimeout(timeline[i].fn, timeline[i].delay));
    }
  }

  function attachToYouTubeEmbeds(root) {
    var scope = root || document;
    var iframes = scope.querySelectorAll('iframe[src*="youtube.com/embed/"], iframe[src*="youtube-nocookie.com/embed/"]');
    for (var i = 0; i < iframes.length; i += 1) {
      var frame = iframes[i];
      if (frame.getAttribute("data-noirwave-attached") === "true") continue;
      if (frame.getAttribute("data-noirwave-ignore") === "true") continue;
      var vid = extractYouTubeId(frame.getAttribute("src") || "");
      if (!vid || !frame.parentNode) continue;

      frame.setAttribute("data-noirwave-attached", "true");
      var bar = document.createElement("div");
      bar.setAttribute("data-noirwave-bar", "true");
      bar.style.cssText =
        "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 12px;margin-top:8px;background:#0A0A09;border:1px solid #22221E;border-radius:8px;font-family:system-ui,-apple-system,sans-serif;color:#E6E4DE;font-size:12px;";

      var label = document.createElement("span");
      label.textContent = "Powered by NOIRWAVE · 7-Step Fallback";
      label.style.color = "#8E8E89";

      var btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = state.config.buttonLabel || "Download Audio";
      var accent = state.config.accent;
      btn.style.cssText =
        "padding:6px 12px;border-radius:6px;border:none;cursor:pointer;font-weight:700;font-size:12px;background:" +
        accent +
        ";color:" +
        getContrastInk(accent) +
        ";";

      (function (capturedId, capturedTitle) {
        btn.addEventListener("click", function () {
          startDownload({
            videoId: capturedId,
            title: capturedTitle || undefined
          });
        });
      })(vid, frame.getAttribute("title") || "");

      bar.appendChild(label);
      bar.appendChild(btn);
      frame.parentNode.insertBefore(bar, frame.nextSibling);
      state.attachedBars.push({ bar: bar, frame: frame });
    }
  }

  function detachYouTubeBars() {
    while (state.attachedBars.length) {
      var item = state.attachedBars.pop();
      if (item.bar && item.bar.parentNode) {
        item.bar.parentNode.removeChild(item.bar);
      }
      if (item.frame) {
        item.frame.removeAttribute("data-noirwave-attached");
      }
    }
  }

  function bindDelegatedButtons() {
    if (state.clickHandlerBound) return;
    state.clickHandlerBound = true;
    document.addEventListener("click", function (ev) {
      var target = ev.target && ev.target.closest ? ev.target.closest("[data-noirwave-video]") : null;
      if (!target) return;
      ev.preventDefault();
      startDownload({
        videoId: target.getAttribute("data-noirwave-video"),
        title: target.getAttribute("data-noirwave-title") || undefined,
        artist: target.getAttribute("data-noirwave-artist") || undefined,
        format: target.getAttribute("data-noirwave-format") || undefined,
        bitrate: target.getAttribute("data-noirwave-bitrate") || undefined
      });
    });
  }

  var Noirwave = {
    version: "1.0.0",
    init: function (userConfig) {
      var cfg = userConfig || {};
      state.config.apiBase = sanitizeOrigin(cfg.apiBase || state.config.apiBase, DEFAULT_ORIGIN);
      state.config.accent = sanitizeHex(cfg.accent, state.config.accent);
      if (VALID_ANIMATIONS[cfg.animation]) state.config.animation = cfg.animation;
      if (VALID_FORMATS[cfg.format]) state.config.format = cfg.format;
      if (VALID_BITRATES[String(cfg.bitrate)]) state.config.bitrate = String(cfg.bitrate);
      if (typeof cfg.showServiceTrace === "boolean") state.config.showServiceTrace = cfg.showServiceTrace;
      if (typeof cfg.autoAttachYouTube === "boolean") state.config.autoAttachYouTube = cfg.autoAttachYouTube;
      if (typeof cfg.buttonLabel === "string" && cfg.buttonLabel.trim()) {
        state.config.buttonLabel = cfg.buttonLabel.trim().slice(0, 40);
      }

      bindDelegatedButtons();
      detachYouTubeBars();
      if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
      }

      if (state.config.autoAttachYouTube) {
        var runAttach = function () { attachToYouTubeEmbeds(document); };
        if (document.readyState === "loading") {
          document.addEventListener("DOMContentLoaded", runAttach, { once: true });
        } else {
          runAttach();
        }
        if (typeof MutationObserver !== "undefined" && document.body) {
          state.observer = new MutationObserver(function () {
            attachToYouTubeEmbeds(document);
          });
          state.observer.observe(document.body, { childList: true, subtree: true });
        }
      }
      return Noirwave;
    },
    download: startDownload,
    previewAnimation: previewAnimation,
    attachToYouTubeEmbeds: function () { attachToYouTubeEmbeds(document); },
    destroy: function () {
      closeActiveStream();
      detachYouTubeBars();
      if (state.observer) {
        state.observer.disconnect();
        state.observer = null;
      }
      if (state.hostEl && state.hostEl.parentNode) {
        state.hostEl.parentNode.removeChild(state.hostEl);
      }
      state.hostEl = null;
    }
  };

  global.Noirwave = Noirwave;
})(typeof window !== "undefined" ? window : globalThis);
`;
}
