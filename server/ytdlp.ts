import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  getOrderedCandidatesForYtDlp,
  getPoolSummary,
  recordCookieFailureAndSwitch,
  recordCookieSuccess,
} from './cookiePool.ts';
import { isValidVideoId } from './youtube.ts';

const YTDLP_TIMEOUT_MS = 22_000;
const BINARY_DOWNLOAD_TIMEOUT_MS = 25_000;
const MAX_BINARY_BYTES = 85 * 1024 * 1024; // 85 MB cap for standalone yt-dlp release
const MIN_BINARY_BYTES = 500 * 1024; // Sanity minimum (>500 KB)

const ALLOWED_GITHUB_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

let cachedResolvedBinary: string | null = null;
let pendingBinaryPromise: Promise<string> | null = null;

export function getPlatformYtDlpAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): { assetName: string; localName: string } | null {
  if (platform === 'linux') {
    if (arch === 'x64') return { assetName: 'yt-dlp_linux', localName: 'yt-dlp_linux' };
    if (arch === 'arm64') return { assetName: 'yt-dlp_linux_aarch64', localName: 'yt-dlp_linux_aarch64' };
    return { assetName: 'yt-dlp', localName: 'yt-dlp' };
  }
  if (platform === 'darwin') {
    return { assetName: 'yt-dlp_macos', localName: 'yt-dlp_macos' };
  }
  if (platform === 'win32') {
    return { assetName: 'yt-dlp.exe', localName: 'yt-dlp.exe' };
  }
  return null;
}

export function isAllowedGitHubReleaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_GITHUB_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function getCachedBinaryPath(): string | null {
  const asset = getPlatformYtDlpAsset();
  if (!asset) return null;
  const binDir = path.resolve(os.tmpdir(), 'noirwave-bin');
  const candidate = path.resolve(binDir, asset.localName);
  if (!candidate.startsWith(binDir + path.sep)) {
    return null;
  }
  return candidate;
}

export function decodeYtCookies(rawEnv: string | undefined): string | null {
  if (!rawEnv || typeof rawEnv !== 'string') return null;
  const trimmed = rawEnv.trim();
  if (!trimmed || trimmed === 'MY_YT_COOKIES') return null;

  // 1. Raw Netscape cookies text (or single-line with escaped \n)
  const unescaped = !trimmed.includes('\n') && trimmed.includes('\\n')
    ? trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
    : trimmed;

  if (looksLikeNetscapeCookies(unescaped)) {
    return unescaped.endsWith('\n') ? unescaped : `${unescaped}\n`;
  }

  // 2. Base64-encoded Netscape cookies.txt
  if (/^[A-Za-z0-9+/=\s_-]+$/.test(trimmed) && trimmed.length >= 24) {
    try {
      const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      const decoded = Buffer.from(normalized, 'base64').toString('utf8');
      if (looksLikeNetscapeCookies(decoded)) {
        return decoded.endsWith('\n') ? decoded : `${decoded}\n`;
      }
    } catch {
      return null;
    }
  }

  return null;
}

function looksLikeNetscapeCookies(text: string): boolean {
  if (!text || text.length < 16) return false;
  const lines = text.split(/\r?\n/);
  let cookieRowCount = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const cols = t.split('\t');
    if (cols.length >= 7) {
      cookieRowCount += 1;
    }
  }
  return cookieRowCount > 0;
}

export function hasYtCookies(env: NodeJS.ProcessEnv = process.env): boolean {
  return getPoolSummary().hasUsableCookie || decodeYtCookies(env.YT_COOKIES) !== null;
}

export function getYtDlpStatus(env: NodeJS.ProcessEnv = process.env): 'custom' | 'ready' | 'on-demand' {
  const custom = env.YTDLP_BIN?.trim();
  if (custom && fs.existsSync(custom)) return 'custom';
  if (cachedResolvedBinary && fs.existsSync(cachedResolvedBinary)) return 'ready';
  const cached = getCachedBinaryPath();
  if (cached && fs.existsSync(cached)) return 'ready';
  return 'on-demand';
}

function checkSystemBinary(binPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(binPath, ['--version'], { shell: false });
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore
      }
      resolve(false);
    }, 3500);

    child.on('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

async function fetchGitHubBinaryWithRedirects(startUrl: string, signal?: AbortSignal): Promise<Response> {
  let currentUrl = startUrl;
  for (let hop = 0; hop < 6; hop += 1) {
    if (!isAllowedGitHubReleaseUrl(currentUrl)) {
      throw new Error('Blocked non-GitHub redirect while fetching yt-dlp binary');
    }
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'NOIRWAVE-Server/1.0',
        Accept: 'application/octet-stream',
      },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!loc) throw new Error('Redirect without Location header');
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects fetching yt-dlp binary');
}

