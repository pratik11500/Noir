import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAudioSearchQueries,
  isSafeArchiveUrl,
  isSafeAudiusApiUrl,
  isSafeDailymotionUrl,
  isSafePublicIp,
  isSafeSaavnMediaUrl,
  isSafeSoundCloudUrl,
  pickDailymotionVariantUrl,
  scoreAudioCandidate,
} from './audioMirrors';

test('buildAudioSearchQueries cleans YouTube boilerplate into sharp song queries', () => {
  const bollywood = buildAudioSearchQueries(
    'Soni Soni Full Song | Holi Song | Mohabbatein | Shah Rukh Khan, Aishwarya Rai',
    'YRF'
  );
  assert.ok(bollywood[0].toLowerCase().includes('soni soni'));
  assert.ok(bollywood[0].toLowerCase().includes('mohabbatein'));

  const english = buildAudioSearchQueries(
    'Daft Punk - Instant Crush (Official Video) ft. Julian Casablancas',
    'Daft Punk'
  );
  assert.ok(english[0].toLowerCase().includes('instant crush'));
});

test('scoreAudioCandidate ranks original studio track far above karaoke and snippets', () => {
  const originalScore = scoreAudioCandidate({
    targetTitle: 'Soni Soni Full Song | Holi Song | Mohabbatein',
    targetArtist: 'YRF',
    targetDurationSec: 551,
    candidateTitle: 'Soni Soni',
    candidateArtist: 'Udit Narayan Mohabbatein',
    candidateDurationSec: 552,
  });

  const karaokeScore = scoreAudioCandidate({
    targetTitle: 'Daft Punk - Instant Crush (Official Video)',
    targetArtist: 'Daft Punk',
    targetDurationSec: 339,
    candidateTitle: 'Instant Crush (By Daft Punk) (Melody Karaoke Version)',
    candidateArtist: 'Karaoke Studio',
    candidateDurationSec: 319,
  });

  const realScScore = scoreAudioCandidate({
    targetTitle: 'Daft Punk - Instant Crush (Official Video)',
    targetArtist: 'Daft Punk',
    targetDurationSec: 339,
    candidateTitle: 'Daft Punk - Instant Crush',
    candidateArtist: 'Daft Punk',
    candidateDurationSec: 330,
  });

  assert.ok(originalScore >= 70, `expected high score for original Soni Soni, got ${originalScore}`);
  assert.ok(realScScore > karaokeScore + 40, `expected real (${realScScore}) >> karaoke (${karaokeScore})`);
  assert.ok(karaokeScore < 38, `expected karaoke (${karaokeScore}) below Saavn threshold`);
});

test('SSRF allowlists restrict all fallback service URLs to trusted HTTPS hosts', () => {
  assert.equal(isSafeSaavnMediaUrl('https://aac.saavncdn.com/104/track_320.mp4'), true);
  assert.equal(isSafeSaavnMediaUrl('http://aac.saavncdn.com/104/track_320.mp4'), false);
  assert.equal(isSafeSaavnMediaUrl('https://169.254.169.254/latest'), false);
  assert.equal(isSafeSaavnMediaUrl('https://saavncdn.com.evil.test/x.mp4'), false);

  assert.equal(isSafeSoundCloudUrl('https://api-v2.soundcloud.com/media/1/stream'), true);
  assert.equal(isSafeSoundCloudUrl('https://cf-hls-media.sndcdn.com/media/chunk.m4s'), true);
  assert.equal(isSafeSoundCloudUrl('https://playback.media-streaming.soundcloud.cloud/a/b'), true);
  assert.equal(isSafeSoundCloudUrl('https://127.0.0.1/stream'), false);
  assert.equal(isSafeSoundCloudUrl('https://sndcdn.com.attacker.org/a'), false);

  assert.equal(isSafeAudiusApiUrl('https://api.audius.co/v1/tracks/abc123/stream'), true);
  assert.equal(isSafeAudiusApiUrl('https://creatornode.audius.co/tracks/1'), true);
  assert.equal(isSafeAudiusApiUrl('http://api.audius.co/v1/tracks/abc123/stream'), false);
  assert.equal(isSafeAudiusApiUrl('https://audius.co.evil.com/x'), false);

  assert.equal(isSafeDailymotionUrl('https://www.dailymotion.com/player/metadata/video/x7yedcy'), true);
  assert.equal(isSafeDailymotionUrl('https://vod3.cf.dmcdn.net/video/123.m3u8'), true);
  assert.equal(isSafeDailymotionUrl('https://dmcdn.net.evil.com/123.m3u8'), false);
  assert.equal(isSafeDailymotionUrl('http://vod3.cf.dmcdn.net/video/123.m3u8'), false);

  assert.equal(isSafeArchiveUrl('https://archive.org/download/item/song.mp3'), true);
  assert.equal(isSafeArchiveUrl('https://ia800100.us.archive.org/12/items/item/song.mp3'), true);
  assert.equal(isSafeArchiveUrl('https://archive.org.evil.net/song.mp3'), false);
});

test('isSafePublicIp blocks loopback, RFC1918, metadata, and IPv6 private ranges', () => {
  assert.equal(isSafePublicIp('1.1.1.1'), true);
  assert.equal(isSafePublicIp('104.18.12.34'), true);
  assert.equal(isSafePublicIp('127.0.0.1'), false);
  assert.equal(isSafePublicIp('10.0.0.1'), false);
  assert.equal(isSafePublicIp('172.16.0.5'), false);
  assert.equal(isSafePublicIp('192.168.1.10'), false);
  assert.equal(isSafePublicIp('169.254.169.254'), false);
  assert.equal(isSafePublicIp('::1'), false);
  assert.equal(isSafePublicIp('fe80::1'), false);
  assert.equal(isSafePublicIp('::ffff:127.0.0.1'), false);
});

test('pickDailymotionVariantUrl picks fast low-bandwidth stream for audio and <=720p stream for video', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=460000,RESOLUTION=512x288',
    'https://vod3.cf.dmcdn.net/sec/288.m3u8#cell=cf3',
    '#EXT-X-STREAM-INF:BANDWIDTH=1800000,RESOLUTION=1280x720',
    'https://vod3.cf.dmcdn.net/sec/720.m3u8#cell=cf3',
    '#EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080',
    'https://vod3.cf.dmcdn.net/sec/1080.m3u8#cell=cf3',
  ].join('\n');

  const audioUrl = pickDailymotionVariantUrl(master, 'https://cdndirector.dailymotion.com/m.m3u8', false);
  const videoUrl = pickDailymotionVariantUrl(master, 'https://cdndirector.dailymotion.com/m.m3u8', true);

  assert.equal(audioUrl, 'https://vod3.cf.dmcdn.net/sec/288.m3u8');
  assert.equal(videoUrl, 'https://vod3.cf.dmcdn.net/sec/720.m3u8');
});
