import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StreamFormatInfo, Track } from '../src/types/music';

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const MAX_DOWNLOAD_BYTES = 120 * 1024 * 1024; // 120 MB cap
const RANGE_CHUNK_BYTES = 1024 * 1024; // 1 MB chunks bypass YouTube CDN throttling

export interface InnertubeClientConfig {
  name: string;
  client: Record<string, unknown>;
  userAgent: string;
}

export const INNERTUBE_CLIENTS: InnertubeClientConfig[] = [
  {
    name: 'ANDROID',
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 34,
      hl: 'en',
      gl: 'US',
    },
    userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip',
  },
  {
    name: 'IOS',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      hl: 'en',
      gl: 'US',
    },
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  },
  {
    name: 'ANDROID_VR',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      deviceMake: 'Oculus',
      deviceModel: 'Quest 3',
      androidSdkVersion: 32,
      hl: 'en',
      gl: 'US',
    },
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; Quest 3) gzip',
  },
  {
    name: 'ANDROID_MUSIC',
    client: {
      clientName: 'ANDROID_MUSIC',
      clientVersion: '7.29.52',
      androidSdkVersion: 34,
      hl: 'en',
      gl: 'US',
    },
    userAgent: 'com.google.android.apps.youtube.music/7.29.52 (Linux; U; Android 14) gzip',
  },
];

export interface ResolvedStream extends StreamFormatInfo {
  url: string;
  mimeType: string;
  userAgent: string;
}

export function isValidVideoId(id: string): boolean {
  return typeof id === 'string' && VIDEO_ID_REGEX.test(id);
}

export function extractYouTubeVideoId(input: string): string | null {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (VIDEO_ID_REGEX.test(trimmed)) return trimmed;

  try {
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withProtocol);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');

    if (host === 'youtu.be') {
      const candidate = url.pathname.split('/').filter(Boolean)[0] ?? '';
      return VIDEO_ID_REGEX.test(candidate) ? candidate : null;
    }

    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
      const vParam = url.searchParams.get('v');
      if (vParam && VIDEO_ID_REGEX.test(vParam)) return vParam;

      const segments = url.pathname.split('/').filter(Boolean);
      if (segments.length >= 2 && (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'v')) {
        return VIDEO_ID_REGEX.test(segments[1]) ? segments[1] : null;
      }
    }
  } catch {
    return null;
  }

  return null;
}

