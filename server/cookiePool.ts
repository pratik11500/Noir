import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export type CookieStatus = 'active' | 'standby' | 'failed' | 'disabled';

export interface CookiePoolEntry {
  id: string;
  ownerId: string;
  label: string;
  cookieBase64: string;
  fingerprint: string;
  cookieCount: number;
  status: CookieStatus;
  enabled: boolean;
  priority: number;
  failCount: number;
  successCount: number;
  lastError: string;
  lastUsedAt: number;
  lastFailedAt: number;
  createdAt: number;
  updatedAt: number;
  autoSwitchedAt?: number;
}

export type PublicCookieRecord = Omit<CookiePoolEntry, 'cookieBase64'>;

export interface CookieSyncPayload {
  id: string;
  ownerId: string;
  label: string;
  cookieBase64: string;
  fingerprint: string;
  cookieCount: number;
  status: CookieStatus;
  enabled: boolean;
  priority: number;
  failCount: number;
  successCount: number;
  lastError: string;
  lastUsedAt: number;
  lastFailedAt: number;
  createdAt?: number;
  updatedAt?: number;
}

const MAX_COOKIE_BASE64_LEN = 200_000;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 12;

const SESSION_SECRET =
  process.env.ADMIN_SESSION_SECRET && process.env.ADMIN_SESSION_SECRET.length >= 16
    ? process.env.ADMIN_SESSION_SECRET
    : crypto.randomBytes(32).toString('hex');

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
let poolEntries: CookiePoolEntry[] = [];
let poolLoaded = false;
let diskPersistenceDisabled = false;

function getPoolStorePath(): string {
  const baseDir = path.resolve(os.tmpdir());
  const target = path.resolve(baseDir, 'noirwave-cookie-pool.json');
  if (!target.startsWith(baseDir + path.sep)) {
    throw new Error('Cookie pool path escaped temp directory');
  }
  return target;
}

function ensurePoolLoaded(): void {
  if (poolLoaded) return;
  poolLoaded = true;
  try {
    const filePath = getPoolStorePath();
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      poolEntries = parsed.filter(
        (item): item is CookiePoolEntry =>
          Boolean(item) &&
          typeof item.id === 'string' &&
          typeof item.cookieBase64 === 'string' &&
          typeof item.label === 'string'
      );
    }
  } catch {
    poolEntries = [];
  }
}

async function persistPoolToDisk(): Promise<void> {
  if (diskPersistenceDisabled) return;
  try {
    const filePath = getPoolStorePath();
    const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    await fsp.writeFile(tmpPath, JSON.stringify(poolEntries), { mode: 0o600 });
    await fsp.rename(tmpPath, filePath);
  } catch {
    // Non-fatal; in-memory pool remains active
  }
}

// --- Time-based HHMM Admin Passcode (device timezone offset, changes every minute) ---
export function computeExpectedTimePasscode(nowMs: number, tzOffsetMinutes: number): string {
  const safeOffset = Number.isFinite(tzOffsetMinutes)
    ? Math.max(-840, Math.min(840, Math.trunc(tzOffsetMinutes)))
    : 0;
  // JS Date.prototype.getTimezoneOffset() returns UTC - local in minutes (e.g. -330 for UTC+05:30)
  const localDate = new Date(nowMs - safeOffset * 60_000);
  const hh = String(localDate.getUTCHours()).padStart(2, '0');
  const mm = String(localDate.getUTCMinutes()).padStart(2, '0');
  return `${hh}${mm}`;
}

