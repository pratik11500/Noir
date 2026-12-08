import { Link2, Search, X } from 'lucide-react';
import type { FormEvent, RefObject } from 'react';
import type { AccentTheme } from '../types/music';
import { ACCENT_THEMES, DISCOVERY_GENRES, extractClientVideoId } from '../utils/musicLogic';

interface SearchBarProps {
  query: string;
  onQueryChange: (value: string) => void;
  onSubmitSearch: (query: string) => void;
  activeGenre: string | null;
  onSelectGenre: (genreId: string, genreQuery: string) => void;
  accent: AccentTheme;
  onChangeAccent: (accent: AccentTheme) => void;
  isSearching: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
}

export function SearchBar({
  query,
  onQueryChange,
  onSubmitSearch,
  activeGenre,
  onSelectGenre,
  accent,
  onChangeAccent,
  isSearching,
  inputRef,
}: SearchBarProps) {
  const isDirectUrl = Boolean(extractClientVideoId(query));

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      onSubmitSearch(query.trim());
    }
  };

  return (
    <section
      aria-label="Open music search"
      className="border-b border-[#1A1A18] bg-black"
    >
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 sm:py-5 space-y-3.5">
        {/* Always-open Search Form */}
        <form onSubmit={handleSubmit} className="flex items-stretch gap-2.5">
          <div className="relative flex-1 min-w-0">
            <label htmlFor="noirwave-search-input" className="sr-only">
              Search songs, artists, or paste a YouTube link
            </label>
            <div className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-[#787872]">
              {isDirectUrl ? (
                <Link2 className="w-4 h-4 text-[var(--accent)]" aria-hidden="true" />
              ) : (
                <Search className="w-4 h-4" aria-hidden="true" />
              )}
            </div>
            <input
              ref={inputRef}
              id="noirwave-search-input"
              type="search"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="Search any song, artist, album, or paste a YouTube URL..."
              autoComplete="off"
              spellCheck={false}
              className="w-full h-12 pl-10 pr-10 rounded-lg bg-[#0B0B0A] border border-[#242421] text-[15px] text-[#F4F2EC] placeholder:text-[#666660] focus:outline-none focus:border-[var(--accent)] transition-colors"
            />
            {query.length > 0 && (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => {
                  onQueryChange('');
                  inputRef.current?.focus();
                }}
                className="absolute inset-y-0 right-2.5 my-auto w-8 h-8 flex items-center justify-center rounded text-[#8E8E89] hover:text-[#F4F2EC] cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={isSearching || !query.trim()}
            className={`h-12 px-5 sm:px-6 rounded-lg font-semibold text-sm transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
              query.trim() && !isSearching
                ? 'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer'
                : 'bg-[#141412] border border-[#242421] text-[#7A7A74] cursor-not-allowed'
            }`}
          >
            {isSearching ? 'Searching...' : isDirectUrl ? 'Load Link' : 'Search'}
          </button>
        </form>

        {/* Genre Discovery Tabs + Accent Color Combo Selector */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="group"
            aria-label="Music categories"
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 max-w-full"
          >
            {DISCOVERY_GENRES.map((genre) => {
              const selected = activeGenre === genre.id;
              return (
                <button
                  key={genre.id}
                  type="button"
                  onClick={() => onSelectGenre(genre.id, genre.query)}
                  aria-pressed={selected}
                  className={`px-3 py-1.5 text-xs sm:text-[13px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] ${
                    selected
                      ? 'bg-[#171715] text-[#F4F2EC] border border-[var(--accent-border)]'
                      : 'text-[#8E8E89] border border-transparent hover:text-[#F4F2EC] hover:bg-[#0E0E0D]'
                  }`}
                >
                  {genre.label}
                </button>
              );
            })}
          </div>

          {/* Curated #000 Accent Combo Switcher */}
          <div
            role="group"
            aria-label="Accent color combo"
            className="flex items-center gap-2 shrink-0"
          >
            <span className="text-xs text-[#6E6E68] hidden sm:inline">Accent</span>
            <div className="flex items-center gap-1.5 bg-[#0B0B0A] border border-[#1E1E1C] rounded-md p-1">
              {ACCENT_THEMES.map((t) => {
                const active = accent === t.id;
                const shortName = t.id === 'orange' ? 'Orange' : t.id === 'lime' ? 'Lime' : 'Cobalt';
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => onChangeAccent(t.id)}
                    aria-label={`Switch color combo to ${t.label}`}
                    aria-pressed={active}
                    title={t.label}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-[#1D1D1A] text-[#F4F2EC]'
                        : 'text-[#7C7C76] hover:text-[#F4F2EC]'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-2.5 rounded-sm shrink-0"
                      style={{ backgroundColor: t.hex }}
                    />
                    <span className="hidden md:inline">{shortName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
