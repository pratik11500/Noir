import { Check, Copy, Download, ExternalLink, Sparkles, Wand2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { extractClientVideoId } from '../utils/musicLogic';

interface NoirwaveSdkApi {
  init: (config: Record<string, unknown>) => unknown;
  download: (options: Record<string, unknown>) => void;
  previewAnimation: (options: Record<string, unknown>) => void;
  attachToYouTubeEmbeds: () => void;
  destroy: () => void;
}

declare global {
  interface Window {
    Noirwave?: NoirwaveSdkApi;
  }
}

interface DemoTrack {
  id: string;
  title: string;
  artist: string;
  durationSeconds: number;
  expectedSource: string;
}

const DEMO_TRACKS: DemoTrack[] = [
  {
    id: 'OpLD97fG9Hw',
    title: 'Soni Soni Full Song | Mohabbatein',
    artist: 'YRF',
    durationSeconds: 551,
    expectedSource: 'JioSaavn 320k fallback',
  },
  {
    id: 'a5uQMwRMHcs',
    title: 'Daft Punk - Instant Crush (Official Video) ft. Julian Casablancas',
    artist: 'Daft Punk',
    durationSeconds: 339,
    expectedSource: 'SoundCloud HLS fallback',
  },
  {
    id: '4NRXx6U8ABQ',
    title: 'The Weeknd - Blinding Lights (Official Video)',
    artist: 'The Weeknd',
    durationSeconds: 263,
    expectedSource: 'Dailymotion MP4 / SoundCloud',
  },
  {
    id: 'dQw4w9WgXcQ',
    title: 'Rick Astley - Never Gonna Give You Up',
    artist: 'Rick Astley',
    durationSeconds: 213,
    expectedSource: 'YouTube (yt-dlp)',
  },
];

const ACCENT_PRESETS = [
  { label: 'Signal Orange', hex: '#FF4D00' },
  { label: 'Acid Lime', hex: '#CCFF00' },
  { label: 'Cobalt', hex: '#3B82F6' },
  { label: 'Violet', hex: '#A855F7' },
  { label: 'Emerald', hex: '#10B981' },
];

type AnimationMode = 'falling-text' | 'kinetic-rain' | 'minimal-slide';
type SdkFormat = 'mp3' | 'm4a' | 'webm' | 'mp4';

interface ApiDemoViewProps {
  onOpenDocs: () => void;
}

export function ApiDemoView({ onOpenDocs }: ApiDemoViewProps) {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-noirwave-host.run.app';

  const [animation, setAnimation] = useState<AnimationMode>('falling-text');
  const [accentHex, setAccentHex] = useState('#FF4D00');
  const [format, setFormat] = useState<SdkFormat>('mp3');
  const [bitrate, setBitrate] = useState<'192' | '320'>('192');
  const [showServiceTrace, setShowServiceTrace] = useState(true);
  const [autoAttachYouTube, setAutoAttachYouTube] = useState(true);
  const [buttonLabel, setButtonLabel] = useState('Download Audio');

  const [selectedDemo, setSelectedDemo] = useState<DemoTrack>(DEMO_TRACKS[0]);
  const [customUrl, setCustomUrl] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);
  const [sdkReady, setSdkReady] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

  // Dynamically load the REAL /sdk/noirwave.js script so the demo runs the exact 3rd-party SDK
  useEffect(() => {
    let active = true;
    const existing = document.getElementById('noirwave-live-sdk') as HTMLScriptElement | null;
    if (window.Noirwave) {
      setSdkReady(true);
    } else if (existing) {
      existing.addEventListener('load', () => {
        if (active) setSdkReady(true);
      });
    } else {
      const script = document.createElement('script');
      script.id = 'noirwave-live-sdk';
      script.src = '/sdk/noirwave.js';
      script.async = true;
      script.onload = () => {
        if (active) setSdkReady(true);
      };
      document.head.appendChild(script);
    }

    return () => {
      active = false;
      window.Noirwave?.destroy();
    };
  }, []);

  // Re-initialize SDK whenever configuration or demo track changes
  useEffect(() => {
    if (!sdkReady || !window.Noirwave) return;
    window.Noirwave.init({
      apiBase: origin,
      accent: accentHex,
      animation,
      format,
      bitrate,
      showServiceTrace,
      autoAttachYouTube,
      buttonLabel,
    });
  }, [sdkReady, origin, accentHex, animation, format, bitrate, showServiceTrace, autoAttachYouTube, buttonLabel, selectedDemo.id]);

  const handleLoadCustomUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const id = extractClientVideoId(customUrl);
    if (!id) {
      setCustomError('Enter a valid YouTube link or 11-character video ID.');
      return;
    }
    setCustomError(null);
    setSelectedDemo({
      id,
      title: `Custom YouTube Track (${id})`,
      artist: 'YouTube',
      durationSeconds: 0,
      expectedSource: 'Automatic 6-engine resolution (starting with yt-dlp)',
    });
  };

  const embedSnippet = `<script src="${origin}/sdk/noirwave.js"></script>
<script>
  Noirwave.init({
    apiBase: "${origin}",
    accent: "${accentHex}",
    animation: "${animation}",
    format: "${format}",
    bitrate: "${bitrate}",
    showServiceTrace: ${showServiceTrace},
    autoAttachYouTube: ${autoAttachYouTube},
    buttonLabel: ${JSON.stringify(buttonLabel)}
  });
</script>`;

  const handleCopySnippet = () => {
    void navigator.clipboard?.writeText(embedSnippet);
    setCopiedSnippet(true);
    window.setTimeout(() => setCopiedSnippet(false), 1800);
  };

  const triggerRealDownload = () => {
    window.Noirwave?.download({
      videoId: selectedDemo.id,
      title: selectedDemo.title,
      artist: selectedDemo.artist,
      durationSeconds: selectedDemo.durationSeconds,
      accent: accentHex,
      animation,
      format,
      bitrate,
      showServiceTrace,
    });
  };

  const triggerAnimationPreview = () => {
    window.Noirwave?.previewAnimation({
      videoId: selectedDemo.id,
      title: selectedDemo.title,
      artist: selectedDemo.artist,
      accent: accentHex,
      animation,
      format,
      bitrate,
      showServiceTrace,
    });
  };

  return (
    <section
      aria-label="3rd-Party Integration Demo & Configurator"
      data-testid="api-demo-view"
      className="max-w-[1360px] mx-auto space-y-8 pb-16"
    >
      <header className="border-b border-[#1E1E1B] pb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-2 max-w-2xl">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-[var(--accent)]">
            Interactive 3rd-Party Sandbox
          </p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-[#F4F2EC]">
            Configure &amp; Test Falling-Text Download Widget
          </h1>
          <p className="text-sm text-[#A8A8A2]">
            Customize how NOIRWAVE looks and animates on any external website with YouTube embeds, test the live falling-text overlay right here, and copy the ready-to-paste script tag.
          </p>
        </div>

        <button
          type="button"
          onClick={onOpenDocs}
          className="h-9 px-3.5 rounded-md text-xs font-medium border border-[#2B2B27] text-[#E6E4DE] hover:border-[var(--accent)] hover:text-white transition-colors inline-flex items-center gap-1.5 cursor-pointer"
        >
          Read Full API Docs
          <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Widget Configurator + Generated Snippet */}
        <div className="lg:col-span-5 space-y-5 bg-[#090908] border border-[#1E1E1B] rounded-xl p-5 sm:p-6">
          <h2 className="font-display text-lg font-semibold text-[#F4F2EC]">
            1. Configure Host Site Widget
          </h2>

          {/* Animation Style */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#C8C6BF]">Overlay Animation Style</label>
            <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="Animation mode">
              {[
                { id: 'falling-text' as const, label: 'Falling Text' },
                { id: 'kinetic-rain' as const, label: 'Kinetic Rain' },
                { id: 'minimal-slide' as const, label: 'Minimal Slide' },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setAnimation(opt.id)}
                  aria-pressed={animation === opt.id}
                  className={`py-2 px-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    animation === opt.id
                      ? 'bg-[#1A1A17] text-[#F4F2EC] border border-[var(--accent-border)]'
                      : 'bg-black text-[#8E8E89] border border-[#1E1E1B] hover:text-[#F4F2EC]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Accent Color */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#C8C6BF]">Accent Color</label>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset.hex}
                  type="button"
                  onClick={() => setAccentHex(preset.hex)}
                  aria-label={`Set widget accent to ${preset.label}`}
                  aria-pressed={accentHex.toLowerCase() === preset.hex.toLowerCase()}
                  className={`h-8 px-2.5 rounded-md border text-xs inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    accentHex.toLowerCase() === preset.hex.toLowerCase()
                      ? 'border-white text-[#F4F2EC] bg-[#161614]'
                      : 'border-[#22221E] text-[#9E9E98] bg-black hover:border-[#3A3A35]'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: preset.hex }}
                    aria-hidden="true"
                  />
                  <span>{preset.label.split(' ').pop()}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Default Format & Bitrate */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="demo-format" className="block text-xs font-medium text-[#C8C6BF]">
                Default Format
              </label>
              <select
                id="demo-format"
                value={format}
                onChange={(e) => setFormat(e.target.value as SdkFormat)}
                className="w-full h-9 px-2.5 rounded-md bg-black border border-[#262622] text-xs text-[#F4F2EC] focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="mp3">MP3 Audio</option>
                <option value="m4a">M4A Fast AAC</option>
                <option value="webm">WebM Opus</option>
                <option value="mp4">MP4 Video</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="demo-bitrate" className="block text-xs font-medium text-[#C8C6BF]">
                MP3 Bitrate
              </label>
              <select
                id="demo-bitrate"
                value={bitrate}
                onChange={(e) => setBitrate(e.target.value as '192' | '320')}
                disabled={format !== 'mp3'}
                className="w-full h-9 px-2.5 rounded-md bg-black border border-[#262622] text-xs text-[#F4F2EC] disabled:opacity-45 focus:outline-none focus:border-[var(--accent)]"
              >
                <option value="192">192 kbps (Fast)</option>
                <option value="320">320 kbps (Max)</option>
              </select>
            </div>
          </div>

          {/* Button Label + Toggles */}
          <div className="space-y-2.5 pt-1">
            <div className="space-y-1">
              <label htmlFor="demo-btn-label" className="block text-xs font-medium text-[#C8C6BF]">
                Auto-Attached Embed Button Label
              </label>
              <input
                id="demo-btn-label"
                type="text"
                value={buttonLabel}
                onChange={(e) => setButtonLabel(e.target.value.slice(0, 36))}
                className="w-full h-9 px-3 rounded-md bg-black border border-[#262622] text-xs text-[#F4F2EC] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <span className="text-xs text-[#C8C6BF]">Auto-attach Download bar below YouTube iframes</span>
              <input
                type="checkbox"
                checked={autoAttachYouTube}
                onChange={(e) => setAutoAttachYouTube(e.target.checked)}
                className="w-4 h-4 accent-[var(--accent)]"
              />
            </label>

            <label className="flex items-center justify-between gap-3 py-1 cursor-pointer">
              <span className="text-xs text-[#C8C6BF]">Show live failed &amp; winning service trace</span>
              <input
                type="checkbox"
                checked={showServiceTrace}
                onChange={(e) => setShowServiceTrace(e.target.checked)}
                className="w-4 h-4 accent-[var(--accent)]"
              />
            </label>
          </div>

          {/* Generated Copy-Paste Snippet */}
          <div className="pt-3 border-t border-[#1A1A18] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F4F2EC]">Copy-Paste Script for Your Site</span>
              <button
                type="button"
                onClick={handleCopySnippet}
                className="inline-flex items-center gap-1.5 text-xs text-[var(--accent)] hover:underline cursor-pointer"
              >
                {copiedSnippet ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#4ADE80]" aria-hidden="true" />
                    Copied!
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy Script
                  </>
                )}
              </button>
            </div>
            <pre className="p-3 rounded-lg bg-black border border-[#1E1E1B] font-mono text-[11px] leading-relaxed text-[#D4D2CC] overflow-x-auto">
              <code>{embedSnippet}</code>
            </pre>
          </div>
        </div>

        {/* Right: Simulated 3rd-Party Website with Live YouTube Embed */}
        <div className="lg:col-span-7 space-y-5 bg-[#090908] border border-[#1E1E1B] rounded-xl p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#1A1A18]">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-wider text-[#8E8E89]">
                Simulated 3rd-Party Host Website · your-music-blog.com
              </p>
              <h2 className="font-display text-lg font-semibold text-[#F4F2EC] mt-0.5">
                2. Test Live on a YouTube Embed Page
              </h2>
            </div>
            <span className="font-mono text-xs text-[#4ADE80]">
              {sdkReady ? 'SDK Connected' : 'Loading SDK...'}
            </span>
          </div>

          {/* Sample Track Selector */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {DEMO_TRACKS.map((t) => {
              const active = selectedDemo.id === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSelectedDemo(t)}
                  className={`p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#141412] border-[var(--accent-border)]'
                      : 'bg-black border-[#1E1E1B] hover:border-[#30302B]'
                  }`}
                >
                  <p className="text-xs font-semibold text-[#F4F2EC] truncate">{t.title}</p>
                  <p className="text-[11px] text-[#8E8E89] mt-0.5 truncate">
                    {t.artist} · {t.expectedSource}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Custom YouTube URL Input */}
          <form onSubmit={handleLoadCustomUrl} className="flex items-center gap-2">
            <input
              type="text"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="Or paste any YouTube URL / video ID to embed & test..."
              className="flex-1 h-9 px-3 rounded-md bg-black border border-[#262622] text-xs text-[#F4F2EC] placeholder:text-[#666661] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              className="h-9 px-3.5 rounded-md text-xs font-medium bg-[#181816] border border-[#2A2A26] text-[#E6E4DE] hover:border-[var(--accent)] transition-colors cursor-pointer"
            >
              Load Embed
            </button>
          </form>
          {customError && <p className="text-xs text-[#FCA5A5]">{customError}</p>}

          {/* Simulated 3rd-Party YouTube Embed (NOIRWAVE SDK auto-attaches a Download Bar right below this iframe!) */}
          <div className="rounded-xl bg-black border border-[#22221E] p-3.5 space-y-2.5">
            <div className="aspect-video w-full rounded-lg overflow-hidden bg-[#0E0E0D]">
              <iframe
                key={selectedDemo.id}
                src={`https://www.youtube.com/embed/${selectedDemo.id}?rel=0&modestbranding=1`}
                title={selectedDemo.title}
                className="w-full h-full border-0"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                allowFullScreen
              />
            </div>
            {/* Note: When autoAttachYouTube is enabled, /sdk/noirwave.js automatically inserts its Download Bar directly below the iframe above */}
          </div>

          {/* Direct Programmatic Triggers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              onClick={triggerRealDownload}
              disabled={!sdkReady}
              data-testid="demo-live-download-btn"
              className="h-11 px-4 rounded-lg text-sm font-semibold bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Download className="w-4 h-4" aria-hidden="true" />
              Run Live Falling-Text Download
            </button>

            <button
              type="button"
              onClick={triggerAnimationPreview}
              disabled={!sdkReady}
              data-testid="demo-preview-anim-btn"
              className="h-11 px-4 rounded-lg text-sm font-medium bg-[#141412] border border-[#2B2B27] text-[#F4F2EC] hover:border-[var(--accent)] disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-2 cursor-pointer"
            >
              <Wand2 className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              Instant Animation Preview
            </button>
          </div>

          <p className="text-xs text-[#8E8E89] flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" aria-hidden="true" />
            <span>
              Notice the auto-attached NOIRWAVE bar directly below the YouTube embed — that is injected live by <code className="font-mono text-[#D4D2CC]">/sdk/noirwave.js</code>, just like on any external site.
            </span>
          </p>
        </div>
      </div>
    </section>
  );
}
