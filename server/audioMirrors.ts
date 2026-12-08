import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import net from 'node:net';
import type { DownloadAttempt } from '../src/types/music';

const MAX_MIRROR_BYTES = 120 * 1024 * 1024;
const UNWANTED_VARIANT_WORDS = [
  'karaoke',
  'instrumental',
  'nightcore',
  'slowed',
  'reverb',
  '8d',
  'ringtone',
  'tribute',
  'lullaby',
  'chipmunk',
  'sped up',
  'speed up',
  'bass boosted',
  'piano cover',
  'guitar cover',
  'violin cover',
  'flute cover',
  'cover by',
  'melody karaoke',
];

export function isSafeSaavnMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'saavncdn.com' || host.endsWith('.saavncdn.com');
  } catch {
    return false;
  }
}

export function isSafeSoundCloudUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'api-v2.soundcloud.com' ||
      host === 'sndcdn.com' ||
      host.endsWith('.sndcdn.com') ||
      host === 'soundcloud.cloud' ||
      host.endsWith('.soundcloud.cloud') ||
      host === 'soundcloud.com' ||
      host.endsWith('.soundcloud.com')
    );
  } catch {
    return false;
  }
}

export function isSafeAudiusApiUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'audius.co' || host.endsWith('.audius.co');
  } catch {
    return false;
  }
}

export function isSafeDailymotionUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'dailymotion.com' ||
      host.endsWith('.dailymotion.com') ||
      host === 'dmcdn.net' ||
      host.endsWith('.dmcdn.net')
    );
  } catch {
    return false;
  }
}

export function isSafeArchiveUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'archive.org' || host.endsWith('.archive.org');
  } catch {
    return false;
  }
}

export function isSafePublicIp(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) {
    const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return false;
    if (a === 169 && b === 254) return false; // Link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false; // RFC1918
    if (a === 192 && b === 168) return false; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
    if (a === 198 && (b === 18 || b === 19)) return false; // Benchmark
    if (a >= 224) return false; // Multicast & reserved
    return true;
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return false;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return false; // ULA
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return false; // Link-local
    }
    if (lower.startsWith('ff')) return false; // Multicast
    const mappedV4 = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4?.[1]) {
      return isSafePublicIp(mappedV4[1]);
    }
    return true;
  }
  return false;
}

async function assertSafePublicUrl(
  rawUrl: string,
  hostPredicate?: (url: string) => boolean
): Promise<string> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Blocked unsafe redirect URL');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localhost')
  ) {
    throw new Error('Blocked private hostname');
  }
  if (hostPredicate && !hostPredicate(parsed.toString())) {
    throw new Error('Blocked disallowed host');
  }
  if (net.isIP(host)) {
    if (!isSafePublicIp(host)) {
      throw new Error('Blocked non-public IP');
    }
  } else {
    const records = await dns.lookup(host, { all: true });
    if (!records.length || records.some((r) => !isSafePublicIp(r.address))) {
      throw new Error('Blocked DNS resolution to private IP');
    }
  }
  parsed.hash = '';
  return parsed.toString();
}

async function fetchWithSafePublicRedirects(
  initialUrl: string,
  options: {
    signal?: AbortSignal;
    hostPredicate?: (url: string) => boolean;
    maxRedirects?: number;
  } = {}
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 4;
  let currentUrl = await assertSafePublicUrl(initialUrl, options.hostPredicate);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const res = await fetch(currentUrl, {
      signal: options.signal,
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc || hop === maxRedirects) {
        throw new Error(`Too many or invalid redirects (HTTP ${res.status})`);
      }
      const nextUrl = new URL(loc, currentUrl).toString();
      currentUrl = await assertSafePublicUrl(nextUrl, options.hostPredicate);
      continue;
    }

    return res;
  }

  throw new Error('Redirect limit exceeded');
}

function normalizeTokens(text: string): string[] {
  return (text || '')
    .toLowerCase()
    .replace(/&amp;|&quot;|&#039;/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !['the', 'and', 'for', 'with', 'from', 'official', 'video', 'audio', 'song', 'full', 'music', 'hd', '4k', 'lyrics', 'lyric', 'ft', 'feat', 'remastered'].includes(w));
}

export function buildAudioSearchQueries(rawTitle: string, rawArtist: string): string[] {
  const cleanedTitle = (rawTitle || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:official|music|video|audio|lyric|lyrics|hd|4k|full|remaster|remastered|visualizer|live)[^)]*\)/gi, ' ')
    .replace(/\b(full\s+video\s+song|full\s+song|video\s+song|official\s+music\s+video|official\s+video|official\s+audio|lyrical\s+video|with\s+lyrics|lyrics|4k\s+remaster|remastered|4k|hd|1080p|hq|vevo)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const segments = cleanedTitle
    .split(/[|•/–—]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);

  const primarySong = (segments[0] || cleanedTitle).slice(0, 70).trim();
  const secondHint = segments.find((s, i) => i > 0 && !/^(holi|love|sad|party|wedding|hit|best|new|latest)\s+song$/i.test(s)) || '';

  const cleanArtist = (rawArtist || '')
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\b(VEVO|Official|Music|Records|Entertainment|YRF|T-Series|Sony\s*Music(?:\s*India)?|Zee\s*Music(?:\s*Company)?|Tips\s*Official|Saregama)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const queries: string[] = [];
  if (primarySong && secondHint) {
    queries.push(`${primarySong} ${secondHint.slice(0, 35)}`.trim());
  }
  if (primarySong && cleanArtist && !primarySong.toLowerCase().includes(cleanArtist.toLowerCase())) {
    queries.push(`${primarySong} ${cleanArtist}`.trim());
  }
  if (primarySong) {
    queries.push(primarySong);
  }

  return Array.from(new Set(queries.map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean)));
}

