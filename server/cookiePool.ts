import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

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
let sqliteDb: DatabaseSync | null = null;
let useInMemoryDbForTests = false;

function getSqliteDbPath(): string {
  const dataDir = path.resolve(process.cwd(), '.data');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const target = path.resolve(dataDir, 'noirwave-cookies.sqlite');
  if (!target.startsWith(dataDir + path.sep)) {
    throw new Error('Database path escaped .data directory');
  }
  return target;
}

function getLegacyTempPoolPath(): string {
  return path.resolve(os.tmpdir(), 'noirwave-cookie-pool.json');
}

function initDatabase(): DatabaseSync {
  if (sqliteDb) return sqliteDb;
  const dbPath = useInMemoryDbForTests ? ':memory:' : getSqliteDbPath();
  const db = new DatabaseSync(dbPath);
  if (!useInMemoryDbForTests) {
    try {
      fs.chmodSync(dbPath, 0o600);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS yt_cookies (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      label TEXT NOT NULL,
      cookie_base64 TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      cookie_count INTEGER NOT NULL,
      status TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      priority INTEGER NOT NULL,
      fail_count INTEGER NOT NULL,
      success_count INTEGER NOT NULL,
      last_error TEXT NOT NULL,
      last_used_at INTEGER NOT NULL,
      last_failed_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      auto_switched_at INTEGER NOT NULL DEFAULT 0
    );
  `);
  sqliteDb = db;
  return db;
}

function rowToEntry(row: Record<string, unknown>): CookiePoolEntry {
  const rawStatus = String(row.status || 'standby');
  const status: CookieStatus =
    rawStatus === 'active' || rawStatus === 'standby' || rawStatus === 'failed' || rawStatus === 'disabled'
      ? rawStatus
      : 'standby';
  const autoSwitchedAt = Number(row.auto_switched_at || 0);
  return {
    id: String(row.id),
    ownerId: String(row.owner_id || 'admin'),
    label: String(row.label || 'YouTube Cookie'),
    cookieBase64: String(row.cookie_base64 || ''),
    fingerprint: String(row.fingerprint || ''),
    cookieCount: Number(row.cookie_count || 1),
    status,
    enabled: Number(row.enabled) === 1,
    priority: Number(row.priority || 1),
    failCount: Number(row.fail_count || 0),
    successCount: Number(row.success_count || 0),
    lastError: String(row.last_error || ''),
    lastUsedAt: Number(row.last_used_at || 0),
    lastFailedAt: Number(row.last_failed_at || 0),
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
    ...(autoSwitchedAt > 0 ? { autoSwitchedAt } : {}),
  };
}

function writePoolToSqlite(): void {
  const db = initDatabase();
  const upsert = db.prepare(`
    INSERT INTO yt_cookies (
      id, owner_id, label, cookie_base64, fingerprint, cookie_count,
      status, enabled, priority, fail_count, success_count, last_error,
      last_used_at, last_failed_at, created_at, updated_at, auto_switched_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      owner_id = excluded.owner_id,
      label = excluded.label,
      cookie_base64 = excluded.cookie_base64,
      fingerprint = excluded.fingerprint,
      cookie_count = excluded.cookie_count,
      status = excluded.status,
      enabled = excluded.enabled,
      priority = excluded.priority,
      fail_count = excluded.fail_count,
      success_count = excluded.success_count,
      last_error = excluded.last_error,
      last_used_at = excluded.last_used_at,
      last_failed_at = excluded.last_failed_at,
      updated_at = excluded.updated_at,
      auto_switched_at = excluded.auto_switched_at
  `);

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM yt_cookies');
    for (const c of poolEntries) {
      upsert.run(
        c.id,
        c.ownerId,
        c.label,
        c.cookieBase64,
        c.fingerprint,
        c.cookieCount,
        c.status,
        c.enabled ? 1 : 0,
        c.priority,
        c.failCount,
        c.successCount,
        c.lastError,
        c.lastUsedAt,
        c.lastFailedAt,
        c.createdAt,
        c.updatedAt,
        c.autoSwitchedAt || 0
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function ensurePoolLoaded(): void {
  if (poolLoaded) return;
  poolLoaded = true;
  try {
    const db = initDatabase();
    const rows = db
      .prepare('SELECT * FROM yt_cookies ORDER BY priority ASC, created_at ASC')
      .all() as Record<string, unknown>[];
    poolEntries = rows.map(rowToEntry).filter((c) => Boolean(c.id && c.cookieBase64));

    // One-time migration from legacy /tmp JSON file if SQLite table is empty
    if (!useInMemoryDbForTests && poolEntries.length === 0) {
      const legacyPath = getLegacyTempPoolPath();
      if (fs.existsSync(legacyPath)) {
        const raw = fs.readFileSync(legacyPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          poolEntries = parsed.filter(
            (item): item is CookiePoolEntry =>
              Boolean(item) &&
              typeof item.id === 'string' &&
              typeof item.cookieBase64 === 'string' &&
              typeof item.label === 'string'
          );
          if (poolEntries.length > 0) {
            writePoolToSqlite();
          }
        }
      }
    }
  } catch {
    poolEntries = [];
  }
}

async function persistPoolToDisk(): Promise<void> {
  try {
    writePoolToSqlite();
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

// --- Cookie Validation, Smart Filtering (JSON / Netscape / Base64) & Automatic Base64 Encoding ---
export type CookieSourceFormat = 'json' | 'netscape' | 'base64';

export interface NormalizedCookieResult {
  normalizedText: string;
  cookieBase64: string;
  fingerprint: string;
  sourceFormat: CookieSourceFormat;
  totalInputCount: number;
  cookieCount: number;
  droppedCount: number;
  youtubeCookieCount: number;
  hasAuthCookies: boolean;
  wasAlreadyBase64: boolean;
}

interface ParsedCookieRow {
  domain: string;
  includeSubdomains: boolean;
  path: string;
  secure: boolean;
  expiry: number;
  name: string;
  value: string;
}

const YOUTUBE_AUTH_COOKIE_NAMES = new Set([
  'LOGIN_INFO',
  'SID',
  'HSID',
  'SSID',
  'APISID',
  'SAPISID',
  'SIDCC',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
]);

function isYoutubeOrGoogleDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/^\.+/, '');
  return (
    clean === 'youtube.com' ||
    clean.endsWith('.youtube.com') ||
    clean === 'google.com' ||
    clean.endsWith('.google.com') ||
    clean === 'youtu.be' ||
    clean.endsWith('.youtu.be') ||
    clean === 'googlevideo.com' ||
    clean.endsWith('.googlevideo.com')
  );
}

function isIgnoredTrackingCookie(name: string): boolean {
  const n = name.trim();
  if (!n) return true;
  if (
    n === '_ga' ||
    n.startsWith('_ga_') ||
    n === '_gid' ||
    n.startsWith('_gcl_') ||
    n.startsWith('_gat') ||
    n === 'GPS' ||
    n.startsWith('ST-')
  ) {
    return true;
  }
  return false;
}

function sanitizeCookieField(value: string): string {
  return value.replace(/[\r\n\t]/g, '').trim();
}

function parseNetscapeTextToRows(text: string): ParsedCookieRow[] {
  const rows: ParsedCookieRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const cols = trimmed.split('\t');
    if (cols.length < 7) continue;

    const domain = sanitizeCookieField(cols[0]);
    const includeSubdomains = cols[1].trim().toUpperCase() === 'TRUE' || domain.startsWith('.');
    const cookiePath = sanitizeCookieField(cols[2]) || '/';
    const secure = cols[3].trim().toUpperCase() === 'TRUE';
    const rawExp = Number(cols[4].trim());
    const expiry = Number.isFinite(rawExp) && rawExp > 0 ? Math.floor(rawExp) : 0;
    const name = sanitizeCookieField(cols[5]);
    const value = sanitizeCookieField(cols.slice(6).join('\t'));

    if (!domain || !name) continue;
    rows.push({ domain, includeSubdomains, path: cookiePath, secure, expiry, name, value });
  }
  return rows;
}

function parseJsonCookiesToRows(text: string): ParsedCookieRow[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  let items: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { cookies?: unknown[] }).cookies)
  ) {
    items = (parsed as { cookies: unknown[] }).cookies;
  }
  if (!items || items.length === 0) return null;

  const rows: ParsedCookieRow[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawDomain = typeof rec.domain === 'string' ? sanitizeCookieField(rec.domain) : '';
    const name = typeof rec.name === 'string' ? sanitizeCookieField(rec.name) : '';
    const value =
      typeof rec.value === 'string'
        ? sanitizeCookieField(rec.value)
        : typeof rec.value === 'number'
          ? String(rec.value)
          : '';

    if (!rawDomain || !name) continue;

    const hostOnly = rec.hostOnly === true;
    const domain = hostOnly ? rawDomain.replace(/^\.+/, '') : rawDomain.startsWith('.') ? rawDomain : `.${rawDomain}`;
    const includeSubdomains = !hostOnly || domain.startsWith('.');
    const cookiePath = typeof rec.path === 'string' && rec.path.trim() ? sanitizeCookieField(rec.path) : '/';
    const secure = rec.secure === true;
    const isSession = rec.session === true;

    const rawExp =
      typeof rec.expirationDate === 'number'
        ? rec.expirationDate
        : typeof rec.expirationDate === 'string'
          ? Number(rec.expirationDate)
          : typeof rec.expires === 'number'
            ? rec.expires
            : 0;
    const expiry = !isSession && Number.isFinite(rawExp) && rawExp > 0 ? Math.floor(rawExp) : 0;

    rows.push({ domain, includeSubdomains, path: cookiePath, secure, expiry, name, value });
  }

  return rows.length > 0 ? rows : null;
}

function filterAndFormatRowsToNetscape(allRows: ParsedCookieRow[]): {
  normalizedText: string;
  keptRows: ParsedCookieRow[];
  droppedCount: number;
  youtubeCookieCount: number;
  hasAuthCookies: boolean;
} {
  // Deduplicate by domain + path + name (keep latest expiry)
  const dedupedMap = new Map<string, ParsedCookieRow>();
  for (const row of allRows) {
    const key = `${row.domain.toLowerCase()}|${row.path}|${row.name}`;
    const prev = dedupedMap.get(key);
    if (!prev || row.expiry >= prev.expiry) {
      dedupedMap.set(key, row);
    }
  }
  const uniqueRows = Array.from(dedupedMap.values());

  // 1. Prefer YouTube/Google domain rows if any exist in the export
  const ytDomainRows = uniqueRows.filter((r) => isYoutubeOrGoogleDomain(r.domain));
  const domainScoped = ytDomainRows.length > 0 ? ytDomainRows : uniqueRows;

  // 2. Strip analytics/ad/ephemeral noise (_ga*, _gcl_*, GPS, ST-*) while keeping required auth/session cookies
  const cleaned = domainScoped.filter((r) => !isIgnoredTrackingCookie(r.name));
  const keptRows = cleaned.length > 0 ? cleaned : domainScoped;

  const lines = ['# Netscape HTTP Cookie File'];
  let youtubeCookieCount = 0;
  let hasAuthCookies = false;

  for (const r of keptRows) {
    if (isYoutubeOrGoogleDomain(r.domain)) youtubeCookieCount += 1;
    if (YOUTUBE_AUTH_COOKIE_NAMES.has(r.name)) hasAuthCookies = true;
    lines.push(
      [
        r.domain,
        r.includeSubdomains ? 'TRUE' : 'FALSE',
        r.path,
        r.secure ? 'TRUE' : 'FALSE',
        String(r.expiry),
        r.name,
        r.value,
      ].join('\t')
    );
  }

  const normalizedText = `${lines.join('\n')}\n`;
  const droppedCount = Math.max(0, allRows.length - keptRows.length);

  return { normalizedText, keptRows, droppedCount, youtubeCookieCount, hasAuthCookies };
}

export function normalizeAndEncodeCookieInput(rawInput: string): NormalizedCookieResult {
  if (!rawInput || typeof rawInput !== 'string') {
    throw new Error('Cookie input is required.');
  }

  const trimmed = rawInput.trim();
  if (trimmed.length < 16) {
    throw new Error('Cookie input is too short to be a valid cookie export.');
  }

  let parsedRows: ParsedCookieRow[] | null = null;
  let sourceFormat: CookieSourceFormat = 'netscape';
  let wasAlreadyBase64 = false;

  // 1. Try JSON cookie array (Cookie-Editor / EditThisCookie JSON export)
  const jsonRows = parseJsonCookiesToRows(trimmed);
  if (jsonRows && jsonRows.length > 0) {
    parsedRows = jsonRows;
    sourceFormat = 'json';
  }

  // 2. Try raw Netscape cookies.txt (multiline or \n-escaped single-line text)
  if (!parsedRows) {
    const unescaped =
      !trimmed.includes('\n') && trimmed.includes('\\n')
        ? trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
        : trimmed;

    const netscapeRows = parseNetscapeTextToRows(unescaped);
    if (netscapeRows.length > 0) {
      parsedRows = netscapeRows;
      sourceFormat = 'netscape';
    }
  }

  // 3. Try decoding as Base64-encoded Netscape cookies.txt or Base64-encoded JSON
  if (!parsedRows && /^[A-Za-z0-9+/=\s_-]+$/.test(trimmed)) {
    try {
      const cleanB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      const decoded = Buffer.from(cleanB64, 'base64').toString('utf8');
      const b64JsonRows = parseJsonCookiesToRows(decoded);
      if (b64JsonRows && b64JsonRows.length > 0) {
        parsedRows = b64JsonRows;
        sourceFormat = 'base64';
        wasAlreadyBase64 = true;
      } else {
        const b64NetscapeRows = parseNetscapeTextToRows(decoded);
        if (b64NetscapeRows.length > 0) {
          parsedRows = b64NetscapeRows;
          sourceFormat = 'base64';
          wasAlreadyBase64 = true;
        }
      }
    } catch {
      // Fall through to error
    }
  }

  if (!parsedRows || parsedRows.length === 0) {
    throw new Error(
      'Invalid cookie format. Paste JSON cookies (Cookie-Editor), a Netscape cookies.txt file, or Base64-encoded cookies.'
    );
  }

  const filtered = filterAndFormatRowsToNetscape(parsedRows);
  const cookieBase64 = Buffer.from(filtered.normalizedText, 'utf8').toString('base64');
  if (cookieBase64.length > MAX_COOKIE_BASE64_LEN) {
    throw new Error('Cookie file exceeds maximum size limit (150 KB).');
  }

  const fingerprint = crypto.createHash('sha256').update(cookieBase64).digest('hex').slice(0, 16);

  return {
    normalizedText: filtered.normalizedText,
    cookieBase64,
    fingerprint,
    sourceFormat,
    totalInputCount: parsedRows.length,
    cookieCount: filtered.keptRows.length,
    droppedCount: filtered.droppedCount,
    youtubeCookieCount: filtered.youtubeCookieCount,
    hasAuthCookies: filtered.hasAuthCookies,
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
  localOnlyCookies: CookiePoolEntry[];
}> {
  ensurePoolLoaded();
  const existingMap = new Map(poolEntries.map((c) => [c.id, c]));
  const updatedOnServer: PublicCookieRecord[] = [];
  const nextPool: CookiePoolEntry[] = [];
  const seenIds = new Set<string>();
  const seenFingerprints = new Set<string>();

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
      seenFingerprints.add(merged.fingerprint);
      updatedOnServer.push(toPublicRecord(merged));
    } else {
      const status: CookieStatus =
        doc.status === 'active' || doc.status === 'standby' || doc.status === 'failed' || doc.status === 'disabled'
          ? doc.status
          : 'standby';
      const fingerprint =
        doc.fingerprint || crypto.createHash('sha256').update(doc.cookieBase64).digest('hex').slice(0, 16);
      nextPool.push({
        id: doc.id,
        ownerId: doc.ownerId || 'admin',
        label: (doc.label || 'YouTube Cookie').slice(0, 80),
        cookieBase64: doc.cookieBase64,
        fingerprint,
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
      seenFingerprints.add(fingerprint);
    }
  }

  // Keep any local-only SQLite cookies not yet backed up in Firestore so enabling cloud sync never drops them
  const localOnlyCookies: CookiePoolEntry[] = [];
  for (const local of poolEntries) {
    if (seenIds.has(local.id) || seenFingerprints.has(local.fingerprint)) continue;
    nextPool.push(local);
    localOnlyCookies.push({ ...local });
  }

  poolEntries = nextPool;
  normalizeActiveInvariant();
  await persistPoolToDisk();
  return {
    cookies: listPublicCookies(),
    updatedOnServer,
    localOnlyCookies,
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
  useInMemoryDbForTests = true;
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch {
      // Ignore close error
    }
    sqliteDb = null;
  }
  poolEntries = [];
  poolLoaded = false;
  rateLimitMap.clear();
}
