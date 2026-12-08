import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AdminCookiesView } from './components/AdminCookiesView';
import { ApiDemoView } from './components/ApiDemoView';
import { ApiDocsView } from './components/ApiDocsView';
import { DownloadsView } from './components/DownloadsView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PlayerDeck } from './components/PlayerDeck';
import { SearchBar } from './components/SearchBar';
import { TopBar } from './components/TopBar';
import { TrackList } from './components/TrackList';
import type { AccentTheme, ActiveTab, DownloadAttempt, DownloadFormat, DownloadJob, Track } from './types/music';
import {
  addTrackToQueue,
  buildDownloadUrl,
  buildSafeClientFilename,
  DISCOVERY_GENRES,
  DOWNLOAD_FORMAT_OPTIONS,
  FALLBACK_TRACKS,
  getNextTrack,
  getPreviousTrack,
  parseDownloadTraceHeader,
  removeTrackFromQueue,
  toggleSavedTrack,
} from './utils/musicLogic';

const STORAGE_KEYS = {
  saved: 'noirwave.saved.v1',
  queue: 'noirwave.queue.v1',
  downloads: 'noirwave.downloads.v1',
  accent: 'noirwave.accent.v1',
  format: 'noirwave.format.v1',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function getInitialTabFromPath(): ActiveTab {
  if (typeof window === 'undefined') return 'discover';
  const p = window.location.pathname.toLowerCase().replace(/\/+$/, '');
  if (p === '/docs') return 'docs';
  if (p === '/demo') return 'demo';
  if (p === '/admin') return 'admin';
  return 'discover';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>(getInitialTabFromPath);
  const [accent, setAccent] = useState<AccentTheme>(() =>
    readStorage<AccentTheme>(STORAGE_KEYS.accent, 'orange')
  );
  const [selectedFormat, setSelectedFormat] = useState<DownloadFormat>(() =>
    readStorage<DownloadFormat>(STORAGE_KEYS.format, 'mp3-192')
  );

  const [query, setQuery] = useState('');
  const [submittedQuery, setSubmittedQuery] = useState('');
  const [activeGenre, setActiveGenre] = useState<string | null>('trending');
  const [searchResults, setSearchResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(true);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);
  const [autoplay, setAutoplay] = useState(false);
  const [loop, setLoop] = useState(false);
  const [shuffle, setShuffle] = useState(false);

  const [queue, setQueue] = useState<Track[]>(() => readStorage<Track[]>(STORAGE_KEYS.queue, []));
  const [saved, setSaved] = useState<Track[]>(() => readStorage<Track[]>(STORAGE_KEYS.saved, []));
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>(() => {
    const stored = readStorage<DownloadJob[]>(STORAGE_KEYS.downloads, []);
    // Any in-flight jobs from a previous page load should not appear stuck
    return stored.filter((j) => j.status === 'completed' || j.status === 'error').slice(0, 40);
  });

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const handleSelectTab = useCallback((tab: ActiveTab) => {
    setActiveTab(tab);
    if (typeof window !== 'undefined') {
      const targetPath =
        tab === 'docs' ? '/docs' : tab === 'demo' ? '/demo' : tab === 'admin' ? '/admin' : '/';
      if (window.location.pathname !== targetPath) {
        window.history.pushState({}, '', targetPath);
      }
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setActiveTab(getInitialTabFromPath());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Apply accent color combo on <html>
  useEffect(() => {
    if (accent === 'orange') {
      document.documentElement.removeAttribute('data-accent');
    } else {
      document.documentElement.setAttribute('data-accent', accent);
    }
    try {
      window.localStorage.setItem(STORAGE_KEYS.accent, JSON.stringify(accent));
    } catch {
      // Ignore storage quota errors
    }
  }, [accent]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.format, JSON.stringify(selectedFormat));
    } catch {
      // Ignore
    }
  }, [selectedFormat]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.queue, JSON.stringify(queue));
    } catch {
      // Ignore
    }
  }, [queue]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEYS.saved, JSON.stringify(saved));
    } catch {
      // Ignore
    }
  }, [saved]);

  useEffect(() => {
    try {
      const persistable = downloadJobs
        .filter((j) => j.status === 'completed' || j.status === 'error')
        .slice(0, 40);
      window.localStorage.setItem(STORAGE_KEYS.downloads, JSON.stringify(persistable));
    } catch {
      // Ignore
    }
  }, [downloadJobs]);

  const runSearch = useCallback(
    async (
      searchText: string,
      options?: { genreId?: string | null; selectFirst?: boolean; keepCurrentTab?: boolean }
    ) => {
      const trimmed = searchText.trim();
      if (!trimmed) return;

      setIsSearching(true);
      setSearchError(null);
      setSubmittedQuery(options?.genreId ? '' : trimmed);
      setActiveGenre(options?.genreId ?? null);
      if (!options?.keepCurrentTab) {
        handleSelectTab('discover');
      }

      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`);
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'YouTube search returned an error.');
        }

        const tracks: Track[] = Array.isArray(data.tracks) ? data.tracks : [];
        if (tracks.length === 0) {
          setSearchResults([]);
          setSearchError(`No YouTube tracks found for "${trimmed}". Try a broader search or paste a YouTube URL.`);
        } else {
          setSearchResults(tracks);
          if (data.directMatch) {
            setCurrentTrack(tracks[0]);
            setAutoplay(true);
          } else if (options?.selectFirst) {
            setCurrentTrack((prev) => prev ?? tracks[0]);
          }
        }
      } catch (err) {
        setSearchError(
          err instanceof Error
            ? `${err.message} Showing curated fallback tracks.`
            : 'Search temporarily unavailable. Showing curated fallback tracks.'
        );
        setSearchResults((prev) => (prev.length > 0 ? prev : FALLBACK_TRACKS));
        if (options?.selectFirst) {
          setCurrentTrack((prev) => prev ?? FALLBACK_TRACKS[0]);
        }
      } finally {
        setIsSearching(false);
      }
    },
    [handleSelectTab]
  );

  // Initial load: populate Trending Music live from YouTube without hijacking /docs or /demo
  useEffect(() => {
    const initial = DISCOVERY_GENRES[0];
    runSearch(initial.query, { genreId: initial.id, selectFirst: true, keepCurrentTab: true });
  }, [runSearch]);

  const savedIds = useMemo(() => new Set(saved.map((t) => t.id)), [saved]);
  const queueIds = useMemo(() => new Set(queue.map((t) => t.id)), [queue]);
  const downloadingIds = useMemo(
    () =>
      new Set(
        downloadJobs
          .filter((j) => j.status === 'preparing' || j.status === 'downloading')
          .map((j) => j.track.id)
      ),
    [downloadJobs]
  );

  const activeJob = useMemo(() => {
    if (!currentTrack) return null;
    return downloadJobs.find((j) => j.track.id === currentTrack.id) ?? null;
  }, [downloadJobs, currentTrack]);

  const activeDownloadsCount = useMemo(
    () => downloadJobs.filter((j) => j.status === 'preparing' || j.status === 'downloading').length,
    [downloadJobs]
  );

  const handlePlayTrack = useCallback((track: Track) => {
    setCurrentTrack(track);
    setAutoplay(true);
  }, []);

  const handleToggleQueue = useCallback((track: Track) => {
    setQueue((prev) =>
      prev.some((t) => t.id === track.id)
        ? removeTrackFromQueue(prev, track.id)
        : addTrackToQueue(prev, track)
    );
  }, []);

  const handleToggleSave = useCallback((track: Track) => {
    setSaved((prev) => toggleSavedTrack(prev, track));
  }, []);

  const playbackList = useMemo(() => {
    if (queue.length > 0 && currentTrack && queue.some((t) => t.id === currentTrack.id)) {
      return queue;
    }
    if (activeTab === 'saved' && saved.length > 0) return saved;
    if (activeTab === 'queue' && queue.length > 0) return queue;
    return searchResults.length > 0 ? searchResults : FALLBACK_TRACKS;
  }, [queue, saved, searchResults, activeTab, currentTrack]);

  const handleNextTrack = useCallback(() => {
    const next = getNextTrack(playbackList, currentTrack?.id ?? null, shuffle);
    if (next) {
      setCurrentTrack(next);
      setAutoplay(true);
    }
  }, [playbackList, currentTrack, shuffle]);

  const handlePreviousTrack = useCallback(() => {
    const prev = getPreviousTrack(playbackList, currentTrack?.id ?? null);
    if (prev) {
      setCurrentTrack(prev);
      setAutoplay(true);
    }
  }, [playbackList, currentTrack]);

  // Resilient streaming download runner with automatic format fallback
  const executeDownload = useCallback(
    async (
      track: Track,
      format: DownloadFormat,
      explicitItag?: number,
      customExt?: string
    ) => {
      const opt =
        DOWNLOAD_FORMAT_OPTIONS.find((f) => f.id === format) || DOWNLOAD_FORMAT_OPTIONS[1];
      const jobId = `${track.id}-${Date.now()}`;
      const label = explicitItag && customExt ? `Raw .${customExt.toUpperCase()} (itag ${explicitItag})` : opt.label;

      const initialJob: DownloadJob = {
        jobId,
        track,
        format,
        formatLabel: label,
        status: 'preparing',
        receivedBytes: 0,
        totalBytes: null,
        createdAt: Date.now(),
      };

      setDownloadJobs((prev) => [initialJob, ...prev.slice(0, 39)]);

      const updateJob = (patch: Partial<DownloadJob>) => {
        setDownloadJobs((prev) =>
          prev.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j))
        );
      };

      // Build ordered attempt sequence so MP3 automatically falls back to direct M4A/WebM if needed
      const attempts: { fmt: DownloadFormat; ext: string; itag?: number; label: string }[] = [
        { fmt: format, ext: customExt || opt.extension, itag: explicitItag, label },
      ];
      if (!explicitItag && (format === 'mp3-320' || format === 'mp3-192')) {
        attempts.push({ fmt: 'm4a', ext: 'm4a', label: 'M4A Direct (Fallback)' });
        attempts.push({ fmt: 'webm', ext: 'webm', label: 'WebM Opus (Fallback)' });
      } else if (!explicitItag && format === 'm4a') {
        attempts.push({ fmt: 'webm', ext: 'webm', label: 'WebM Opus (Fallback)' });
      }

      let lastError = 'Download failed.';
      let lastAttempts: DownloadAttempt[] = [];

      for (const attempt of attempts) {
        try {
          updateJob({ status: 'preparing', formatLabel: attempt.label, error: undefined });
          const url = buildDownloadUrl(track, attempt.fmt, attempt.itag);
          const response = await fetch(url);

          if (!response.ok) {
            let reason = `HTTP ${response.status}`;
            let isBotGate = false;
            try {
              const errJson = await response.json();
              if (errJson?.error) reason = errJson.error;
              if (errJson?.code === 'BOT_GATE') isBotGate = true;
              if (Array.isArray(errJson?.attempts) && errJson.attempts.length > 0) {
                lastAttempts = errJson.attempts as DownloadAttempt[];
              }
            } catch {
              // Non-JSON error response
            }
            lastError = reason;
            if (isBotGate || lastAttempts.length >= 2) {
              break;
            }
            continue;
          }

          const contentLengthHeader = response.headers.get('content-length');
          const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : null;
          const engine = response.headers.get('x-download-engine') || undefined;
          const sourceService = response.headers.get('x-download-source') || undefined;
          const traceAttempts = parseDownloadTraceHeader(response.headers.get('x-download-trace'));
          const contentType = (response.headers.get('content-type') || 'application/octet-stream').toLowerCase();

          // Guard against saving error JSON/HTML responses as corrupted audio files
          if (contentType.includes('application/json') || contentType.includes('text/html') || contentType.includes('text/plain')) {
            lastError = 'Server returned an error instead of an audio file.';
            continue;
          }

          updateJob({
            status: 'downloading',
            totalBytes: Number.isFinite(totalBytes) ? totalBytes : null,
            engine,
            sourceService,
            attempts: traceAttempts.length > 0 ? traceAttempts : undefined,
          });

          const chunks: Uint8Array[] = [];
          let receivedBytes = 0;

          if (response.body) {
            const reader = response.body.getReader();
            let lastUiTick = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                chunks.push(value);
                receivedBytes += value.byteLength;
                const now = Date.now();
                if (now - lastUiTick > 140) {
                  lastUiTick = now;
                  updateJob({ receivedBytes });
                }
              }
            }
          } else {
            const buf = new Uint8Array(await response.arrayBuffer());
            chunks.push(buf);
            receivedBytes = buf.byteLength;
          }

          if (receivedBytes < 1024 || (totalBytes && totalBytes > 0 && receivedBytes < totalBytes)) {
            lastError = 'Download stream was interrupted before completion. Please try again.';
            continue;
          }

          const blob = new Blob(chunks as BlobPart[], { type: contentType });
          const objectUrl = URL.createObjectURL(blob);
          const anchor = document.createElement('a');
          anchor.href = objectUrl;
          anchor.download = buildSafeClientFilename(track.title, attempt.ext);
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);

          updateJob({
            status: 'completed',
            receivedBytes,
            totalBytes: totalBytes || receivedBytes,
            engine,
            sourceService,
            attempts: traceAttempts.length > 0 ? traceAttempts : undefined,
            completedAt: Date.now(),
          });
          return;
        } catch (err) {
          lastError = err instanceof Error ? err.message : 'Network error during download.';
        }
      }

      updateJob({
        status: 'error',
        error: lastError,
        attempts: lastAttempts.length > 0 ? lastAttempts : undefined,
      });
    },
    []
  );

  const handleDownloadAllQueue = useCallback(async () => {
    if (queue.length === 0) return;
    setActiveTab('downloads');
    for (const track of queue) {
      await executeDownload(track, selectedFormat);
    }
  }, [queue, selectedFormat, executeDownload]);

  const activeGenreLabel =
    DISCOVERY_GENRES.find((g) => g.id === activeGenre)?.label ?? 'Discover';

  return (
    <div className="min-h-screen bg-black text-[#F4F2EC] flex flex-col">
      <TopBar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        queueCount={queue.length}
        savedCount={saved.length}
        activeDownloadsCount={activeDownloadsCount}
        currentTrack={currentTrack}
        onQuickDownloadCurrent={() => {
          if (currentTrack) {
            executeDownload(currentTrack, selectedFormat);
          }
        }}
        onFocusSearch={() => {
          handleSelectTab('discover');
          window.setTimeout(() => {
            searchInputRef.current?.focus();
          }, 50);
        }}
      />

      {activeTab !== 'docs' && activeTab !== 'demo' && activeTab !== 'admin' && (
        <SearchBar
          query={query}
          onQueryChange={setQuery}
          onSubmitSearch={(q) => runSearch(q, { genreId: null })}
          activeGenre={activeGenre}
          onSelectGenre={(genreId, genreQuery) => {
            setQuery('');
            runSearch(genreQuery, { genreId });
          }}
          accent={accent}
          onChangeAccent={setAccent}
          isSearching={isSearching}
          inputRef={searchInputRef}
        />
      )}

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {activeTab === 'docs' ? (
          <ApiDocsView onOpenDemo={() => handleSelectTab('demo')} />
        ) : activeTab === 'demo' ? (
          <ApiDemoView onOpenDocs={() => handleSelectTab('docs')} />
        ) : activeTab === 'admin' ? (
          <ErrorBoundary fallbackTitle="Admin Panel Error">
            <AdminCookiesView />
          </ErrorBoundary>
        ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Right/Sticky Studio Deck — appears above list on mobile when playing, right column on desktop */}
          <div className="order-1 lg:order-2 lg:col-span-5 lg:sticky lg:top-20">
            <PlayerDeck
              track={currentTrack}
              autoplay={autoplay}
              isSaved={currentTrack ? savedIds.has(currentTrack.id) : false}
              loop={loop}
              shuffle={shuffle}
              selectedFormat={selectedFormat}
              activeJob={activeJob}
              onSelectFormat={setSelectedFormat}
              onDownloadTrack={executeDownload}
              onPrevious={handlePreviousTrack}
              onNext={handleNextTrack}
              onToggleLoop={() => setLoop((v) => !v)}
              onToggleShuffle={() => setShuffle((v) => !v)}
              onToggleSave={handleToggleSave}
              onRecordCompleted={(capturedTrack, bytes, engine) => {
                setDownloadJobs((prev) => [
                  {
                    jobId: `cap-${capturedTrack.id}-${Date.now()}`,
                    track: capturedTrack,
                    format: selectedFormat,
                    formatLabel: 'MP3 Live Capture',
                    status: 'completed',
                    receivedBytes: bytes,
                    totalBytes: bytes,
                    engine,
                    sourceService: 'Live Capture',
                    attempts: [
                      {
                        service: 'Live Capture',
                        status: 'success',
                        detail: 'Browser tab digital audio',
                      },
                    ],
                    createdAt: Date.now(),
                    completedAt: Date.now(),
                  },
                  ...prev.slice(0, 39),
                ]);
              }}
            />
          </div>

          {/* Left/Primary Track Workspace */}
          <div className="order-2 lg:order-1 lg:col-span-7 min-w-0">
            {activeTab === 'discover' && (
              <TrackList
                heading={
                  submittedQuery ? `Results for "${submittedQuery}"` : `${activeGenreLabel} Music`
                }
                subtitle={
                  isSearching
                    ? 'Searching YouTube catalog...'
                    : `${searchResults.length} playable tracks · Click any row to stream or save`
                }
                tracks={searchResults}
                currentTrackId={currentTrack?.id ?? null}
                savedIds={savedIds}
                queueIds={queueIds}
                downloadingIds={downloadingIds}
                isLoading={isSearching}
                error={searchError}
                emptyTitle="No matching songs found"
                emptyDescription="Try another artist, song title, or paste a direct YouTube video link into the open search bar above."
                emptyActionLabel="Reset to Trending"
                onEmptyAction={() => {
                  setQuery('');
                  runSearch(DISCOVERY_GENRES[0].query, { genreId: DISCOVERY_GENRES[0].id });
                }}
                onPlayTrack={handlePlayTrack}
                onQuickDownload={(track) => executeDownload(track, selectedFormat)}
                onToggleQueue={handleToggleQueue}
                onToggleSave={handleToggleSave}
                mode="discover"
              />
            )}

            {activeTab === 'queue' && (
              <TrackList
                heading="Up Next Queue"
                subtitle={`${queue.length} track${queue.length === 1 ? '' : 's'} queued · Batch download all at once`}
                tracks={queue}
                currentTrackId={currentTrack?.id ?? null}
                savedIds={savedIds}
                queueIds={queueIds}
                downloadingIds={downloadingIds}
                isLoading={false}
                error={null}
                emptyTitle="Your queue is empty"
                emptyDescription="Add songs from Discover or Saved to line up playback or batch download them together."
                emptyActionLabel="Explore Songs"
                onEmptyAction={() => setActiveTab('discover')}
                onPlayTrack={handlePlayTrack}
                onQuickDownload={(track) => executeDownload(track, selectedFormat)}
                onToggleQueue={handleToggleQueue}
                onToggleSave={handleToggleSave}
                mode="queue"
                onClearList={() => setQueue([])}
                onDownloadAllQueue={handleDownloadAllQueue}
              />
            )}

            {activeTab === 'saved' && (
              <TrackList
                heading="Saved Library"
                subtitle={`${saved.length} saved track${saved.length === 1 ? '' : 's'} stored locally`}
                tracks={saved}
                currentTrackId={currentTrack?.id ?? null}
                savedIds={savedIds}
                queueIds={queueIds}
                downloadingIds={downloadingIds}
                isLoading={false}
                error={null}
                emptyTitle="No saved tracks yet"
                emptyDescription="Bookmark any track while browsing to keep it ready for instant playback and downloading."
                emptyActionLabel="Discover Music"
                onEmptyAction={() => setActiveTab('discover')}
                onPlayTrack={handlePlayTrack}
                onQuickDownload={(track) => executeDownload(track, selectedFormat)}
                onToggleQueue={handleToggleQueue}
                onToggleSave={handleToggleSave}
                mode="saved"
                onClearList={() => setSaved([])}
              />
            )}

            {activeTab === 'downloads' && (
              <DownloadsView
                jobs={downloadJobs}
                onRetryDownload={(track, fmt) => executeDownload(track, fmt)}
                onPlayTrack={handlePlayTrack}
                onClearHistory={() =>
                  setDownloadJobs((prev) =>
                    prev.filter((j) => j.status === 'preparing' || j.status === 'downloading')
                  )
                }
                onBrowseDiscover={() => setActiveTab('discover')}
              />
            )}
          </div>
        </div>
        )}
      </main>
    </div>
  );
}
