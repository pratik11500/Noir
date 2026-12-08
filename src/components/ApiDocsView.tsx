import { Check, Code2, Copy, ExternalLink, FileCode2, FileText, Play, Sparkles } from 'lucide-react';
import { useState } from 'react';

interface ApiDocsViewProps {
  onOpenDemo: () => void;
}

type CodeLang = 'html' | 'react' | 'sse' | 'curl';

export function ApiDocsView({ onOpenDemo }: ApiDocsViewProps) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-noirwave-host.run.app';
  const [activeLang, setActiveLang] = useState<CodeLang>('html');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((cur) => (cur === id ? null : cur));
    }, 1800);
  };

  const aiPrompt = `Integrate the NOIRWAVE Music Download API into my website that plays songs with YouTube embeds.
Read the machine-readable specification first:
- Quick Spec: ${origin}/llms.txt
- Full Reference: ${origin}/llms-full.txt
- OpenAPI 3.1 Schema: ${origin}/openapi.json
- Embeddable SDK: ${origin}/sdk/noirwave.js

Requirements:
1. Load ${origin}/sdk/noirwave.js and call Noirwave.init({ apiBase: "${origin}", accent: "#FF4D00", animation: "falling-text", format: "mp3", bitrate: "192", showServiceTrace: true, autoAttachYouTube: true }).
2. Attach download triggers to our YouTube song embeds using Noirwave.download({ videoId, title, artist, format: "mp3", bitrate: "192" }) so users get the live falling-text service-trace overlay and automatic 7-step fallback download.`;

  const codeSnippets: Record<CodeLang, { label: string; code: string }> = {
    html: {
      label: 'HTML / Vanilla JS',
      code: `<!-- 1. Load NOIRWAVE Embeddable Falling-Text SDK -->
<script src="${origin}/sdk/noirwave.js"></script>
<script>
  // 2. Configure once — automatically attaches to all YouTube embeds on your page
  Noirwave.init({
    apiBase: "${origin}",
    accent: "#FF4D00",
    animation: "falling-text", // "falling-text" | "kinetic-rain" | "minimal-slide"
    format: "mp3",             // "mp3" | "m4a" | "webm" | "mp4"
    bitrate: "192",            // "128" | "192" | "256" | "320"
    showServiceTrace: true,
    autoAttachYouTube: true
  });
</script>

<!-- Optional: Zero-JS declarative download button anywhere on your page -->
<button
  data-noirwave-video="a5uQMwRMHcs"
  data-noirwave-title="Daft Punk - Instant Crush"
  data-noirwave-artist="Daft Punk"
  data-noirwave-format="mp3"
>
  Download MP3
</button>`,
    },
    react: {
      label: 'React / Next.js',
      code: `import { useEffect } from "react";

export function EmbeddedTrack({ videoId, title, artist }: {
  videoId: string;
  title: string;
  artist: string;
}) {
  useEffect(() => {
    if (document.getElementById("noirwave-sdk")) return;
    const script = document.createElement("script");
    script.id = "noirwave-sdk";
    script.src = "${origin}/sdk/noirwave.js";
    script.onload = () => {
      (window as any).Noirwave?.init({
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
        title={title}
        allow="autoplay; encrypted-media"
        allowFullScreen
      />
      <button
        onClick={() =>
          (window as any).Noirwave?.download({ videoId, title, artist, format: "mp3", bitrate: "192" })
        }
      >
        Download MP3
      </button>
    </div>
  );
}`,
    },
    sse: {
      label: 'Live SSE Stream',
      code: `// Build your own custom UI while receiving real-time fallback progress events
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

es.addEventListener("ready", (e) => {
  const { downloadUrl, filename, sourceService, sizeBytes } = JSON.parse(e.data);
  es.close();
  console.log("Ready from", sourceService, sizeBytes, "bytes");
  window.location.href = "${origin}" + downloadUrl;
});`,
    },
    curl: {
      label: 'cURL / Direct',
      code: `# One-shot direct audio download (CORS enabled, returns X-Download-Source & X-Download-Trace)
curl -fL -D - \\
  "${origin}/api/v1/download?v=OpLD97fG9Hw&format=mp3&bitrate=192&title=Soni+Soni" \\
  -o "Soni Soni.mp3"

# Check API status & active fallback engines
curl "${origin}/api/v1/status"

# Fetch machine-readable AI spec or OpenAPI 3.1 schema
curl "${origin}/llms.txt"
curl "${origin}/openapi.json"`,
    },
  };

  const endpoints = [
    {
      method: 'GET',
      path: '/sdk/noirwave.js',
      purpose: 'Drop-in zero-dependency JS SDK with isolated Shadow DOM falling-text overlay and automatic YouTube iframe detection.',
      returns: 'application/javascript',
    },
    {
      method: 'GET',
      path: '/api/v1/prepare',
      purpose: 'Server-Sent Events (SSE) stream emitting live start, trying, attempt, packaging, ready, and failed events across all 7 fallback steps.',
      returns: 'text/event-stream',
    },
    {
      method: 'GET',
      path: '/api/v1/file/:token',
      purpose: 'Downloads the verified, ffmpeg-packaged MP3/M4A/WebM/MP4 file prepared by /api/v1/prepare (5-minute TTL token).',
      returns: 'audio/* or video/mp4',
    },
    {
      method: 'GET',
      path: '/api/v1/download',
      purpose: 'One-shot direct binary download with automatic 7-step fallback and X-Download-Source / X-Download-Trace headers.',
      returns: 'audio/* or video/mp4',
    },
    {
      method: 'GET',
      path: '/api/v1/search?q=',
      purpose: 'Search YouTube tracks or resolve a pasted YouTube URL into structured JSON track objects.',
      returns: 'application/json',
    },
    {
      method: 'GET',
      path: '/api/v1/video?v=',
      purpose: 'Lookup clean title, artist, duration, and thumbnail metadata for a single YouTube video ID or URL.',
      returns: 'application/json',
    },
    {
      method: 'GET',
      path: '/api/v1/status',
      purpose: 'Returns API health, version, FFmpeg & yt-dlp readiness, cookie status, active fallback engines, and doc URLs.',
      returns: 'application/json',
    },
  ];

  const engines = [
    { rank: '1A', name: 'YouTube', scope: 'Audio + Video', detail: 'Direct multi-client Innertube stream with 1 MB Range-chunked acceleration.' },
    { rank: '1B', name: 'YouTube (yt-dlp)', scope: 'Audio + Video', detail: 'Standalone official yt-dlp engine with Node JS challenge solving, bundled FFmpeg merging, and optional YT_COOKIES support.' },
    { rank: '02', name: 'JioSaavn', scope: 'Audio (320k)', detail: 'Studio 320 kbps AAC/M4A catalog with title & duration scoring.' },
    { rank: '03', name: 'SoundCloud', scope: 'Audio', detail: 'Progressive MP3/AAC and HLS audio streams for global & electronic tracks.' },
    { rank: '04', name: 'Audius', scope: 'Audio (MP3)', detail: 'Decentralized direct MP3 network for indie, hip-hop, remixes, and covers.' },
    { rank: '05', name: 'Dailymotion', scope: 'Audio + MP4 Video', detail: 'HLS audio extraction plus fast-start MP4 video+audio fallback.' },
    { rank: '06', name: 'Internet Archive', scope: 'Audio Archive', detail: 'Public audio library for classics, live sets, soundtracks, and rare uploads.' },
  ];

  return (
    <article
      aria-label="NOIRWAVE API Documentation"
      data-testid="api-docs-view"
      className="max-w-[1180px] mx-auto space-y-12 pb-16"
    >
      {/* Hero Header */}
      <header className="border-b border-[#1E1E1B] pb-8 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
        <div className="space-y-3 max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-[var(--accent)]">
            3rd-Party Download Provider · CORS Enabled · AI-Scannable
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#F4F2EC]">
            NOIRWAVE Music Download API &amp; Embed SDK
          </h1>
          <p className="text-sm sm:text-base text-[#A8A8A2] leading-relaxed">
            Plug this server into any external website that plays songs with YouTube embeds. Drop in one script tag to attach a live falling-text download overlay backed by 7 automatic fallback steps (including yt-dlp), or call our REST &amp; SSE endpoints directly.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => copyText('ai-prompt', aiPrompt)}
            data-testid="copy-ai-prompt-btn"
            className="h-10 px-4 rounded-md text-xs sm:text-sm font-semibold bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors inline-flex items-center gap-2 cursor-pointer"
          >
            {copiedId === 'ai-prompt' ? (
              <>
                <Check className="w-4 h-4" aria-hidden="true" />
                Copied AI Prompt
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                Copy AI Integration Prompt
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenDemo}
            className="h-10 px-4 rounded-md text-xs sm:text-sm font-medium border border-[#2B2B27] text-[#E6E4DE] hover:border-[var(--accent)] hover:text-white transition-colors inline-flex items-center gap-2 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            Open Live Demo
          </button>
        </div>
      </header>

      {/* AI-Scannable Machine-Readable Endpoints */}
      <section aria-labelledby="ai-endpoints-heading" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="ai-endpoints-heading" className="font-display text-xl font-semibold text-[#F4F2EC]">
            AI-Scannable Specifications
          </h2>
          <span className="font-mono text-xs text-[#8E8E89]">
            Point ChatGPT, Claude, Cursor, or any AI agent at these URLs
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {[
            {
              id: 'llms',
              title: '/llms.txt',
              desc: 'Concise Markdown spec built for instant AI agent scanning.',
              url: `${origin}/llms.txt`,
              icon: FileText,
            },
            {
              id: 'llms-full',
              title: '/llms-full.txt',
              desc: 'Complete integration guide with SDK options, SSE events & React code.',
              url: `${origin}/llms-full.txt`,
              icon: FileText,
            },
            {
              id: 'openapi',
              title: '/openapi.json',
              desc: 'Valid OpenAPI 3.1 JSON schema for automated tool & SDK generation.',
              url: `${origin}/openapi.json`,
              icon: FileCode2,
            },
            {
              id: 'sdk',
              title: '/sdk/noirwave.js',
              desc: 'Zero-dependency browser SDK with Shadow DOM falling-text animation.',
              url: `${origin}/sdk/noirwave.js`,
              icon: Code2,
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.id}
                className="bg-[#0B0B0A] border border-[#1E1E1B] rounded-lg p-4 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center gap-2 text-[#F4F2EC] font-mono text-sm font-semibold">
                    <Icon className="w-4 h-4 text-[var(--accent)] shrink-0" aria-hidden="true" />
                    <span>{item.title}</span>
                  </div>
                  <p className="text-xs text-[#9E9E98] mt-2 leading-relaxed">{item.desc}</p>
                </div>
                <div className="flex items-center gap-3 pt-2 border-t border-[#181816]">
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#E6E4DE] hover:text-[var(--accent)] transition-colors"
                  >
                    Open
                    <ExternalLink className="w-3 h-3" aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    onClick={() => copyText(item.id, item.url)}
                    className="inline-flex items-center gap-1 text-xs text-[#8E8E89] hover:text-[#F4F2EC] transition-colors cursor-pointer"
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="w-3 h-3 text-[#4ADE80]" aria-hidden="true" />
                        Copied URL
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" aria-hidden="true" />
                        Copy URL
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Quickstart Code Examples */}
      <section aria-labelledby="quickstart-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="quickstart-heading" className="font-display text-xl font-semibold text-[#F4F2EC]">
              Quickstart Integration
            </h2>
            <p className="text-xs sm:text-sm text-[#8E8E89] mt-0.5">
              Pre-configured for your active host: <span className="font-mono text-[#D4D2CC]">{origin}</span>
            </p>
          </div>

          <div role="tablist" aria-label="Code examples" className="flex items-center gap-1 bg-[#0B0B0A] border border-[#1E1E1B] p-1 rounded-lg">
            {(Object.keys(codeSnippets) as CodeLang[]).map((lang) => (
              <button
                key={lang}
                type="button"
                role="tab"
                aria-selected={activeLang === lang}
                onClick={() => setActiveLang(lang)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                  activeLang === lang
                    ? 'bg-[#1A1A17] text-[#F4F2EC] border border-[var(--accent-border)]'
                    : 'text-[#8E8E89] hover:text-[#F4F2EC]'
                }`}
              >
                {codeSnippets[lang].label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-[#080807] border border-[#1E1E1B] rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-[#181816] bg-[#0D0D0B]">
            <span className="font-mono text-xs text-[#9E9E98]">{codeSnippets[activeLang].label}</span>
            <button
              type="button"
              onClick={() => copyText(`code-${activeLang}`, codeSnippets[activeLang].code)}
              className="inline-flex items-center gap-1.5 text-xs text-[#D4D2CC] hover:text-[var(--accent)] transition-colors cursor-pointer"
            >
              {copiedId === `code-${activeLang}` ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#4ADE80]" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy Snippet
                </>
              )}
            </button>
          </div>
          <pre className="p-4 sm:p-5 overflow-x-auto text-xs sm:text-[13px] leading-relaxed font-mono text-[#E6E4DE]">
            <code>{codeSnippets[activeLang].code}</code>
          </pre>
        </div>
      </section>

      {/* Endpoint Reference Table */}
      <section aria-labelledby="endpoints-heading" className="space-y-4">
        <h2 id="endpoints-heading" className="font-display text-xl font-semibold text-[#F4F2EC]">
          REST &amp; SSE Endpoint Reference
        </h2>
        <div className="overflow-x-auto border border-[#1E1E1B] rounded-xl bg-[#090908]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#1E1E1B] text-[11px] font-mono uppercase tracking-wider text-[#8E8E89]">
                <th className="py-3 px-4">Method</th>
                <th className="py-3 px-4">Endpoint</th>
                <th className="py-3 px-4">Description</th>
                <th className="py-3 px-4">Content-Type</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161614] text-xs sm:text-sm">
              {endpoints.map((ep) => (
                <tr key={ep.path} className="hover:bg-[#10100E] transition-colors">
                  <td className="py-3 px-4 font-mono text-xs font-semibold text-[var(--accent)] align-top">
                    {ep.method}
                  </td>
                  <td className="py-3 px-4 font-mono text-xs text-[#F4F2EC] whitespace-nowrap align-top">
                    {ep.path}
                  </td>
                  <td className="py-3 px-4 text-[#B8B6AF] leading-relaxed align-top">{ep.purpose}</td>
                  <td className="py-3 px-4 font-mono text-xs text-[#8E8E89] whitespace-nowrap align-top">
                    {ep.returns}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Query Parameters + Response Headers + SSE Events */}
      <section aria-labelledby="params-heading" className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-3 bg-[#090908] border border-[#1E1E1B] rounded-xl p-5">
          <h2 id="params-heading" className="font-display text-lg font-semibold text-[#F4F2EC]">
            Query Parameters (<code className="font-mono text-sm text-[var(--accent)]">/api/v1/prepare</code> &amp; <code className="font-mono text-sm text-[var(--accent)]">/api/v1/download</code>)
          </h2>
          <dl className="divide-y divide-[#161614] text-xs sm:text-sm">
            {[
              { name: 'v', req: 'Required', desc: '11-character YouTube video ID or full YouTube watch/shorts/embed URL.' },
              { name: 'format', req: 'Default: mp3', desc: 'Target format: mp3, m4a, webm, or mp4.' },
              { name: 'bitrate', req: 'Default: 192', desc: 'MP3 output bitrate in kbps: 128, 192, 256, or 320.' },
              { name: 'title', req: 'Optional', desc: 'Track title hint for cleaner fallback matching & ID3 tags.' },
              { name: 'artist', req: 'Optional', desc: 'Artist/channel hint for fallback scoring & ID3 artist metadata.' },
              { name: 'dur', req: 'Optional', desc: 'Expected duration in seconds so fallback mirrors skip snippets/remixes.' },
            ].map((p) => (
              <div key={p.name} className="py-2.5 flex items-baseline justify-between gap-4">
                <div className="min-w-0">
                  <dt className="font-mono text-xs font-semibold text-[#F4F2EC] inline">{p.name}</dt>
                  <span className="ml-2 font-mono text-[11px] text-[#8E8E89]">{p.req}</span>
                  <dd className="text-[#A8A8A2] mt-0.5">{p.desc}</dd>
                </div>
              </div>
            ))}
          </dl>
        </div>

        <div className="space-y-3 bg-[#090908] border border-[#1E1E1B] rounded-xl p-5">
          <h2 className="font-display text-lg font-semibold text-[#F4F2EC]">
            Exposed Headers &amp; SSE Events
          </h2>
          <dl className="divide-y divide-[#161614] text-xs sm:text-sm">
            {[
              { name: 'X-Download-Source', desc: 'Name of the winning service (YouTube, YouTube (yt-dlp), JioSaavn, SoundCloud, Audius, Dailymotion, Internet Archive).' },
              { name: 'X-Download-Trace', desc: 'URL-encoded JSON array of every tried service with status ("success" | "failed") and reason.' },
              { name: 'X-Download-Engine', desc: 'Full source + encoder pipeline string (e.g. yt-dlp+mp3-192k or JioSaavn-320k+mp3-192k).' },
              { name: 'SSE: trying / attempt', desc: 'Fired live as each fallback engine starts and either locks a stream or records a failure reason.' },
              { name: 'SSE: packaging / ready', desc: 'Fired when ffmpeg finishes packaging; ready includes downloadUrl (/api/v1/file/:token), filename, and sizeBytes.' },
            ].map((h) => (
              <div key={h.name} className="py-2.5">
                <dt className="font-mono text-xs font-semibold text-[var(--accent)]">{h.name}</dt>
                <dd className="text-[#A8A8A2] mt-0.5 leading-relaxed">{h.desc}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      {/* 7-Step Fallback Engine Order */}
      <section aria-labelledby="engines-heading" className="space-y-4">
        <h2 id="engines-heading" className="font-display text-xl font-semibold text-[#F4F2EC]">
          7-Step Automatic Fallback Waterfall
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {engines.map((eng) => (
            <div key={eng.rank} className="bg-[#0B0B0A] border border-[#1E1E1B] rounded-lg p-4 space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-base font-semibold text-[#F4F2EC]">
                  <span className="font-mono text-xs text-[var(--accent)] mr-2">{eng.rank}</span>
                  {eng.name}
                </span>
                <span className="font-mono text-[11px] text-[#8E8E89]">{eng.scope}</span>
              </div>
              <p className="text-xs text-[#9E9E98] leading-relaxed">{eng.detail}</p>
            </div>
          ))}
        </div>
      </section>
    </article>
  );
}
