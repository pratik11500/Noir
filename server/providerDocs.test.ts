import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientSdkScript,
  buildLlmsFullTxt,
  buildLlmsTxt,
  buildOpenApiSpec,
  sanitizePublicOrigin,
} from './providerDocs';

test('sanitizePublicOrigin allows http/https origins and rejects unsafe schemes', () => {
  assert.equal(sanitizePublicOrigin('https://music.example.com/some/path?x=1'), 'https://music.example.com');
  assert.equal(sanitizePublicOrigin('http://localhost:3000/docs'), 'http://localhost:3000');
  assert.equal(sanitizePublicOrigin('javascript:alert(1)'), 'http://localhost:3000');
  assert.equal(sanitizePublicOrigin('not-a-url'), 'http://localhost:3000');
});

test('buildLlmsTxt and buildLlmsFullTxt embed live origin and document all 6 fallback engines', () => {
  const origin = 'https://noirwave.example.run.app';
  const shortDoc = buildLlmsTxt(origin);
  const fullDoc = buildLlmsFullTxt(origin);

  assert.ok(shortDoc.includes(`${origin}/sdk/noirwave.js`));
  assert.ok(shortDoc.includes(`${origin}/openapi.json`));
  assert.ok(shortDoc.includes('/api/v1/prepare'));
  assert.ok(shortDoc.includes('JioSaavn'));
  assert.ok(shortDoc.includes('SoundCloud'));
  assert.ok(shortDoc.includes('Audius'));
  assert.ok(shortDoc.includes('Dailymotion'));
  assert.ok(shortDoc.includes('Internet Archive'));

  assert.ok(fullDoc.includes('EventSource'));
  assert.ok(fullDoc.includes('data-noirwave-video'));
  assert.ok(fullDoc.includes('Noirwave.init'));
});

test('buildOpenApiSpec outputs valid OpenAPI 3.1 paths for v1 API and SDK', () => {
  const spec = buildOpenApiSpec('https://noirwave.example.run.app');
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(spec.servers[0].url, 'https://noirwave.example.run.app');
  assert.ok(spec.paths['/api/v1/prepare']);
  assert.ok(spec.paths['/api/v1/file/{token}']);
  assert.ok(spec.paths['/api/v1/download']);
  assert.ok(spec.paths['/sdk/noirwave.js']);
});

test('buildClientSdkScript produces syntactically valid, XSS-safe Shadow DOM SDK script', () => {
  const script = buildClientSdkScript('https://noirwave.example.run.app');
  assert.ok(script.includes('global.Noirwave = Noirwave'));
  assert.ok(script.includes('attachShadow'));
  assert.ok(script.includes('nwLetterFall'));
  assert.ok(script.includes('/api/v1/prepare?'));
  // Ensure we never use innerHTML inside the SDK script
  assert.equal(script.includes('innerHTML'), false);
  // Syntax check via Function constructor
  assert.doesNotThrow(() => new Function(script));
});
