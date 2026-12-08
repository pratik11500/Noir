import 'dotenv/config';
import express from 'express';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { downloadFromAudioMirrors, MirrorFallbackError } from './server/audioMirrors.ts';
import {
  buildClientSdkScript,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildOpenApiSpec,
  sanitizePublicOrigin,
} from './server/providerDocs.ts';
import type { DownloadAttempt } from './src/types/music.ts';
import {
  createConfinedTempPath,
  downloadRangeChunkedToFile,
  extractYouTubeVideoId,
  fetchVideoMetadata,
  isSafeGoogleVideoUrl,
  isValidVideoId,
  pickStreamForFormat,
  resolveVideoStreams,
  sanitizeFilename,
  sanitizeMetadataTag,
  searchYouTube,
} from './server/youtube.ts';
import {
  addCookieToPool,
  checkUnlockRateLimit,
  clearUnlockFailures,
  deleteCookieFromPool,
  getCookieEntryById,
  getPoolSummary,
  issueAdminSessionToken,
  listPublicCookies,
  recordCookieFailureAndSwitch,
  recordCookieSuccess,
  recordUnlockFailure,
  setActiveCookie,
  setCookieEnabled,
  syncPoolFromFirestore,
  verifyAdminSessionToken,
  verifyTimePasscode,
  type CookieSyncPayload,
} from './server/cookiePool.ts';
import {
  decodeYtCookies,
  downloadWithYtDlp,
  getYtDlpStatus,
  hasYtCookies,
  testCookieWithYtDlp,
} from './server/ytdlp.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

function resolveFfmpegPath(): string {
  try {
    const staticBin = require('ffmpeg-static') as string | null;
    if (typeof staticBin === 'string' && staticBin.length > 0 && fs.existsSync(staticBin)) {
      return staticBin;
    }
  } catch {
    // Fall back to system ffmpeg in PATH
  }
  return 'ffmpeg';
}

const FFMPEG_BIN = resolveFfmpegPath();

const ALLOWED_FORMATS = new Set(['mp3', 'm4a', 'webm', 'mp4']);
const ALLOWED_BITRATES = new Set(['128', '192', '256', '320']);

function runFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_BIN, args, { shell: false });
    let stderr = '';

    const onAbort = () => {
      if (!child.killed) {
        child.kill('SIGKILL');
      }
      reject(new Error('Encoding aborted'));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 2000) {
        stderr += chunk.toString('utf8');
      }
    });

    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Audio processor failed (code ${code}): ${stderr.trim().slice(0, 240)}`));
      }
    });
  });
}

async function safeUnlink(filePath: string | null): Promise<void> {
  if (!filePath) return;
  try {
    await fsp.unlink(filePath);
  } catch {
    // Ignore missing/already removed temp files
  }
}

async function sendVerifiedFile(
  res: express.Response,
  filePath: string,
  options: {
    contentType: string;
    filename: string;
    engine: string;
    sourceService?: string;
    attempts?: DownloadAttempt[];
    cleanupPaths: (string | null)[];
  }
): Promise<void> {
  const stat = await fsp.stat(filePath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error('Produced media file was empty or invalid.');
  }

  let cleaned = false;
  const cleanupAll = () => {
    if (cleaned) return;
    cleaned = true;
    for (const p of options.cleanupPaths) {
      void safeUnlink(p);
    }
  };

  res.setHeader('Content-Type', options.contentType);
  res.setHeader('Content-Length', String(stat.size));
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="${options.filename}"; filename*=UTF-8''${encodeURIComponent(options.filename)}`
  );
  res.setHeader('X-Download-Engine', options.engine);
  if (options.sourceService) {
    res.setHeader('X-Download-Source', options.sourceService);
  }
  if (options.attempts && options.attempts.length > 0) {
    res.setHeader('X-Download-Trace', encodeURIComponent(JSON.stringify(options.attempts)));
  }
  res.setHeader('Cache-Control', 'no-store');

  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    cleanupAll();
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.end();
    }
  });
  res.on('close', cleanupAll);
  res.on('finish', cleanupAll);
  stream.pipe(res);
}

