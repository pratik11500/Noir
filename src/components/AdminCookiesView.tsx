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
  type FirestoreCookieRecord,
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
  sourceKind: 'json' | 'netscape' | 'base64' | 'unknown';
  totalRows: number;
  keptRows: number;
  droppedRows: number;
  youtubeRows: number;
}

function isClientYtDomain(domain: string): boolean {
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

function isClientTrackingCookie(name: string): boolean {
  const n = name.trim();
  return (
    !n ||
    n === '_ga' ||
    n.startsWith('_ga_') ||
    n === '_gid' ||
    n.startsWith('_gcl_') ||
    n.startsWith('_gat') ||
    n === 'GPS' ||
    n.startsWith('ST-')
  );
}

function summarizeParsedRows(rows: { domain: string; name: string }[]): {
  totalRows: number;
  keptRows: number;
  droppedRows: number;
  youtubeRows: number;
} {
  const ytOnly = rows.filter((r) => isClientYtDomain(r.domain));
  const domainScoped = ytOnly.length > 0 ? ytOnly : rows;
  const cleaned = domainScoped.filter((r) => !isClientTrackingCookie(r.name));
  const finalRows = cleaned.length > 0 ? cleaned : domainScoped;
  const youtubeRows = finalRows.filter((r) => isClientYtDomain(r.domain)).length;
  return {
    totalRows: rows.length,
    keptRows: finalRows.length,
    droppedRows: Math.max(0, rows.length - finalRows.length),
    youtubeRows,
  };
}

function parseClientJsonCookies(text: string): { domain: string; name: string }[] | null {
  const t = text.trim();
  if (!t.startsWith('[') && !t.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(t) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown[] }).cookies)
        ? (parsed as { cookies: unknown[] }).cookies
        : null;
    if (!arr || arr.length === 0) return null;
    const rows: { domain: string; name: string }[] = [];
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.domain === 'string' && typeof rec.name === 'string' && rec.domain.trim() && rec.name.trim()) {
        rows.push({ domain: rec.domain, name: rec.name });
      }
    }
    return rows.length > 0 ? rows : null;
  } catch {
    return null;
  }
}

function parseClientNetscapeCookies(text: string): { domain: string; name: string }[] {
  const rows: { domain: string; name: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const cols = t.split('\t');
    if (cols.length >= 7 && cols[0].trim() && cols[5].trim()) {
      rows.push({ domain: cols[0], name: cols[5] });
    }
  }
  return rows;
}