export function isSafeGoogleVideoUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    // Strict allowlist to YouTube media CDN domains only (prevents SSRF)
    if (host === 'googlevideo.com' || host.endsWith('.googlevideo.com')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function sanitizeFilename(rawTitle: string, ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'mp3';
  const cleaned = (rawTitle || 'noirwave-track')
    .normalize('NFKD')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  const base = cleaned.length > 0 ? cleaned : 'noirwave-track';
  return `${base}.${safeExt}`;
}

export function sanitizeMetadataTag(raw: string): string {
  return (raw || '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function parseDurationToSeconds(durationText: string): number {
  if (!durationText) return 0;
  const parts = durationText
    .trim()
    .split(':')
    .map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => Number.isNaN(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

export function formatSecondsToDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0:00';
  const rounded = Math.floor(totalSeconds);
  const hrs = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function readTextRun(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const record = obj as Record<string, unknown>;
  if (typeof record.simpleText === 'string') return record.simpleText;
  if (Array.isArray(record.runs)) {
    return record.runs
      .map((r) => (r && typeof r === 'object' && typeof (r as Record<string, unknown>).text === 'string' ? (r as Record<string, unknown>).text : ''))
      .join('');
  }
  return '';
}

export function parseInnertubeSearchResponse(data: unknown, limit = 24): Track[] {
  const results: Track[] = [];
  const seen = new Set<string>();

  function walk(node: unknown): void {
    if (!node || typeof node !== 'object' || results.length >= limit) return;
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
        if (results.length >= limit) return;
      }
      return;
    }

    const record = node as Record<string, unknown>;
    if (record.videoRenderer && typeof record.videoRenderer === 'object') {
      const vr = record.videoRenderer as Record<string, unknown>;
      const videoId = typeof vr.videoId === 'string' ? vr.videoId : '';
      if (isValidVideoId(videoId) && !seen.has(videoId)) {
        const title = readTextRun(vr.title).trim();
        const artist = (readTextRun(vr.ownerText) || readTextRun(vr.longBylineText) || readTextRun(vr.shortBylineText) || 'YouTube').trim();
        const durationText = readTextRun(vr.lengthText).trim() || 'LIVE';
        const viewsText = (readTextRun(vr.shortViewCountText) || readTextRun(vr.viewCountText)).trim();
        const publishedText = readTextRun(vr.publishedTimeText).trim();

        if (title) {
          seen.add(videoId);
          results.push({
            id: videoId,
            title,
            artist,
            durationText,
            durationSeconds: durationText === 'LIVE' ? 0 : parseDurationToSeconds(durationText),
            viewsText: viewsText || '',
            publishedText: publishedText || '',
            thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
          });
        }
      }
      return;
    }

    for (const value of Object.values(record)) {
      if (value && typeof value === 'object') {
        walk(value);
        if (results.length >= limit) return;
      }
    }
  }

  walk(data);
  return results;
}

export async function searchYouTube(query: string, limit = 24): Promise<Track[]> {
  const cleanQuery = query.trim().slice(0, 200);
  if (!cleanQuery) return [];

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);

  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20250201.00.00',
            hl: 'en',
            gl: 'US',
          },
        },
        query: cleanQuery,
      }),
    });

    if (!res.ok) {
      throw new Error(`YouTube search returned HTTP ${res.status}`);
    }

    const json = await res.json();
    return parseInnertubeSearchResponse(json, limit);
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchVideoMetadata(videoId: string): Promise<Track | null> {
  if (!isValidVideoId(videoId)) return null;

  for (const cfg of INNERTUBE_CLIENTS.slice(0, 2)) {
    try {
      const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': cfg.userAgent,
        },
        body: JSON.stringify({
          context: { client: cfg.client },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as Record<string, unknown>;
      const details = data.videoDetails as Record<string, unknown> | undefined;
      if (details && typeof details.title === 'string') {
        const lengthSeconds = Number.parseInt(String(details.lengthSeconds ?? '0'), 10) || 0;
        const viewCount = Number.parseInt(String(details.viewCount ?? '0'), 10) || 0;
        return {
          id: videoId,
          title: details.title,
          artist: typeof details.author === 'string' ? details.author : 'YouTube',
          durationText: lengthSeconds > 0 ? formatSecondsToDuration(lengthSeconds) : 'LIVE',
          durationSeconds: lengthSeconds,
          viewsText: viewCount > 0 ? `${formatCompactViews(viewCount)} views` : '',
          publishedText: '',
          thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        };
      }
    } catch {
      // Try next client
    }
  }

  // Fallback to YouTube oEmbed
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}&format=json`;
    const res = await fetch(oembedUrl);
    if (res.ok) {
      const data = (await res.json()) as Record<string, unknown>;
      return {
        id: videoId,
        title: typeof data.title === 'string' ? data.title : `YouTube Track (${videoId})`,
        artist: typeof data.author_name === 'string' ? data.author_name : 'YouTube',
        durationText: '--:--',
        durationSeconds: 0,
        viewsText: '',
        publishedText: '',
        thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      };
    }
  } catch {
    // Ignore
  }

  return null;
}

function formatCompactViews(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function parseMime(mimeType: string): { kind: 'audio' | 'video'; container: string; codec: string } {
  const [typePart, codecPart] = mimeType.split(';');
  const cleanType = (typePart || '').trim().toLowerCase();
  const isAudio = cleanType.startsWith('audio/');
  let container = cleanType.split('/')[1] || (isAudio ? 'm4a' : 'mp4');
  if (isAudio && container === 'mp4') container = 'm4a';
  const codecMatch = codecPart?.match(/codecs="([^"]+)"/i);
  const codec = codecMatch ? codecMatch[1] : container;
  return {
    kind: isAudio ? 'audio' : 'video',
    container,
    codec,
  };
}

interface RawFormat {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  qualityLabel?: string;
  audioQuality?: string;
}

export interface StreamResolutionResult {
  title: string;
  artist: string;
  clientUsed: string;
  streams: ResolvedStream[];
}

export async function resolveVideoStreams(videoId: string): Promise<StreamResolutionResult> {
  if (!isValidVideoId(videoId)) {
    throw new Error('Invalid YouTube video ID');
  }

  const errors: string[] = [];

  for (const cfg of INNERTUBE_CLIENTS) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const res = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': cfg.userAgent,
        },
        body: JSON.stringify({
          context: { client: cfg.client },
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });

      if (!res.ok) {
        errors.push(`${cfg.name}: HTTP ${res.status}`);
        continue;
      }

      const data = (await res.json()) as {
        playabilityStatus?: { status?: string; reason?: string };
        videoDetails?: { title?: string; author?: string };
        streamingData?: { formats?: RawFormat[]; adaptiveFormats?: RawFormat[] };
      };

      const status = data.playabilityStatus?.status;
      if (status !== 'OK') {
        errors.push(`${cfg.name}: ${status || 'UNKNOWN'} (${data.playabilityStatus?.reason || 'unplayable'})`);
        continue;
      }

      const muxed = (data.streamingData?.formats || []).map((f) => ({ ...f, isMuxed: true }));
      const adaptive = (data.streamingData?.adaptiveFormats || []).map((f) => ({ ...f, isMuxed: false }));

      const streams: ResolvedStream[] = [];
      for (const raw of [...adaptive, ...muxed]) {
        if (!raw.url || !raw.mimeType || typeof raw.itag !== 'number') continue;
        if (!isSafeGoogleVideoUrl(raw.url)) continue;

        const { kind, container, codec } = parseMime(raw.mimeType);
        // For video downloads, only include muxed formats (with both audio + video)
        if (kind === 'video' && !raw.isMuxed) continue;

        const bitrateBps = raw.averageBitrate || raw.bitrate || 0;
        const sizeBytes = raw.contentLength ? Number.parseInt(raw.contentLength, 10) : null;

        streams.push({
          itag: raw.itag,
          kind,
          container,
          codec,
          bitrateKbps: Math.round(bitrateBps / 1000),
          qualityLabel:
            kind === 'audio'
              ? `${Math.round(bitrateBps / 1000)} kbps ${container.toUpperCase()}`
              : raw.qualityLabel || 'MP4 Video',
          sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : null,
          client: cfg.name,
          url: raw.url,
          mimeType: raw.mimeType,
          userAgent: cfg.userAgent,
        });
      }

      // Deduplicate by itag and sort highest bitrate first
      const uniqueMap = new Map<number, ResolvedStream>();
      for (const s of streams) {
        if (!uniqueMap.has(s.itag)) uniqueMap.set(s.itag, s);
      }
      const uniqueStreams = Array.from(uniqueMap.values()).sort((a, b) => b.bitrateKbps - a.bitrateKbps);

      const audioCandidate = uniqueStreams.find((s) => s.kind === 'audio') || uniqueStreams[0];
      if (!audioCandidate) {
        errors.push(`${cfg.name}: no direct stream URLs`);
        continue;
      }

      // Probe first byte to confirm stream isn't 403-blocked on this client
      const probeRes = await fetch(audioCandidate.url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': cfg.userAgent,
          Range: 'bytes=0-63',
        },
      });

      if (probeRes.status === 200 || probeRes.status === 206) {
        // Consume/cancel probe body immediately
        await probeRes.body?.cancel().catch(() => {});
        return {
          title: data.videoDetails?.title || `Track ${videoId}`,
          artist: data.videoDetails?.author || 'YouTube',
          clientUsed: cfg.name,
          streams: uniqueStreams,
        };
      }

      errors.push(`${cfg.name}: stream probe HTTP ${probeRes.status}`);
    } catch (err) {
      errors.push(`${cfg.name}: ${err instanceof Error ? err.message : 'fetch error'}`);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error(`Could not extract stream across engines (${errors.join('; ')})`);
}

export function pickStreamForFormat(
  streams: ResolvedStream[],
  format: string,
  requestedItag?: number
): ResolvedStream | null {
  if (typeof requestedItag === 'number' && Number.isFinite(requestedItag)) {
    const exact = streams.find((s) => s.itag === requestedItag);
    if (exact) return exact;
  }

  const audioStreams = streams
    .filter((s) => s.kind === 'audio')
    .sort((a, b) => b.bitrateKbps - a.bitrateKbps);
  const videoStreams = streams
    .filter((s) => s.kind === 'video')
    .sort((a, b) => b.bitrateKbps - a.bitrateKbps);

  if (format === 'm4a') {
    return audioStreams.find((s) => s.container === 'm4a') || audioStreams[0] || videoStreams[0] || null;
  }
  if (format === 'webm') {
    return audioStreams.find((s) => s.container === 'webm') || audioStreams[0] || videoStreams[0] || null;
  }
  if (format === 'mp4') {
    return videoStreams.find((s) => s.container === 'mp4') || videoStreams[0] || audioStreams[0] || null;
  }
  // For mp3 transcode: prefer highest bitrate audio stream (m4a or webm)
  return audioStreams[0] || videoStreams[0] || null;
}

export function parseContentRangeTotal(contentRange: string | null): number | null {
  if (!contentRange) return null;
  const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!match) return null;
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}

export function createConfinedTempPath(ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
  const baseDir = path.resolve(os.tmpdir());
  const fileName = `noirwave-${crypto.randomUUID()}.${safeExt}`;
  const resolvedPath = path.resolve(baseDir, fileName);
  if (!resolvedPath.startsWith(baseDir + path.sep)) {
    throw new Error('Temp path escaped base directory');
  }
  return resolvedPath;
}

export async function downloadRangeChunkedToFile(
  streamUrl: string,
  userAgent: string,
  expectedLength: number | null,
  destPath: string,
  signal?: AbortSignal
): Promise<number> {
  if (!isSafeGoogleVideoUrl(streamUrl)) {
    throw new Error('Blocked unsafe upstream media URL');
  }

  let totalBytes = expectedLength && expectedLength > 0 ? expectedLength : null;

  // Discover exact file length via lightweight 1-byte Range probe if missing
  if (!totalBytes) {
    const probe = await fetch(streamUrl, {
      signal,
      headers: {
        'User-Agent': userAgent,
        Range: 'bytes=0-0',
      },
    });
    if (probe.status !== 206 && probe.status !== 200) {
      throw new Error(`Upstream stream rejected probe (HTTP ${probe.status})`);
    }
    const rangeTotal = parseContentRangeTotal(probe.headers.get('content-range'));
    const lenHeader = probe.headers.get('content-length');
    const parsedLen = lenHeader ? Number.parseInt(lenHeader, 10) : null;
    await probe.body?.cancel().catch(() => {});

    if (rangeTotal) {
      totalBytes = rangeTotal;
    } else if (probe.status === 200 && parsedLen && parsedLen > 0) {
      totalBytes = parsedLen;
    }
  }

  if (totalBytes && totalBytes > MAX_DOWNLOAD_BYTES) {
    throw new Error('Track exceeds maximum downloadable file size (120 MB).');
  }

  const handle = await fs.open(destPath, 'w');
  let written = 0;

  try {
    if (!totalBytes) {
      // Fallback single fetch if server does not advertise total size
      const res = await fetch(streamUrl, {
        signal,
        headers: { 'User-Agent': userAgent },
      });
      if (!res.ok || !res.body) {
        throw new Error(`Upstream media stream failed (HTTP ${res.status})`);
      }
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          written += value.byteLength;
          if (written > MAX_DOWNLOAD_BYTES) {
            throw new Error('Track exceeds maximum downloadable file size (120 MB).');
          }
          await handle.write(value);
        }
      }
      return written;
    }

    // Fetch in 1 MB Range chunks to bypass YouTube single-stream throttling (100x+ faster & complete)
    let start = 0;
    while (start < totalBytes) {
      const end = Math.min(start + RANGE_CHUNK_BYTES - 1, totalBytes - 1);
      let chunkBuf: Uint8Array | null = null;
      let lastErr: unknown;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(streamUrl, {
            signal,
            headers: {
              'User-Agent': userAgent,
              Range: `bytes=${start}-${end}`,
            },
          });
          if (res.status !== 206 && res.status !== 200) {
            throw new Error(`Chunk ${start}-${end} failed with HTTP ${res.status}`);
          }
          const ab = await res.arrayBuffer();
          if (ab.byteLength === 0) {
            throw new Error(`Chunk ${start}-${end} returned 0 bytes`);
          }
          chunkBuf = new Uint8Array(ab);
          break;
        } catch (err) {
          lastErr = err;
          if (signal?.aborted) throw err;
        }
      }

      if (!chunkBuf) {
        throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch media chunk');
      }

      await handle.write(chunkBuf);
      written += chunkBuf.byteLength;
      start += chunkBuf.byteLength;
    }

    if (written < totalBytes) {
      throw new Error(`Incomplete download (${written} of ${totalBytes} bytes received).`);
    }

    return written;
  } finally {
    await handle.close();
  }
}

