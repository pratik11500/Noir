import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Cloud,
  CloudOff,
  FileText,
  FlaskConical,
  KeyRound,
  Lock,
  LogOut,
  Power,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  deleteFirestoreCookie,
  loadFirestoreCookies,
  saveFirestoreCookie,
  signInAdminWithGoogle,
  signOutAdmin,
  subscribeToAuth,
  updateFirestoreCookieStatus,
  type PublicCookieRecord,
} from '../lib/firebase';

interface PoolSummary {
  total: number;
  active: number;
  standby: number;
  failed: number;
  disabled: number;
  hasUsableCookie: boolean;
  activeLabel: string | null;
}

interface PreviewInfo {
  valid: boolean;
  sourceKind: 'netscape' | 'base64' | 'unknown';
  cookieRows: number;
  youtubeRows: number;
  base64Length: number;
}

function inspectCookieDraft(raw: string): PreviewInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const unescaped =
    !trimmed.includes('\n') && trimmed.includes('\\n')
      ? trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
      : trimmed;

  const countRows = (text: string) => {
    let rows = 0;
    let ytRows = 0;
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const cols = t.split('\t');
      if (cols.length >= 7) {
        rows += 1;
        const dom = cols[0].toLowerCase();
        if (dom.includes('youtube.com') || dom.includes('google.com')) {
          ytRows += 1;
        }
      }
    }
    return { rows, ytRows };
  };

  const direct = countRows(unescaped);
  if (direct.rows > 0) {
    const normalized =
      (unescaped.startsWith('# Netscape HTTP Cookie File') || unescaped.startsWith('# HTTP Cookie File')
        ? unescaped
        : `# Netscape HTTP Cookie File\n${unescaped}`) + '\n';
    const encodedLen = Math.ceil((new TextEncoder().encode(normalized).length / 3)) * 4;
    return {
      valid: true,
      sourceKind: 'netscape',
      cookieRows: direct.rows,
      youtubeRows: direct.ytRows,
      base64Length: encodedLen,
    };
  }

  if (/^[A-Za-z0-9+/=\s_-]{16,}$/.test(trimmed)) {
    try {
      const cleanB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      const decoded = atob(cleanB64);
      const b64Stats = countRows(decoded);
      if (b64Stats.rows > 0) {
        return {
          valid: true,
          sourceKind: 'base64',
          cookieRows: b64Stats.rows,
          youtubeRows: b64Stats.ytRows,
          base64Length: cleanB64.length,
        };
      }
    } catch {
      // Not valid Base64
    }
  }

  return {
    valid: false,
    sourceKind: 'unknown',
    cookieRows: 0,
    youtubeRows: 0,
    base64Length: 0,
  };
}

function formatRelativeTime(epochMs: number): string {
  if (!epochMs || epochMs <= 0) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(epochMs).toLocaleDateString();
}