export function verifyTimePasscode(
  submitted: string,
  tzOffsetMinutes: number,
  nowMs: number = Date.now()
): boolean {
  if (typeof submitted !== 'string') return false;
  const cleaned = submitted.trim();
  if (!/^\d{4}$/.test(cleaned)) return false;

  const expected = computeExpectedTimePasscode(nowMs, tzOffsetMinutes);
  const a = Buffer.from(cleaned, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function checkUnlockRateLimit(ipKey: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const key = ipKey || 'unknown';
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= RATE_LIMIT_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export function recordUnlockFailure(ipKey: string): void {
  const now = Date.now();
  const key = ipKey || 'unknown';
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearUnlockFailures(ipKey: string): void {
  rateLimitMap.delete(ipKey || 'unknown');
}

export function issueAdminSessionToken(): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({ role: 'admin', exp: expiresAt, jti: crypto.randomBytes(8).toString('hex') }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifyAdminSessionToken(token: string | undefined): boolean {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  if (!payload || !sig) return false;

  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return decoded.role === 'admin' && typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

// --- Netscape Cookie Validation & Automatic Base64 Encoding ---
export interface NormalizedCookieResult {
  normalizedText: string;
  cookieBase64: string;
  fingerprint: string;
  cookieCount: number;
  youtubeCookieCount: number;
  wasAlreadyBase64: boolean;
}

function parseNetscapeRows(text: string): { cookieCount: number; youtubeCookieCount: number } {
  const lines = text.split(/\r?\n/);
  let cookieCount = 0;
  let youtubeCookieCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const cols = trimmed.split('\t');
    if (cols.length >= 7) {
      cookieCount += 1;
      const domain = cols[0].toLowerCase();
      if (domain.includes('youtube.com') || domain.includes('google.com')) {
        youtubeCookieCount += 1;
      }
    }
  }
  return { cookieCount, youtubeCookieCount };
}

export function normalizeAndEncodeCookieInput(rawInput: string): NormalizedCookieResult {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('Cookie input is required.');
  }

  const trimmed = rawInput.trim();
  if (trimmed.length < 16) {
    throw new Error('Cookie input is too short to be a valid Netscape cookies.txt file.');
  }

  let normalizedText: string | null = null;
  let wasAlreadyBase64 = false;

  // 1. Try raw Netscape cookies.txt (or \n-escaped single-line text)
  const unescaped =
    !trimmed.includes('\n') && trimmed.includes('\\n')
      ? trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
      : trimmed;

  const rawStats = parseNetscapeRows(unescaped);
  if (rawStats.cookieCount > 0) {
    normalizedText = unescaped.replace(/\r\n/g, '\n');
  } else if (/^[A-Za-z0-9+/=\s_-]+$/.test(trimmed)) {
    // 2. Try decoding as Base64-encoded Netscape cookies.txt
    try {
      const cleanB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      const decoded = Buffer.from(cleanB64, 'base64').toString('utf8');
      const b64Stats = parseNetscapeRows(decoded);
      if (b64Stats.cookieCount > 0) {
        normalizedText = decoded.replace(/\r\n/g, '\n');
        wasAlreadyBase64 = true;
      }
    } catch {
      // Fall through to error
    }
  }

  if (!normalizedText) {
    throw new Error(
      'Invalid cookie format. Paste or drop a Netscape cookies.txt file (tab-separated rows) or Base64-encoded cookies.txt.'
    );
  }

  if (!normalizedText.startsWith('# Netscape HTTP Cookie File') && !normalizedText.startsWith('# HTTP Cookie File')) {
    normalizedText = `# Netscape HTTP Cookie File\n${normalizedText}`;
  }
  if (!normalizedText.endsWith('\n')) {
    normalizedText += '\n';
  }

  const finalStats = parseNetscapeRows(normalizedText);
  const cookieBase64 = Buffer.from(normalizedText, 'utf8').toString('base64');
  if (cookieBase64.length > MAX_COOKIE_BASE64_LEN) {
    throw new Error('Cookie file exceeds maximum size limit (150 KB).');
  }

  const fingerprint = crypto.createHash('sha256').update(cookieBase64).digest('hex').slice(0, 16);

  return {
    normalizedText,
    cookieBase64,
    fingerprint,
    cookieCount: finalStats.cookieCount,
    youtubeCookieCount: finalStats.youtubeCookieCount,
    wasAlreadyBase64,
  };
}

export function sanitizeCookieId(raw?: string): string {
  if (raw && /^[a-zA-Z0-9_-]{1,64}$/.test(raw)) return raw;
  return `ck_${crypto.randomBytes(8).toString('hex')}`;
}

function toPublicRecord(entry: CookiePoolEntry): PublicCookieRecord {
  const { cookieBase64: _hidden, ...pub } = entry;
  return pub;
}

function normalizeActiveInvariant(): void {
  const activeOnes = poolEntries.filter((c) => c.enabled && c.status === 'active');
  if (activeOnes.length > 1) {
    // Keep highest-priority (lowest number) active, demote extras to standby
    activeOnes.sort((a, b) => a.priority - b.priority);
    for (let i = 1; i < activeOnes.length; i += 1) {
      activeOnes[i].status = 'standby';
    }
  } else if (activeOnes.length === 0) {
    const nextStandby = poolEntries
      .filter((c) => c.enabled && c.status === 'standby')
      .sort((a, b) => a.priority - b.priority)[0];
    if (nextStandby) {
      nextStandby.status = 'active';
    }
  }
}

export function listPublicCookies(): PublicCookieRecord[] {
  ensurePoolLoaded();
  return [...poolEntries]
    .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)
    .map(toPublicRecord);
}

export function getPoolSummary(): {
  total: number;
  active: number;
  standby: number;
  failed: number;
  disabled: number;
  hasUsableCookie: boolean;
  activeLabel: string | null;
} {
  ensurePoolLoaded();
  let active = 0;
  let standby = 0;
  let failed = 0;
  let disabled = 0;
  let activeLabel: string | null = null;

  for (const c of poolEntries) {
    if (c.status === 'active' && c.enabled) {
      active += 1;
      activeLabel = c.label;
    } else if (c.status === 'standby' && c.enabled) {
      standby += 1;
    } else if (c.status === 'failed') {
      failed += 1;
    } else {
      disabled += 1;
    }
  }

  return {
    total: poolEntries.length,
    active,
    standby,
    failed,
    disabled,
    hasUsableCookie: active + standby > 0,
    activeLabel,
  };
}

export function getOrderedCandidatesForYtDlp(): CookiePoolEntry[] {
  ensurePoolLoaded();
  normalizeActiveInvariant();
  const active = poolEntries.filter((c) => c.enabled && c.status === 'active');
  const standby = poolEntries
    .filter((c) => c.enabled && c.status === 'standby')
    .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
  return [...active, ...standby];
}

export function getCookieEntryById(id: string): CookiePoolEntry | null {
  ensurePoolLoaded();
  return poolEntries.find((c) => c.id === id) || null;
}

export async function addCookieToPool(params: {
  id?: string;
  ownerId?: string;
  label?: string;
  rawInput: string;
}): Promise<{ entry: CookiePoolEntry; publicRecord: PublicCookieRecord; stats: NormalizedCookieResult }> {
  ensurePoolLoaded();
  const stats = normalizeAndEncodeCookieInput(params.rawInput);
  const id = sanitizeCookieId(params.id);
  const now = Date.now();
  const cleanLabel =
    (params.label || '').trim().slice(0, 80) || `YouTube Cookie #${poolEntries.length + 1}`;
  const hasActive = poolEntries.some((c) => c.enabled && c.status === 'active');
  const nextPriority = poolEntries.reduce((max, c) => Math.max(max, c.priority), 0) + 1;

  const entry: CookiePoolEntry = {
    id,
    ownerId: params.ownerId && /^[a-zA-Z0-9_-]{1,128}$/.test(params.ownerId) ? params.ownerId : 'admin',
    label: cleanLabel,
    cookieBase64: stats.cookieBase64,
    fingerprint: stats.fingerprint,
    cookieCount: stats.cookieCount,
    status: hasActive ? 'standby' : 'active',
    enabled: true,
    priority: nextPriority,
    failCount: 0,
    successCount: 0,
    lastError: '',
    lastUsedAt: 0,
    lastFailedAt: 0,
    createdAt: now,
    updatedAt: now,
  };

  poolEntries = poolEntries.filter((c) => c.id !== id);
  poolEntries.push(entry);
  normalizeActiveInvariant();
  await persistPoolToDisk();
  return { entry, publicRecord: toPublicRecord(entry), stats };
}

export async function syncPoolFromFirestore(incoming: CookieSyncPayload[]): Promise<{
  cookies: PublicCookieRecord[];
  updatedOnServer: PublicCookieRecord[];
}> {
  ensurePoolLoaded();
  const existingMap = new Map(poolEntries.map((c) => [c.id, c]));
  const updatedOnServer: PublicCookieRecord[] = [];
  const nextPool: CookiePoolEntry[] = [];
  const seenIds = new Set<string>();

  for (const doc of incoming) {
    if (!doc || typeof doc.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(doc.id)) continue;
    if (typeof doc.cookieBase64 !== 'string' || doc.cookieBase64.length < 16 || doc.cookieBase64.length > MAX_COOKIE_BASE64_LEN) {
      continue;
    }
    if (seenIds.has(doc.id)) continue;
    seenIds.add(doc.id);

    const local = existingMap.get(doc.id);
    const now = Date.now();
    // Preserve newer server-side auto-failover telemetry if server recorded newer usage/failure
    const serverHasNewerTelemetry =
      local &&
      local.cookieBase64 === doc.cookieBase64 &&
      (local.failCount > (doc.failCount || 0) ||
        local.successCount > (doc.successCount || 0) ||
        local.lastFailedAt > (doc.lastFailedAt || 0) ||
        local.lastUsedAt > (doc.lastUsedAt || 0));

    if (serverHasNewerTelemetry && local) {
      const merged: CookiePoolEntry = {
        ...local,
        label: doc.label.slice(0, 80),
        priority: Number.isFinite(doc.priority) ? doc.priority : local.priority,
      };
      nextPool.push(merged);
      updatedOnServer.push(toPublicRecord(merged));
    } else {
      const status: CookieStatus =
        doc.status === 'active' || doc.status === 'standby' || doc.status === 'failed' || doc.status === 'disabled'
          ? doc.status
          : 'standby';
      nextPool.push({
        id: doc.id,
        ownerId: doc.ownerId || 'admin',
        label: (doc.label || 'YouTube Cookie').slice(0, 80),
        cookieBase64: doc.cookieBase64,
        fingerprint:
          doc.fingerprint || crypto.createHash('sha256').update(doc.cookieBase64).digest('hex').slice(0, 16),
        cookieCount: Number.isFinite(doc.cookieCount) ? doc.cookieCount : 1,
        status,
        enabled: Boolean(doc.enabled),
        priority: Number.isFinite(doc.priority) ? doc.priority : nextPool.length + 1,
        failCount: Number.isFinite(doc.failCount) ? doc.failCount : 0,
        successCount: Number.isFinite(doc.successCount) ? doc.successCount : 0,
        lastError: typeof doc.lastError === 'string' ? doc.lastError.slice(0, 200) : '',
        lastUsedAt: Number.isFinite(doc.lastUsedAt) ? doc.lastUsedAt : 0,
        lastFailedAt: Number.isFinite(doc.lastFailedAt) ? doc.lastFailedAt : 0,
        createdAt: Number.isFinite(doc.createdAt) ? (doc.createdAt as number) : now,
        updatedAt: Number.isFinite(doc.updatedAt) ? (doc.updatedAt as number) : now,
      });
    }
  }

  poolEntries = nextPool;
  normalizeActiveInvariant();
  await persistPoolToDisk();
  return {
    cookies: listPublicCookies(),
    updatedOnServer,
  };
}

export async function recordCookieSuccess(id: string): Promise<PublicCookieRecord | null> {
  ensurePoolLoaded();
  const target = poolEntries.find((c) => c.id === id);
  if (!target) return null;

  const now = Date.now();
  for (const c of poolEntries) {
    if (c.id !== id && c.status === 'active' && c.enabled) {
      c.status = 'standby';
    }
  }

  target.status = 'active';
  target.enabled = true;
  target.successCount += 1;
  target.lastError = '';
  target.lastUsedAt = now;
  target.updatedAt = now;
  await persistPoolToDisk();
  return toPublicRecord(target);
}

export async function recordCookieFailureAndSwitch(
  id: string,
  reason: string
): Promise<{
  failedCookie: PublicCookieRecord | null;
  nextActiveCookie: PublicCookieRecord | null;
}> {
  ensurePoolLoaded();
  const target = poolEntries.find((c) => c.id === id);
  if (!target) {
    return { failedCookie: null, nextActiveCookie: null };
  }

  const now = Date.now();
  target.status = 'failed';
  target.enabled = false;
  target.failCount += 1;
  target.lastFailedAt = now;
  target.lastError = (reason || 'Rejected by YouTube').slice(0, 200);
  target.updatedAt = now;

  // Auto-switch: find next healthy standby cookie and promote it to active
  const nextCandidate = poolEntries
    .filter((c) => c.id !== id && c.enabled && (c.status === 'standby' || c.status === 'active'))
    .sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0];

  if (nextCandidate) {
    for (const c of poolEntries) {
      if (c.id !== nextCandidate.id && c.status === 'active') {
        c.status = 'standby';
      }
    }
    nextCandidate.status = 'active';
    nextCandidate.enabled = true;
    nextCandidate.autoSwitchedAt = now;
    nextCandidate.updatedAt = now;
  }

  await persistPoolToDisk();
  return {
    failedCookie: toPublicRecord(target),
    nextActiveCookie: nextCandidate ? toPublicRecord(nextCandidate) : null,
  };
}

export async function setActiveCookie(id: string): Promise<PublicCookieRecord | null> {
  ensurePoolLoaded();
  const target = poolEntries.find((c) => c.id === id);
  if (!target) return null;
  const now = Date.now();

  for (const c of poolEntries) {
    if (c.id !== id && c.status === 'active') {
      c.status = 'standby';
      c.updatedAt = now;
    }
  }

  target.status = 'active';
  target.enabled = true;
  target.lastError = '';
  target.updatedAt = now;
  await persistPoolToDisk();
  return toPublicRecord(target);
}

export async function setCookieEnabled(id: string, enabled: boolean): Promise<PublicCookieRecord | null> {
  ensurePoolLoaded();
  const target = poolEntries.find((c) => c.id === id);
  if (!target) return null;
  const now = Date.now();

  if (enabled) {
    const hasOtherActive = poolEntries.some((c) => c.id !== id && c.enabled && c.status === 'active');
    target.enabled = true;
    target.status = hasOtherActive ? 'standby' : 'active';
    target.lastError = '';
  } else {
    target.enabled = false;
    target.status = 'disabled';
  }
  target.updatedAt = now;
  normalizeActiveInvariant();
  await persistPoolToDisk();
  return toPublicRecord(target);
}

export async function deleteCookieFromPool(id: string): Promise<boolean> {
  ensurePoolLoaded();
  const before = poolEntries.length;
  poolEntries = poolEntries.filter((c) => c.id !== id);
  if (poolEntries.length === before) return false;
  normalizeActiveInvariant();
  await persistPoolToDisk();
  return true;
}

export function resetPoolForTesting(): void {
  diskPersistenceDisabled = true;
  poolEntries = [];
  poolLoaded = true;
  rateLimitMap.clear();
}