function inspectCookieDraft(raw: string): PreviewInfo | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const jsonRows = parseClientJsonCookies(trimmed);
  if (jsonRows && jsonRows.length > 0) {
    return {
      valid: true,
      sourceKind: 'json',
      ...summarizeParsedRows(jsonRows),
    };
  }

  const unescaped =
    !trimmed.includes('\n') && trimmed.includes('\\n')
      ? trimmed.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n')
      : trimmed;

  const netscapeRows = parseClientNetscapeCookies(unescaped);
  if (netscapeRows.length > 0) {
    return {
      valid: true,
      sourceKind: 'netscape',
      ...summarizeParsedRows(netscapeRows),
    };
  }

  if (/^[A-Za-z0-9+/=\s_-]{16,}$/.test(trimmed)) {
    try {
      const cleanB64 = trimmed.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
      const decoded = atob(cleanB64);
      const b64Json = parseClientJsonCookies(decoded);
      if (b64Json && b64Json.length > 0) {
        return {
          valid: true,
          sourceKind: 'base64',
          ...summarizeParsedRows(b64Json),
        };
      }
      const b64Netscape = parseClientNetscapeCookies(decoded);
      if (b64Netscape.length > 0) {
        return {
          valid: true,
          sourceKind: 'base64',
          ...summarizeParsedRows(b64Netscape),
        };
      }
    } catch {
      // Not valid Base64
    }
  }

  return {
    valid: false,
    sourceKind: 'unknown',
    totalRows: 0,
    keptRows: 0,
    droppedRows: 0,
    youtubeRows: 0,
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

  // Firebase Firestore cloud vault (persists cookies permanently across redeploys & container restarts)
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [cloudSyncState, setCloudSyncState] = useState<'idle' | 'syncing' | 'synced' | 'error'>('idle');
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [isConnectingCloud, setIsConnectingCloud] = useState(false);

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
  const [autoSaveOnPaste, setAutoSaveOnPaste] = useState(true);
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
      setAuthReady(true);
      if (!user) {
        syncedUidRef.current = null;
        setCloudSyncState('idle');
        setCloudError(null);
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

  const formatCloudError = useCallback((err: unknown, userEmail?: string | null): string => {
    const raw = err instanceof Error ? err.message : String(err);
    if (raw.toLowerCase().includes('permission') || raw.toLowerCase().includes('insufficient')) {
      return userEmail
        ? `Signed in as ${userEmail}, which does not have Firestore admin access. Switch to your project admin Google account.`
        : 'Firestore permission denied. Sign in with your project admin Google account.';
    }
    if (raw.toLowerCase().includes('quota')) {
      return 'Firebase Firestore daily free-tier quota exceeded. Quota resets at midnight Pacific.';
    }
    return 'Cloud sync failed. Local server pool is still active.';
  }, []);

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
    async (token: string, user: User, announce = false) => {
      setCloudSyncState('syncing');
      setCloudError(null);
      try {
        const cloudDocs = await loadFirestoreCookies(user.uid);
        const res = await fetch('/api/admin/cookies/sync', {
          method: 'POST',
          headers: authHeaders(token),
          body: JSON.stringify({ cookies: cloudDocs }),
        });
        if (res.status === 401) {
          setAdminToken(null);
          return;
        }
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Server pool sync failed.');
        }

        const serverCookies: PublicCookieRecord[] = Array.isArray(data.cookies) ? data.cookies : [];
        const updatedOnServer: PublicCookieRecord[] = Array.isArray(data.updatedOnServer)
          ? data.updatedOnServer
          : [];
        const localOnlyCookies: FirestoreCookieRecord[] = Array.isArray(data.localOnlyCookies)
          ? data.localOnlyCookies
          : [];

        setCookies(serverCookies);
        if (data.summary) setSummary(data.summary);
        if (typeof data.envCookieConfigured === 'boolean') {
          setEnvCookieConfigured(data.envCookieConfigured);
        }

        // Push any local-only SQLite cookies up to Firestore so they survive future redeploys
        if (localOnlyCookies.length > 0) {
          await Promise.all(
            localOnlyCookies.map((entry) =>
              saveFirestoreCookie({
                uid: user.uid,
                cookie: entry,
                cookieBase64: entry.cookieBase64,
              })
            )
          );
        }

        // Mirror newer server failover/hit telemetry back to existing Firestore docs
        if (updatedOnServer.length > 0) {
          await Promise.all(
            updatedOnServer.map((rec) =>
              updateFirestoreCookieStatus(rec).catch(() => {
                // Non-fatal
              })
            )
          );
        }

        setCloudSyncState('synced');
        if (announce || cloudDocs.length > 0 || localOnlyCookies.length > 0) {
          const parts: string[] = [];
          if (cloudDocs.length > 0) {
            parts.push(`synced ${cloudDocs.length} cookie${cloudDocs.length === 1 ? '' : 's'} from Firebase Firestore`);
          }
          if (localOnlyCookies.length > 0) {
            parts.push(`backed up ${localOnlyCookies.length} local cookie${localOnlyCookies.length === 1 ? '' : 's'} to cloud`);
          }
          if (parts.length > 0) {
            setActionBanner({
              kind: 'success',
              text: `Cloud backup active — ${parts.join(' and ')}. Cookies now survive redeploys.`,
            });
          } else if (announce) {
            setActionBanner({
              kind: 'success',
              text: 'Firebase Firestore cloud backup enabled. Any cookies you add will survive redeploys.',
            });
          }
        }
      } catch (err) {
        setCloudSyncState('error');
        setCloudError(formatCloudError(err, user.email));
        await fetchServerPool(token);
      }
    },
    [authHeaders, fetchServerPool, formatCloudError]
  );

  const handleEnableCloudSync = async () => {
    if (isConnectingCloud) return;
    setIsConnectingCloud(true);
    setCloudError(null);
    try {
      const user = await signInAdminWithGoogle();
      syncedUidRef.current = user.uid;
      if (adminToken) {
        await syncWithFirestore(adminToken, user, true);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!msg.includes('popup-closed-by-user') && !msg.includes('cancelled-popup-request')) {
        setCloudError('Google sign-in could not complete. Please allow popups and try again.');
      }
    } finally {
      setIsConnectingCloud(false);
    }
  };

  const handleSignOutCloud = async () => {
    try {
      await signOutAdmin();
      syncedUidRef.current = null;
      setCloudSyncState('idle');
      setCloudError(null);
      setActionBanner({
        kind: 'info',
        text: 'Signed out of Firebase Cloud Sync. Existing cookies remain in Firestore for next sign-in.',
      });
    } catch {
      // Ignore sign-out errors
    }
  };

  // Automatically load pool on unlock — if already signed into Firebase, run bidirectional Firestore sync immediately with no race
  useEffect(() => {
    if (!adminToken || !authReady) return;
    if (fbUser) {
      if (syncedUidRef.current !== fbUser.uid) {
        syncedUidRef.current = fbUser.uid;
        void syncWithFirestore(adminToken, fbUser, false);
      }
    } else {
      void fetchServerPool(adminToken);
    }
  }, [adminToken, authReady, fbUser, fetchServerPool, syncWithFirestore]);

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

  const submitCookiePayload = useCallback(
    async (rawText: string, explicitLabel?: string, triggeredAutomatically = false) => {
      if (!adminToken || !rawText.trim() || isSubmittingCookie) return;

      setIsSubmittingCookie(true);
      setActionBanner(null);
      try {
        const chosenLabel = (explicitLabel ?? labelInput).trim() || undefined;
        const res = await fetch('/api/admin/cookies', {
          method: 'POST',
          headers: authHeaders(adminToken),
          body: JSON.stringify({
            label: chosenLabel,
            rawInput: rawText,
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
        const sourceFormat: string = data.sourceFormat || 'netscape';
        const droppedCount: number = Number(data.droppedCount || 0);
        setCookies(Array.isArray(data.cookies) ? data.cookies : []);
        if (data.summary) setSummary(data.summary);

        let savedToCloud = false;
        if (fbUser && cookieBase64) {
          try {
            await saveFirestoreCookie({ uid: fbUser.uid, cookie: added, cookieBase64 });
            savedToCloud = true;
            setCloudSyncState('synced');
            setCloudError(null);
          } catch (cloudErr) {
            setCloudSyncState('error');
            setCloudError(formatCloudError(cloudErr, fbUser.email));
          }
        }

        setLabelInput('');
        setRawCookieInput('');
        const formatLabel =
          sourceFormat === 'json'
            ? 'JSON → Netscape → Base64'
            : sourceFormat === 'base64'
              ? 'Base64 cleaned & verified'
              : 'Netscape → Base64';
        const dropNote =
          droppedCount > 0 ? `, stripped ${droppedCount} tracking/extra cookie${droppedCount === 1 ? '' : 's'}` : '';
        const storageTarget = savedToCloud ? 'Firestore Cloud & Server' : 'Local Server DB';
        setActionBanner({
          kind: 'success',
          text: `${triggeredAutomatically ? 'Auto-cleaned & saved' : 'Saved'} to ${storageTarget} (${formatLabel}): kept ${added.cookieCount} required cookie${added.cookieCount === 1 ? '' : 's'}${dropNote} · ${added.status.toUpperCase()}.`,
        });
      } catch (err) {
        setActionBanner({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Failed to add cookie.',
        });
      } finally {
        setIsSubmittingCookie(false);
      }
    },
    [adminToken, authHeaders, fbUser, formatCloudError, isSubmittingCookie, labelInput]
  );

  const loadFileIntoInput = async (file: File) => {
    if (file.size > 300_000) {
      setActionBanner({ kind: 'error', text: 'File is too large. Cookie export must be under 300 KB.' });
      return;
    }
    const text = await file.text();
    const derivedLabel =
      labelInput.trim() ||
      file.name
        .replace(/\.(txt|json)$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim()
        .slice(0, 60);

    if (autoSaveOnPaste) {
      const preview = inspectCookieDraft(text);
      if (preview?.valid) {
        await submitCookiePayload(text, derivedLabel, true);
        return;
      }
    }

    setRawCookieInput(text);
    if (!labelInput.trim() && derivedLabel) {
      setLabelInput(derivedLabel);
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
    await submitCookiePayload(rawCookieInput, labelInput, false);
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
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md bg-[#0B140D] border border-[#1E3A26] text-xs text-[#A7F3D0]">
              <Cloud className="w-3.5 h-3.5 text-[#34D399] shrink-0" aria-hidden="true" />
              <span className="font-medium">
                {cloudSyncState === 'syncing' ? 'Syncing Firestore...' : 'Firestore Synced'}
              </span>
              {fbUser.email && (
                <span className="hidden sm:inline text-[11px] font-mono text-[#6EE7B7]/80 max-w-[160px] truncate">
                  {fbUser.email}
                </span>
              )}
              <button
                type="button"
                onClick={() => void handleSignOutCloud()}
                title="Sign out of Firebase Cloud Sync"
                aria-label="Sign out of Firebase Cloud Sync"
                className="ml-0.5 text-[#6EE7B7]/70 hover:text-white transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : authReady ? (
            <button
              type="button"
              onClick={() => void handleEnableCloudSync()}
              disabled={isConnectingCloud}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#16120B] border border-[var(--accent-border)] text-xs font-medium text-[#F4F2EC] hover:bg-[#1E170D] transition-colors cursor-pointer disabled:opacity-50"
            >
              <Cloud className="w-3.5 h-3.5 text-[var(--accent)]" aria-hidden="true" />
              {isConnectingCloud ? 'Signing in...' : 'Enable Cloud Backup'}
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              if (!adminToken) return;
              if (fbUser) {
                void syncWithFirestore(adminToken, fbUser, true);
              } else {
                void fetchServerPool(adminToken);
              }
            }}
            disabled={isLoadingPool || cloudSyncState === 'syncing'}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#111110] border border-[#242420] text-xs font-medium text-[#D6D4CE] hover:text-white hover:border-[#3A3A35] transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isLoadingPool || cloudSyncState === 'syncing' ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            {fbUser ? 'Sync & Refresh' : 'Refresh'}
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

      {/* Persistent Cloud Backup Notice (only when not signed into Firebase yet) */}
      {authReady && !fbUser && (
        <div className="px-4 py-3 rounded-md bg-[#0C0B09] border border-[#2A241A] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-[#D6D4CE]">
            <CloudOff className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" aria-hidden="true" />
            <p className="leading-relaxed">
              <strong className="text-[#F4F2EC]">Local container DB active</strong> — resets on redeploy. Sign in once with Google to permanently save and auto-restore your cookies in <span className="font-mono text-[#F4F2EC]">Firebase Firestore</span> across every redeploy.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleEnableCloudSync()}
            disabled={isConnectingCloud}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[var(--accent)] text-[var(--accent-ink)] text-xs font-semibold hover:bg-[var(--accent-hover)] transition-colors cursor-pointer shrink-0 disabled:opacity-50"
          >
            <Cloud className="w-3.5 h-3.5" aria-hidden="true" />
            {isConnectingCloud ? 'Connecting...' : 'Sign in with Google'}
          </button>
        </div>
      )}

      {/* Firestore Error Alert (e.g. non-admin Google account or permission denial) */}
      {cloudError && (
        <div
          role="alert"
          className="px-4 py-3 rounded-md bg-[#190B0B] border border-[#451A1A] text-xs text-[#FCA5A5] flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-[#F87171]" aria-hidden="true" />
            <span className="leading-relaxed">{cloudError}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleEnableCloudSync()}
            disabled={isConnectingCloud}
            className="px-3 py-1.5 rounded bg-[#2B1212] border border-[#5A2323] text-xs font-medium text-[#FECACA] hover:bg-[#3A1818] transition-colors cursor-pointer shrink-0"
          >
            Switch Google Account
          </button>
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold text-[#F4F2EC]">
                Add YouTube Cookie
              </h2>
              <label className="inline-flex items-center gap-2 text-xs text-[#A5A49E] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoSaveOnPaste}
                  onChange={(e) => setAutoSaveOnPaste(e.target.checked)}
                  className="accent-[var(--accent)] rounded cursor-pointer"
                />
                <span>Auto-clean &amp; save on paste/drop</span>
              </label>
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
                accept=".txt,.json,text/plain,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void loadFileIntoInput(file);
                  e.target.value = '';
                }}
              />
              <Upload className="w-5 h-5 mx-auto text-[#8E8E89]" aria-hidden="true" />
              <p className="mt-1.5 text-xs font-medium text-[#E5E3DD]">
                Drag &amp; drop <span className="font-mono text-[var(--accent)]">cookies.json</span> or{' '}
                <span className="font-mono text-[var(--accent)]">cookies.txt</span>, or click to browse
              </p>
              <p className="mt-0.5 text-[11px] text-[#7D7D78]">
                Auto-filters to required YouTube cookies, strips tracking junk, converts to Base64 &amp; saves
              </p>
            </div>

            {/* Paste Textarea */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label htmlFor="cookie-raw-input" className="text-xs font-medium text-[#A5A49E]">
                  Or paste JSON / Netscape / Base64 cookies directly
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
                onPaste={(e) => {
                  if (!autoSaveOnPaste) return;
                  const pasted = e.clipboardData.getData('text');
                  if (!pasted) return;
                  const preview = inspectCookieDraft(pasted);
                  if (preview?.valid) {
                    e.preventDefault();
                    void submitCookiePayload(pasted, labelInput, true);
                  }
                }}
                placeholder={'Paste Cookie-Editor JSON array [{ "domain": ".youtube.com", ... }], Netscape cookies.txt, or Base64...'}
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
                      {draftPreview.sourceKind === 'json'
                        ? 'JSON cookies detected → auto-converts to Netscape & Base64'
                        : draftPreview.sourceKind === 'base64'
                          ? 'Base64 cookies detected → auto-cleans & verifies'
                          : 'Netscape cookies.txt detected → auto-cleans & encodes Base64'}
                    </span>
                    <span className="font-mono text-[11px]">
                      keeps {draftPreview.keptRows} required YT
                      {draftPreview.droppedRows > 0 ? ` · strips ${draftPreview.droppedRows} tracking` : ''}
                    </span>
                  </>
                ) : (
                  <span>
                    Unrecognized format — paste Cookie-Editor JSON, Netscape cookies.txt, or Base64.
                  </span>
                )}
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-[#7D7D78]">
                Auto-encodes to Base64 and saves directly to the database for yt-dlp.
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
                  Export cookies using <strong className="text-[#F4F2EC]">Cookie-Editor (Export → JSON)</strong> or{' '}
                  <strong className="text-[#F4F2EC]">Get cookies.txt LOCALLY (Netscape)</strong> (enable extension in Incognito).
                </span>
              </li>
              <li className="flex gap-3">
                <span className="font-mono text-[11px] text-[var(--accent)] font-semibold shrink-0 mt-0.5">05</span>
                <span>
                  <strong className="text-[#F4F2EC]">Paste or drop</strong> the JSON or <span className="font-mono">.txt</span> file on the left. NOIRWAVE automatically strips tracking cookies (<span className="font-mono">_ga</span>, <span className="font-mono">_gcl</span>, <span className="font-mono">GPS</span>, <span className="font-mono">ST-*</span>), keeps only required YouTube session cookies, converts to Netscape + Base64, and saves immediately.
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