export async function ensureYtDlpBinary(signal?: AbortSignal): Promise<string> {
  const custom = process.env.YTDLP_BIN?.trim();
  if (custom && fs.existsSync(custom)) {
    cachedResolvedBinary = custom;
    return custom;
  }

  if (cachedResolvedBinary && fs.existsSync(cachedResolvedBinary)) {
    return cachedResolvedBinary;
  }

  const cachedPath = getCachedBinaryPath();
  if (cachedPath && fs.existsSync(cachedPath)) {
    try {
      await fsp.access(cachedPath, fs.constants.X_OK);
      cachedResolvedBinary = cachedPath;
      return cachedPath;
    } catch {
      // Fall through to re-download
    }
  }

  if (await checkSystemBinary('yt-dlp')) {
    cachedResolvedBinary = 'yt-dlp';
    return 'yt-dlp';
  }

  if (!pendingBinaryPromise) {
    pendingBinaryPromise = downloadOfficialYtDlpBinary().finally(() => {
      pendingBinaryPromise = null;
    });
  }

  if (!signal) {
    return pendingBinaryPromise;
  }

  return await new Promise<string>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Aborted while preparing yt-dlp'));
      return;
    }
    const onAbort = () => reject(new Error('Aborted while preparing yt-dlp'));
    signal.addEventListener('abort', onAbort, { once: true });
    pendingBinaryPromise!.then(
      (bin) => {
        signal.removeEventListener('abort', onAbort);
        resolve(bin);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function downloadOfficialYtDlpBinary(): Promise<string> {
  const asset = getPlatformYtDlpAsset();
  const destPath = getCachedBinaryPath();
  if (!asset || !destPath) {
    throw new Error('Unsupported platform for standalone yt-dlp binary');
  }

  const binDir = path.dirname(destPath);
  await fsp.mkdir(binDir, { recursive: true, mode: 0o755 });

  const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset.assetName}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BINARY_DOWNLOAD_TIMEOUT_MS);

  const tmpPath = path.resolve(binDir, `${asset.localName}.${crypto.randomUUID()}.part`);
  if (!tmpPath.startsWith(binDir + path.sep)) {
    clearTimeout(timer);
    throw new Error('Binary temp path escaped base directory');
  }

  try {
    const res = await fetchGitHubBinaryWithRedirects(url, controller.signal);
    if (!res.ok || !res.body) {
      throw new Error(`Could not fetch yt-dlp release (HTTP ${res.status})`);
    }

    const handle = await fsp.open(tmpPath, 'w', 0o755);
    let written = 0;
    try {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          written += value.byteLength;
          if (written > MAX_BINARY_BYTES) {
            throw new Error('Downloaded yt-dlp binary exceeded safety size limit');
          }
          await handle.write(value);
        }
      }
    } finally {
      await handle.close();
    }

    if (written < MIN_BINARY_BYTES) {
      throw new Error('Downloaded yt-dlp binary was incomplete');
    }

    await fsp.chmod(tmpPath, 0o755);
    await fsp.rename(tmpPath, destPath);
    cachedResolvedBinary = destPath;
    return destPath;
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function buildYtDlpArgs(options: {
  videoId: string;
  format: string;
  outputTemplate: string;
  ffmpegBin?: string;
  cookiePath?: string | null;
  nodeExecPath?: string;
}): string[] {
  if (!isValidVideoId(options.videoId)) {
    throw new Error('Invalid YouTube video ID');
  }

  let formatSelector = 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best';
  const extraFormatArgs: string[] = [];

  if (options.format === 'mp4') {
    formatSelector = 'bestvideo[ext=mp4][height<=720]+bestaudio[ext=m4a]/best[ext=mp4][height<=720]/best[ext=mp4]/best';
    extraFormatArgs.push('--merge-output-format', 'mp4');
  } else if (options.format === 'm4a') {
    formatSelector = 'bestaudio[ext=m4a]/bestaudio/best';
  } else if (options.format === 'webm') {
    formatSelector = 'bestaudio[ext=webm]/bestaudio/best';
  }

  const args: string[] = [
    '--no-playlist',
    '--no-part',
    '--no-mtime',
    '--no-warnings',
    '--no-progress',
    '--socket-timeout',
    '12',
    '--retries',
    '1',
    '--fragment-retries',
    '1',
    '--concurrent-fragments',
    '4',
    '--max-filesize',
    '120M',
    '-f',
    formatSelector,
    ...extraFormatArgs,
    '--print',
    'after_move:filepath',
    '-o',
    options.outputTemplate,
  ];

  const nodeBin = options.nodeExecPath || process.execPath;
  if (nodeBin) {
    args.push('--js-runtimes', `node:${nodeBin}`);
  }

  if (options.ffmpegBin && options.ffmpegBin !== 'ffmpeg' && fs.existsSync(options.ffmpegBin)) {
    args.push('--ffmpeg-location', options.ffmpegBin);
  }

  if (options.cookiePath) {
    args.push('--cookies', options.cookiePath);
  }

  // Always terminate option parsing before canonical YouTube watch URL
  args.push('--', `https://www.youtube.com/watch?v=${options.videoId}`);
  return args;
}

