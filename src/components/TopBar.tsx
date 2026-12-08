import { Download, Lock } from 'lucide-react';
import type { ActiveTab, Track } from '../types/music';

interface TopBarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  queueCount: number;
  savedCount: number;
  activeDownloadsCount: number;
  currentTrack: Track | null;
  onQuickDownloadCurrent: () => void;
  onFocusSearch: () => void;
}

export function TopBar({
  activeTab,
  onSelectTab,
  queueCount,
  savedCount,
  activeDownloadsCount,
  currentTrack,
  onQuickDownloadCurrent,
  onFocusSearch,
}: TopBarProps) {
  const navItems: { id: ActiveTab; label: string; count?: number }[] = [
    { id: 'discover', label: 'Discover' },
    { id: 'queue', label: 'Queue', count: queueCount },
    { id: 'saved', label: 'Saved', count: savedCount },
    { id: 'downloads', label: 'Downloads', count: activeDownloadsCount },
    { id: 'docs', label: 'API Docs' },
    { id: 'demo', label: 'Live Demo' },
  ];

  return (
    <header className="sticky top-0 z-30 bg-black/95 backdrop-blur-md border-b border-[#1C1C1A]">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-4 sm:gap-6">
        {/* Zone 1: Brand wordmark (single element) */}
        <button
          type="button"
          onClick={() => onSelectTab('discover')}
          className="font-display text-lg sm:text-xl font-bold tracking-tight text-[#F4F2EC] hover:text-[var(--accent)] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--accent)]"
        >
          NOIRWAVE
        </button>

        {/* Zone 2: Clean single-line text nav links */}
        <nav aria-label="Primary navigation" className="flex items-center gap-3.5 sm:gap-6 overflow-x-auto no-scrollbar">
          {navItems.map((item) => {
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-4 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                  isActive ? 'text-[#F4F2EC]' : 'text-[#8E8E89] hover:text-[#F4F2EC]'
                }`}
              >
                <span>{item.label}</span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="ml-1.5 font-mono text-xs tabular-nums text-[var(--accent)]">
                    {item.count}
                  </span>
                )}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Admin lock button + 1 primary action */}
        <div className="shrink-0 flex items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectTab('admin')}
            aria-label="Admin"
            title="Admin"
            aria-current={activeTab === 'admin' ? 'page' : undefined}
            className={`p-2 rounded-md border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
              activeTab === 'admin'
                ? 'bg-[#171715] border-[var(--accent)] text-[var(--accent)]'
                : 'bg-transparent border-[#22221F] text-[#7D7D78] hover:text-[#F4F2EC] hover:border-[#3A3A35]'
            }`}
          >
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          {currentTrack ? (
            <button
              type="button"
              onClick={onQuickDownloadCurrent}
              className="inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-semibold rounded-md bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Download Track</span>
              <span className="sm:hidden">Save MP3</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onFocusSearch}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold rounded-md bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              Paste URL
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
