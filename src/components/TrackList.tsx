import { Bookmark, Download, ListPlus, Music, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Track } from '../types/music';

interface TrackListProps {
  heading: string;
  subtitle: string;
  tracks: Track[];
  currentTrackId: string | null;
  savedIds: Set<string>;
  queueIds: Set<string>;
  downloadingIds: Set<string>;
  isLoading: boolean;
  error: string | null;
  emptyTitle: string;
  emptyDescription: string;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  onPlayTrack: (track: Track) => void;
  onQuickDownload: (track: Track) => void;
  onToggleQueue: (track: Track) => void;
  onToggleSave: (track: Track) => void;
  mode: 'discover' | 'queue' | 'saved';
  onClearList?: () => void;
  onDownloadAllQueue?: () => void;
}

function TrackThumbnail({ track, isActive }: { track: Track; isActive: boolean }) {
  const [failed, setFailed] = useState(false);

  if (failed || !track.thumbnail) {
    return (
      <div className="w-20 h-12 sm:w-24 sm:h-14 rounded-md bg-[#141412] border border-[#242420] flex items-center justify-center shrink-0">
        <Music className="w-5 h-5 text-[#666660]" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="relative w-20 h-12 sm:w-24 sm:h-14 rounded-md overflow-hidden bg-[#111110] shrink-0">
      <img
        src={track.thumbnail}
        alt={`${track.title} cover artwork`}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className="w-full h-full object-cover"
      />
      <div
        className={`absolute inset-0 flex items-center justify-center transition-opacity ${
          isActive
            ? 'bg-black/55 opacity-100'
            : 'bg-black/45 opacity-0 group-hover:opacity-100'
        }`}
      >
        <Play
          className={`w-5 h-5 ${isActive ? 'text-[var(--accent)] fill-[var(--accent)]' : 'text-white fill-white'}`}
          aria-hidden="true"
        />
      </div>
    </div>
  );
}

export function TrackList({
  heading,
  subtitle,
  tracks,
  currentTrackId,
  savedIds,
  queueIds,
  downloadingIds,
  isLoading,
  error,
  emptyTitle,
  emptyDescription,
  emptyActionLabel,
  onEmptyAction,
  onPlayTrack,
  onQuickDownload,
  onToggleQueue,
  onToggleSave,
  mode,
  onClearList,
  onDownloadAllQueue,
}: TrackListProps) {
  return (
    <section aria-label={heading} className="min-w-0">
      {/* Section Header */}
      <div className="flex flex-wrap items-end justify-between gap-3 pb-4 border-b border-[#1A1A18]">
        <div className="min-w-0">
          <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[#F4F2EC] text-balance">
            {heading}
          </h1>
          <p className="text-xs sm:text-sm text-[#8E8E89] mt-0.5">{subtitle}</p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {mode === 'queue' && tracks.length > 0 && onDownloadAllQueue && (
            <button
              type="button"
              onClick={onDownloadAllQueue}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download All ({tracks.length})
            </button>
          )}
          {(mode === 'queue' || mode === 'saved') && tracks.length > 0 && onClearList && (
            <button
              type="button"
              onClick={onClearList}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-[#262622] text-[#9E9E98] hover:text-[#F4F2EC] hover:border-[#3A3A35] transition-colors whitespace-nowrap cursor-pointer"
            >
              Clear {mode === 'queue' ? 'Queue' : 'Saved'}
            </button>
          )}
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="mt-4 px-4 py-3 rounded-lg bg-[#160B0B] border border-[#4A1C1C] text-sm text-[#FCA5A5] flex items-center justify-between gap-3"
        >
          <span>{error}</span>
        </div>
      )}

      {/* Loading Skeletons */}
      {isLoading ? (
        <div className="divide-y divide-[#151513] mt-1" aria-busy="true" aria-label="Loading tracks">
          {Array.from({ length: 7 }).map((_, idx) => (
            <div key={idx} className="py-3 flex items-center gap-3.5 animate-pulse">
              <div className="w-20 h-12 sm:w-24 sm:h-14 rounded-md bg-[#141412] shrink-0" />
              <div className="flex-1 min-w-0 space-y-2">
                <div className="h-4 w-3/4 rounded bg-[#161614]" />
                <div className="h-3 w-2/5 rounded bg-[#121210]" />
              </div>
              <div className="w-20 h-8 rounded bg-[#141412] shrink-0" />
            </div>
          ))}
        </div>
      ) : tracks.length === 0 ? (
        <div className="py-16 px-4 text-center border-b border-[#161614]">
          <p className="font-display text-lg font-medium text-[#F4F2EC]">{emptyTitle}</p>
          <p className="text-sm text-[#8E8E89] mt-1.5 max-w-md mx-auto">{emptyDescription}</p>
          {emptyActionLabel && onEmptyAction && (
            <button
              type="button"
              onClick={onEmptyAction}
              className="mt-5 px-4 py-2 text-sm font-semibold rounded-md bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
            >
              {emptyActionLabel}
            </button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-[#161614]" data-testid="track-list">
          {tracks.map((track, idx) => {
            const isActive = currentTrackId === track.id;
            const isSaved = savedIds.has(track.id);
            const isQueued = queueIds.has(track.id);
            const isDownloading = downloadingIds.has(track.id);

            return (
              <li
                key={track.id}
                className={`group py-3 px-2 -mx-2 rounded-lg flex items-center gap-3 sm:gap-4 transition-colors ${
                  isActive ? 'bg-[#121210]' : 'hover:bg-[#0C0C0B]'
                }`}
              >
                {/* Index number */}
                <span
                  aria-hidden="true"
                  className={`hidden sm:inline-block w-6 text-right font-mono text-xs tabular-nums shrink-0 ${
                    isActive ? 'text-[var(--accent)] font-semibold' : 'text-[#5A5A55]'
                  }`}
                >
                  {String(idx + 1).padStart(2, '0')}
                </span>

                {/* Main clickable Play button wrapping thumbnail + title/meta */}
                <button
                  type="button"
                  onClick={() => onPlayTrack(track)}
                  aria-label={`Play ${track.title} by ${track.artist}`}
                  className="flex-1 min-w-0 flex items-center gap-3 sm:gap-3.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] rounded-md"
                >
                  <TrackThumbnail track={track} isActive={isActive} />
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm sm:text-[15px] font-medium leading-snug line-clamp-1 ${
                        isActive ? 'text-[var(--accent)]' : 'text-[#F4F2EC] group-hover:text-white'
                      }`}
                    >
                      {track.title}
                    </p>
                    <div className="mt-1 flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-xs text-[#8E8E89]">
                      <span className="truncate max-w-[180px] sm:max-w-[240px]">{track.artist}</span>
                      {track.viewsText && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">{track.viewsText}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-[#A8A8A2]">
                        {track.durationText}
                      </span>
                    </div>
                  </div>
                </button>

                {/* Row Actions */}
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onQuickDownload(track)}
                    disabled={isDownloading}
                    aria-label={`Download ${track.title}`}
                    title="Download audio"
                    className={`h-9 px-2.5 sm:px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                      isDownloading
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                        : 'bg-[#141412] text-[#E6E4DE] hover:bg-[var(--accent)] hover:text-[var(--accent-ink)]'
                    }`}
                  >
                    <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span className="hidden md:inline">
                      {isDownloading ? 'Saving...' : 'Download'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleQueue(track)}
                    aria-label={
                      mode === 'queue'
                        ? `Remove ${track.title} from queue`
                        : isQueued
                          ? `Remove ${track.title} from queue`
                          : `Add ${track.title} to queue`
                    }
                    title={mode === 'queue' || isQueued ? 'Remove from queue' : 'Add to queue'}
                    className={`w-9 h-9 inline-flex items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                      mode === 'queue'
                        ? 'text-[#8E8E89] hover:text-[#EF4444] hover:bg-[#181212]'
                        : isQueued
                          ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412]'
                    }`}
                  >
                    {mode === 'queue' ? (
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <ListPlus className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleSave(track)}
                    aria-label={isSaved ? `Unsave ${track.title}` : `Save ${track.title}`}
                    title={isSaved ? 'Saved' : 'Save track'}
                    className={`w-9 h-9 inline-flex items-center justify-center rounded-md transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                      isSaved
                        ? 'text-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'text-[#8E8E89] hover:text-[#F4F2EC] hover:bg-[#141412]'
                    }`}
                  >
                    <Bookmark
                      className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