export function classifyYtDlpError(stderr: string, usedCookies: boolean): string {
  const clean = (stderr || '').replace(/\s+/g, ' ').trim();
  const lower = clean.toLowerCase();

  if (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('login_required') ||
    lower.includes('cookies-from-browser')
  ) {
    return usedCookies
      ? 'YouTube rejected cookies (refresh YT_COOKIES)'
      : 'Bot-gated on server (add YT_COOKIES)';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'Timed out on YouTube';
  }
  if (lower.includes('max-filesize') || lower.includes('larger than')) {
    return 'Exceeds 120 MB size limit';
  }
  if (lower.includes('video unavailable') || lower.includes('private video') || lower.includes('removed')) {
    return 'Video unavailable on YouTube';
  }
  if (lower.includes('requested format is not available') || lower.includes('no video formats')) {
    return 'Format unavailable via yt-dlp';
  }
  if (lower.includes('http error 403') || lower.includes('403: forbidden')) {
    return 'YouTube CDN returned HTTP 403';
  }

  const stripped = clean
    .replace(/^ERROR:\s*/i, '')
    .replace(/^\[youtube\]\s*[a-zA-Z0-9_-]{11}:\s*/i, '')
    .replace(/\/[^\s]+\/noirwave-[^\s]+/g, '[tmp]')
    .trim();

  return stripped ? stripped.slice(0, 72) : 'yt-dlp extraction failed';
}

export function isCookieRejectionError(stderr: string): boolean {
  const lower = (stderr || '').toLowerCase();
  return (
    lower.includes('sign in to confirm') ||
    lower.includes('not a bot') ||
    lower.includes('login_required') ||
    lower.includes('cookies-from-browser') ||
    lower.includes('http error 403') ||
    lower.includes('403: forbidden') ||
    lower.includes('please sign in') ||
    lower.includes('cookies are no longer valid') ||
    lower.includes('expired')
  );
}

export interface YtDlpDownloadResult {
  filePath: string;
  ext: string;
  sizeBytes: number;
  usedCookies: boolean;
  cookieId?: string;
  cookieLabel?: string;
  detail: string;
}

