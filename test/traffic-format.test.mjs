import test from 'node:test';
import assert from 'node:assert/strict';
import { formatTraffic } from '../traffic-format.mjs';

const hidden = 'VALUE-NOT-FOR-OUTPUT';
function format(raw, previewChars) {
  const result = formatTraffic(raw,previewChars);
  assert.ok(!JSON.stringify(result).includes(hidden), 'A synthetic secret was exposed');
  return result;
}

test('browser traffic shows request and response, omits credentials, query and private headers', () => {
  const raw = {
    source:'browser', method:'post', status:'429', durationMs:32,
    url:'https://test:' + hidden + '@example.test:9443/orders?foo=' + hidden + '#'+hidden,
    requestHeaders:['POST /orders?foo='+hidden+' HTTP/1.1','Cookie: '+hidden,'Content-Type: application/json'],
    responseHeaders:[['Content-Type','application/problem+json; charset=UTF-8'],['Set-Cookie',hidden],
      {name:'Retry-After',value:'3'},{key:'Content-Length',value:125}],
    requestBody:JSON.stringify({order:27, client_secret:hidden, nested:[{apiKey:hidden, qty:3}]}),
    body:JSON.stringify({error:'slow down',token:hidden,ok:false}), raw: hidden,
  };
  const event = format(raw);
  assert.equal(event.url,'https://example.test:9443/orders');
  assert.equal(event.source,'browser');
  assert.equal(event.method,'POST');
  assert.equal(event.durationMs,32);
  assert.equal(event.status,429);
  assert.equal(event.request.kind,'json');
  assert.deepEqual(event.request.headers,{'content-type':'application/json'});
  assert.equal(JSON.parse(event.request.preview).nested[0].qty,3);
  assert.equal(event.response.retryAfterSeconds,3);
  assert.equal(event.response.headers['content-length'],'125');
  assert.equal(event.response.ok,false);
  assert.equal(JSON.parse(event.response.preview).error,'slow down');
  assert.ok(event.response.hint);
  assert.ok(event.response.json.hasErrors);
  assert.deepEqual(event.response.json.keys,['error','token','ok']);
});

test('BAS HTTP client supports multiline and map headers, hides forms and HTML fields', () => {
  const event = format({source:'client',url:'https://example.test/auth/'+hidden,
    requestHeaders:{'X-API-Key':hidden,'Content-Type':'application/x-www-form-urlencoded'},
    responseHeaders:'HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nSet-Cookie: '+hidden,
    requestBody:'password='+hidden+'&product=123', status:200, method:'POST',
    body:'<html><title>Статус</title><textarea>'+hidden+'</textarea><script>'+hidden+'</script></html>'});
  assert.equal(event.request.kind,'form');
  assert.equal(event.request.preview,'');
  assert.equal(event.response.title,'Статус');
  assert.equal(event.response.kind,'html');
  const html = format({status:200,body:'<html><body><p>Success</p><form>hidden '+hidden+'</form></body></html>',
    finalUrl:'https://demo.test/redirect?key='+hidden});
  assert.equal(html.response.preview,'Success');
  assert.equal(html.finalUrl,'https://demo.test/redirect');
  assert.equal(event.response.ok,true);
});

test('multipart, binary, incomplete JSON and absent body do not disclose raw values', () => {
  const cases = [
    ['multipart/form-data; boundary='+hidden,'--boundary\r\nContent-Disposition: form-data;\r\n'+hidden,'form'],
    ['image/gif',hidden,'binary'],
    ['application/json','{"p":"'+hidden,'json'],
    ['text/plain','pwd='+hidden,'form'],
  ];
  for (const [type,body,kind] of cases) {
    const report = format({requestHeaders:{'Content-Type':type},requestBody:body,requestLength:900,
      requestTruncated:true,responseHeaders:{'Content-Type':type},body,fullLength:1100,truncated:true});
    assert.equal(report.request.bodyChars,900);
    assert.equal(report.response.bodyChars,1100);
    for (const part of [report.request,report.response]) {
      assert.equal(part.truncated,true);
      assert.equal(part.kind,kind);
      assert.equal(part.preview,'');
    }
  }
  assert.equal(format({status:204}).response.kind,'empty');
});

test('names, nested data, explicit errors and paths are scrubbed before any cropping', () => {
  const report = format({
    url:'https://example.test/orders/%3Fq%3D'+hidden, status:0,
    error:'Connection failed at https://example.test/path?param='+hidden,
    requestBody:JSON.stringify({items:[['Cookie',hidden],{name:'Authorization',value:hidden},
      {field:'password',value:hidden}], '%74oken':hidden, field:'Bearer '+hidden,
      secretKey:hidden, pass_word:hidden, notes:'ok'}),
    body:JSON.stringify({result:'ok',payload:JSON.stringify({key:hidden}),email:hidden, api_key:hidden,
      csrf_token:hidden, description:'relative-url?param='+hidden, note:'accessToken = '+hidden}),
  });
  assert.equal(JSON.parse(report.request.preview).notes,'ok');
  assert.equal(JSON.parse(report.response.preview).result,'ok');
  assert.match(report.response.error,/Connection failed/);
  assert.equal(report.response.status,0);
  assert.ok(report.response.hint);
  const sliced=format({body:'Bearer '+hidden},9);
  assert.doesNotMatch(sliced.response.preview,/VA/);
});

test('large and deep inputs keep bounded previews, JSON shape and original array length', () => {
  const body = JSON.stringify(Array.from({length:4000},(_,i)=>({n:i})));
  const report = format({body,requestBody:'['.repeat(5000)+JSON.stringify(hidden)+']'.repeat(5000)},0);
  assert.equal(report.request.json.type,'array');
  assert.deepEqual(report.response.json.itemKeys,['n']);
  assert.equal(report.response.json.length,4000);
  assert.equal(report.response.preview,'');
  assert.equal(report.response.truncated,true);
  assert.equal(format({body:'x '.repeat(40000)},50000).response.preview.length,8000);
  assert.equal(format({body:'Привет'},2).response.preview,'Пр');
});
