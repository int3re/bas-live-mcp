import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeBridge } from '../runtime-sanitize.mjs';
import { formatTraffic } from '../traffic-format.mjs';

const source = sanitizeBridge.toString();
// Exercise the exact function text copied into the worker with no surrounding module scope.
const sanitize = Function('"use strict";return (' + source + ');')();
const sentinel = 'MASK_THIS';
const common = {
  id:'client-1203456789012-13', time:1203456789012, method:'POST', clientIndex:3,
  url:'http://name:MASK_THIS@localhost:8456/api/demo?q=MASK_THIS#MASK_THIS',
  phase:'response', status:200, durationMs:20,
};
function event(raw) {
  const record=Object.freeze({...common,...raw});
  const safe=sanitize(record);
  assert.notEqual(safe,record);
  assert.ok(!JSON.stringify(safe).includes(sentinel),'Synthetic secrets must not reach transport');
  return safe;
}

test('worker function is standalone ES5 text free of BAS preprocessor markers',()=>{
  assert.doesNotMatch(source,/\[\[|\]\]|\{\{|\}\}|\)\s*!|=>|\b(?:async|await|const|let|import|require|export)\b/);
  assert.deepEqual(event({body:'ok'}),sanitizeBridge({...common,body:'ok'}));
});

test('preserves useful JSON and request identity before the second masking pass',()=>{
  const requestBody=JSON.stringify({value:42,token:sentinel});
  const req=event({phase:'request',requestBody,body:sentinel,raw:sentinel,
    requestHeaders:{'content-type':'application/json','Authorization':'Bearer '+sentinel,'Cookie':sentinel}});
  const body=JSON.stringify({message:'Проверка',secret:sentinel});
  const res=event({body,requestBody:sentinel,
    finalUrl:'https://[::1]:1000/ok?q='+sentinel,
    responseHeaders:{'Content-Type':'application/json; charset=utf-8; extra='+sentinel,
      'Content-Length':'124','Set-Cookie':sentinel,'X-Custom':sentinel,'Retry-After':'4'}});
  assert.equal(req.method,'POST');
  assert.equal(req.clientIndex,3);
  assert.equal(req.id,res.id);
  assert.equal(req.id,common.id);
  assert.equal(req.url,'http://localhost:8456/api/demo');
  assert.equal(res.finalUrl,'https://[::1]:1000/ok');
  assert.equal(req.requestLength,requestBody.length);
  assert.equal(res.fullLength,body.length);
  assert.equal(res.truncated,false);
  assert.deepEqual(res.responseHeaders,{'content-type':'application/json','content-length':'124','retry-after':'4'});
  assert.deepEqual(JSON.parse(req.requestBody),{value:42,token:'[redacted]'});
  assert.deepEqual(JSON.parse(res.body),{message:'Проверка',secret:'[redacted]'});
  assert.equal(JSON.parse(formatTraffic(req).request.preview).value,42);
  assert.equal(JSON.parse(formatTraffic(res).response.preview).message,'Проверка');
});

test('no forwarding of raw errors, paths with credentials, unknown headers or malformed input',()=>{
  const safe=event({
    phase:'failed',status:-1, method:sentinel, id:sentinel, clientIndex:sentinel,time:sentinel,
    url:'https://host.test/password/'+sentinel+'/%3Fquery%3D'+sentinel,
    responseHeaders:{'Content-Type':'application/'+sentinel,'Retry-After':sentinel,
      'Content-Length':'42\r\n'+sentinel,'Authorization':sentinel},
    error:'Error with arbitrary message '+sentinel,body:sentinel,
  });
  assert.equal(safe.status,0);
  assert.equal(safe.error,'BAS HTTP client error');
  assert.equal(safe.responseHeaders['content-type'],'application/octet-stream');
  assert.equal(safe.body,'');
  assert.equal(safe.truncated,true);
  assert.ok(event({url:'https://abc.test/'+('abc/'.repeat(500))}).url.length<=512);
});

test('forms, HTML, binary, invalid or partial JSON and large bodies retain sizes only',()=>{
  for (const [type,body,partial] of [
    ['multipart/form-data; boundary=example','--example\r\n'+sentinel,false],
    ['application/x-www-form-urlencoded','username='+sentinel,false],
    ['image/gif',sentinel,false],
    ['text/html','<form>'+sentinel+'</form>',false],
    ['application/json','{"value":"'+sentinel,false],
    ['application/json',JSON.stringify({value:sentinel}),true],
    ['application/json',JSON.stringify({value:'x'.repeat(8000)+sentinel}),false],
  ]) {
    const request=event({phase:'request',requestHeaders:{'content-type':type},
      requestBody:body,requestTruncated:partial});
    const response=event({body,responseHeaders:{'Content-Type':type},truncated:partial});
    assert.equal(request.requestLength,body.length);
    assert.equal(response.fullLength,body.length);
    assert.equal(request.requestBody,'');
    assert.equal(response.body,'');
    assert.equal(request.requestTruncated,true);
    assert.equal(response.truncated,true);
  }
});

test('deep, named and dynamic fields are sanitized before local serialization',()=>{
  const body = JSON.stringify({userName:sentinel, details:[{field:'Password',value:sentinel},
    ['Authorization',sentinel],{'%74oken':sentinel},{request:'Bearer '+sentinel}],
    docs:'https://example.test/?q='+sentinel,clientSecret:sentinel,ok:true},null,2);
  const result=event({body});
  assert.equal(result.fullLength,body.length);
  assert.equal(JSON.parse(formatTraffic(result).response.preview).ok,true);
  assert.equal(event({body:'['.repeat(15)+'42'+']'.repeat(15)}).truncated,true);
  assert.equal(event({body:'Привет мир'}).body,'Привет мир');
  assert.equal(event({body:sentinel}).truncated,true);
  assert.equal(event({body:'Cookie: sid='+sentinel}).truncated,true);
});
