import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addCookieToPool,
  checkUnlockRateLimit,
  clearUnlockFailures,
  computeExpectedTimePasscode,
  deleteCookieFromPool,
  getOrderedCandidatesForYtDlp,
  getPoolSummary,
  issueAdminSessionToken,
  listPublicCookies,
  normalizeAndEncodeCookieInput,
  recordCookieFailureAndSwitch,
  recordCookieSuccess,
  recordUnlockFailure,
  resetPoolForTesting,
  setActiveCookie,
  setCookieEnabled,
  syncPoolFromFirestore,
  verifyAdminSessionToken,
  verifyTimePasscode,
} from './cookiePool.ts';

const SAMPLE_NETSCAPE_1 = [
  '# Netscape HTTP Cookie File',
  '.youtube.com\tTRUE\t/\tTRUE\t1799999999\tSAPISID\talpha_token_1111',
  '.youtube.com\tTRUE\t/\tTRUE\t1799999999\tSID\talpha_sid_2222',
].join('\n');

const SAMPLE_NETSCAPE_2 = [
  '.youtube.com\tTRUE\t/\tTRUE\t1799999999\tSAPISID\tbeta_token_3333',
  '.google.com\tTRUE\t/\tTRUE\t1799999999\tNID\tbeta_nid_4444',
].join('\n');

test('computeExpectedTimePasscode matches device local HHMM across timezones', () => {
  // 2026-06-01T20:00:00Z -> UTC (offset 0) => 2000
  const utc8pm = Date.UTC(2026, 5, 1, 20, 0, 15);
  assert.equal(computeExpectedTimePasscode(utc8pm, 0), '2000');

  // 1 minute later -> 2001
  const utc801pm = Date.UTC(2026, 5, 1, 20, 1, 0);
  assert.equal(computeExpectedTimePasscode(utc801pm, 0), '2001');

  // IST (UTC+05:30 => getTimezoneOffset() === -330): 14:30 UTC is 20:00 IST => 2000
  const ist8pm = Date.UTC(2026, 5, 1, 14, 30, 0);
  assert.equal(computeExpectedTimePasscode(ist8pm, -330), '2000');

  // PST (UTC-08:00 => getTimezoneOffset() === +480): 04:05 UTC is 20:05 PST => 2005
  const pst805pm = Date.UTC(2026, 5, 2, 4, 5, 0);
  assert.equal(computeExpectedTimePasscode(pst805pm, 480), '2005');
});

test('verifyTimePasscode strictly enforces exact current minute and 4-digit format', () => {
  const nowMs = Date.UTC(2026, 5, 1, 14, 30, 42); // 20:00 in IST (-330)
  assert.equal(verifyTimePasscode('2000', -330, nowMs), true);
  assert.equal(verifyTimePasscode('1959', -330, nowMs), false);
  assert.equal(verifyTimePasscode('2001', -330, nowMs), false);
  assert.equal(verifyTimePasscode('20:00', -330, nowMs), false);
  assert.equal(verifyTimePasscode('abcd', -330, nowMs), false);
});

test('unlock rate limiter blocks brute force after 12 failures and resets on success', () => {
  resetPoolForTesting();
  const ip = '198.51.100.42';
  for (let i = 0; i < 12; i += 1) {
    assert.equal(checkUnlockRateLimit(ip).allowed, true);
    recordUnlockFailure(ip);
  }
  const blocked = checkUnlockRateLimit(ip);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec > 0);

  clearUnlockFailures(ip);
  assert.equal(checkUnlockRateLimit(ip).allowed, true);
});

test('admin session token verifies valid tokens and rejects tampered tokens', () => {
  const { token, expiresAt } = issueAdminSessionToken();
  assert.ok(expiresAt > Date.now());
  assert.equal(verifyAdminSessionToken(token), true);
  assert.equal(verifyAdminSessionToken(`${token}x`), false);
  assert.equal(verifyAdminSessionToken('invalid.token'), false);
  assert.equal(verifyAdminSessionToken(undefined), false);
});