async function runSingleYtDlpAttempt(params: {
  binPath: string;
  videoId: string;
  format: string;
  ffmpegBin?: string;
  cookieText: string | null;
  cookieLabel?: string;
  signal?: AbortSignal;
}): Promise<{ filePath: string; ext: string; sizeBytes: number; usedCookies: boolean; detail: string }> {
  const baseDir = path.resolve(os.tmpdir());
  const runId = crypto.randomUUID();
  const prefix = `noirwave-ytdlp-${runId}`;
  const outputTemplate = path.resolve(baseDir, `${prefix}.%(ext)s`);
  if (!outputTemplate.startsWith(baseDir + path.sep)) {
    throw new Error('yt-dlp output path escaped base directory');
  }

  let cookiePath: string | null = null;

  try {
    if (params.cookieText) {
      cookiePath = path.resolve(baseDir, `noirwave-cookies-${runId}.txt`);
      if (!cookiePath.startsWith(baseDir + path.sep)) {
        throw new Error('Cookie path escaped base directory');
      }
      await fsp.writeFile(cookiePath, params.cookieText, { mode: 0o600 });
    }

    const args = buildYtDlpArgs({
      videoId: params.videoId,
      format: params.format,
      outputTemplate,
      ffmpegBin: params.ffmpegBin,
      cookiePath,
    });

    const { stdout } = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(params.binPath, args, { shell: false });
      let stdoutBuf = '';
      let stderrBuf = '';
      let settled = false;

      const finishReject = (err: Error & { rawStderr?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        params.signal?.removeEventListener('abort', onAbort);
        reject(err);
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        params.signal?.removeEventListener('abort', onAbort);
        resolve({ stdout: stdoutBuf, stderr: stderrBuf });
      };

      const killChild = () => {
        try {
          child.kill('SIGTERM');
          const hard = setTimeout(() => {
            if (!child.killed) {
              try {
                child.kill('SIGKILL');
              } catch {
                // Ignore
              }
            }
          }, 1200);
          if (typeof hard.unref === 'function') hard.unref();
        } catch {
          // Ignore
        }
      };

      const onAbort = () => {
        killChild();
        finishReject(new Error('yt-dlp download aborted'));
      };

      const timeoutId = setTimeout(() => {
        killChild();
        finishReject(new Error('Timed out on YouTube'));
      }, YTDLP_TIMEOUT_MS);

      if (params.signal) {
        if (params.signal.aborted) {
          onAbort();
          return;
        }
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      child.stdout.on('data', (chunk: Buffer) => {
        if (stdoutBuf.length < 4096) stdoutBuf += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        const e = new Error(classifyYtDlpError(err.message, Boolean(cookiePath))) as Error & { rawStderr?: string };
        e.rawStderr = err.message;
        finishReject(e);
      });

      child.on('close', (code) => {
        if (code === 0) {
          finishResolve();
        } else {
          const rawErr = stderrBuf || `exit code ${code}`;
          const e = new Error(classifyYtDlpError(rawErr, Boolean(cookiePath))) as Error & { rawStderr?: string };
          e.rawStderr = rawErr;
          finishReject(e);
        }
      });
    });

    // Resolve produced file safely inside baseDir matching our run prefix
    let resolvedFile: string | null = null;
    const printedLine = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .pop();

    if (printedLine) {
      const candidate = path.resolve(printedLine);
      if (candidate.startsWith(baseDir + path.sep) && path.basename(candidate).startsWith(`${prefix}.`)) {
        resolvedFile = candidate;
      }
    }

    if (!resolvedFile) {
      const entries = await fsp.readdir(baseDir);
      const match = entries.find((name) => name.startsWith(`${prefix}.`) && !name.endsWith('.part'));
      if (match) {
        const candidate = path.resolve(baseDir, match);
        if (candidate.startsWith(baseDir + path.sep)) {
          resolvedFile = candidate;
        }
      }
    }

    if (!resolvedFile) {
      throw new Error('yt-dlp produced no downloadable file');
    }

    const stat = await fsp.stat(resolvedFile);
    if (!stat.isFile() || stat.size < 1024) {
      await fsp.unlink(resolvedFile).catch(() => {});
      throw new Error('yt-dlp returned an empty media file');
    }

    const rawExt = path.extname(resolvedFile).replace(/^\./, '').toLowerCase() || (params.format === 'mp4' ? 'mp4' : 'm4a');
    const usedCookies = Boolean(cookiePath);
    const labelMode = params.format === 'mp4' ? 'video' : 'audio';
    const detail = usedCookies
      ? params.cookieLabel
        ? `yt-dlp via ${params.cookieLabel} (${rawExt.toUpperCase()})`
        : `yt-dlp authenticated ${labelMode} (${rawExt.toUpperCase()})`
      : `yt-dlp ${labelMode} stream (${rawExt.toUpperCase()})`;

    return {
      filePath: resolvedFile,
      ext: rawExt,
      sizeBytes: stat.size,
      usedCookies,
      detail,
    };
  } catch (err) {
    try {
      const entries = await fsp.readdir(baseDir);
      for (const name of entries) {
        if (name.startsWith(`${prefix}.`)) {
          const stray = path.resolve(baseDir, name);
          if (stray.startsWith(baseDir + path.sep)) {
            await fsp.unlink(stray).catch(() => {});
          }
        }
      }
    } catch {
      // Ignore cleanup errors
    }
    throw err;
  } finally {
    if (cookiePath) {
      await fsp.unlink(cookiePath).catch(() => {});
    }
  }
}

