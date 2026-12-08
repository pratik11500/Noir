import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  createConfinedTempPath,
  extractYouTubeVideoId,
  formatSecondsToDuration,
  isSafeGoogleVideoUrl,
  isValidVideoId,
  parseContentRangeTotal,
  parseDurationToSeconds,
  parseInnertubeSearchResponse,
  pickStreamForFormat,
  sanitizeFilename,
  sanitizeMetadataTag,
  type ResolvedStream,
} from './youtube';

test('extractYouTubeVideoId handles standard, short, embed, music, and raw IDs', () => {
  assert.equal(extractYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=a5uQMwRMHcs&t=30s'), 'a5uQMwRMHcs');
  assert.equal(extractYouTubeVideoId('https://youtu.be/4NRXx6U8ABQ?si=abc'), '4NRXx6U8ABQ');
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=fJ9rUzIMcZQ'), 'fJ9rUzIMcZQ');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/pRpeEdMmmQ0'), 'pRpeEdMmmQ0');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('daft punk instant crush'), null);
  assert.equal(extractYouTubeVideoId('https://evil.example.com/watch?v=dQw4w9WgXcQ'), null);
});

test('isValidVideoId rejects path traversal and invalid lengths', () => {
  assert.equal(isValidVideoId('a5uQMwRMHcs'), true);
  assert.equal(isValidVideoId('short'), false);
  assert.equal(isValidVideoId('../etc/pass'), false);
  assert.equal(isValidVideoId('a5uQMwRMHc;'), false);
});

test('isSafeGoogleVideoUrl enforces HTTPS googlevideo.com allowlist against SSRF', () => {
  assert.equal(isSafeGoogleVideoUrl('https://rr3---sn-ab5l6nzy.googlevideo.com/videoplayback?id=1'), true);
  assert.equal(isSafeGoogleVideoUrl('http://rr3.googlevideo.com/videoplayback'), false);
  assert.equal(isSafeGoogleVideoUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeGoogleVideoUrl('https://127.0.0.1/googlevideo.com'), false);
  assert.equal(isSafeGoogleVideoUrl('https://googlevideo.com.attacker.com/stream'), false);
  assert.equal(isSafeGoogleVideoUrl('https://user:pass@rr1.googlevideo.com/stream'), false);
});

test('sanitizeFilename and sanitizeMetadataTag strip control chars and unsafe separators', () => {
  assert.equal(sanitizeFilename('Daft Punk / Instant Crush: "Live"\r\n', 'mp3'), 'Daft Punk Instant Crush Live.mp3');
  assert.equal(sanitizeFilename('', 'm4a'), 'noirwave-track.m4a');
  assert.equal(sanitizeMetadataTag('Track\nName\x00Test'), 'Track Name Test');
});

test('duration parsing and formatting roundtrip cleanly', () => {
  assert.equal(parseDurationToSeconds('5:39'), 339);
  assert.equal(parseDurationToSeconds('1:02:05'), 3725);
  assert.equal(formatSecondsToDuration(339), '5:39');
  assert.equal(formatSecondsToDuration(3725), '1:02:05');
});

test('parseInnertubeSearchResponse extracts deduplicated tracks from nested renderer payload', () => {
  const samplePayload = {
    contents: {
      twoColumnSearchResultsRenderer: {
        primaryContents: {
          sectionListRenderer: {
            contents: [
              {
                itemSectionRenderer: {
                  contents: [
                    {
                      videoRenderer: {
                        videoId: 'a5uQMwRMHcs',
                        title: { runs: [{ text: 'Daft Punk - Instant Crush' }] },
                        ownerText: { runs: [{ text: 'Daft Punk' }] },
                        lengthText: { simpleText: '5:39' },
                        shortViewCountText: { simpleText: '680M views' },
                        publishedTimeText: { simpleText: '11 years ago' },
                      },
                    },
                    {
                      // Duplicate should be ignored
                      videoRenderer: {
                        videoId: 'a5uQMwRMHcs',
                        title: { runs: [{ text: 'Duplicate' }] },
                      },
                    },
                    {
                      // Invalid ID should be ignored
                      videoRenderer: {
                        videoId: 'invalid',
                        title: { runs: [{ text: 'Bad' }] },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    },
  };

  const tracks = parseInnertubeSearchResponse(samplePayload);
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].id, 'a5uQMwRMHcs');
  assert.equal(tracks[0].artist, 'Daft Punk');
  assert.equal(tracks[0].durationSeconds, 339);
});

test('pickStreamForFormat picks highest matching audio/video stream or exact itag', () => {
  const streams: ResolvedStream[] = [
    {
      itag: 140,
      kind: 'audio',
      container: 'm4a',
      codec: 'mp4a.40.2',
      bitrateKbps: 128,
      qualityLabel: '128 kbps M4A',
      sizeBytes: 3_000_000,
      client: 'ANDROID',
      url: 'https://rr1.googlevideo.com/a140',
      mimeType: 'audio/mp4',
      userAgent: 'ua',
    },
    {
      itag: 251,
      kind: 'audio',
      container: 'webm',
      codec: 'opus',
      bitrateKbps: 160,
      qualityLabel: '160 kbps WEBM',
      sizeBytes: 3_400_000,
      client: 'ANDROID',
      url: 'https://rr1.googlevideo.com/a251',
      mimeType: 'audio/webm',
      userAgent: 'ua',
    },
    {
      itag: 18,
      kind: 'video',
      container: 'mp4',
      codec: 'avc1',
      bitrateKbps: 500,
      qualityLabel: '360p',
      sizeBytes: 12_000_000,
      client: 'ANDROID',
      url: 'https://rr1.googlevideo.com/v18',
      mimeType: 'video/mp4',
      userAgent: 'ua',
    },
  ];

  assert.equal(pickStreamForFormat(streams, 'mp3')?.itag, 251);
  assert.equal(pickStreamForFormat(streams, 'm4a')?.itag, 140);
  assert.equal(pickStreamForFormat(streams, 'webm')?.itag, 251);
  assert.equal(pickStreamForFormat(streams, 'mp4')?.itag, 18);
  assert.equal(pickStreamForFormat(streams, 'mp3', 140)?.itag, 140);
});

test('parseContentRangeTotal extracts total bytes from valid Content-Range header', () => {
  assert.equal(parseContentRangeTotal('bytes 0-0/3449447'), 3449447);
  assert.equal(parseContentRangeTotal('bytes 0-1048575/5000000'), 5000000);
  assert.equal(parseContentRangeTotal('bytes */*'), null);
  assert.equal(parseContentRangeTotal(null), null);
});

test('createConfinedTempPath stays strictly inside os.tmpdir and strips unsafe extension chars', () => {
  const base = path.resolve(os.tmpdir()) + path.sep;
  const p = createConfinedTempPath('../mp3');
  assert.ok(p.startsWith(base));
  assert.ok(p.endsWith('.mp3'));
});

