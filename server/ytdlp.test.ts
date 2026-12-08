import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildYtDlpArgs,
  classifyYtDlpError,
  decodeYtCookies,
  getPlatformYtDlpAsset,
  isAllowedGitHubReleaseUrl,
} from './ytdlp.ts';

test('getPlatformYtDlpAsset maps common platforms and architectures', () => {
  assert.deepEqual(getPlatformYtDlpAsset('linux', 'x64'), {
    assetName: 'yt-dlp_linux',
    localName: 'yt-dlp_linux',
  });
  assert.deepEqual(getPlatformYtDlpAsset('linux', 'arm64'), {
    assetName: 'yt-dlp_linux_aarch64',
    localName: 'yt-dlp_linux_aarch64',
  });
  assert.deepEqual(getPlatformYtDlpAsset('darwin', 'arm64'), {
    assetName: 'yt-dlp_macos',
    localName: 'yt-dlp_macos',
  });
  assert.deepEqual(getPlatformYtDlpAsset('win32', 'x64'), {
    assetName: 'yt-dlp.exe',
    localName: 'yt-dlp.exe',
  });
});

test('isAllowedGitHubReleaseUrl enforces HTTPS official GitHub release hosts', () => {
  assert.equal(
    isAllowedGitHubReleaseUrl('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux'),
    true
  );
  assert.equal(
    isAllowedGitHubReleaseUrl('https://objects.githubusercontent.com/github-production-release-asset/1234'),
    true
  );
  assert.equal(
    isAllowedGitHubReleaseUrl('https://release-assets.githubusercontent.com/some/path'),
    true
  );
  assert.equal(
    isAllowedGitHubReleaseUrl('http://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux'),
    false
  );
  assert.equal(isAllowedGitHubReleaseUrl('https://evil.example.com/yt-dlp_linux'), false);
  assert.equal(isAllowedGitHubReleaseUrl('https://127.0.0.1/yt-dlp_linux'), false);
  assert.equal(isAllowedGitHubReleaseUrl('https://user:pass@github.com/yt-dlp'), false);
});

test('decodeYtCookies parses raw multiline, escaped single-line, and base64 Netscape cookies', () => {
  const sampleNetscape = [
    '# Netscape HTTP Cookie File',
    '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSAPISID\tabc123xyz',
    '.youtube.com\tTRUE\t/\tTRUE\t1893456000\tSID\tdef456uvw',
  ].join('\n');

  assert.equal(decodeYtCookies(undefined), null);
  assert.equal(decodeYtCookies(''), null);
  assert.equal(decodeYtCookies('MY_YT_COOKIES'), null);
  assert.equal(decodeYtCookies('not-a-cookie-file'), null);

  const rawDecoded = decodeYtCookies(sampleNetscape);
  assert.ok(rawDecoded && rawDecoded.includes('SAPISID\tabc123xyz'));

  const escapedSingleLine = sampleNetscape.replace(/\n/g, '\\n');
  const escapedDecoded = decodeYtCookies(escapedSingleLine);
  assert.ok(escapedDecoded && escapedDecoded.includes('\n.youtube.com\tTRUE'));

  const base64Encoded = Buffer.from(sampleNetscape, 'utf8').toString('base64');
  const base64Decoded = decodeYtCookies(base64Encoded);
  assert.ok(base64Decoded && base64Decoded.includes('SID\tdef456uvw'));
});

test('buildYtDlpArgs constructs safe option arrays and blocks invalid video IDs', () => {
  const mp3Args = buildYtDlpArgs({
    videoId: 'dQw4w9WgXcQ',
    format: 'mp3',
    outputTemplate: '/tmp/noirwave-ytdlp-test.%(ext)s',
    cookiePath: '/tmp/noirwave-cookies-test.txt',
    nodeExecPath: '/usr/bin/node',
  });

  assert.equal(mp3Args[mp3Args.length - 2], '--');
  assert.equal(mp3Args[mp3Args.length - 1], 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.ok(mp3Args.includes('--js-runtimes'));
  assert.ok(mp3Args.includes('node:/usr/bin/node'));
  assert.ok(mp3Args.includes('--cookies'));
  assert.ok(mp3Args.includes('/tmp/noirwave-cookies-test.txt'));
  assert.ok(!mp3Args.includes('--merge-output-format'));

  const mp4Args = buildYtDlpArgs({
    videoId: '4NRXx6U8ABQ',
    format: 'mp4',
    outputTemplate: '/tmp/noirwave-ytdlp-test.%(ext)s',
    cookiePath: null,
  });
  assert.ok(mp4Args.includes('--merge-output-format'));
  assert.ok(mp4Args.includes('mp4'));
  assert.ok(!mp4Args.includes('--cookies'));

  assert.throws(() =>
    buildYtDlpArgs({
      videoId: '--exec=id',
      format: 'mp3',
      outputTemplate: '/tmp/x.%(ext)s',
    })
  );
});

test('classifyYtDlpError produces clean user-facing reasons and strips temp paths', () => {
  assert.equal(
    classifyYtDlpError("ERROR: [youtube] OpLD97fG9Hw: Sign in to confirm you're not a bot.", false),
    'Bot-gated on server (add YT_COOKIES)'
  );
  assert.equal(
    classifyYtDlpError("ERROR: [youtube] OpLD97fG9Hw: Sign in to confirm you're not a bot.", true),
    'YouTube rejected cookies (refresh YT_COOKIES)'
  );
  assert.equal(classifyYtDlpError('ERROR: Video unavailable', false), 'Video unavailable on YouTube');
  assert.equal(classifyYtDlpError('socket timed out', false), 'Timed out on YouTube');
  assert.equal(classifyYtDlpError('File is larger than max-filesize', false), 'Exceeds 120 MB size limit');

  const sanitized = classifyYtDlpError('ERROR: Failed writing /tmp/noirwave-cookies-secret.txt', true);
  assert.ok(!sanitized.includes('noirwave-cookies-secret.txt'));
});
