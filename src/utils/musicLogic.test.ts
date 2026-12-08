import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addTrackToQueue,
  buildDownloadUrl,
  buildSafeClientFilename,
  extractClientVideoId,
  FALLBACK_TRACKS,
  formatBytes,
  getNextTrack,
  getPreviousTrack,
  removeTrackFromQueue,
  toggleSavedTrack,
} from './musicLogic';

test('formatBytes formats byte sizes cleanly across units', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(4_718_592), '4.5 MB');
});

test('extractClientVideoId recognizes pasted YouTube URLs and raw IDs', () => {
  assert.equal(extractClientVideoId('https://youtu.be/a5uQMwRMHcs'), 'a5uQMwRMHcs');
  assert.equal(extractClientVideoId('https://www.youtube.com/watch?v=4NRXx6U8ABQ'), '4NRXx6U8ABQ');
  assert.equal(extractClientVideoId('fJ9rUzIMcZQ'), 'fJ9rUzIMcZQ');
  assert.equal(extractClientVideoId('the weeknd blinding lights'), null);
});

test('queue and saved mutations stay deduplicated and immutable', () => {
  const [t1, t2] = FALLBACK_TRACKS;
  const q1 = addTrackToQueue([], t1);
  assert.equal(q1.length, 1);
  const qDup = addTrackToQueue(q1, t1);
  assert.equal(qDup.length, 1);
  const q2 = addTrackToQueue(q1, t2);
  assert.equal(q2.length, 2);
  const qRem = removeTrackFromQueue(q2, t1.id);
  assert.deepEqual(qRem.map((t) => t.id), [t2.id]);

  const s1 = toggleSavedTrack([], t1);
  assert.equal(s1.length, 1);
  const s2 = toggleSavedTrack(s1, t1);
  assert.equal(s2.length, 0);
});

test('next and previous track navigation wraps around cleanly', () => {
  const list = FALLBACK_TRACKS.slice(0, 3);
  assert.equal(getNextTrack(list, list[0].id, false)?.id, list[1].id);
  assert.equal(getNextTrack(list, list[2].id, false)?.id, list[0].id);
  assert.equal(getPreviousTrack(list, list[0].id)?.id, list[2].id);
  const shuffled = getNextTrack(list, list[0].id, true, () => 0.9);
  assert.notEqual(shuffled?.id, list[0].id);
});

test('buildDownloadUrl and buildSafeClientFilename construct valid API download parameters', () => {
  const track = FALLBACK_TRACKS[0];
  const mp3Url = buildDownloadUrl(track, 'mp3-320');
  assert.ok(mp3Url.includes(`v=${track.id}`));
  assert.ok(mp3Url.includes('format=mp3'));
  assert.ok(mp3Url.includes('bitrate=320'));

  const rawUrl = buildDownloadUrl(track, 'm4a', 140);
  assert.ok(rawUrl.includes('itag=140'));

  assert.equal(buildSafeClientFilename('Artist: Song? <HD>', 'mp3'), 'Artist Song HD.mp3');
});

test('parseDownloadTraceHeader parses encoded service attempt trails and ignores invalid payloads', async () => {
  const { parseDownloadTraceHeader } = await import('./musicLogic');
  const encoded = encodeURIComponent(
    JSON.stringify([
      { service: 'YouTube', status: 'failed', detail: 'Bot-gated on server' },
      { service: 'JioSaavn', status: 'success', detail: '320 kbps studio audio' },
    ])
  );
  const parsed = parseDownloadTraceHeader(encoded);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].service, 'YouTube');
  assert.equal(parsed[0].status, 'failed');
  assert.equal(parsed[1].service, 'JioSaavn');
  assert.equal(parsed[1].status, 'success');

  assert.deepEqual(parseDownloadTraceHeader('not-json'), []);
  assert.deepEqual(parseDownloadTraceHeader(null), []);
});

