import type { AccentTheme, DownloadAttempt, DownloadFormat, Track } from '../types/music';

export interface GenrePreset {
  id: string;
  label: string;
  query: string;
}

export const DISCOVERY_GENRES: GenrePreset[] = [
  { id: 'trending', label: 'Trending', query: 'official music video 2025 hits' },
  { id: 'electronic', label: 'Electronic', query: 'daft punk electronic synthwave mix' },
  { id: 'lofi', label: 'Lo-Fi', query: 'lofi hip hop chill beats study' },
  { id: 'hiphop', label: 'Hip-Hop', query: 'hip hop rap official audio hits' },
  { id: 'indie', label: 'Indie', query: 'indie alternative rock best tracks' },
  { id: 'acoustic', label: 'Acoustic', query: 'acoustic unplugged live session music' },
  { id: 'desi', label: 'Desi', query: 'arijit singh bollywood hindi songs' },
];

export interface FormatOption {
  id: DownloadFormat;
  label: string;
  shortLabel: string;
  apiFormat: 'mp3' | 'm4a' | 'webm' | 'mp4';
  bitrate?: '192' | '320';
  extension: string;
  note: string;
}

export const DOWNLOAD_FORMAT_OPTIONS: FormatOption[] = [
  {
    id: 'mp3-320',
    label: 'MP3 320k',
    shortLabel: 'MP3 320',
    apiFormat: 'mp3',
    bitrate: '320',
    extension: 'mp3',
    note: 'Max MP3 quality with ID3 tags',
  },
  {
    id: 'mp3-192',
    label: 'MP3 192k',
    shortLabel: 'MP3 192',
    apiFormat: 'mp3',
    bitrate: '192',
    extension: 'mp3',
    note: 'Balanced size & crisp sound',
  },
  {
    id: 'm4a',
    label: 'M4A Fast',
    shortLabel: 'M4A',
    apiFormat: 'm4a',
    extension: 'm4a',
    note: 'Direct AAC stream, instant save',
  },
  {
    id: 'webm',
    label: 'WebM Opus',
    shortLabel: 'OPUS',
    apiFormat: 'webm',
    extension: 'webm',
    note: 'Direct Opus audio stream',
  },
  {
    id: 'mp4',
    label: 'MP4 Video',
    shortLabel: 'MP4',
    apiFormat: 'mp4',
    extension: 'mp4',
    note: 'Combined video + audio file',
  },
];

export const ACCENT_THEMES: { id: AccentTheme; label: string; hex: string }[] = [
  { id: 'orange', label: 'Signal Orange', hex: '#FF4D00' },
  { id: 'lime', label: 'Acid Lime', hex: '#CCFF00' },
  { id: 'cobalt', label: 'Cobalt Pulse', hex: '#3B82F6' },
];

