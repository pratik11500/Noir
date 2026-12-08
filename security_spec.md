# Firestore Security Specification — NOIRWAVE Admin Cookie Pool

## 1. Data Invariants
1. **Default Deny**: All unmentioned collections and paths deny read and write (`match /{document=**} { allow read, write: if false; }`).
2. **Zero Public Cookie Exposure**: No unauthenticated or non-admin user may ever `get`, `list`, `create`, `update`, or `delete` any document in `/yt_cookies/{cookieId}` or `/admins/{uid}`.
3. **Verified Admin Only**: Admin access requires BOTH `request.auth != null`, `request.auth.token.email_verified == true`, AND either the bootstrapped verified admin email (`ashishkumarsinghhhh@gmail.com`) or an existing `/admins/$(request.auth.uid)` record.
4. **No Self-Privilege Escalation**: Clients cannot create, update, or delete documents in `/admins/{uid}` (`allow write: if false`).
5. **Strict Schema & Volumetric Bounds**: Every `/yt_cookies/{cookieId}` create/update is validated by `isValidYtCookie(incoming())` enforcing exact allowed keys (`hasAll` + `hasOnly`), string length bounds (matching `firebase-blueprint.json`), Base64 regex, valid status enum (`active`, `standby`, `failed`, `disabled`), immutable `ownerId` and `createdAt`, and server-enforced `request.time` timestamps.
6. **ID Poisoning Guard**: Single-document operations validate `isValidId(cookieId)` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars).
7. **List Query Enforcement**: `allow list` on `/yt_cookies` requires verified admin identity and checks `resource.data.ownerId == request.auth.uid || isAdmin()` so no non-admin can enumerate cookie documents.

## 2. The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Cookie Read**: `GET /yt_cookies/ck_1` with `auth = null`.
2. **Unauthenticated Cookie List**: `LIST /yt_cookies` with `auth = null`.
3. **Non-Admin Authenticated Cookie Read**: `GET /yt_cookies/ck_1` as `other@example.com` (`email_verified: true`).
4. **Email Spoofing Attack**: `GET /yt_cookies/ck_1` with `email: "ashishkumarsinghhhh@gmail.com"` and `email_verified: false`.
5. **Self-Assigned Admin Escalation**: `CREATE /admins/attacker_uid` with `{ email: "attacker@example.com", role: "admin" }`.
6. **Shadow / Ghost Field Injection**: `CREATE /yt_cookies/ck_2` with all valid fields plus extra `isSuperAdmin: true`.
7. **Owner UID Spoofing**: `CREATE /yt_cookies/ck_2` where `ownerId != request.auth.uid`.
8. **ID Poisoning Attack**: `CREATE /yt_cookies/../../evil` or 200-char ID string.
9. **Value Poisoning / Invalid Status**: `UPDATE /yt_cookies/ck_1` setting `status: "hacked"` or `cookieBase64: "not valid!@#"`.
10. **Oversized Denial-of-Wallet Payload**: `CREATE /yt_cookies/ck_3` with `label` > 80 chars or `cookieBase64` > 200,000 chars.
11. **Immutable Field Tampering**: `UPDATE /yt_cookies/ck_1` modifying `createdAt` or `ownerId`.
12. **Client-Forged Timestamp**: `CREATE /yt_cookies/ck_4` with `createdAt` != `request.time` or `UPDATE` with `updatedAt` != `request.time`.