test('normalizeAndEncodeCookieInput auto-converts Netscape text, escaped lines, and Base64', () => {
  const fromRaw = normalizeAndEncodeCookieInput(SAMPLE_NETSCAPE_1);
  assert.equal(fromRaw.wasAlreadyBase64, false);
  assert.equal(fromRaw.cookieCount, 2);
  assert.equal(fromRaw.youtubeCookieCount, 2);
  assert.match(fromRaw.cookieBase64, /^[A-Za-z0-9+/=]+$/);
  assert.match(fromRaw.fingerprint, /^[a-f0-9]{16}$/);

  // Round-trip existing Base64
  const fromB64 = normalizeAndEncodeCookieInput(fromRaw.cookieBase64);
  assert.equal(fromB64.wasAlreadyBase64, true);
  assert.equal(fromB64.cookieBase64, fromRaw.cookieBase64);

  // Escaped single-line \n Netscape text
  const escaped = SAMPLE_NETSCAPE_2.replace(/\n/g, '\\n');
  const fromEscaped = normalizeAndEncodeCookieInput(escaped);
  assert.equal(fromEscaped.cookieCount, 2);
  assert.ok(fromEscaped.normalizedText.startsWith('# Netscape HTTP Cookie File\n'));

  // Reject garbage input
  assert.throws(() => normalizeAndEncodeCookieInput('hello world not cookies'), /Invalid cookie format/);
});

test('multi-cookie pool auto-activates first, fails over to standby on YouTube rejection, and syncs telemetry', async () => {
  resetPoolForTesting();

  const added1 = await addCookieToPool({ id: 'ck_one', label: 'Account One', rawInput: SAMPLE_NETSCAPE_1 });
  const added2 = await addCookieToPool({ id: 'ck_two', label: 'Account Two', rawInput: SAMPLE_NETSCAPE_2 });

  assert.equal(added1.publicRecord.status, 'active');
  assert.equal(added2.publicRecord.status, 'standby');

  const initialCandidates = getOrderedCandidatesForYtDlp();
  assert.deepEqual(
    initialCandidates.map((c) => c.id),
    ['ck_one', 'ck_two']
  );

  // Simulate YouTube rejecting Account One -> must mark failed & auto-promote Account Two
  const sw = await recordCookieFailureAndSwitch('ck_one', "Sign in to confirm you're not a bot");
  assert.equal(sw.failedCookie?.status, 'failed');
  assert.equal(sw.failedCookie?.enabled, false);
  assert.equal(sw.failedCookie?.failCount, 1);
  assert.equal(sw.nextActiveCookie?.id, 'ck_two');
  assert.equal(sw.nextActiveCookie?.status, 'active');
  assert.ok(sw.nextActiveCookie?.autoSwitchedAt);

  // Record a successful hit on Account Two
  const ok2 = await recordCookieSuccess('ck_two');
  assert.equal(ok2?.successCount, 1);
  assert.equal(ok2?.status, 'active');

  const summary = getPoolSummary();
  assert.equal(summary.active, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.activeLabel, 'Account Two');

  // Syncing stale Firestore docs must preserve newer server-side failure telemetry and return updatedOnServer
  const syncRes = await syncPoolFromFirestore([
    {
      ...added1.entry,
      status: 'active',
      enabled: true,
      failCount: 0,
      successCount: 0,
      lastError: '',
      lastFailedAt: 0,
      lastUsedAt: 0,
    },
    {
      ...added2.entry,
      status: 'standby',
      enabled: true,
      failCount: 0,
      successCount: 0,
      lastError: '',
      lastFailedAt: 0,
      lastUsedAt: 0,
    },
  ]);
  assert.equal(syncRes.updatedOnServer.length, 2);
  const ck1After = syncRes.cookies.find((c) => c.id === 'ck_one');
  assert.equal(ck1After?.status, 'failed');

  // Re-enabling ck_one puts it back into standby, and setActive switches cleanly
  const reenabled = await setCookieEnabled('ck_one', true);
  assert.equal(reenabled?.status, 'standby');
  const activated = await setActiveCookie('ck_one');
  assert.equal(activated?.status, 'active');
  assert.equal(listPublicCookies().find((c) => c.id === 'ck_two')?.status, 'standby');

  // Deleting active promotes remaining standby automatically
  const deleted = await deleteCookieFromPool('ck_one');
  assert.equal(deleted, true);
  assert.equal(listPublicCookies().find((c) => c.id === 'ck_two')?.status, 'active');

  resetPoolForTesting();
});
