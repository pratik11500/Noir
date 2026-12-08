import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const rulesContent = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(new URL('./firebase-blueprint.json', import.meta.url), 'utf8'));

test('firestore.rules enforces default deny and covers every collection in firebase-blueprint.json', () => {
  assert.ok(rulesContent.includes("rules_version = '2';"));
  assert.ok(rulesContent.includes('match /{document=**}'));
  assert.ok(rulesContent.includes('allow read, write: if false;'));

  for (const collectionPath of Object.keys(blueprint.firestore)) {
    const cleanPath = collectionPath.replace(/^\//, '');
    assert.ok(
      rulesContent.includes(`match /${cleanPath}`),
      `Missing match block for blueprint path ${collectionPath}`
    );
  }
});

test('firestore.rules enforces Dirty Dozen security invariants (auth, email_verified, schema, immutability, timestamps)', () => {
  // 1 & 2: No open reads or open writes
  assert.ok(!/allow\s+(read|write|get|list|create|update|delete)\s*:\s*if\s+true\s*;/.test(rulesContent));
  // 3 & 4: Email spoofing protection (requires email_verified == true)
  assert.ok(rulesContent.includes('request.auth.token.email_verified == true'));
  // 5: Self-assigned admin escalation blocked
  assert.ok(rulesContent.includes('match /admins/{uid}'));
  assert.ok(rulesContent.includes('allow create, update, delete: if false;'));
  // 6: Shadow field protection via hasAll + hasOnly + affectedKeys().hasOnly
  assert.ok(rulesContent.includes('data.keys().hasAll('));
  assert.ok(rulesContent.includes('data.keys().hasOnly('));
  assert.ok(rulesContent.includes('incoming().diff(existing()).affectedKeys().hasOnly('));
  // 7: Owner UID check on create
  assert.ok(rulesContent.includes('incoming().ownerId == request.auth.uid'));
  // 8: ID poisoning guard
  assert.ok(rulesContent.includes('isValidId(cookieId)'));
  // 9 & 10: Status enum + size limits synchronized with firebase-blueprint.json
  const ytCookieProps = blueprint.entities.YtCookie.properties;
  assert.ok(rulesContent.includes(`data.label.size() <= ${ytCookieProps.label.maxLength}`));
  assert.ok(rulesContent.includes(`data.cookieBase64.size() <= ${ytCookieProps.cookieBase64.maxLength}`));
  assert.ok(rulesContent.includes(`data.lastError.size() <= ${ytCookieProps.lastError.maxLength}`));
  assert.ok(rulesContent.includes("data.status in ['active', 'standby', 'failed', 'disabled']"));
  // 11: Immutability of ownerId and createdAt
  assert.ok(rulesContent.includes('incoming().ownerId == existing().ownerId'));
  assert.ok(rulesContent.includes('incoming().createdAt == existing().createdAt'));
  // 12: Server timestamp enforcement
  assert.ok(rulesContent.includes('incoming().createdAt == request.time'));
  assert.ok(rulesContent.includes('incoming().updatedAt == request.time'));
});