interface PreparedFileEntry {
  token: string;
  filePath: string;
  contentType: string;
  filename: string;
  sizeBytes: number;
  engine: string;
  sourceService: string;
  attempts: DownloadAttempt[];
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const MAX_PREPARED_FILES = 20;
const PREPARED_FILE_TTL_MS = 5 * 60 * 1000;
const preparedFiles = new Map<string, PreparedFileEntry>();

function deletePreparedFile(token: string) {
  const entry = preparedFiles.get(token);
  if (!entry) return;
  clearTimeout(entry.timer);
  preparedFiles.delete(token);
  void safeUnlink(entry.filePath);
}

function storePreparedFile(data: Omit<PreparedFileEntry, 'token' | 'expiresAt' | 'timer'>): PreparedFileEntry {
  if (preparedFiles.size >= MAX_PREPARED_FILES) {
    const oldestKey = preparedFiles.keys().next().value;
    if (oldestKey) {
      deletePreparedFile(oldestKey);
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  const timer = setTimeout(() => {
    deletePreparedFile(token);
  }, PREPARED_FILE_TTL_MS);
  if (typeof timer.unref === 'function') timer.unref();

  const entry: PreparedFileEntry = {
    ...data,
    token,
    expiresAt: Date.now() + PREPARED_FILE_TTL_MS,
    timer,
  };
  preparedFiles.set(token, entry);
  return entry;
}

function getRequestOrigin(req: express.Request): string {
  const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim()
    : req.protocol || 'http';
  const forwardedHost = typeof req.headers['x-forwarded-host'] === 'string'
    ? req.headers['x-forwarded-host'].split(',')[0].trim()
    : req.get('host') || 'localhost:3000';
  return sanitizePublicOrigin(`${forwardedProto}://${forwardedHost}`);
}

type PrepareEvent =
  | { event: 'start'; data: Record<string, unknown> }
  | { event: 'trying'; data: { service: DownloadAttempt['service']; message: string } }
  | { event: 'attempt'; data: DownloadAttempt }
  | { event: 'packaging'; data: { service: string; format: string; message: string } };

async function prepareMediaDownload(params: {
  videoId: string;
  format: string;
  bitrate: string;
  requestedItag?: number;
  requestedTitle: string;
  requestedArtist: string;
  requestedDuration: number;
  signal: AbortSignal;
  onEvent?: (ev: PrepareEvent) => void;
}): Promise<{
  outputPath: string;
  cleanupExtras: (string | null)[];
  contentType: string;
  filename: string;
  sizeBytes: number;
  engine: string;
  sourceService: DownloadAttempt['service'];
  attempts: DownloadAttempt[];
}> {
  let rawInputPath: string | null = null;
  let processedOutputPath: string | null = null;
  const attempts: DownloadAttempt[] = [];
  const emit = params.onEvent;

  try {
    let finalTitle = params.requestedTitle;
    let finalArtist = params.requestedArtist;
    let sourceEngine = '';
    let sourceService: DownloadAttempt['service'] = 'YouTube';
    let sourceContainer = 'm4a';
    let sourceCodec = 'mp4a';
    let sourceKind: 'audio' | 'video' = 'audio';
    let usedMirror = false;

    emit?.({
      event: 'start',
      data: {
        videoId: params.videoId,
        title: finalTitle || `Track ${params.videoId}`,
        artist: finalArtist,
        format: params.format,
        bitrate: params.bitrate,
      },
    });

    // Engine 1: Direct YouTube Multi-Client Extraction + Fast 1 MB Range-Chunked Download
    emit?.({
      event: 'trying',
      data: { service: 'YouTube', message: 'Connecting to YouTube direct stream...' },
    });

    try {
      const resolved = await resolveVideoStreams(params.videoId);
      const chosen = pickStreamForFormat(resolved.streams, params.format, params.requestedItag);
      if (!chosen || !isSafeGoogleVideoUrl(chosen.url)) {
        throw new Error('No downloadable stream found for this track.');
      }

      finalTitle = params.requestedTitle || resolved.title;
      finalArtist = params.requestedArtist || resolved.artist;
      sourceEngine = resolved.clientUsed;
      sourceService = 'YouTube';
      sourceContainer = chosen.container;
      sourceCodec = chosen.codec;
      sourceKind = chosen.kind;

      rawInputPath = createConfinedTempPath(chosen.container);
      await downloadRangeChunkedToFile(
        chosen.url,
        chosen.userAgent,
        chosen.sizeBytes,
        rawInputPath,
        params.signal
      );
      const ytAttempt: DownloadAttempt = {
        service: 'YouTube',
        status: 'success',
        detail: `${resolved.clientUsed} direct stream`,
      };
      attempts.push(ytAttempt);
      emit?.({ event: 'attempt', data: ytAttempt });
    } catch (ytErr) {
      if (params.signal.aborted) throw ytErr;

      const ytMsg = ytErr instanceof Error ? ytErr.message : 'Extraction failed';
      const ytReason =
        ytMsg.includes('LOGIN_REQUIRED') || ytMsg.includes('not a bot')
          ? 'Bot-gated on server'
          : ytMsg.slice(0, 65);
      const ytFailAttempt: DownloadAttempt = {
        service: 'YouTube',
        status: 'failed',
        detail: ytReason,
      };
      attempts.push(ytFailAttempt);
      emit?.({ event: 'attempt', data: ytFailAttempt });

      const canUseMirror = !params.requestedItag;
      if (!canUseMirror) {
        const err = ytErr instanceof Error ? ytErr : new Error(ytMsg);
        (err as Error & { attempts?: DownloadAttempt[] }).attempts = attempts;
        throw err;
      }

      await safeUnlink(rawInputPath);
      rawInputPath = null;

      // Engine 1b: Official yt-dlp engine (JS signature deciphering, adaptive merging, optional YT_COOKIES)
      let ytDlpSucceeded = false;
      emit?.({
        event: 'trying',
        data: {
          service: 'YouTube (yt-dlp)',
          message: hasYtCookies()
            ? 'Trying YouTube via yt-dlp with configured cookies...'
            : 'Trying YouTube via yt-dlp engine...',
        },
      });

      try {
        const ytdlpRes = await downloadWithYtDlp({
          videoId: params.videoId,
          format: params.format,
          ffmpegBin: FFMPEG_BIN,
          signal: params.signal,
          onCookieFailover: ({ failedLabel, nextLabel, reason }) => {
            const failNote = nextLabel
              ? `${failedLabel} flagged (${reason}) — auto-switched to ${nextLabel}`
              : `${failedLabel} flagged (${reason})`;
            emit?.({
              event: 'trying',
              data: {
                service: 'YouTube (yt-dlp)',
                message: failNote,
              },
            });
          },
        });

        if (!finalTitle) {
          const meta = await fetchVideoMetadata(params.videoId).catch(() => null);
          if (meta) {
            finalTitle = meta.title;
            finalArtist = finalArtist || meta.artist;
          }
        }

        rawInputPath = ytdlpRes.filePath;
        sourceEngine = ytdlpRes.usedCookies ? 'yt-dlp-auth' : 'yt-dlp';
        sourceService = 'YouTube (yt-dlp)';
        sourceContainer = ytdlpRes.ext;
        sourceCodec = ytdlpRes.ext === 'm4a' ? 'mp4a' : ytdlpRes.ext;
        sourceKind = params.format === 'mp4' ? 'video' : 'audio';
        usedMirror = false;
        ytDlpSucceeded = true;

        const ytDlpOkAttempt: DownloadAttempt = {
          service: 'YouTube (yt-dlp)',
          status: 'success',
          detail: ytdlpRes.detail,
        };
        attempts.push(ytDlpOkAttempt);
        emit?.({ event: 'attempt', data: ytDlpOkAttempt });
      } catch (ytDlpErr) {
        if (params.signal.aborted) throw ytDlpErr;
        const ytDlpReason = ytDlpErr instanceof Error ? ytDlpErr.message.slice(0, 75) : 'yt-dlp extraction failed';
        const ytDlpFailAttempt: DownloadAttempt = {
          service: 'YouTube (yt-dlp)',
          status: 'failed',
          detail: ytDlpReason,
        };
        attempts.push(ytDlpFailAttempt);
        emit?.({ event: 'attempt', data: ytDlpFailAttempt });
      }

      if (!ytDlpSucceeded) {
        let lookupTitle = finalTitle;
        let lookupArtist = finalArtist;
        let lookupDuration = params.requestedDuration;

        if (!lookupTitle) {
          const meta = await fetchVideoMetadata(params.videoId).catch(() => null);
          if (meta) {
            lookupTitle = meta.title;
            lookupArtist = lookupArtist || meta.artist;
            lookupDuration = lookupDuration || meta.durationSeconds;
          }
        }

        if (!lookupTitle) {
          const err = ytErr instanceof Error ? ytErr : new Error(ytMsg);
          (err as Error & { attempts?: DownloadAttempt[] }).attempts = attempts;
          throw err;
        }

        const mirrorMode: 'audio' | 'video' = params.format === 'mp4' ? 'video' : 'audio';
        rawInputPath = createConfinedTempPath(mirrorMode === 'video' ? 'ts' : 'audio');
        try {
          const mirror = await downloadFromAudioMirrors({
            title: lookupTitle,
            artist: lookupArtist,
            durationSec: lookupDuration,
            destPath: rawInputPath,
            mode: mirrorMode,
            signal: params.signal,
            onProgress: (ev) => {
              if (ev.type === 'trying') {
                emit?.({ event: 'trying', data: { service: ev.service, message: ev.message } });
              } else {
                emit?.({ event: 'attempt', data: ev.attempt });
              }
            },
          });

          attempts.push(...mirror.attempts);
          finalTitle = lookupTitle;
          finalArtist = lookupArtist || 'NOIRWAVE';
          sourceEngine = mirror.engine;
          sourceService = mirror.sourceService;
          sourceContainer = mirror.inputExt;
          sourceCodec = mirror.inputExt === 'm4a' ? 'mp4a' : mirror.inputExt;
          sourceKind = mirrorMode;
          usedMirror = true;
        } catch (mirrorErr) {
          if (mirrorErr instanceof MirrorFallbackError) {
            attempts.push(...mirrorErr.attempts);
          }
          const err = mirrorErr instanceof Error ? mirrorErr : new Error('Fallback mirror download failed');
          (err as Error & { attempts?: DownloadAttempt[] }).attempts = attempts;
          throw err;
        }
      }
    }

    if (!rawInputPath) {
      throw new Error('No downloadable media file was retrieved.');
    }

    const safeTitleTag = sanitizeMetadataTag(finalTitle || `Track ${params.videoId}`);
    const safeArtistTag = sanitizeMetadataTag(finalArtist || 'YouTube');
    const effectiveFormat = params.requestedItag ? sourceContainer : params.format;

    if (effectiveFormat === 'mp3') {
      emit?.({
        event: 'packaging',
        data: {
          service: sourceService,
          format: 'mp3',
          message: `Encoding ${params.bitrate} kbps MP3 with ID3v2 tags & Xing header...`,
        },
      });
      processedOutputPath = createConfinedTempPath('mp3');
      await runFfmpeg(
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          rawInputPath,
          '-vn',
          '-ar',
          '44100',
          '-ac',
          '2',
          '-c:a',
          'libmp3lame',
          '-b:a',
          `${params.bitrate}k`,
          '-write_xing',
          '1',
          '-id3v2_version',
          '3',
          '-metadata',
          `title=${safeTitleTag}`,
          '-metadata',
          `artist=${safeArtistTag}`,
          processedOutputPath,
        ],
        params.signal
      );
      const stat = await fsp.stat(processedOutputPath);
      return {
        outputPath: processedOutputPath,
        cleanupExtras: [rawInputPath],
        contentType: 'audio/mpeg',
        filename: sanitizeFilename(finalTitle, 'mp3'),
        sizeBytes: stat.size,
        engine: `${sourceEngine}+mp3-${params.bitrate}k`,
        sourceService,
        attempts,
      };
    }

    if (effectiveFormat === 'm4a') {
      emit?.({
        event: 'packaging',
        data: {
          service: sourceService,
          format: 'm4a',
          message: 'Packaging fast-start M4A AAC container...',
        },
      });
      processedOutputPath = createConfinedTempPath('m4a');
      const isAacSource = sourceContainer === 'm4a' || sourceCodec.toLowerCase().includes('mp4a');
      await runFfmpeg(
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          rawInputPath,
          '-vn',
          ...(isAacSource ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '192k']),
          '-movflags',
          '+faststart',
          '-metadata',
          `title=${safeTitleTag}`,
          '-metadata',
          `artist=${safeArtistTag}`,
          '-f',
          'ipod',
          processedOutputPath,
        ],
        params.signal
      );
      const stat = await fsp.stat(processedOutputPath);
      return {
        outputPath: processedOutputPath,
        cleanupExtras: [rawInputPath],
        contentType: 'audio/mp4',
        filename: sanitizeFilename(finalTitle, 'm4a'),
        sizeBytes: stat.size,
        engine: `${sourceEngine}+m4a`,
        sourceService,
        attempts,
      };
    }

    if (effectiveFormat === 'mp4') {
      emit?.({
        event: 'packaging',
        data: {
          service: sourceService,
          format: 'mp4',
          message: 'Remuxing fast-start MP4 video + audio...',
        },
      });
      processedOutputPath = createConfinedTempPath('mp4');
      await runFfmpeg(
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          rawInputPath,
          '-c',
          'copy',
          ...(sourceContainer === 'ts' ? ['-bsf:a', 'aac_adtstoasc'] : []),
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          processedOutputPath,
        ],
        params.signal
      );
      const stat = await fsp.stat(processedOutputPath);
      return {
        outputPath: processedOutputPath,
        cleanupExtras: [rawInputPath],
        contentType: 'video/mp4',
        filename: sanitizeFilename(finalTitle, 'mp4'),
        sizeBytes: stat.size,
        engine: `${sourceEngine}+mp4`,
        sourceService,
        attempts,
      };
    }