export function AdminCookiesView() {
  // Passcode lock state (token strictly in React memory — never persisted to localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [passcode, setPasscode] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Firebase Auth & Cloud DB Sync state
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  // Pool state
  const [cookies, setCookies] = useState<PublicCookieRecord[]>([]);
  const [summary, setSummary] = useState<PoolSummary>({
    total: 0,
    active: 0,
    standby: 0,
    failed: 0,
    disabled: 0,
    hasUsableCookie: false,
    activeLabel: null,
  });
  const [envCookieConfigured, setEnvCookieConfigured] = useState(false);
  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const [actionBanner, setActionBanner] = useState<{ kind: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Add cookie uploader state
  const [labelInput, setLabelInput] = useState('');
  const [rawCookieInput, setRawCookieInput] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isSubmittingCookie, setIsSubmittingCookie] = useState(false);
  const [busyCookieId, setBusyCookieId] = useState<string | null>(null);
  const [testingCookieId, setTestingCookieId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const syncedUidRef = useRef<string | null>(null);

  const draftPreview = useMemo(() => inspectCookieDraft(rawCookieInput), [rawCookieInput]);

  useEffect(() => {
    return subscribeToAuth((user) => {
      setFbUser(user);
      if (!user) {
        syncedUidRef.current = null;
      }
    });
  }, []);

  const authHeaders = useCallback(
    (token: string) => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    }),
    []
  );

  const fetchServerPool = useCallback(
    async (token: string) => {
      setIsLoadingPool(true);
      try {
        const res = await fetch('/api/admin/cookies', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.status === 401) {
          setAdminToken(null);
          return;
        }
        const data = await res.json();
        if (res.ok) {
          setCookies(Array.isArray(data.cookies) ? data.cookies : []);
          if (data.summary) setSummary(data.summary);
          setEnvCookieConfigured(Boolean(data.envCookieConfigured));
        }
      } catch {
        setActionBanner({ kind: 'error', text: 'Could not refresh pool status from server.' });
      } finally {
        setIsLoadingPool(false);
      }
    },
    []
  );

  const syncWithFirestore = useCallback(
    async (token: string, user: User) => {
      setIsSyncingCloud(true);
      setCloudError(null);
      try {
        const docs = await loadFirestoreCookies(user.uid);
        const res = await fetch('/api/admin/cookies/sync', {
          method: 'POST',
          headers: authHeaders(token),
          body: JSON.stringify({ cookies: docs }),
        });
        if (res.status === 401) {
          setAdminToken(null);
          return;
        }
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Failed to sync cookie pool with server.');
        }

        const serverCookies: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
        const updatedOnServer: PublicCookieRecord[] = Array.isArray(data.updatedOnServer)
          ? data.updatedOnServer
          : [];

        setCookies(serverCookies);
        if (data.summary) setSummary(data.summary);

        // Push any newer server-side failover/failure telemetry back into Firestore
        if (updatedOnServer.length > 0) {
          await Promise.all(
            updatedOnServer.map((rec) =>
              updateFirestoreCookieStatus(rec).catch(() => {
                // Non-fatal if doc was deleted concurrently
              })
            )
          );
          setCloudNotice(
            `Synced ${serverCookies.length} cookie${serverCookies.length === 1 ? '' : 's'} · updated ${updatedOnServer.length} failover status${updatedOnServer.length === 1 ? '' : 'es'} in Firestore.`
          );
        } else {
          setCloudNotice(
            `Connected to Firestore (${docs.length} saved cookie${docs.length === 1 ? '' : 's'} synced to yt-dlp).`
          );
        }
      } catch (err) {
        let msg = err instanceof Error ? err.message : 'Cloud sync failed.';
        try {
          const parsed = JSON.parse(msg) as { error?: string };
          if (parsed?.error) msg = parsed.error;
        } catch {
          // keep plain msg
        }
        if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
          msg = 'Access denied by Firestore rules. Sign in with the authorized admin Google account.';
        }
        setCloudError(msg);
      } finally {
        setIsSyncingCloud(false);
      }
    },
    [authHeaders]
  );

  // Automatically fetch pool on unlock, and sync with Firestore if already signed in
  useEffect(() => {
    if (!adminToken) return;
    void fetchServerPool(adminToken);
  }, [adminToken, fetchServerPool]);

  useEffect(() => {
    if (!adminToken || !fbUser) return;
    if (syncedUidRef.current === fbUser.uid) return;
    syncedUidRef.current = fbUser.uid;
    void syncWithFirestore(adminToken, fbUser);
  }, [adminToken, fbUser, syncWithFirestore]);

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = passcode.trim();
    if (!cleaned || isUnlocking) return;

    setIsUnlocking(true);
    setUnlockError(null);
    try {
      const res = await fetch('/api/admin/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          passcode: cleaned,
          tzOffsetMinutes: new Date().getTimezoneOffset(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setUnlockError(data.error || 'Access denied.');
        setPasscode('');
        return;
      }
      setPasscode('');
      setAdminToken(data.token);
      if (data.summary) setSummary(data.summary);
    } catch {
      setUnlockError('Connection error.');
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleConnectGoogle = async () => {
    setCloudError(null);
    try {
      const user = await signInAdminWithGoogle();
      syncedUidRef.current = user.uid;
      if (adminToken) {
        await syncWithFirestore(adminToken, user);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google sign-in failed.';
      if (!msg.includes('popup-closed-by-user')) {
        setCloudError(msg);
      }
    }
  };

  const handleDisconnectGoogle = async () => {
    await signOutAdmin();
    syncedUidRef.current = null;
    setCloudNotice(null);
    setCloudError(null);
  };

  const loadFileIntoInput = async (file: File) => {
    if (file.size > 300_000) {
      setActionBanner({ kind: 'error', text: 'File is too large. Netscape cookies.txt must be under 300 KB.' });
      return;
    }
    const text = await file.text();
    setRawCookieInput(text);
    if (!labelInput.trim()) {
      const cleanName = file.name.replace(/\.txt$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 60);
      if (cleanName) setLabelInput(cleanName);
    }
    setActionBanner(null);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void loadFileIntoInput(file);
    }
  };

  const handleAddCookie = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminToken || !rawCookieInput.trim() || isSubmittingCookie) return;

    setIsSubmittingCookie(true);
    setActionBanner(null);
    try {
      const res = await fetch('/api/admin/cookies', {
        method: 'POST',
        headers: authHeaders(adminToken),
        body: JSON.stringify({
          label: labelInput.trim() || undefined,
          rawInput: rawCookieInput,
          ownerId: fbUser?.uid,
        }),
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not process cookie input.');
      }

      const added: PublicCookieRecord = data.cookie;
      const cookieBase64: string = data.cookieBase64;
      setCookies(Array.isArray(data.cookies) ? data.cookies : []);
      if (data.summary) setSummary(data.summary);

      let persistedCloud = false;
      if (fbUser && cookieBase64) {
        try {
          await saveFirestoreCookie({ uid: fbUser.uid, cookie: added, cookieBase64 });
          persistedCloud = true;
        } catch {
          setCloudError('Cookie is active on server, but Firestore save failed (check admin account permissions).');
        }
      }

      setLabelInput('');
      setRawCookieInput('');
      setActionBanner({
        kind: 'success',
        text: `Converted to Base64 (${cookieBase64.length.toLocaleString()} chars, ${added.cookieCount} rows) and added as ${added.status.toUpperCase()}${persistedCloud ? ' + saved to Firestore DB' : ''}.`,
      });
    } catch (err) {
      setActionBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to add cookie.',
      });
    } finally {
      setIsSubmittingCookie(false);
    }
  };

  const mirrorUpdatedListToFirestore = useCallback(
    async (updatedList: PublicCookieRecord[]) => {
      if (!fbUser) return;
      await Promise.all(
        updatedList.map((rec) =>
          updateFirestoreCookieStatus(rec).catch(() => {
            // Ignore records not owned/stored in Firestore
          })
        )
      );
    },
    [fbUser]
  );

  const handleSetActive = async (id: string) => {
    if (!adminToken) return;
    setBusyCookieId(id);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/admin/cookies/${encodeURIComponent(id)}/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Activation failed.');
      const nextList: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
      setCookies(nextList);
      if (data.summary) setSummary(data.summary);
      await mirrorUpdatedListToFirestore(nextList);
      setActionBanner({ kind: 'info', text: `Switched active yt-dlp cookie to "${data.cookie?.label || id}".` });
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Could not activate cookie.' });
    } finally {
      setBusyCookieId(null);
    }
  };

  const handleToggleEnabled = async (cookie: PublicCookieRecord) => {
    if (!adminToken) return;
    setBusyCookieId(cookie.id);
    setActionBanner(null);
    try {
      const nextEnabled = !cookie.enabled;
      const res = await fetch(`/api/admin/cookies/${encodeURIComponent(cookie.id)}`, {
        method: 'PATCH',
        headers: authHeaders(adminToken),
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Update failed.');
      const nextList: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
      setCookies(nextList);
      if (data.summary) setSummary(data.summary);
      await mirrorUpdatedListToFirestore(nextList);
      setActionBanner({
        kind: 'info',
        text: nextEnabled
          ? `Re-enabled "${cookie.label}" into the rotation pool.`
          : `Disabled "${cookie.label}".`,
      });
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Could not update cookie.' });
    } finally {
      setBusyCookieId(null);
    }
  };

  const handleTestLive = async (cookie: PublicCookieRecord) => {
    if (!adminToken) return;
    setTestingCookieId(cookie.id);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/admin/cookies/${encodeURIComponent(cookie.id)}/test`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Live cookie check failed.');
      const nextList: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
      setCookies(nextList);
      if (data.summary) setSummary(data.summary);
      await mirrorUpdatedListToFirestore(nextList);

      if (data.ok) {
        setActionBanner({
          kind: 'success',
          text: `"${cookie.label}" passed live YouTube check (${data.detail}).`,
        });
      } else {
        setActionBanner({
          kind: 'error',
          text: data.switchedTo
            ? `"${cookie.label}" was rejected by YouTube (${data.detail}). Auto-switched active cookie to "${data.switchedTo}".`
            : `"${cookie.label}" was rejected by YouTube (${data.detail}). Flagged as FAILED (no standby cookies left).`,
        });
      }
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Test request failed.' });
    } finally {
      setTestingCookieId(null);
    }
  };

  const handleDeleteCookie = async (cookie: PublicCookieRecord) => {
    if (!adminToken) return;
    setBusyCookieId(cookie.id);
    setActionBanner(null);
    try {
      const res = await fetch(`/api/admin/cookies/${encodeURIComponent(cookie.id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Delete failed.');
      const nextList: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
      setCookies(nextList);
      if (data.summary) setSummary(data.summary);

      if (fbUser) {
        await deleteFirestoreCookie(cookie.id).catch(() => {});
        await mirrorUpdatedListToFirestore(nextList);
      }

      setActionBanner({ kind: 'info', text: `Deleted "${cookie.label}" from pool.` });
    } catch (err) {
      setActionBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Could not delete cookie.' });
    } finally {
      setBusyCookieId(null);
    }
  };

  const totalVerifiedHits = useMemo(
    () => cookies.reduce((sum, c) => sum + (c.successCount || 0), 0),
    [cookies]
  );

  // --- LOCKED GATE (STRICTLY NO HINTS) ---
  if (!adminToken) {
    return (
      <section className="min-h-[68vh] flex items-center justify-center px-4">
        <div className="w-full max-w-sm bg-[#090908] border border-[#1E1E1B] rounded-md p-6 sm:p-7">
          <div className="flex items-center gap-3 mb-5">
            <div className="w-9 h-9 rounded-md bg-[#121210] border border-[#242420] flex items-center justify-center text-[#F4F2EC]">
              <Lock className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-display text-lg font-semibold text-[#F4F2EC] tracking-tight">
                Admin Access
              </h1>
              <p className="text-xs text-[#7D7D78]">Enter access code to continue.</p>
            </div>
          </div>

          <form onSubmit={handleUnlockSubmit} className="space-y-4">
            <div>
              <label htmlFor="admin-access-code" className="sr-only">
                Access Code
              </label>
              <input
                id="admin-access-code"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                maxLength={4}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="••••"
                className="w-full h-11 px-3.5 bg-black border border-[#262622] rounded-md text-center font-mono text-lg tracking-[0.45em] text-[#F4F2EC] placeholder:text-[#444440] focus:outline-none focus:border-[var(--accent)] transition-colors"
              />
            </div>

            {unlockError && (
              <p role="alert" className="text-xs text-[#F87171] font-medium text-center">
                {unlockError}
              </p>
            )}

            <button
              type="submit"
              disabled={passcode.length === 0 || isUnlocking}
              className="w-full h-10 inline-flex items-center justify-center gap-2 rounded-md bg-[var(--accent)] text-[var(--accent-ink)] text-sm font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <KeyRound className="w-4 h-4" aria-hidden="true" />
              {isUnlocking ? 'Verifying...' : 'Unlock'}
            </button>
          </form>
        </div>
      </section>
    );
  }

  // --- UNLOCKED ADMIN COOKIE POOL DASHBOARD ---
  return (
    <section className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-[#1C1C1A]">
        <div className="min-w-0 max-w-2xl">
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F4F2EC]">
            YouTube Cookie Pool
          </h1>
          <p className="mt-1 text-sm text-[#8E8E89]">
            Upload multiple Netscape cookies for <span className="font-mono text-[#D6D4CE]">yt-dlp</span>. Auto-converts to Base64, flags YouTube rejections, and switches to the next standby cookie automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {fbUser ? (
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-[#0E1510] border border-[#1E3524] text-xs text-[#9CE3B1]">
              <Cloud className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate max-w-[180px] font-mono">{fbUser.email}</span>
              <button
                type="button"
                onClick={() => adminToken && void syncWithFirestore(adminToken, fbUser)}
                disabled={isSyncingCloud}
                className="ml-1 text-[#C8F5D4] hover:text-white underline underline-offset-2 cursor-pointer disabled:opacity-50"
              >
                {isSyncingCloud ? 'Syncing...' : 'Sync'}
              </button>
              <button
                type="button"
                onClick={() => void handleDisconnectGoogle()}
                aria-label="Sign out of Firestore"
                title="Sign out"
                className="p-0.5 text-[#8BC99E] hover:text-white cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnectGoogle()}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-[#121210] border border-[#2A2A26] text-xs font-semibold text-[#F4F2EC] hover:border-[var(--accent)] transition-colors cursor-pointer"
            >
              <CloudOff className="w-3.5 h-3.5 text-[#A5A49E]" aria-hidden="true" />
              Connect Firestore DB
            </button>
          )}

          <button
            type="button"
            onClick={() => adminToken && void fetchServerPool(adminToken)}
            disabled={isLoadingPool}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#111110] border border-[#242420] text-xs font-medium text-[#D6D4CE] hover:text-white hover:border-[#3A3A35] transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingPool ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>

          <button
            type="button"
            onClick={() => {
              setAdminToken(null);
              setActionBanner(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#111110] border border-[#242420] text-xs font-medium text-[#D6D4CE] hover:text-[#F87171] hover:border-[#3E2020] transition-colors cursor-pointer"
          >
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            Lock
          </button>
        </div>
      </div>

      {/* Sync / Action Notices */}
      {cloudNotice && !cloudError && (
        <div className="px-4 py-2.5 rounded-md bg-[#0B130D] border border-[#1E3524] text-xs text-[#9CE3B1] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{cloudNotice}</span>
        </div>
      )}

      {cloudError && (
        <div className="px-4 py-2.5 rounded-md bg-[#160B0B] border border-[#3E1E1E] text-xs text-[#FCA5A5] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{cloudError}</span>
        </div>
      )}

      {actionBanner && (
        <div
          role="status"
          className={`px-4 py-3 rounded-md border text-xs flex items-start gap-2.5 ${
            actionBanner.kind === 'success'
              ? 'bg-[#0B140D] border-[#1E3A26] text-[#A7F3D0]'
              : actionBanner.kind === 'error'
                ? 'bg-[#190B0B] border-[#451A1A] text-[#FCA5A5]'
                : 'bg-[#121210] border-[#2A2A26] text-[#E5E3DD]'
          }`}
        >
          {actionBanner.kind === 'error' ? (
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span className="leading-relaxed">{actionBanner.text}</span>
        </div>
      )}

      {/* 4 Summary Metric Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-md bg-[#090908] border border-[#1E1E1B]">
          <div className="text-[11px] uppercase tracking-wider text-[#7D7D78] font-medium">Active Cookie</div>
          <div className="mt-1.5 flex items-center gap-2 min-w-0">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                summary.active > 0 ? 'bg-[#34D399]' : envCookieConfigured ? 'bg-[#FBBF24]' : 'bg-[#52524E]'
              }`}
              aria-hidden="true"
            />
            <span className="font-display text-base font-semibold text-[#F4F2EC] truncate">
              {summary.activeLabel || (envCookieConfigured ? 'YT_COOKIES (Env)' : 'None')}
            </span>
          </div>
        </div>

        <div className="p-4 rounded-md bg-[#090908] border border-[#1E1E1B]">
          <div className="text-[11px] uppercase tracking-wider text-[#7D7D78] font-medium">Standby Ready</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-[#F4F2EC] tabular-nums">
            {summary.standby}
            <span className="ml-1.5 text-xs font-sans font-normal text-[#7D7D78]">backup</span>
          </div>
        </div>

        <div
          className={`p-4 rounded-md border ${
            summary.failed > 0 ? 'bg-[#140A0A] border-[#3F1D1D]' : 'bg-[#090908] border-[#1E1E1B]'
          }`}
        >
          <div className="text-[11px] uppercase tracking-wider text-[#7D7D78] font-medium">Flagged / Failed</div>
          <div
            className={`mt-1.5 font-mono text-xl font-semibold tabular-nums ${
              summary.failed > 0 ? 'text-[#F87171]' : 'text-[#F4F2EC]'
            }`}
          >
            {summary.failed}
          </div>
        </div>

        <div className="p-4 rounded-md bg-[#090908] border border-[#1E1E1B]">
          <div className="text-[11px] uppercase tracking-wider text-[#7D7D78] font-medium">Verified yt-dlp Hits</div>
          <div className="mt-1.5 font-mono text-xl font-semibold text-[#F4F2EC] tabular-nums">
            {totalVerifiedHits}
          </div>
        </div>
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left 7 Cols: Uploader + Pool List */}
        <div className="lg:col-span-7 space-y-6 min-w-0">
          {/* Drag-Drop / Paste Uploader */}
          <form
            onSubmit={handleAddCookie}
            className="p-5 rounded-md bg-[#090908] border border-[#1E1E1B] space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-[#F4F2EC]">
                Add YouTube Cookie
              </h2>
              <span className="font-mono text-[11px] text-[#8E8E89]">Auto Base64 · Netscape .txt</span>
            </div>

            {/* Label Input */}
            <div>
              <label htmlFor="cookie-label" className="block text-xs font-medium text-[#A5A49E] mb-1.5">
                Label (optional)
              </label>
              <input
                id="cookie-label"
                type="text"
                maxLength={80}
                value={labelInput}
                onChange={(e) => setLabelInput(e.target.value)}
                placeholder="e.g. Account #1 — Main Backup"
                className="w-full h-9 px-3 bg-black border border-[#242420] rounded-md text-sm text-[#F4F2EC] placeholder:text-[#52524E] focus:outline-none focus:border-[var(--accent)]"
              />
            </div>

            {/* Drag & Drop Zone */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              className={`p-4 rounded-md border border-dashed text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-[var(--accent)] bg-[#16110B]'
                  : 'border-[#2E2E2A] bg-black hover:border-[#4A4A44]'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,text/plain"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void loadFileIntoInput(file);
                  e.target.value = '';
                }}
              />
              <Upload className="w-5 h-5 mx-auto text-[#8E8E89]" aria-hidden="true" />
              <p className="mt-1.5 text-xs font-medium text-[#E5E3DD]">
                Drag &amp; drop <span className="font-mono text-[var(--accent)]">cookies.txt</span> here, or click to browse
              </p>
              <p className="mt-0.5 text-[11px] text-[#7D7D78]">
                Accepts raw Netscape cookies.txt or existing Base64 strings
              </p>
            </div>

            {/* Paste Textarea */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="cookie-raw-input" className="text-xs font-medium text-[#A5A49E]">
                  Or paste cookie contents directly
                </label>
                {rawCookieInput && (
                  <button
                    type="button"
                    onClick={() => setRawCookieInput('')}
                    className="text-[11px] text-[#8E8E89] hover:text-white cursor-pointer"
                  >
                    Clear
                  </button>
                )}
              </div>
              <textarea
                id="cookie-raw-input"
                rows={5}
                value={rawCookieInput}
                onChange={(e) => setRawCookieInput(e.target.value)}
                placeholder={'# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t1799999999\tSAPISID\t...'}
                className="w-full p-3 bg-black border border-[#242420] rounded-md font-mono text-xs text-[#D6D4CE] placeholder:text-[#454540] focus:outline-none focus:border-[var(--accent)] resize-y"
              />
            </div>

            {/* Live Conversion Preview */}
            {draftPreview && (
              <div
                className={`px-3 py-2 rounded-md border text-xs flex flex-wrap items-center justify-between gap-2 ${
                  draftPreview.valid
                    ? 'bg-[#0B130D] border-[#1F3826] text-[#9CE3B1]'
                    : 'bg-[#170C0C] border-[#3F1F1F] text-[#FCA5A5]'
                }`}
              >
                {draftPreview.valid ? (
                  <>
                    <span className="inline-flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      {draftPreview.sourceKind === 'base64'
                        ? 'Valid Base64 cookies detected'
                        : 'Netscape cookies.txt detected → will auto-encode to Base64'}
                    </span>
                    <span className="font-mono text-[11px]">
                      {draftPreview.cookieRows} rows ({draftPreview.youtubeRows} YT/Google) · ~{draftPreview.base64Length.toLocaleString()} B64 chars
                    </span>
                  </>
                ) : (
                  <span>
                    Unrecognized format — paste tab-separated Netscape cookies.txt rows or valid Base64.
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-[#7D7D78]">
                {fbUser
                  ? 'Will save Base64 to Firestore DB & activate in yt-dlp.'
                  : 'Connect Firestore DB above to persist across server restarts.'}
              </span>
              <button
                type="submit"
                disabled={!rawCookieInput.trim() || isSubmittingCookie || (draftPreview !== null && !draftPreview.valid)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--accent)] text-[var(--accent-ink)] text-xs font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
              >
                {isSubmittingCookie ? 'Encoding & Saving...' : 'Convert to Base64 & Add'}
              </button>
            </div>
          </form>

          {/* Cookie Pool List */}
          <div className="rounded-md bg-[#090908] border border-[#1E1E1B] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1C1C1A] flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-[#F4F2EC]">
                Configured Cookies ({cookies.length})
              </h2>
              <span className="text-[11px] text-[#7D7D78] inline-flex items-center gap-1.5">
                <ArrowRightLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Auto-failover armed
              </span>
            </div>

            {cookies.length === 0 ? (
              <div className="p-8 text-center">
                <p className="text-sm text-[#A5A49E]">No YouTube cookies in the pool yet.</p>
                <p className="mt-1 text-xs text-[#7D7D78]">
                  Drop or paste one or more Netscape <span className="font-mono">cookies.txt</span> files above. Adding 2+ accounts enables instant automatic rotation if YouTube flags one.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#1A1A18]">
                {cookies.map((cookie) => {
                  const isBusy = busyCookieId === cookie.id;
                  const isTesting = testingCookieId === cookie.id;

                  const statusStyles =
                    cookie.status === 'active'
                      ? 'bg-[#0D2116] text-[#4ADE80] border-[#1F4A31]'
                      : cookie.status === 'standby'
                        ? 'bg-[#151513] text-[#D6D4CE] border-[#2C2C28]'
                        : cookie.status === 'failed'
                          ? 'bg-[#260D0D] text-[#F87171] border-[#541C1C]'
                          : 'bg-[#121210] text-[#7D7D78] border-[#242420]';

                  return (
                    <li key={cookie.id} className="p-4 sm:p-5 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-block px-2 py-0.5 text-[10px] font-mono font-semibold uppercase tracking-wider rounded border ${statusStyles}`}
                            >
                              {cookie.status}
                            </span>
                            <h3 className="font-medium text-sm text-[#F4F2EC] truncate">
                              {cookie.label}
                            </h3>
                            {cookie.autoSwitchedAt ? (
                              <span className="text-[11px] text-[#34D399] font-mono">
                                · auto-switched {formatRelativeTime(cookie.autoSwitchedAt)}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-[#7D7D78]">
                            <span>sha256:{cookie.fingerprint}</span>
                            <span>{cookie.cookieCount} rows</span>
                            <span>ok:{cookie.successCount}</span>
                            <span>fail:{cookie.failCount}</span>
                            <span>used:{formatRelativeTime(cookie.lastUsedAt)}</span>
                          </div>
                        </div>

                        {/* Actions */}
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleTestLive(cookie)}
                            disabled={isTesting || isBusy}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#141412] border border-[#282824] text-xs font-medium text-[#E5E3DD] hover:border-[var(--accent)] disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                            {isTesting ? 'Testing...' : 'Test Live'}
                          </button>

                          {cookie.status !== 'active' && (
                            <button
                              type="button"
                              onClick={() => void handleSetActive(cookie.id)}
                              disabled={isBusy || isTesting}
                              className="px-2.5 py-1.5 rounded bg-[#141412] border border-[#282824] text-xs font-medium text-[#E5E3DD] hover:border-[#34D399] hover:text-[#34D399] disabled:opacity-40 transition-colors cursor-pointer"
                            >
                              Set Active
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => void handleToggleEnabled(cookie)}
                            disabled={isBusy || isTesting}
                            title={cookie.enabled ? 'Disable cookie' : 'Re-enable into pool'}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#141412] border border-[#282824] text-xs font-medium text-[#A5A49E] hover:text-white disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <Power className="w-3.5 h-3.5" aria-hidden="true" />
                            {cookie.enabled ? 'Disable' : 'Enable'}
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDeleteCookie(cookie)}
                            disabled={isBusy || isTesting}
                            aria-label={`Delete ${cookie.label}`}
                            title="Delete cookie"
                            className="p-1.5 rounded bg-[#141412] border border-[#282824] text-[#8E8E89] hover:text-[#F87171] hover:border-[#4A1E1E] disabled:opacity-40 transition-colors cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>

                      {/* Failure Banner when YouTube flags/rejects this cookie */}
                      {(cookie.status === 'failed' || cookie.lastError) && (
                        <div className="px-3 py-2 rounded bg-[#180A0A] border border-[#3E1B1B] text-xs text-[#FCA5A5] flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#F87171]" aria-hidden="true" />
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-[#F87171]">YouTube Rejected: </span>
                            <span className="break-words">{cookie.lastError || 'Cookie flagged by YouTube.'}</span>
                            {cookie.lastFailedAt > 0 && (
                              <span className="ml-2 font-mono text-[11px] text-[#B97070]">
                                ({formatRelativeTime(cookie.lastFailedAt)})
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        {/* Right 5 Cols: Step-by-Step Guide */}
        <aside className="lg:col-span-5 space-y-4">
          <div className="p-5 rounded-md bg-[#090908] border border-[#1E1E1B] space-y-4">
            <h2 className="font-display text-base font-semibold text-[#F4F2EC]">
              How to Export YouTube Cookies
            </h2>
            <p className="text-xs text-[#8E8E89] leading-relaxed">
              Follow these steps so YouTube doesn&apos;t immediately invalidate your exported session cookies:
            </p>

            <ol className="space-y-3 text-xs text-[#D6D4CE] leading-relaxed">
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">01</span>
                <span>
                  Open a brand-new <strong className="text-[#F4F2EC]">Incognito / Private</strong> browser window.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">02</span>
                <span>
                  Sign in to <span className="font-mono text-[#F4F2EC]">youtube.com</span> using a <strong className="text-[#F4F2EC]">secondary Google account</strong> (never your main personal account).
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">03</span>
                <span>
                  In that same tab, navigate directly to{' '}
                  <span className="font-mono text-[#F4F2EC] bg-black px-1.5 py-0.5 rounded border border-[#242420]">
                    youtube.com/robots.txt
                  </span>{' '}
                  so no background YouTube scripts rotate your session token while exporting.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">04</span>
                <span>
                  Click the browser extension <strong className="text-[#F4F2EC]">Get cookies.txt LOCALLY</strong> (enable it in Incognito settings) and export in <strong className="text-[#F4F2EC]">Netscape</strong> format.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">05</span>
                <span>
                  <strong className="text-[#F4F2EC]">Drag &amp; drop</strong> the downloaded <span className="font-mono">.txt</span> file into the box on the left (or paste its contents). NOIRWAVE automatically encodes it to Base64 and arms it for <span className="font-mono">yt-dlp</span>.
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">06</span>
                <span>
                  <strong className="text-[#F4F2EC]">Close the Incognito window immediately</strong> without browsing YouTube further — this keeps the exported session valid for weeks.
                </span>
              </li>
            </ol>

            <div className="pt-3 border-t border-[#1C1C1A] space-y-1.5">
              <div className="text-xs font-semibold text-[#F4F2EC]">Automatic Failover Behavior</div>
              <p className="text-xs text-[#8E8E89] leading-relaxed">
                Add 2 or 3 cookies from separate secondary accounts. If YouTube flags the active cookie with a bot check or expired session during any download, NOIRWAVE immediately marks it <span className="font-mono text-[#F87171]">FAILED</span>, displays the exact reason here, promotes the next <span className="font-mono text-[#D6D4CE]">STANDBY</span> cookie to <span className="font-mono text-[#4ADE80]">ACTIVE</span>, and retries the download automatically.
              </p>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
