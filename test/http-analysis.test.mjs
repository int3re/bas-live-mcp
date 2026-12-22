import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeHttp } from '../http-analysis.mjs';

test('JSON object, HTTP error and allowlisted response metadata', () => {
  const report = analyzeHttp({
    status: '429', url: 'https://user:DO-NOT-RETURN@api.example.test:8080/v1?a=DO-NOT-RETURN#fragment',
    headers: {
      'Content-Type': 'Application/Problem+JSON; charset=utf-8; secret=DO-NOT-RETURN',
      'Retry-After': '11', 'Set-Cookie': 'sid=DO-NOT-RETURN', 'X-Api-Key': 'DO-NOT-RETURN',
    },
    body: JSON.stringify({
      error: 'slow down', access_token: 'DO-NOT-RETURN',
      nested: [{ apiKey: 'DO-NOT-RETURN', n: 7 }, { password: 'DO-NOT-RETURN' }],
      sessionId: { field: 'DO-NOT-RETURN' },
    }),
  });
  assert.equal(report.status, 429);
  assert.equal(report.ok, false);
  assert.equal(report.kind, 'json');
  assert.equal(report.url, 'https://api.example.test:8080/v1');
  assert.deepEqual(report.headers, { 'content-type': 'application/problem+json; charset=utf-8', 'retry-after': '11' });
  assert.equal(report.retryAfterSeconds, 11);
  assert.equal(report.json.hasErrors, true);
  assert.deepEqual(report.json.keys, ['error', 'access_token', 'nested', 'sessionId']);
  assert.equal(JSON.parse(report.preview).nested[0].n, 7);
  assert.match(report.hint, /Retry-After/);
  assert.doesNotMatch(JSON.stringify(report), /DO-NOT-RETURN|fragment/);
});

test('JSON shape is available even when previews are disabled', () => {
  const report = analyzeHttp({ status: 200, body: '[{"id":42,"name":"Alice"},null]' }, { previewChars: 0 });
  assert.deepEqual(report.json, { type: 'array', length: 2, itemType: 'object', itemKeys: ['id', 'name'] });
  assert.equal(report.ok, true);
  assert.equal(report.preview, '');
  assert.equal(report.truncated, true);
  assert.equal(analyzeHttp({ status: 200, body: '{"success":false}' }).json.hasErrors, true);
});

test('JSON failures are reported without raw data from the parse exception', () => {
  for (const truncated of [true, false]) {
    const report = analyzeHttp({ status: 200, body: '{"password":"DO-NOT-RETURN', truncated });
    assert.equal(report.kind, 'json');
    assert.ok(report.parseError);
    assert.equal(report.truncated, truncated);
    assert.doesNotMatch(JSON.stringify(report), /DO-NOT-RETURN/);
  }
});

test('HTML sent instead of JSON preserves the title but drops attributes, scripts and comments', () => {
  const report = analyzeHttp({
    status: 503,
    headers: 'Content-Type: application/json\r\nRetry-After: Fri, 01 Jan 2021 00:00:00 GMT',
    body: '<!doctype html><title>Статус &amp; время</title><script>DO-NOT-RETURN</script>'
      + '<div data-key="DO-NOT-RETURN">Техработы</div><!--DO-NOT-RETURN-->',
  });
  assert.equal(report.kind, 'html');
  assert.equal(report.title, 'Статус & время');
  assert.equal(report.retryAfterSeconds, 0);
  assert.match(report.preview, /Техработы/);
  assert.ok(report.parseError);
  assert.doesNotMatch(JSON.stringify(report), /DO-NOT-RETURN/);
});

test('network failures and plain text mask common credentials before applying preview length', () => {
  const report = analyzeHttp({
    status: -1,
    url: 'https://host.test/sessions/DO-NOT-RETURN/action?foo=DO-NOT-RETURN',
    error: 'Error: password=DO-NOT-RETURN at https://user:DO-NOT-RETURN@host.test/?foo=DO-NOT-RETURN',
    body: 'Bearer DO-NOT-RETURN\napi_key="DO-NOT-RETURN and more"\nCookie: sid=DO-NOT-RETURN; x=DO-NOT-RETURN'
      + '\n/relative?key=DO-NOT-RETURN\nrefreshToken=DO-NOT-RETURN\nBasic DO-NOT-RETURN',
  });
  assert.equal(report.status, 0);
  assert.equal(report.kind, 'text');
  assert.equal(report.ok, false);
  assert.ok(report.error);
  assert.doesNotMatch(JSON.stringify(report), /DO-NOT-RETURN|and more/);
  assert.equal(analyzeHttp({ status: 200, body: 'token=DO-NOT-RETURN' }, { previewChars: 9 }).preview, 'token=[re');
});

test('binary, empty responses, and a response already truncated by BAS', () => {
  assert.equal(analyzeHttp({ status: 204 }).kind, 'empty');
  const binary = analyzeHttp({ status: 200, headers: { 'Content-Type': 'image/png' }, body: 'abc' });
  assert.equal(binary.preview, '');
  assert.equal(binary.kind, 'binary');
  const partial = analyzeHttp({ status: 200, body: 'First part', truncated: true });
  assert.equal(partial.preview, 'First part');
  assert.equal(partial.truncated, true);
});

test('a plain text message prefixed with a log level is not a JSON array', () => {
  const report = analyzeHttp({ status: 500, body: '[ERROR] maintenance' });
  assert.equal(report.kind, 'text');
  assert.equal(report.preview, '[ERROR] maintenance');
});

test('deep JSON and long bodies are bounded', () => {
  const body = '['.repeat(5000) + '42' + ']'.repeat(5000);
  const nested = analyzeHttp({ status: 200, body });
  assert.equal(nested.truncated, true);
  assert.ok(nested.preview.length < 50);
  const long = analyzeHttp({ status: 200, body: '/'.repeat(600000) }, { previewChars: 20000 });
  assert.equal(long.preview.length, 8000);
  assert.equal(long.bodyChars, 600000);
  assert.equal(long.truncated, true);
});