export const FALLBACK_TRACKS: Track[] = [
  {
    id: 'a5uQMwRMHcs',
    title: 'Daft Punk - Instant Crush (Official Video) ft. Julian Casablancas',
    artist: 'Daft Punk',
    durationText: '5:39',
    durationSeconds: 339,
    viewsText: '680M views',
    publishedText: '11 years ago',
    thumbnail: 'https://i.ytimg.com/vi/a5uQMwRMHcs/hqdefault.jpg',
  },
  {
    id: '4NRXx6U8ABQ',
    title: 'The Weeknd - Blinding Lights (Official Video)',
    artist: 'The Weeknd',
    durationText: '4:23',
    durationSeconds: 263,
    viewsText: '880M views',
    publishedText: '5 years ago',
    thumbnail: 'https://i.ytimg.com/vi/4NRXx6U8ABQ/hqdefault.jpg',
  },
  {
    id: 'pRpeEdMmmQ0',
    title: 'Shakira - Waka Waka (This Time for Africa)',
    artist: 'Shakira',
    durationText: '3:31',
    durationSeconds: 211,
    viewsText: '4.1B views',
    publishedText: '14 years ago',
    thumbnail: 'https://i.ytimg.com/vi/pRpeEdMmmQ0/hqdefault.jpg',
  },
  {
    id: 'fJ9rUzIMcZQ',
    title: 'Queen – Bohemian Rhapsody (Official Video Remastered)',
    artist: 'Queen Official',
    durationText: '5:59',
    durationSeconds: 359,
    viewsText: '1.8B views',
    publishedText: '16 years ago',
    thumbnail: 'https://i.ytimg.com/vi/fJ9rUzIMcZQ/hqdefault.jpg',
  },
  {
    id: '5qap5aO4i9A',
    title: 'Lofi Girl — Midnight Chill Beats to Relax & Study',
    artist: 'Lofi Girl',
    durationText: '4:12',
    durationSeconds: 252,
    viewsText: '140M views',
    publishedText: '4 years ago',
    thumbnail: 'https://i.ytimg.com/vi/5qap5aO4i9A/hqdefault.jpg',
  },
];

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function extractClientVideoId(input: string): string | null {
  const trimmed = (input || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(normalized);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const seg = url.pathname.split('/').filter(Boolean)[0] ?? '';
      return /^[a-zA-Z0-9_-]{11}$/.test(seg) ? seg : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length >= 2 && ['embed', 'shorts', 'live', 'v'].includes(parts[0])) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function buildDownloadUrl(
  track: Track,
  format: DownloadFormat,
  explicitItag?: number
): string {
  const opt = DOWNLOAD_FORMAT_OPTIONS.find((f) => f.id === format) || DOWNLOAD_FORMAT_OPTIONS[1];
  const params = new URLSearchParams({
    v: track.id,
    format: opt.apiFormat,
    title: track.title.slice(0, 120),
    artist: track.artist.slice(0, 80),
  });
  if (track.durationSeconds > 0) {
    params.set('dur', String(track.durationSeconds));
  }
  if (opt.bitrate) {
    params.set('bitrate', opt.bitrate);
  }
  if (typeof explicitItag === 'number' && Number.isFinite(explicitItag) && explicitItag > 0) {
    params.set('itag', String(explicitItag));
  }
  return `/api/download?${params.toString()}`;
}

export function buildSafeClientFilename(title: string, ext: string): string {
  const cleanExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
  const base = (title || 'noirwave-track')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 85);
  return `${base || 'noirwave-track'}.${cleanExt}`;
}

export function addTrackToQueue(queue: Track[], track: Track): Track[] {
  if (queue.some((t) => t.id === track.id)) {
    return queue;
  }
  return [...queue, track];
}

export function removeTrackFromQueue(queue: Track[], trackId: string): Track[] {
  return queue.filter((t) => t.id !== trackId);
}

export function toggleSavedTrack(saved: Track[], track: Track): Track[] {
  if (saved.some((t) => t.id === track.id)) {
    return saved.filter((t) => t.id !== track.id);
  }
  return [track, ...saved];
}

export function getNextTrack(
  list: Track[],
  currentId: string | null,
  shuffle: boolean,
  randomFn: () => number = Math.random
): Track | null {
  if (list.length === 0) return null;
  if (!currentId) return list[0];
  if (shuffle && list.length > 1) {
    const candidates = list.filter((t) => t.id !== currentId);
    const pick = Math.floor(randomFn() * candidates.length);
    return candidates[Math.min(pick, candidates.length - 1)] || list[0];
  }
  const idx = list.findIndex((t) => t.id === currentId);
  if (idx === -1) return list[0];
  return list[(idx + 1) % list.length];
}

export function getPreviousTrack(list: Track[], currentId: string | null): Track | null {
  if (list.length === 0) return null;
  if (!currentId) return list[0];
  const idx = list.findIndex((t) => t.id === currentId);
  if (idx === -1) return list[0];
  return list[(idx - 1 + list.length) % list.length];
}

const VALID_SERVICES = new Set([
  'YouTube',
  'JioSaavn',
  'SoundCloud',
  'Audius',
  'Dailymotion',
  'Internet Archive',
  'Live Capture',
]);

export function parseDownloadTraceHeader(rawHeader: string | null): DownloadAttempt[] {
  if (!rawHeader) return [];
  try {
    const decoded = decodeURIComponent(rawHeader);
    const parsed = JSON.parse(decoded);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is DownloadAttempt =>
          Boolean(item) &&
          typeof item === 'object' &&
          VALID_SERVICES.has(item.service) &&
          (item.status === 'success' || item.status === 'failed') &&
          typeof item.detail === 'string'
      )
      .slice(0, 8);
  } catch {
    return [];
  }
}
