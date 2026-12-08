import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Mic,
  Pause,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Terminal,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DownloadFormat, DownloadJob, StreamFormatInfo, Track } from '../types/music';
import { buildSafeClientFilename, DOWNLOAD_FORMAT_OPTIONS, formatBytes } from '../utils/musicLogic';
import { DownloadServiceTrace } from './DownloadServiceTrace';

interface PlayerDeckProps {
  track: Track | null;
  autoplay: boolean;
  isSaved: boolean;
  loop: boolean;
  shuffle: boolean;
  selectedFormat: DownloadFormat;
  activeJob: DownloadJob | null;
  onSelectFormat: (format: DownloadFormat) => void;
  onDownloadTrack: (track: Track, format: DownloadFormat, explicitItag?: number, customExt?: string) => void;
  onPrevious: () => void;
  onNext: () => void;
  onToggleLoop: () => void;
  onToggleShuffle: () => void;
  onToggleSave: (track: Track) => void;
  onRecordCompleted: (track: Track, bytes: number, engine: string) => void;
}

export function PlayerDeck({
  track,
  autoplay,
  isSaved,
  loop,
  shuffle,
  selectedFormat,
  activeJob,
  onSelectFormat,
  onDownloadTrack,
  onPrevious,
  onNext,
  onToggleLoop,
  onToggleShuffle,
  onToggleSave,
  onRecordCompleted,
}: PlayerDeckProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const [audioFocus, setAudioFocus] = useState(false);
  const [isPaused, setIsPaused] = useState(!autoplay);
  const [copied, setCopied] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [captureState, setCaptureState] = useState<'idle' | 'recording' | 'encoding'>('idle');
  const [captureSeconds, setCaptureSeconds] = useState(0);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [showStreams, setShowStreams] = useState(false);
  const [streamsLoading, setStreamsLoading] = useState(false);
  const [streamsError, setStreamsError] = useState<string | null>(null);
  const [streams, setStreams] = useState<StreamFormatInfo[]>([]);
  const [streamsClient, setStreamsClient] = useState<string | null>(null);
  const [streamsForId, setStreamsForId] = useState<string | null>(null);

  useEffect(() => {
    setIsPaused(!autoplay);
    setShowStreams(false);
    setStreams([]);
    setStreamsError(null);
    setStreamsClient(null);
    setStreamsForId(null);
  }, [track?.id, autoplay]);

  const sendYouTubeCommand = (func: 'playVideo' | 'pauseVideo') => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      JSON.stringify({ event: 'command', func, args: [] }),
      'https://www.youtube.com'
    );
  };

  const handleTogglePlayPause = () => {
    if (isPaused) {
      sendYouTubeCommand('playVideo');
      setIsPaused(false);
    } else {
      sendYouTubeCommand('pauseVideo');
      setIsPaused(true);
    }
  };

  const handleCopyLink = async () => {
    if (!track) return;
    const url = `https://www.youtube.com/watch?v=${track.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleCopyYtDlp = async () => {
    if (!track) return;
    const cmd = `yt-dlp -x --audio-format mp3 --audio-quality 0 --add-metadata "https://www.youtube.com/watch?v=${track.id}"`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      setCopiedCmd(false);
    }
  };

  const cleanupCaptureResources = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (captureStreamRef.current) {
      captureStreamRef.current.getTracks().forEach((t) => t.stop());
      captureStreamRef.current = null;
    }
    recorderRef.current = null;
  };

  const handleStartLiveCapture = async () => {
    if (!track) return;
    setCaptureError(null);
    if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
      setCaptureError('Live tab audio capture requires a desktop Chromium browser.');
      return;
    }

    try {
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        preferCurrentTab: true,
      } as DisplayMediaStreamOptions);

      const audioTracks = displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        displayStream.getTracks().forEach((t) => t.stop());
        setCaptureError('No tab audio track shared. Enable "Share tab audio" in the browser prompt.');
        return;
      }

      captureStreamRef.current = displayStream;
      const audioOnlyStream = new MediaStream(audioTracks);
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';

      const recorder = new MediaRecorder(audioOnlyStream, {
        mimeType,
        audioBitsPerSecond: 192000,
      });

      recordedChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      const targetTrack = track;
      recorder.onstop = async () => {
        cleanupCaptureResources();
        const rawBlob = new Blob(recordedChunksRef.current, { type: mimeType });
        if (rawBlob.size < 512) {
          setCaptureState('idle');
          setCaptureError('Recording was too short. Play the track for at least 2 seconds.');
          return;
        }

        setCaptureState('encoding');
        try {
          const params = new URLSearchParams({
            bitrate: selectedFormat === 'mp3-320' ? '320' : '192',
            title: targetTrack.title.slice(0, 90),
            artist: targetTrack.artist.slice(0, 80),
          });
          const res = await fetch(`/api/convert-mp3?${params.toString()}`, {
            method: 'POST',
            headers: { 'Content-Type': mimeType },
            body: rawBlob,
          });
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (!res.ok || !ct.includes('audio/mpeg')) {
            throw new Error('MP3 conversion failed, saving raw WebM audio instead.');
          }
          const mp3Blob = await res.blob();
          if (mp3Blob.size < 1024) {
            throw new Error('MP3 conversion output was too small.');
          }
          const url = URL.createObjectURL(mp3Blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = buildSafeClientFilename(targetTrack.title, 'mp3');
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
          onRecordCompleted(targetTrack, mp3Blob.size, 'Live Tab Capture + MP3');
        } catch {
          const url = URL.createObjectURL(rawBlob);
          const a = document.createElement('a');
          a.href = url;
          a.download = buildSafeClientFilename(targetTrack.title, 'webm');
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
          onRecordCompleted(targetTrack, rawBlob.size, 'Live Tab Capture (WebM)');
        } finally {
          setCaptureState('idle');
          setCaptureSeconds(0);
        }
      };

      displayStream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recorder.state === 'recording') {
          recorder.stop();
        }
      });

      recorderRef.current = recorder;
      recorder.start(500);
      setCaptureState('recording');
      setCaptureSeconds(0);
      timerRef.current = window.setInterval(() => {
        setCaptureSeconds((s) => s + 1);
      }, 1000);
      sendYouTubeCommand('playVideo');
      setIsPaused(false);
    } catch {
      cleanupCaptureResources();
      setCaptureState('idle');
      setCaptureError('Screen/tab audio capture was cancelled.');
    }
  };

  const handleStopLiveCapture = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop();
    } else {
      cleanupCaptureResources();
      setCaptureState('idle');
    }
  };

  const handleInspectStreams = async () => {
    if (!track) return;
    const nextOpen = !showStreams;
    setShowStreams(nextOpen);
    if (!nextOpen) return;
    if (streamsForId === track.id && streams.length > 0) return;

    setStreamsLoading(true);
    setStreamsError(null);
    try {
      const res = await fetch(`/api/formats?v=${encodeURIComponent(track.id)}`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not load streams.');
      }
      setStreams(Array.isArray(data.formats) ? data.formats : []);
      setStreamsClient(typeof data.clientUsed === 'string' ? data.clientUsed : null);
      setStreamsForId(track.id);
    } catch (err) {
      setStreamsError(err instanceof Error ? err.message : 'Failed to inspect streams.');
    } finally {
      setStreamsLoading(false);
    }
  };

  if (!track) {
    return (
      <aside
        aria-label="Music player deck"
        className="rounded-xl bg-[#0A0A09] border border-[#1D1D1A] p-6 text-center"
      >
        <p className="font-display text-lg font-medium text-[#F4F2EC]">Ready to Play</p>
        <p className="text-sm text-[#8E8E89] mt-1">
          Select any track or paste a YouTube link above to start listening and downloading.
        </p>
      </aside>
    );
  }

  const embedParams = new URLSearchParams({
    autoplay: autoplay ? '1' : '0',
    enablejsapi: '1',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
  });
  if (loop) {
    embedParams.set('loop', '1');
    embedParams.set('playlist', track.id);
  }
  const embedSrc = `https://www.youtube.com/embed/${track.id}?${embedParams.toString()}`;
  const selectedOpt =
    DOWNLOAD_FORMAT_OPTIONS.find((f) => f.id === selectedFormat) || DOWNLOAD_FORMAT_OPTIONS[1];
  const isDownloadingThis =
    activeJob?.track.id === track.id &&
    (activeJob.status === 'preparing' || activeJob.status === 'downloading');

  const progressPct =
    activeJob && activeJob.totalBytes && activeJob.totalBytes > 0
      ? Math.min(100, Math.round((activeJob.receivedBytes / activeJob.totalBytes) * 100))
      : null;

  return (
    <aside
      aria-label="Now playing and download studio"
      className="rounded-xl bg-[#0A0A09] border border-[#1E1E1B] overflow-hidden"
    >
      {/* YouTube Embed Container */}
      <div className="relative bg-black border-b border-[#1A1A18]">
        <div
          className={`transition-all duration-200 ${
            audioFocus ? 'h-0 overflow-hidden opacity-0 pointer-events-none' : 'aspect-video w-full'
          }`}
        >
          <iframe
            ref={iframeRef}
            key={`${track.id}-${loop ? 'loop' : 'once'}`}
            src={embedSrc}
            title={`YouTube player: ${track.title}`}
            data-testid="youtube-embed"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="w-full h-full border-0"
          />
        </div>

        {/* Compact Audio Focus View */}
        {audioFocus && (
          <div className="p-4 flex items-center gap-3.5 bg-[#080807]">
            <img
              src={track.thumbnail}
              alt={`${track.title} artwork`}
              referrerPolicy="no-referrer"
              className="w-16 h-12 rounded-md object-cover bg-[#141412] shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--accent)]">Audio Focus Mode</p>
              <p className="text-sm font-medium text-[#F4F2EC] truncate">{track.title}</p>
            </div>
          </div>
        )}
      </div>

      {/* Now Playing Info + Transport Controls */}
      <div className="p-4 space-y-3.5">
        <div className="space-y-1">
          <div className="flex items-start justify-between gap-3">
            <h2
              data-testid="now-playing-title"
              className="font-display text-base sm:text-lg font-semibold leading-snug text-[#F4F2EC] line-clamp-1"
            >
              {track.title}
            </h2>
            <button
              type="button"
              onClick={() => setAudioFocus((v) => !v)}
              aria-label={audioFocus ? 'Show YouTube video' : 'Switch to audio focus mode'}
              title={audioFocus ? 'Show video' : 'Hide video (Audio Focus)'}
              className="w-8 h-8 rounded-md border border-[#22221E] text-[#9E9E98] hover:text-[#F4F2EC] hover:border-[#383832] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
            >
              {audioFocus ? (
                <Eye className="w-4 h-4" aria-hidden="true" />
              ) : (
                <EyeOff className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
          <div className="flex items-center flex-wrap gap-x-1.5 text-xs text-[#8E8E89]">
            <span className="text-[#C8C6BF] font-medium">{track.artist}</span>
            {track.viewsText && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{track.viewsText}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{track.durationText}</span>
          </div>
        </div>

        {/* Playback Transport Row */}
        <div className="flex items-center justify-between gap-2 py-1.5 border-y border-[#1A1A18]">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-label={shuffle ? 'Disable shuffle' : 'Enable shuffle'}
              aria-pressed={shuffle}
              title="Shuffle"
              className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                shuffle
                  ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412]'
              }`}
            >
              <Shuffle className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onToggleLoop}
              aria-label={loop ? 'Disable repeat track' : 'Enable repeat track'}
              aria-pressed={loop}
              title="Repeat track"
              className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                loop
                  ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412]'
              }`}
            >
              <Repeat className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onPrevious}
              aria-label="Previous track"
              className="w-9 h-9 rounded-md text-[#D4D2CC] hover:text-white hover:bg-[#161614] flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipBack className="w-4 h-4 fill-current" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleTogglePlayPause}
              aria-label={isPaused ? 'Play current track' : 'Pause current track'}
              className="w-10 h-10 rounded-md bg-[#F4F2EC] text-black hover:bg-white flex items-center justify-center transition-colors cursor-pointer"
            >
              {isPaused ? (
                <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
              ) : (
                <Pause className="w-4 h-4 fill-current" aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              onClick={onNext}
              aria-label="Next track"
              className="w-9 h-9 rounded-md text-[#D4D2CC] hover:text-white hover:bg-[#161614] flex items-center justify-center transition-colors cursor-pointer"
            >
              <SkipForward className="w-4 h-4 fill-current" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleSave(track)}
              aria-label={isSaved ? 'Remove track from saved' : 'Save track'}
              aria-pressed={isSaved}
              title={isSaved ? 'Saved' : 'Save'}
              className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                isSaved
                  ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412]'
              }`}
            >
              <Bookmark className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleCopyLink}
              aria-label="Copy YouTube link"
              title={copied ? 'Copied link' : 'Copy YouTube link'}
              className="w-9 h-9 rounded-md text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412] flex items-center justify-center transition-colors cursor-pointer"
            >
              {copied ? (
                <Check className="w-4 h-4 text-[#22C55E]" aria-hidden="true" />
              ) : (
                <Copy className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
            <a
              href={`https://www.youtube.com/watch?v=${track.id}`}
              target="_blank"
              rel="noreferrer"
              aria-label="Open track on YouTube"
              title="Open on YouTube"
              className="w-9 h-9 rounded-md text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412] flex items-center justify-center transition-colors"
            >
              <ExternalLink className="w-4 h-4" aria-hidden="true" />
            </a>
          </div>
        </div>

        {/* Download Studio Section */}
        <div className="space-y-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="font-display text-sm font-semibold text-[#F4F2EC]">
              Download Audio & Video
            </h3>
            <span className="text-xs text-[#8E8E89]">{selectedOpt.note}</span>
          </div>

          {/* Segmented Format Picker */}
          <div
            role="group"
            aria-label="Download format options"
            className="grid grid-cols-5 gap-1 p-1 rounded-lg bg-black border border-[#1E1E1B]"
          >
            {DOWNLOAD_FORMAT_OPTIONS.map((opt) => {
              const active = selectedFormat === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSelectFormat(opt.id)}
                  aria-pressed={active}
                  className={`py-2 px-1 text-[11px] sm:text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#1A1A17] text-[#F4F2EC] border border-[var(--accent-border)]'
                      : 'text-[#8E8E89] hover:text-[#F4F2EC]'
                  }`}
                >
                  {opt.shortLabel}
                </button>
              );
            })}
          </div>

          {/* Primary Download CTA */}
          <button
            type="button"
            disabled={isDownloadingThis}
            onClick={() => onDownloadTrack(track, selectedFormat)}
            data-testid="deck-download-btn"
            className="w-full h-11 px-4 rounded-lg font-semibold text-sm bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] disabled:opacity-60 disabled:cursor-wait transition-colors inline-flex items-center justify-center gap-2 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {isDownloadingThis ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                <span>
                  {activeJob?.status === 'preparing'
                    ? 'Searching 6 audio/video sources...'
                    : progressPct !== null
                      ? `Downloading${activeJob?.sourceService ? ` from ${activeJob.sourceService}` : ''} ${progressPct}% (${formatBytes(activeJob?.receivedBytes)})`
                      : `Downloading${activeJob?.sourceService ? ` from ${activeJob.sourceService}` : ''} (${formatBytes(activeJob?.receivedBytes)})`}
                </span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4" aria-hidden="true" />
                <span>Download {selectedOpt.label}</span>
              </>
            )}
          </button>

          {/* Active Download Progress / Completion Feedback */}
          {activeJob && activeJob.track.id === track.id && (
            <div className="space-y-2 pt-1" role="status" aria-live="polite">
              {(activeJob.status === 'preparing' || activeJob.status === 'downloading') && (
                <div className="h-1.5 w-full rounded-full bg-[#191917] overflow-hidden">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-150"
                    style={{
                      width:
                        progressPct !== null
                          ? `${progressPct}%`
                          : activeJob.status === 'preparing'
                            ? '18%'
                            : '68%',
                    }}
                  />
                </div>
              )}

              {activeJob.status === 'preparing' && (
                <p className="text-[11px] text-[#8E8E89]">
                  Trying YouTube → JioSaavn → SoundCloud → Audius → Dailymotion → Internet Archive...
                </p>
              )}

              {activeJob.status === 'completed' && (
                <p className="text-xs text-[#4ADE80] font-medium">
                  Saved {activeJob.formatLabel} ·{' '}
                  <span className="font-mono tabular-nums">
                    {formatBytes(activeJob.receivedBytes)}
                  </span>
                  {activeJob.sourceService
                    ? ` · Downloaded from ${activeJob.sourceService}`
                    : activeJob.engine
                      ? ` · via ${activeJob.engine}`
                      : ''}
                </p>
              )}

              {activeJob.status === 'error' && (
                <p className="text-xs text-[#FCA5A5]">
                  {activeJob.error || 'Download interrupted. Use Capture Playing Audio or a fallback below.'}
                </p>
              )}

              {activeJob.attempts && activeJob.attempts.length > 0 && (
                <DownloadServiceTrace attempts={activeJob.attempts} />
              )}
            </div>
          )}

          {/* Guaranteed "Download Anyhow" Fallbacks: Live Capture + CLI + External */}
          <div className="pt-2.5 border-t border-[#1A1A18] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[#C8C6BF]">
                Always-Work Capture & Fallbacks
              </span>
              {captureState === 'recording' && (
                <span className="font-mono text-xs tabular-nums text-[var(--accent)]">
                  REC {String(Math.floor(captureSeconds / 60)).padStart(2, '0')}:
                  {String(captureSeconds % 60).padStart(2, '0')}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {captureState === 'recording' ? (
                <button
                  type="button"
                  onClick={handleStopLiveCapture}
                  className="h-9 px-3 rounded-md text-xs font-semibold bg-[#EF4444] text-white hover:bg-[#DC2626] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  Stop & Save MP3
                </button>
              ) : (
                <button
                  type="button"
                  disabled={captureState === 'encoding'}
                  onClick={handleStartLiveCapture}
                  className="h-9 px-3 rounded-md text-xs font-medium bg-[#141412] border border-[#262622] text-[#F4F2EC] hover:border-[var(--accent)] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {captureState === 'encoding' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      Encoding MP3...
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
                      Capture Playing Audio
                    </>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={handleCopyYtDlp}
                className="h-9 px-3 rounded-md text-xs font-medium bg-[#141412] border border-[#262622] text-[#D4D2CC] hover:text-[#F4F2EC] hover:border-[#3A3A35] transition-colors inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {copiedCmd ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#4ADE80]" aria-hidden="true" />
                    Copied yt-dlp MP3
                  </>
                ) : (
                  <>
                    <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy yt-dlp Command
                  </>
                )}
              </button>
            </div>

            {captureError && <p className="text-xs text-[#FCA5A5]">{captureError}</p>}

            <div className="flex items-center justify-between gap-2 text-xs text-[#8E8E89]">
              <span>Prefer an external browser grabber?</span>
              <a
                href="https://cobalt.tools/"
                target="_blank"
                rel="noreferrer"
                onClick={() => {
                  navigator.clipboard?.writeText(`https://www.youtube.com/watch?v=${track.id}`).catch(() => {});
                }}
                className="inline-flex items-center gap-1 text-[#F4F2EC] hover:text-[var(--accent)] underline underline-offset-4 transition-colors whitespace-nowrap"
              >
                Copy URL & Open Cobalt
                <ExternalLink className="w-3 h-3" aria-hidden="true" />
              </a>
            </div>
          </div>

          {/* Raw Stream Inspector Disclosure */}
          <div className="pt-2 border-t border-[#1A1A18]">
            <button
              type="button"
              onClick={handleInspectStreams}
              aria-expanded={showStreams}
              className="w-full py-1.5 flex items-center justify-between text-xs font-medium text-[#9E9E98] hover:text-[#F4F2EC] transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                Inspect all raw audio & video streams
              </span>
              {showStreams ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            {showStreams && (
              <div className="mt-2.5 space-y-2">
                {streamsLoading && (
                  <p className="text-xs text-[#8E8E89] py-2">Probing YouTube streams...</p>
                )}
                {streamsError && (
                  <p className="text-xs text-[#FCA5A5] py-1">{streamsError}</p>
                )}
                {!streamsLoading && streams.length > 0 && (
                  <div className="space-y-1">
                    {streamsClient && (
                      <p className="text-[11px] text-[#7A7A74] pb-1">
                        Source client: {streamsClient} · {streams.length} direct streams available
                      </p>
                    )}
                    <div className="max-h-52 overflow-y-auto divide-y divide-[#181816] border border-[#1E1E1B] rounded-lg bg-black">
                      {streams.map((s) => (
                        <div
                          key={s.itag}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="text-[#F4F2EC] font-medium truncate">
                              {s.kind === 'audio' ? 'Audio' : 'Video'} · {s.qualityLabel}
                            </p>
                            <p className="text-[11px] text-[#7E7E78] font-mono tabular-nums truncate">
                              {s.codec}
                              {s.sizeBytes ? ` · ${formatBytes(s.sizeBytes)}` : ''} · itag {s.itag}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              onDownloadTrack(
                                track,
                                s.container === 'mp4'
                                  ? 'mp4'
                                  : s.container === 'webm'
                                    ? 'webm'
                                    : 'm4a',
                                s.itag,
                                s.container
                              )
                            }
                            aria-label={`Download ${s.qualityLabel} stream`}
                            className="px-2.5 py-1 rounded bg-[#161614] text-[#F4F2EC] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)] font-medium transition-colors shrink-0 cursor-pointer"
                          >
                            Save .{s.container}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