export function scoreAudioCandidate(params: {
  targetTitle: string;
  targetArtist: string;
  targetDurationSec: number;
  candidateTitle: string;
  candidateArtist: string;
  candidateDurationSec: number;
}): number {
  const targetCombined = `${params.targetTitle} ${params.targetArtist}`.toLowerCase();
  const candCombined = `${params.candidateTitle} ${params.candidateArtist}`.toLowerCase();

  const targetTokens = new Set(normalizeTokens(params.targetTitle));
  const candTokens = new Set(normalizeTokens(`${params.candidateTitle} ${params.candidateArtist}`));

  if (targetTokens.size === 0 || candTokens.size === 0) return -100;

  let matched = 0;
  for (const tok of targetTokens) {
    if (candTokens.has(tok)) matched += 1;
  }

  // Require meaningful title overlap
  const primarySongTokens = normalizeTokens(params.targetTitle.split(/[|•(–—-]+/)[0] || params.targetTitle);
  let primaryMatched = 0;
  for (const tok of primarySongTokens) {
    if (candTokens.has(tok)) primaryMatched += 1;
  }
  const primaryRatio = primarySongTokens.length > 0 ? primaryMatched / primarySongTokens.length : 0;

  if (primaryRatio < 0.5 && matched < 2) {
    return -80;
  }

  let score = primaryRatio * 65 + (matched / Math.max(1, targetTokens.size)) * 25;

  // Artist match bonus
  const artistTokens = normalizeTokens(params.targetArtist);
  if (artistTokens.length > 0 && artistTokens.some((t) => candTokens.has(t))) {
    score += 12;
  }

  // Penalize unwanted covers/karaoke/nightcore unless explicitly requested in target title
  for (const bad of UNWANTED_VARIANT_WORDS) {
    if (candCombined.includes(bad) && !targetCombined.includes(bad)) {
      score -= 65;
    }
  }

  // Duration closeness scoring
  if (params.candidateDurationSec > 0 && params.candidateDurationSec < 45 && params.targetDurationSec > 90) {
    score -= 60; // Preview/snippet
  } else if (params.targetDurationSec > 30 && params.candidateDurationSec > 30) {
    const diff = Math.abs(params.candidateDurationSec - params.targetDurationSec);
    const ratio = diff / params.targetDurationSec;
    if (diff <= 15 || ratio <= 0.1) {
      score += 30;
    } else if (diff <= 35 || ratio <= 0.25) {
      score += 12;
    } else if (ratio > 0.65) {
      score -= 35;
    }
  }

  return Math.round(score);
}

export interface MirrorDownloadResult {
  engine: string;
  sourceService: 'JioSaavn' | 'SoundCloud' | 'Audius' | 'Dailymotion' | 'Internet Archive';
  detail: string;
  inputExt: string;
  matchedTitle: string;
  bytes: number;
  attempts: DownloadAttempt[];
}

export class MirrorFallbackError extends Error {
  attempts: DownloadAttempt[];
  constructor(message: string, attempts: DownloadAttempt[]) {
    super(message);
    this.name = 'MirrorFallbackError';
    this.attempts = attempts;
  }
}

// ============================================================================
// Engine 2: JioSaavn 320 kbps Direct Studio Audio (www.jiosaavn.com -> aac.saavncdn.com)
// ============================================================================
interface SaavnResultItem {
  song?: string;
  primary_artists?: string;
  singers?: string;
  album?: string;
  duration?: string | number;
  encrypted_media_url?: string;
  '320kbps'?: string | boolean;
}

async function tryJioSaavnMirror(
  title: string,
  artist: string,
  durationSec: number,
  destPath: string,
  signal?: AbortSignal
): Promise<MirrorDownloadResult | null> {
  const queries = buildAudioSearchQueries(title, artist);
  let bestCandidate: { item: SaavnResultItem; score: number } | null = null;

  for (const q of queries.slice(0, 2)) {
    try {
      const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&q=${encodeURIComponent(q)}&p=1&n=6`;
      const res = await fetch(searchUrl, {
        signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!res.ok) continue;
      const data = (await res.json()) as { results?: SaavnResultItem[] };
      for (const item of data.results || []) {
        if (!item.encrypted_media_url || !item.song) continue;
        const candDur = Number.parseInt(String(item.duration || '0'), 10) || 0;
        const candArtist = `${item.primary_artists || ''} ${item.singers || ''} ${item.album || ''}`;
        const score = scoreAudioCandidate({
          targetTitle: title,
          targetArtist: artist,
          targetDurationSec: durationSec,
          candidateTitle: item.song,
          candidateArtist: candArtist,
          candidateDurationSec: candDur,
        });
        if (!bestCandidate || score > bestCandidate.score) {
          bestCandidate = { item, score };
        }
      }
      if (bestCandidate && bestCandidate.score >= 70) break;
    } catch {
      if (signal?.aborted) throw new Error('Aborted');
    }
  }

  if (!bestCandidate || bestCandidate.score < 38 || !bestCandidate.item.encrypted_media_url) {
    return null;
  }

  const bitrates = bestCandidate.item['320kbps'] === 'true' || bestCandidate.item['320kbps'] === true
    ? ['320', '160']
    : ['160', '320'];

  for (const br of bitrates) {
    const authUrl = `https://www.jiosaavn.com/api.php?__call=song.generateAuthToken&url=${encodeURIComponent(bestCandidate.item.encrypted_media_url)}&bitrate=${br}&api_version=4&_format=json&ctx=web6dot0&_marker=0`;
    const authRes = await fetch(authUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!authRes.ok) continue;
    const authData = (await authRes.json()) as { status?: string; auth_url?: string };
    if (!authData.auth_url) continue;

    // Resolve to direct non-IP-bound AAC CDN path
    const parsedAuth = new URL(authData.auth_url);
    const directCdnUrl = `https://aac.saavncdn.com${parsedAuth.pathname}`;
    if (!isSafeSaavnMediaUrl(directCdnUrl)) continue;

    const audioRes = await fetch(directCdnUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    const ct = (audioRes.headers.get('content-type') || '').toLowerCase();
    if (!audioRes.ok || !audioRes.body || ct.includes('text/html')) {
      continue;
    }

    const bytes = await writeResponseBodyToFile(audioRes.body, destPath);
    if (bytes >= 4096) {
      return {
        engine: `JioSaavn-${br}k`,
        sourceService: 'JioSaavn',
        detail: `${br} kbps studio audio`,
        inputExt: 'm4a',
        matchedTitle: bestCandidate.item.song || title,
        bytes,
        attempts: [],
      };
    }
  }

  return null;
}

// ============================================================================
// Engine 3: SoundCloud Global Audio (Progressive MP3/AAC or HLS segments)
// ============================================================================
let cachedScClientId: { id: string; fetchedAt: number } | null = null;

async function getSoundCloudClientId(signal?: AbortSignal): Promise<string | null> {
  if (cachedScClientId && Date.now() - cachedScClientId.fetchedAt < 30 * 60 * 1000) {
    return cachedScClientId.id;
  }

  const homeRes = await fetch('https://soundcloud.com/', {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!homeRes.ok) return null;
  const html = await homeRes.text();
  const scriptUrls = [...html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9-]+\.js/g)].map(
    (m) => m[0]
  );

  for (const scriptUrl of scriptUrls.slice(-6).reverse()) {
    if (!isSafeSoundCloudUrl(scriptUrl)) continue;
    try {
      const js = await (await fetch(scriptUrl, { signal })).text();
      const match = js.match(/client_id:"([a-zA-Z0-9]{20,40})"/);
      if (match?.[1]) {
        cachedScClientId = { id: match[1], fetchedAt: Date.now() };
        return match[1];
      }
    } catch {
      if (signal?.aborted) throw new Error('Aborted');
    }
  }

  return null;
}

interface SoundCloudTranscoding {
  url?: string;
  format?: {
    protocol?: string;
    mime_type?: string;
  };
}

interface SoundCloudTrackItem {
  title?: string;
  duration?: number;
  policy?: string;
  user?: { username?: string };
  media?: { transcodings?: SoundCloudTranscoding[] };
}

async function trySoundCloudMirror(
  title: string,
  artist: string,
  durationSec: number,
  destPath: string,
  signal?: AbortSignal
): Promise<MirrorDownloadResult | null> {
  const clientId = await getSoundCloudClientId(signal);
  if (!clientId) return null;

  const queries = buildAudioSearchQueries(title, artist);
  let bestCandidate: { track: SoundCloudTrackItem; score: number } | null = null;

  for (const q of queries.slice(0, 2)) {
    const searchUrl = `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(q)}&client_id=${encodeURIComponent(clientId)}&limit=8`;
    const res = await fetch(searchUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) continue;
    const data = (await res.json()) as { collection?: SoundCloudTrackItem[] };

    for (const item of data.collection || []) {
      if (item.policy === 'SNIP' || item.policy === 'BLOCK') continue;
      if (!item.title || !item.media?.transcodings?.length) continue;

      const candDur = Math.round((item.duration || 0) / 1000);
      const score = scoreAudioCandidate({
        targetTitle: title,
        targetArtist: artist,
        targetDurationSec: durationSec,
        candidateTitle: item.title,
        candidateArtist: item.user?.username || '',
        candidateDurationSec: candDur,
      });

      if (!bestCandidate || score > bestCandidate.score) {
        bestCandidate = { track: item, score };
      }
    }

    if (bestCandidate && bestCandidate.score >= 70) break;
  }

  if (!bestCandidate || bestCandidate.score < 32) {
    return null;
  }

  const transcodings = bestCandidate.track.media?.transcodings || [];
  // Prefer direct progressive MP3/AAC first, then HLS MP3/AAC
  const ordered = [...transcodings].sort((a, b) => {
    const aProg = a.format?.protocol === 'progressive' ? 1 : 0;
    const bProg = b.format?.protocol === 'progressive' ? 1 : 0;
    if (aProg !== bProg) return bProg - aProg;
    const aMp3 = (a.format?.mime_type || '').includes('mpeg') ? 1 : 0;
    const bMp3 = (b.format?.mime_type || '').includes('mpeg') ? 1 : 0;
    return bMp3 - aMp3;
  });

  for (const tc of ordered) {
    if (!tc.url || !isSafeSoundCloudUrl(tc.url)) continue;
    const sep = tc.url.includes('?') ? '&' : '?';
    const resolveUrl = `${tc.url}${sep}client_id=${encodeURIComponent(clientId)}`;

    const metaRes = await fetch(resolveUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!metaRes.ok) continue;
    const meta = (await metaRes.json()) as { url?: string };
    if (!meta.url || !isSafeSoundCloudUrl(meta.url)) continue;

    // Case A: Progressive direct stream
    if (tc.format?.protocol === 'progressive') {
      const mediaRes = await fetch(meta.url, {
        signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!mediaRes.ok || !mediaRes.body) continue;
      const bytes = await writeResponseBodyToFile(mediaRes.body, destPath);
      if (bytes >= 4096) {
        const ext = (tc.format.mime_type || '').includes('mpeg') ? 'mp3' : 'm4a';
        return {
          engine: 'SoundCloud-direct',
          sourceService: 'SoundCloud',
          detail: 'Direct audio stream',
          inputExt: ext,
          matchedTitle: bestCandidate.track.title || title,
          bytes,
          attempts: [],
        };
      }
      continue;
    }

    // Case B: HLS m3u8 playlist — download all segments safely in Node with strict URL allowlist
    const playlistRes = await fetch(meta.url, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!playlistRes.ok) continue;
    const playlistText = await playlistRes.text();
    if (!playlistText.includes('#EXTM3U')) continue;

    const segmentUrls: string[] = [];
    // Include init segment (#EXT-X-MAP:URI="...") for fMP4 HLS streams
    const mapMatch = playlistText.match(/#EXT-X-MAP:URI="([^"]+)"/i);
    if (mapMatch?.[1]) {
      const resolvedMap = new URL(mapMatch[1], meta.url).toString();
      if (isSafeSoundCloudUrl(resolvedMap)) {
        segmentUrls.push(resolvedMap);
      }
    }

    for (const rawLine of playlistText.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const resolvedSeg = new URL(line, meta.url).toString();
      if (!isSafeSoundCloudUrl(resolvedSeg)) {
        segmentUrls.length = 0;
        break;
      }
      segmentUrls.push(resolvedSeg);
    }

    if (segmentUrls.length === 0) continue;

    const handle = await fs.open(destPath, 'w');
    let totalBytes = 0;
    try {
      // Download segments in small batches of 4 for fast completion
      for (let i = 0; i < segmentUrls.length; i += 4) {
        const batch = segmentUrls.slice(i, i + 4);
        const buffers = await Promise.all(
          batch.map(async (segUrl) => {
            const r = await fetch(segUrl, {
              signal,
              headers: { 'User-Agent': 'Mozilla/5.0' },
            });
            if (!r.ok) {
              throw new Error(`HLS segment failed (HTTP ${r.status})`);
            }
            return new Uint8Array(await r.arrayBuffer());
          })
        );
        for (const buf of buffers) {
          totalBytes += buf.byteLength;
          if (totalBytes > MAX_MIRROR_BYTES) {
            throw new Error('Track exceeds maximum download size.');
          }
          await handle.write(buf);
        }
      }
    } finally {
      await handle.close();
    }

    if (totalBytes >= 4096) {
      const ext = (tc.format?.mime_type || '').includes('mpeg') ? 'mp3' : 'm4a';
      return {
        engine: 'SoundCloud-HLS',
        sourceService: 'SoundCloud',
        detail: 'HLS audio stream',
        inputExt: ext,
        matchedTitle: bestCandidate.track.title || title,
        bytes: totalBytes,
        attempts: [],
      };
    }
  }

  return null;
}

// ============================================================================
// Engine 4: Audius Decentralized Music Network (Direct MP3 stream)
// ============================================================================
interface AudiusTrackItem {
  id?: string;
  title?: string;
  duration?: number;
  is_streamable?: boolean;
  user?: { name?: string; handle?: string };
}

async function tryAudiusMirror(
  title: string,
  artist: string,
  durationSec: number,
  destPath: string,
  signal?: AbortSignal
): Promise<MirrorDownloadResult | null> {
  const queries = buildAudioSearchQueries(title, artist);
  let bestCandidate: { track: AudiusTrackItem; score: number } | null = null;

  for (const q of queries.slice(0, 2)) {
    const searchUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=NOIRWAVE`;
    if (!isSafeAudiusApiUrl(searchUrl)) continue;
    const res = await fetch(searchUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) continue;
    const data = (await res.json()) as { data?: AudiusTrackItem[] };

    for (const item of data.data || []) {
      if (!item.id || !/^[a-zA-Z0-9_-]{2,40}$/.test(item.id)) continue;
      if (item.is_streamable === false || !item.title) continue;
      const candDur = typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : 0;
      const score = scoreAudioCandidate({
        targetTitle: title,
        targetArtist: artist,
        targetDurationSec: durationSec,
        candidateTitle: item.title,
        candidateArtist: `${item.user?.name || ''} ${item.user?.handle || ''}`,
        candidateDurationSec: candDur,
      });

      if (!bestCandidate || score > bestCandidate.score) {
        bestCandidate = { track: item, score };
      }
    }

    if (bestCandidate && bestCandidate.score >= 70) break;
  }

  if (!bestCandidate || bestCandidate.score < 36 || !bestCandidate.track.id) {
    return null;
  }

  const streamUrl = `https://api.audius.co/v1/tracks/${encodeURIComponent(bestCandidate.track.id)}/stream?app_name=NOIRWAVE`;
  if (!isSafeAudiusApiUrl(streamUrl)) return null;

  // Audius redirects to decentralized public creator/storage nodes; validate public IP on every redirect hop
  const mediaRes = await fetchWithSafePublicRedirects(streamUrl, {
    signal,
    maxRedirects: 4,
  });
  const ct = (mediaRes.headers.get('content-type') || '').toLowerCase();
  if (!mediaRes.ok || !mediaRes.body || ct.includes('text/html') || ct.includes('application/json')) {
    return null;
  }

  const bytes = await writeResponseBodyToFile(mediaRes.body, destPath);
  if (bytes >= 4096) {
    return {
      engine: 'Audius-MP3',
      sourceService: 'Audius',
      detail: 'Direct MP3 stream',
      inputExt: 'mp3',
      matchedTitle: bestCandidate.track.title || title,
      bytes,
      attempts: [],
    };
  }

  return null;
}

// ============================================================================
// Engine 5: Dailymotion (HLS Audio & Video Fallback)
// ============================================================================
interface DailymotionVideoItem {
  id?: string;
  title?: string;
  duration?: number;
  'owner.screenname'?: string;
}

export function pickDailymotionVariantUrl(
  masterPlaylist: string,
  baseUrl: string,
  preferVideo: boolean
): string | null {
  const lines = masterPlaylist.split(/\r?\n/);
  const variants: { url: string; bandwidth: number; height: number }[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
    const bwMatch = line.match(/BANDWIDTH=(\d+)/i);
    const resMatch = line.match(/RESOLUTION=\d+x(\d+)/i);
    const bandwidth = bwMatch ? Number.parseInt(bwMatch[1], 10) : 0;
    const height = resMatch ? Number.parseInt(resMatch[1], 10) : 0;

    // Next non-empty non-comment line is the variant URI
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j].trim();
      if (!next || next.startsWith('#')) continue;
      try {
        const parsed = new URL(next, baseUrl);
        parsed.hash = '';
        const cleanUrl = parsed.toString();
        if (isSafeDailymotionUrl(cleanUrl)) {
          variants.push({ url: cleanUrl, bandwidth, height });
        }
      } catch {
        // Skip invalid line
      }
      break;
    }
  }

  if (variants.length === 0) return null;

  if (preferVideo) {
    // Pick crisp video up to 720p (highest <= 720p, otherwise lowest available)
    const under720 = variants
      .filter((v) => v.height === 0 || v.height <= 720)
      .sort((a, b) => b.bandwidth - a.bandwidth);
    return (under720[0] || variants.sort((a, b) => a.bandwidth - b.bandwidth)[0]).url;
  }

  // For audio extraction, pick the lowest-bandwidth muxed variant (same AAC audio, fastest transfer)
  variants.sort((a, b) => a.bandwidth - b.bandwidth);
  return variants[0].url;
}

async function tryDailymotionMirror(
  title: string,
  artist: string,
  durationSec: number,
  destPath: string,
  preferVideo: boolean,
  signal?: AbortSignal
): Promise<MirrorDownloadResult | null> {
  const queries = buildAudioSearchQueries(title, artist);
  let bestCandidate: { item: DailymotionVideoItem; score: number } | null = null;

  for (const q of queries.slice(0, 2)) {
    const searchUrl = `https://api.dailymotion.com/videos?search=${encodeURIComponent(q)}&fields=id,title,duration,owner.screenname&limit=8`;
    const res = await fetch(searchUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!res.ok) continue;
    const data = (await res.json()) as { list?: DailymotionVideoItem[] };

    for (const item of data.list || []) {
      if (!item.id || !/^[a-zA-Z0-9]{4,16}$/.test(item.id) || !item.title) continue;
      const candDur = typeof item.duration === 'number' && Number.isFinite(item.duration) ? item.duration : 0;
      const score = scoreAudioCandidate({
        targetTitle: title,
        targetArtist: artist,
        targetDurationSec: durationSec,
        candidateTitle: item.title,
        candidateArtist: item['owner.screenname'] || '',
        candidateDurationSec: candDur,
      });

      if (!bestCandidate || score > bestCandidate.score) {
        bestCandidate = { item, score };
      }
    }

    if (bestCandidate && bestCandidate.score >= 70) break;
  }

  if (!bestCandidate || bestCandidate.score < 34 || !bestCandidate.item.id) {
    return null;
  }

  const metaUrl = `https://www.dailymotion.com/player/metadata/video/${encodeURIComponent(bestCandidate.item.id)}`;
  if (!isSafeDailymotionUrl(metaUrl)) return null;

  const metaRes = await fetch(metaUrl, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!metaRes.ok) return null;
  const metaJson = (await metaRes.json()) as {
    qualities?: { auto?: Array<{ type?: string; url?: string }> };
  };
  const masterUrl = metaJson.qualities?.auto?.find((q) => q.url)?.url;
  if (!masterUrl || !isSafeDailymotionUrl(masterUrl)) return null;

  const masterRes = await fetch(masterUrl, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!masterRes.ok) return null;
  const masterText = await masterRes.text();
  if (!masterText.includes('#EXTM3U')) return null;

  let mediaPlaylistUrl = masterUrl;
  let mediaPlaylistText = masterText;

  if (masterText.includes('#EXT-X-STREAM-INF')) {
    const chosenVariant = pickDailymotionVariantUrl(masterText, masterUrl, preferVideo);
    if (!chosenVariant || !isSafeDailymotionUrl(chosenVariant)) return null;
    mediaPlaylistUrl = chosenVariant;
    const varRes = await fetch(chosenVariant, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!varRes.ok) return null;
    mediaPlaylistText = await varRes.text();
  }

  if (!mediaPlaylistText.includes('#EXTM3U') || mediaPlaylistText.includes('#EXT-X-KEY:METHOD=AES')) {
    return null;
  }

  const segmentUrls: string[] = [];
  const mapMatch = mediaPlaylistText.match(/#EXT-X-MAP:URI="([^"]+)"/i);
  if (mapMatch?.[1]) {
    const mapUrl = new URL(mapMatch[1], mediaPlaylistUrl);
    mapUrl.hash = '';
    if (isSafeDailymotionUrl(mapUrl.toString())) {
      segmentUrls.push(mapUrl.toString());
    }
  }

  for (const rawLine of mediaPlaylistText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const seg = new URL(line, mediaPlaylistUrl);
    seg.hash = '';
    if (!isSafeDailymotionUrl(seg.toString())) {
      segmentUrls.length = 0;
      break;
    }
    segmentUrls.push(seg.toString());
  }

  if (segmentUrls.length === 0) return null;

  const handle = await fs.open(destPath, 'w');
  let totalBytes = 0;
  try {
    for (let i = 0; i < segmentUrls.length; i += 4) {
      const batch = segmentUrls.slice(i, i + 4);
      const buffers = await Promise.all(
        batch.map(async (segUrl) => {
          const r = await fetch(segUrl, {
            signal,
            headers: { 'User-Agent': 'Mozilla/5.0' },
          });
          if (!r.ok) {
            throw new Error(`Dailymotion HLS segment failed (HTTP ${r.status})`);
          }
          return new Uint8Array(await r.arrayBuffer());
        })
      );
      for (const buf of buffers) {
        totalBytes += buf.byteLength;
        if (totalBytes > MAX_MIRROR_BYTES) {
          throw new Error('Track exceeds maximum download size.');
        }
        await handle.write(buf);
      }
    }
  } finally {
    await handle.close();
  }

  if (totalBytes >= 4096) {
    return {
      engine: preferVideo ? 'Dailymotion-Video' : 'Dailymotion-HLS',
      sourceService: 'Dailymotion',
      detail: preferVideo ? 'HLS video + audio stream' : 'HLS audio stream',
      inputExt: 'ts',
      matchedTitle: bestCandidate.item.title || title,
      bytes: totalBytes,
      attempts: [],
    };
  }

  return null;
}

// ============================================================================
// Engine 6: Internet Archive (Public Audio Archive MP3 / M4A / OGG / FLAC)
// ============================================================================
interface ArchiveDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
}

interface ArchiveFileEntry {
  name?: string;
  size?: string | number;
  length?: string | number;
  title?: string;
}

function parseArchiveLengthSec(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw !== 'string' || !raw.trim()) return 0;
  if (raw.includes(':')) {
    const parts = raw.split(':').map((p) => Number.parseFloat(p));
    if (parts.some((p) => Number.isNaN(p))) return 0;
    return Math.round(parts.reduce((acc, p) => acc * 60 + p, 0));
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

async function tryInternetArchiveMirror(
  title: string,
  artist: string,
  durationSec: number,
  destPath: string,
  signal?: AbortSignal
): Promise<MirrorDownloadResult | null> {
  const queries = buildAudioSearchQueries(title, artist);
  const query = queries[0];
  if (!query) return null;

  const escapedQuery = query.replace(/["\\]/g, ' ').trim();
  const lucene = `(${escapedQuery}) AND mediatype:audio`;
  const searchUrl = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(lucene)}&fl[]=identifier,title,creator&rows=5&output=json`;
  const searchRes = await fetch(searchUrl, {
    signal,
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!searchRes.ok) return null;

  const searchJson = (await searchRes.json()) as { response?: { docs?: ArchiveDoc[] } };
  const docs = (searchJson.response?.docs || []).filter(
    (d) => d.identifier && /^[a-zA-Z0-9._-]{2,120}$/.test(d.identifier)
  );
  if (docs.length === 0) return null;

  let bestFile: {
    identifier: string;
    fileName: string;
    ext: string;
    matchedTitle: string;
    score: number;
  } | null = null;

  for (const doc of docs.slice(0, 4)) {
    const id = doc.identifier!;
    const metaUrl = `https://archive.org/metadata/${encodeURIComponent(id)}`;
    if (!isSafeArchiveUrl(metaUrl)) continue;
    const metaRes = await fetch(metaUrl, {
      signal,
      headers: { 'User-Agent': 'Mozilla/5.0' },
    });
    if (!metaRes.ok) continue;
    const metaJson = (await metaRes.json()) as { files?: ArchiveFileEntry[] };
    const docCreator = Array.isArray(doc.creator) ? doc.creator.join(' ') : doc.creator || '';

    for (const file of metaJson.files || []) {
      if (!file.name) continue;
      const extMatch = file.name.match(/\.(mp3|m4a|ogg|flac)$/i);
      if (!extMatch?.[1]) continue;
      const fileSize = Number.parseInt(String(file.size || '0'), 10) || 0;
      if (fileSize < 50_000 || fileSize > MAX_MIRROR_BYTES) continue;

      const candDur = parseArchiveLengthSec(file.length);
      const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
      const candidateTitle = file.title || `${doc.title || ''} ${baseName}`.trim();
      const score = scoreAudioCandidate({
        targetTitle: title,
        targetArtist: artist,
        targetDurationSec: durationSec,
        candidateTitle,
        candidateArtist: `${docCreator} ${doc.title || ''}`,
        candidateDurationSec: candDur,
      });

      if (!bestFile || score > bestFile.score) {
        bestFile = {
          identifier: id,
          fileName: file.name,
          ext: extMatch[1].toLowerCase(),
          matchedTitle: file.title || doc.title || title,
          score,
        };
      }
    }

    if (bestFile && bestFile.score >= 72) break;
  }

  if (!bestFile || bestFile.score < 42) {
    return null;
  }

  const encodedPath = bestFile.fileName
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const downloadUrl = `https://archive.org/download/${encodeURIComponent(bestFile.identifier)}/${encodedPath}`;
  if (!isSafeArchiveUrl(downloadUrl)) return null;

  const audioRes = await fetchWithSafePublicRedirects(downloadUrl, {
    signal,
    hostPredicate: isSafeArchiveUrl,
    maxRedirects: 4,
  });
  const ct = (audioRes.headers.get('content-type') || '').toLowerCase();
  if (!audioRes.ok || !audioRes.body || ct.includes('text/html')) {
    return null;
  }

  const bytes = await writeResponseBodyToFile(audioRes.body, destPath);
  if (bytes >= 4096) {
    return {
      engine: `Archive-${bestFile.ext}`,
      sourceService: 'Internet Archive',
      detail: `${bestFile.ext.toUpperCase()} archive audio`,
      inputExt: bestFile.ext,
      matchedTitle: bestFile.matchedTitle,
      bytes,
      attempts: [],
    };
  }

  return null;
}

async function writeResponseBodyToFile(
  body: ReadableStream<Uint8Array>,
  destPath: string
): Promise<number> {
  const handle = await fs.open(destPath, 'w');
  let written = 0;
  try {
    const reader = body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        written += value.byteLength;
        if (written > MAX_MIRROR_BYTES) {
          throw new Error('Track exceeds maximum download size (120 MB).');
        }
        await handle.write(value);
      }
    }
    return written;
  } finally {
    await handle.close();
  }
}

export type MirrorProgressEvent =
  | { type: 'trying'; service: DownloadAttempt['service']; message: string }
  | { type: 'attempt'; attempt: DownloadAttempt };

export async function downloadFromAudioMirrors(params: {
  title: string;
  artist: string;
  durationSec: number;
  destPath: string;
  mode?: 'audio' | 'video';
  signal?: AbortSignal;
  onProgress?: (event: MirrorProgressEvent) => void;
}): Promise<MirrorDownloadResult> {
  const attempts: DownloadAttempt[] = [];
  const mode = params.mode ?? 'audio';
  const emit = params.onProgress;

  if (mode === 'video') {
    emit?.({
      type: 'trying',
      service: 'Dailymotion',
      message: 'Searching Dailymotion HLS video + audio streams...',
    });
    try {
      const dmVideo = await tryDailymotionMirror(
        params.title,
        params.artist,
        params.durationSec,
        params.destPath,
        true,
        params.signal
      );
      if (dmVideo) {
        const attempt: DownloadAttempt = {
          service: 'Dailymotion',
          status: 'success',
          detail: dmVideo.detail,
        };
        attempts.push(attempt);
        emit?.({ type: 'attempt', attempt });
        return { ...dmVideo, attempts };
      }
      const attempt: DownloadAttempt = {
        service: 'Dailymotion',
        status: 'failed',
        detail: 'No matching video stream',
      };
      attempts.push(attempt);
      emit?.({ type: 'attempt', attempt });
    } catch (err) {
      if (params.signal?.aborted) throw err;
      const attempt: DownloadAttempt = {
        service: 'Dailymotion',
        status: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 70) : 'Unavailable',
      };
      attempts.push(attempt);
      emit?.({ type: 'attempt', attempt });
    }

    const summary = attempts.map((a) => `${a.service}: ${a.detail}`).join('; ');
    throw new MirrorFallbackError(`Fallback video sources could not match this track (${summary})`, attempts);
  }

  const audioChain: Array<{
    service: 'JioSaavn' | 'SoundCloud' | 'Audius' | 'Dailymotion' | 'Internet Archive';
    tryingMessage: string;
    missReason: string;
    run: () => Promise<MirrorDownloadResult | null>;
  }> = [
    {
      service: 'JioSaavn',
      tryingMessage: 'Searching JioSaavn 320 kbps studio catalog...',
      missReason: 'No matching studio track',
      run: () =>
        tryJioSaavnMirror(
          params.title,
          params.artist,
          params.durationSec,
          params.destPath,
          params.signal
        ),
    },
    {
      service: 'SoundCloud',
      tryingMessage: 'Searching SoundCloud progressive & HLS streams...',
      missReason: 'No full track match',
      run: () =>
        trySoundCloudMirror(
          params.title,
          params.artist,
          params.durationSec,
          params.destPath,
          params.signal
        ),
    },
    {
      service: 'Audius',
      tryingMessage: 'Searching Audius decentralized MP3 catalog...',
      missReason: 'No matching streamable track',
      run: () =>
        tryAudiusMirror(
          params.title,
          params.artist,
          params.durationSec,
          params.destPath,
          params.signal
        ),
    },
    {
      service: 'Dailymotion',
      tryingMessage: 'Searching Dailymotion HLS audio mirrors...',
      missReason: 'No matching audio stream',
      run: () =>
        tryDailymotionMirror(
          params.title,
          params.artist,
          params.durationSec,
          params.destPath,
          false,
          params.signal
        ),
    },
    {
      service: 'Internet Archive',
      tryingMessage: 'Searching Internet Archive public audio library...',
      missReason: 'No matching archived audio',
      run: () =>
        tryInternetArchiveMirror(
          params.title,
          params.artist,
          params.durationSec,
          params.destPath,
          params.signal
        ),
    },
  ];

  for (const step of audioChain) {
    emit?.({
      type: 'trying',
      service: step.service,
      message: step.tryingMessage,
    });
    try {
      const result = await step.run();
      if (result) {
        const attempt: DownloadAttempt = {
          service: step.service,
          status: 'success',
          detail: result.detail,
        };
        attempts.push(attempt);
        emit?.({ type: 'attempt', attempt });
        return { ...result, attempts };
      }
      const attempt: DownloadAttempt = {
        service: step.service,
        status: 'failed',
        detail: step.missReason,
      };
      attempts.push(attempt);
      emit?.({ type: 'attempt', attempt });
    } catch (err) {
      if (params.signal?.aborted) throw err;
      const attempt: DownloadAttempt = {
        service: step.service,
        status: 'failed',
        detail: err instanceof Error ? err.message.slice(0, 70) : 'Unavailable',
      };
      attempts.push(attempt);
      emit?.({ type: 'attempt', attempt });
    }
  }

  const summary = attempts.map((a) => `${a.service}: ${a.detail}`).join('; ');
  throw new MirrorFallbackError(
    `All fallback audio sources could not match this track (${summary})`,
    attempts
  );
}
