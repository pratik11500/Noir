import { AlertCircle, CheckCircle2, Download, Loader2, Play, Trash2 } from 'lucide-react';
import type { DownloadFormat, DownloadJob, Track } from '../types/music';
import { formatBytes } from '../utils/musicLogic';
import { DownloadServiceTrace } from './DownloadServiceTrace';

interface DownloadsViewProps {
  jobs: DownloadJob[];
  onRetryDownload: (track: Track, format: DownloadFormat) => void;
  onPlayTrack: (track: Track) => void;
  onClearHistory: () => void;
  onBrowseDiscover: () => void;
}

export function DownloadsView({
  jobs,
  onRetryDownload,
  onPlayTrack,
  onClearHistory,
  onBrowseDiscover,
}: DownloadsViewProps) {
  return (
    <section aria-label="Downloads manager" className="min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-3 pb-4 border-b border-[#1A1A18]">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-[#F4F2EC]">
            Downloads
          </h1>
          <p className="text-xs sm:text-sm text-[#8E8E89] mt-0.5">
            Active transfers and saved audio or video files on this device.
          </p>
        </div>

        {jobs.length > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#262622] text-[#9E9E98] hover:text-[#F4F2EC] hover:border-[#3A3A35] transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Clear History
          </button>
        )}
      </div>

      {jobs.length === 0 ? (
        <div className="py-16 px-4 text-center border-b border-[#161614]">
          <p className="font-display text-lg font-medium text-[#F4F2EC]">No downloads yet</p>
          <p className="text-sm text-[#8E8E89] mt-1.5 max-w-md mx-auto">
            Click Download on any song to save MP3, M4A, Opus, or MP4 files directly to your computer.
          </p>
          <button
            type="button"
            onClick={onBrowseDiscover}
            className="mt-5 px-4 py-2 text-sm font-semibold rounded-md bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors cursor-pointer"
          >
            Browse Songs
          </button>
        </div>
      ) : (
        <ul className="divide-y divide-[#161614]" data-testid="downloads-list">
          {jobs.map((job) => {
            const pct =
              job.totalBytes && job.totalBytes > 0
                ? Math.min(100, Math.round((job.receivedBytes / job.totalBytes) * 100))
                : null;

            return (
              <li
                key={job.jobId}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <img
                    src={job.track.thumbnail}
                    alt={`${job.track.title} artwork`}
                    referrerPolicy="no-referrer"
                    className="w-16 h-10 rounded object-cover bg-[#141412] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#F4F2EC] truncate">{job.track.title}</p>
                    <div className="mt-1 flex items-center flex-wrap gap-x-1.5 text-xs text-[#8E8E89]">
                      <span>{job.formatLabel}</span>
                      {job.sourceService && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-[#D4D2CC]">from {job.sourceService}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        {formatBytes(job.receivedBytes)}
                        {job.totalBytes ? ` / ${formatBytes(job.totalBytes)}` : ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      {job.status === 'completed' && (
                        <span className="inline-flex items-center gap-1 text-[#4ADE80]">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Saved
                        </span>
                      )}
                      {(job.status === 'preparing' || job.status === 'downloading') && (
                        <span className="inline-flex items-center gap-1 text-[var(--accent)]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          {job.status === 'preparing'
                            ? 'Trying YouTube → JioSaavn → SoundCloud → Audius → Dailymotion → Archive...'
                            : pct !== null
                              ? `${pct}%`
                              : 'Streaming...'}
                        </span>
                      )}
                      {job.status === 'error' && (
                        <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          {job.error || 'Failed'}
                        </span>
                      )}
                    </div>
                    {job.attempts && job.attempts.length > 0 && (
                      <div className="mt-1.5">
                        <DownloadServiceTrace attempts={job.attempts} />
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onPlayTrack(job.track)}
                    aria-label={`Play ${job.track.title}`}
                    className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium bg-[#141412] text-[#E6E4DE] hover:bg-[#1E1E1B] transition-colors cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                    Play
                  </button>
                  <button
                    type="button"
                    onClick={() => onRetryDownload(job.track, job.format)}
                    aria-label={`Download ${job.track.title} again`}
                    className="h-9 px-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium border border-[#262622] text-[#D4D2CC] hover:border-[var(--accent)] hover:text-[#F4F2EC] transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    {job.status === 'error' ? 'Retry' : 'Save Again'}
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