    // WebM / Opus
    if (!usedMirror && sourceContainer === 'webm') {
      const stat = await fsp.stat(rawInputPath);
      return {
        outputPath: rawInputPath,
        cleanupExtras: [],
        contentType: sourceKind === 'audio' ? 'audio/webm' : 'video/webm',
        filename: sanitizeFilename(finalTitle, 'webm'),
        sizeBytes: stat.size,
        engine: `${sourceEngine}-webm`,
        sourceService,
        attempts,
      };
    }

    emit?.({
      event: 'packaging',
      data: {
        service: sourceService,
        format: 'webm',
        message: 'Encoding WebM Opus 160 kbps audio...',
      },
    });
    processedOutputPath = createConfinedTempPath('webm');
    await runFfmpeg(
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        rawInputPath,
        '-vn',
        '-c:a',
        'libopus',
        '-b:a',
        '160k',
        '-f',
        'webm',
        processedOutputPath,
      ],
      params.signal
    );
    const stat = await fsp.stat(processedOutputPath);
    return {
      outputPath: processedOutputPath,
      cleanupExtras: [rawInputPath],
      contentType: 'audio/webm',
      filename: sanitizeFilename(finalTitle, 'webm'),
      sizeBytes: stat.size,
      engine: `${sourceEngine}+opus`,
      sourceService,
      attempts,
    };
  } catch (err) {
    await safeUnlink(rawInputPath);
    await safeUnlink(processedOutputPath);
    if (err instanceof Error && !(err as Error & { attempts?: DownloadAttempt[] }).attempts) {
      (err as Error & { attempts?: DownloadAttempt[] }).attempts = attempts;
    }
    throw err;
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Public CORS headers for 3rd-party websites & AI crawlers consuming NOIRWAVE API/SDK/docs
  // Explicitly exclude authenticated /api/admin/* endpoints from wildcard CORS
  app.use((req, res, next) => {
    if (
      !req.path.startsWith('/api/admin/') &&
      (req.path.startsWith('/api/') ||
        req.path.startsWith('/sdk/') ||
        req.path === '/llms.txt' ||
        req.path === '/llms-full.txt' ||
        req.path === '/openapi.json')
    ) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
      res.setHeader(
        'Access-Control-Expose-Headers',
        'Content-Disposition, Content-Length, X-Download-Engine, X-Download-Source, X-Download-Trace'
      );
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // --- Admin Cookie Pool Routes (Time-Based HHMM Passcode + Bearer Session Token) ---
  const adminJson = express.json({ limit: '512kb' });

  const requireAdminSession: express.RequestHandler = (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const token = authHeader.slice(7).trim();
    if (!verifyAdminSessionToken(token)) {
      res.status(401).json({ error: 'Session expired or invalid.' });
      return;
    }
    next();
  };

  app.post('/api/admin/unlock', adminJson, (req, res) => {
    const clientIp =
      (typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : req.ip) || 'unknown';

    const rate = checkUnlockRateLimit(clientIp);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many attempts. Try again in ${Math.ceil(rate.retryAfterSec / 60)} min.`,
      });
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const rawOffset = Number(req.body?.tzOffsetMinutes);
    const tzOffsetMinutes = Number.isFinite(rawOffset) ? rawOffset : 0;

    if (!verifyTimePasscode(passcode, tzOffsetMinutes)) {
      recordUnlockFailure(clientIp);
      res.status(401).json({ error: 'Access denied.' });
      return;
    }

    clearUnlockFailures(clientIp);
    const session = issueAdminSessionToken();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      summary: getPoolSummary(),
    });
  });

  app.get('/api/admin/cookies', requireAdminSession, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      cookies: listPublicCookies(),
      summary: getPoolSummary(),
      envCookieConfigured: decodeYtCookies(process.env.YT_COOKIES) !== null,
    });
  });

  app.post('/api/admin/cookies/sync', adminJson, requireAdminSession, async (req, res) => {
    const incoming = Array.isArray(req.body?.cookies) ? (req.body.cookies as CookieSyncPayload[]) : [];
    try {
      const result = await syncPoolFromFirestore(incoming);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        cookies: result.cookies,
        updatedOnServer: result.updatedOnServer,
        summary: getPoolSummary(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Sync failed.' });
    }
  });

  app.post('/api/admin/cookies', adminJson, requireAdminSession, async (req, res) => {
    const rawInput = typeof req.body?.rawInput === 'string' ? req.body.rawInput : '';
    const label = typeof req.body?.label === 'string' ? req.body.label : '';
    const id = typeof req.body?.id === 'string' ? req.body.id : undefined;
    const ownerId = typeof req.body?.ownerId === 'string' ? req.body.ownerId : undefined;

    try {
      const added = await addCookieToPool({ id, ownerId, label, rawInput });
      res.setHeader('Cache-Control', 'no-store');
      res.status(201).json({
        cookie: added.publicRecord,
        cookieBase64: added.entry.cookieBase64,
        sourceFormat: added.stats.sourceFormat,
        totalInputCount: added.stats.totalInputCount,
        droppedCount: added.stats.droppedCount,
        youtubeCookieCount: added.stats.youtubeCookieCount,
        hasAuthCookies: added.stats.hasAuthCookies,
        wasAlreadyBase64: added.stats.wasAlreadyBase64,
        cookies: listPublicCookies(),
        summary: getPoolSummary(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid cookie payload.' });
    }
  });

  app.post('/api/admin/cookies/:id/activate', requireAdminSession, async (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const updated = await setActiveCookie(id);
    if (!updated) {
      res.status(404).json({ error: 'Cookie not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cookie: updated, cookies: listPublicCookies(), summary: getPoolSummary() });
  });

  app.patch('/api/admin/cookies/:id', adminJson, requireAdminSession, async (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const enabled = Boolean(req.body?.enabled);
    const updated = await setCookieEnabled(id, enabled);
    if (!updated) {
      res.status(404).json({ error: 'Cookie not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ cookie: updated, cookies: listPublicCookies(), summary: getPoolSummary() });
  });

  app.post('/api/admin/cookies/:id/test', requireAdminSession, async (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const entry = getCookieEntryById(id);
    if (!entry) {
      res.status(404).json({ error: 'Cookie not found.' });
      return;
    }

    const testRes = await testCookieWithYtDlp({
      cookieBase64: entry.cookieBase64,
      ffmpegBin: FFMPEG_BIN,
    });

    let switchedTo: string | null = null;
    if (testRes.ok) {
      await recordCookieSuccess(id);
    } else {
      const sw = await recordCookieFailureAndSwitch(id, testRes.detail);
      switchedTo = sw.nextActiveCookie?.label || null;
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: testRes.ok,
      detail: testRes.detail,
      switchedTo,
      cookies: listPublicCookies(),
      summary: getPoolSummary(),
    });
  });

  app.delete('/api/admin/cookies/:id', requireAdminSession, async (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    const deleted = await deleteCookieFromPool(id);
    if (!deleted) {
      res.status(404).json({ error: 'Cookie not found.' });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ deleted: true, cookies: listPublicCookies(), summary: getPoolSummary() });
  });

  // Machine-readable AI documentation & OpenAPI 3.1 schema
  app.get('/llms.txt', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(buildLlmsTxt(getRequestOrigin(req)));
  });

  app.get('/llms-full.txt', (req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.send(buildLlmsFullTxt(getRequestOrigin(req)));
  });

  app.get('/openapi.json', (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(buildOpenApiSpec(getRequestOrigin(req)));
  });

  // Embeddable 3rd-party falling-text JavaScript SDK
  app.get('/sdk/noirwave.js', (req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.send(buildClientSdkScript(getRequestOrigin(req)));
  });

  // Health & API v1 status endpoints
  app.get(['/api/health', '/api/v1/status'], (_req, res) => {
    res.json({
      ok: true,
      service: 'NOIRWAVE Audio Download API',
      version: '1.1.0',
      ffmpeg: FFMPEG_BIN === 'ffmpeg' ? 'system' : 'bundled-static',
      ytDlp: getYtDlpStatus(),
      ytCookiesConfigured: hasYtCookies(),
      engines: [
        'YouTube',
        'YouTube (yt-dlp)',
        'JioSaavn',
        'SoundCloud',
        'Audius',
        'Dailymotion',
        'Internet Archive',
      ],
      formats: ['mp3', 'm4a', 'webm', 'mp4'],
      docs: {
        llmsTxt: '/llms.txt',
        llmsFullTxt: '/llms-full.txt',
        openApi: '/openapi.json',
        sdk: '/sdk/noirwave.js',
      },
    });
  });

  // Search YouTube (supports free-text queries AND pasted YouTube URLs / IDs)
  app.get(['/api/search', '/api/v1/search'], async (req, res) => {
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!rawQuery) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }

    try {
      const directId = extractYouTubeVideoId(rawQuery);
      if (directId) {
        const directTrack = await fetchVideoMetadata(directId);
        const related = directTrack
          ? await searchYouTube(`${directTrack.title} ${directTrack.artist}`, 12).catch(() => [])
          : [];
        const combined = directTrack
          ? [directTrack, ...related.filter((t) => t.id !== directTrack.id)]
          : related;
        res.json({ query: rawQuery, directMatch: Boolean(directTrack), tracks: combined });
        return;
      }

      const tracks = await searchYouTube(rawQuery, 24);
      res.json({ query: rawQuery, directMatch: false, tracks });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Search failed';
      res.status(502).json({ error: message, tracks: [] });
    }
  });

  // Lookup single video by ID or URL
  app.get(['/api/video', '/api/v1/video'], async (req, res) => {
    const raw = typeof req.query.v === 'string' ? req.query.v.trim() : '';
    const videoId = extractYouTubeVideoId(raw);
    if (!videoId) {
      res.status(400).json({ error: 'Provide a valid YouTube video URL or 11-character ID.' });
      return;
    }

    try {
      const track = await fetchVideoMetadata(videoId);
      if (!track) {
        res.status(404).json({ error: 'Video not found.' });
        return;
      }
      res.json({ track });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Lookup failed' });
    }
  });

  // Inspect all available direct audio/video streams for a video
  app.get('/api/formats', async (req, res) => {
    const videoId = typeof req.query.v === 'string' ? req.query.v.trim() : '';
    if (!isValidVideoId(videoId)) {
      res.status(400).json({ error: 'Invalid YouTube video ID.' });
      return;
    }

    try {
      const resolved = await resolveVideoStreams(videoId);
      const formats = resolved.streams.map(({ url: _url, userAgent: _ua, mimeType: _mime, ...publicInfo }) => publicInfo);
      res.json({
        videoId,
        title: resolved.title,
        artist: resolved.artist,
        clientUsed: resolved.clientUsed,
        formats,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to inspect formats.';
      const isBotGate = message.includes('LOGIN_REQUIRED') || message.includes('not a bot');
      res.status(502).json({
        code: isBotGate ? 'BOT_GATE' : 'EXTRACT_FAILED',
        error: isBotGate
          ? 'YouTube bot-gated this track on the cloud server. Use Capture Playing Audio (MP3) or an alternative downloader below.'
          : message,
      });
    }
  });

  // Convert browser-captured live audio stream (WebM/Opus/WAV) into a verified, standard tagged MP3
  app.post(
    '/api/convert-mp3',
    express.raw({ type: ['audio/*', 'video/webm', 'application/octet-stream'], limit: '60mb' }),
    async (req, res) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length < 512) {
        res.status(400).json({ error: 'Recorded audio payload is empty or too short.' });
        return;
      }

      const rawBitrate = typeof req.query.bitrate === 'string' ? req.query.bitrate.trim() : '192';
      const bitrate = ALLOWED_BITRATES.has(rawBitrate) ? rawBitrate : '192';
      const rawTitle = typeof req.query.title === 'string' && req.query.title.trim() ? req.query.title.trim() : 'noirwave-capture';
      const rawArtist = typeof req.query.artist === 'string' && req.query.artist.trim() ? req.query.artist.trim() : 'NOIRWAVE';

      const filename = sanitizeFilename(rawTitle, 'mp3');
      const safeTitleTag = sanitizeMetadataTag(rawTitle);
      const safeArtistTag = sanitizeMetadataTag(rawArtist);

      const abortController = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abortController.abort();
      });

      const inputPath = createConfinedTempPath('webm');
      const outputPath = createConfinedTempPath('mp3');

      try {
        await fsp.writeFile(inputPath, body);
        await runFfmpeg(
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            'error',
            '-i',
            inputPath,
            '-vn',
            '-ar',
            '44100',
            '-ac',
            '2',
            '-c:a',
            'libmp3lame',
            '-b:a',
            `${bitrate}k`,
            '-write_xing',
            '1',
            '-id3v2_version',
            '3',
            '-metadata',
            `title=${safeTitleTag}`,
            '-metadata',
            `artist=${safeArtistTag}`,
            outputPath,
          ],
          abortController.signal
        );

        await sendVerifiedFile(res, outputPath, {
          contentType: 'audio/mpeg',
          filename,
          engine: `live-capture+ffmpeg-mp3-${bitrate}k`,
          cleanupPaths: [inputPath, outputPath],
        });
      } catch (err) {
        await safeUnlink(inputPath);
        await safeUnlink(outputPath);
        if (abortController.signal.aborted) return;
        if (!res.headersSent) {
          res.status(500).json({
            error: err instanceof Error ? err.message : 'MP3 conversion failed.',
          });
        } else {
          res.end();
        }
      }
    }
  );

  // Real-time SSE preparation stream for 3rd-party SDK falling-text animations
  app.get('/api/v1/prepare', async (req, res) => {
    const rawV = typeof req.query.v === 'string' ? req.query.v.trim() : '';
    const videoId = extractYouTubeVideoId(rawV);
    if (!videoId || !isValidVideoId(videoId)) {
      res.status(400).json({ error: 'Provide a valid YouTube video ID or URL in ?v=' });
      return;
    }

    const rawFormat = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'mp3';
    const format = ALLOWED_FORMATS.has(rawFormat) ? rawFormat : 'mp3';
    const rawBitrate = typeof req.query.bitrate === 'string' ? req.query.bitrate.trim() : '192';
    const bitrate = ALLOWED_BITRATES.has(rawBitrate) ? rawBitrate : '192';
    const requestedTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const requestedArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const rawDur = typeof req.query.dur === 'string' ? Number.parseInt(req.query.dur, 10) : 0;
    const requestedDuration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendSse = (event: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const prepared = await prepareMediaDownload({
        videoId,
        format,
        bitrate,
        requestedTitle,
        requestedArtist,
        requestedDuration,
        signal: abortController.signal,
        onEvent: (ev) => sendSse(ev.event, ev.data),
      });

      for (const extra of prepared.cleanupExtras) {
        void safeUnlink(extra);
      }

      const stored = storePreparedFile({
        filePath: prepared.outputPath,
        contentType: prepared.contentType,
        filename: prepared.filename,
        sizeBytes: prepared.sizeBytes,
        engine: prepared.engine,
        sourceService: prepared.sourceService,
        attempts: prepared.attempts,
      });

      sendSse('ready', {
        token: stored.token,
        filename: stored.filename,
        sizeBytes: stored.sizeBytes,
        contentType: stored.contentType,
        sourceService: stored.sourceService,
        engine: stored.engine,
        attempts: stored.attempts,
        downloadUrl: `/api/v1/file/${stored.token}`,
      });
      res.end();
    } catch (err) {
      if (abortController.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Download failed.';
      const errAttempts = (err as Error & { attempts?: DownloadAttempt[] })?.attempts || [];
      sendSse('failed', {
        code: message.includes('LOGIN_REQUIRED') ? 'BOT_GATE' : 'DOWNLOAD_FAILED',
        error: message,
        attempts: errAttempts,
      });
      res.end();
    }
  });

  // Serve verified file prepared via /api/v1/prepare
  app.get('/api/v1/file/:token', async (req, res) => {
    const token = typeof req.params.token === 'string' ? req.params.token.trim() : '';
    if (!/^[a-f0-9]{64}$/.test(token)) {
      res.status(400).json({ error: 'Invalid download token.' });
      return;
    }

    const entry = preparedFiles.get(token);
    if (!entry || Date.now() > entry.expiresAt) {
      deletePreparedFile(token);
      res.status(404).json({ error: 'Download token expired or not found.' });
      return;
    }

    try {
      await sendVerifiedFile(res, entry.filePath, {
        contentType: entry.contentType,
        filename: entry.filename,
        engine: entry.engine,
        sourceService: entry.sourceService,
        attempts: entry.attempts,
        cleanupPaths: [],
      });
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Prepared file is no longer available.' });
      }
    }
  });

  // Fast Range-chunked, container-repaired, 100%-playable direct audio/video download route
  app.get(['/api/download', '/api/v1/download'], async (req, res) => {
    const rawV = typeof req.query.v === 'string' ? req.query.v.trim() : '';
    const videoId = extractYouTubeVideoId(rawV);
    if (!videoId || !isValidVideoId(videoId)) {
      res.status(400).json({ error: 'Invalid YouTube video ID.' });
      return;
    }

    const rawFormat = typeof req.query.format === 'string' ? req.query.format.trim().toLowerCase() : 'mp3';
    const format = ALLOWED_FORMATS.has(rawFormat) ? rawFormat : 'mp3';
    const rawBitrate = typeof req.query.bitrate === 'string' ? req.query.bitrate.trim() : '192';
    const bitrate = ALLOWED_BITRATES.has(rawBitrate) ? rawBitrate : '192';
    const rawItag = typeof req.query.itag === 'string' ? Number.parseInt(req.query.itag, 10) : undefined;
    const requestedItag = typeof rawItag === 'number' && Number.isFinite(rawItag) && rawItag > 0 ? rawItag : undefined;
    const requestedTitle = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const requestedArtist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const rawDur = typeof req.query.dur === 'string' ? Number.parseInt(req.query.dur, 10) : 0;
    const requestedDuration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;

    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortController.abort();
    });

    try {
      const prepared = await prepareMediaDownload({
        videoId,
        format,
        bitrate,
        requestedItag,
        requestedTitle,
        requestedArtist,
        requestedDuration,
        signal: abortController.signal,
      });

      await sendVerifiedFile(res, prepared.outputPath, {
        contentType: prepared.contentType,
        filename: prepared.filename,
        engine: prepared.engine,
        sourceService: prepared.sourceService,
        attempts: prepared.attempts,
        cleanupPaths: [prepared.outputPath, ...prepared.cleanupExtras],
      });
    } catch (err) {
      if (abortController.signal.aborted) return;
      const message = err instanceof Error ? err.message : 'Download failed. Try another format.';
      const attempts = (err as Error & { attempts?: DownloadAttempt[] })?.attempts || [];
      const isBotGate = message.includes('LOGIN_REQUIRED') || message.includes('not a bot');
      if (!res.headersSent) {
        res.status(502).json({
          code: isBotGate ? 'BOT_GATE' : 'DOWNLOAD_FAILED',
          error: isBotGate
            ? 'YouTube bot-gated direct server extraction for this video. Use Capture Playing Audio (MP3) or an alternative grabber below.'
            : message,
          attempts,
        });
      } else {
        res.end();
      }
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`NOIRWAVE server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