export async function downloadWithYtDlp(params: {
  videoId: string;
  format: string;
  ffmpegBin?: string;
  signal?: AbortSignal;
  onCookieFailover?: (info: { failedLabel: string; nextLabel: string | null; reason: string }) => void;
}): Promise<YtDlpDownloadResult> {
  if (!isValidVideoId(params.videoId)) {
    throw new Error('Invalid YouTube video ID');
  }

  const binPath = await ensureYtDlpBinary(params.signal);
  const poolCandidates = getOrderedCandidatesForYtDlp().slice(0, 3);

  // 1. Try active + standby cookies from DB-synced failover pool (auto-switching on YouTube rejection)
  if (poolCandidates.length > 0) {
    let lastError: Error | null = null;
    for (const candidate of poolCandidates) {
      if (params.signal?.aborted) {
        throw new Error('yt-dlp download aborted');
      }
      const decodedText = decodeYtCookies(candidate.cookieBase64);
      if (!decodedText) {
        await recordCookieFailureAndSwitch(candidate.id, 'Invalid Base64 cookie payload');
        continue;
      }

      try {
        const res = await runSingleYtDlpAttempt({
          binPath,
          videoId: params.videoId,
          format: params.format,
          ffmpegBin: params.ffmpegBin,
          cookieText: decodedText,
          cookieLabel: candidate.label,
          signal: params.signal,
        });
        await recordCookieSuccess(candidate.id);
        return {
          ...res,
          cookieId: candidate.id,
          cookieLabel: candidate.label,
        };
      } catch (err) {
        if (params.signal?.aborted) throw err;
        const typedErr = err as Error & { rawStderr?: string };
        lastError = typedErr instanceof Error ? typedErr : new Error('yt-dlp failed');
        const rawStderr = typedErr.rawStderr || lastError.message;

        if (isCookieRejectionError(rawStderr)) {
          const sw = await recordCookieFailureAndSwitch(candidate.id, lastError.message);
          params.onCookieFailover?.({
            failedLabel: candidate.label,
            nextLabel: sw.nextActiveCookie?.label || null,
            reason: lastError.message,
          });
          // Continue loop to immediately retry with the newly promoted standby cookie
          continue;
        }

        // Non-cookie failure (e.g. unavailable video / timeout / size limit) — do not flag cookie
        throw lastError;
      }
    }
    throw lastError || new Error('All configured YouTube cookies were rejected');
  }

  // 2. Fallback to static process.env.YT_COOKIES or unauthenticated yt-dlp
  const envCookieText = decodeYtCookies(process.env.YT_COOKIES);
  return await runSingleYtDlpAttempt({
    binPath,
    videoId: params.videoId,
    format: params.format,
    ffmpegBin: params.ffmpegBin,
    cookieText: envCookieText,
    signal: params.signal,
  });
}

export async function testCookieWithYtDlp(params: {
  cookieBase64: string;
  ffmpegBin?: string;
  signal?: AbortSignal;
}): Promise<{ ok: boolean; detail: string }> {
  const cookieText = decodeYtCookies(params.cookieBase64);
  if (!cookieText) {
    return { ok: false, detail: 'Invalid Base64 Netscape cookie payload' };
  }

  const binPath = await ensureYtDlpBinary(params.signal);
  const baseDir = path.resolve(os.tmpdir());
  const cookiePath = path.resolve(baseDir, `noirwave-test-cookie-${crypto.randomUUID()}.txt`);
  if (!cookiePath.startsWith(baseDir + path.sep)) {
    throw new Error('Cookie path escaped base directory');
  }

  try {
    await fsp.writeFile(cookiePath, cookieText, { mode: 0o600 });
    const args = [
      '--simulate',
      '--no-download',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout',
      '10',
      '-f',
      'bestaudio/best',
      '--js-runtimes',
      `node:${process.execPath}`,
      '--cookies',
      cookiePath,
      '--',
      'https://www.youtube.com/watch?v=OpLD97fG9Hw',
    ];

    const result = await new Promise<{ ok: boolean; detail: string }>((resolve) => {
      const child = spawn(binPath, args, { shell: false });
      let stderrBuf = '';
      let settled = false;

      const done = (val: { ok: boolean; detail: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore
        }
        done({ ok: false, detail: 'Timed out testing cookie against YouTube' });
      }, 15_000);

      child.stderr.on('data', (chunk: Buffer) => {
        if (stderrBuf.length < 4096) stderrBuf += chunk.toString('utf8');
      });
      child.on('error', (err) => {
        done({ ok: false, detail: classifyYtDlpError(err.message, true) });
      });
      child.on('close', (code) => {
        if (code === 0) {
          done({ ok: true, detail: 'Verified working on gated YouTube track' });
        } else {
          done({ ok: false, detail: classifyYtDlpError(stderrBuf || `exit ${code}`, true) });
        }
      });
    });

    return result;
  } finally {
    await fsp.unlink(cookiePath).catch(() => {});
  }
}
