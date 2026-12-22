import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserEvents } from '../browser-events.mjs';

function harness(getBody,previewChars) {
  const events=[];
  const browser=new BrowserEvents({emit:event=>events.push(event),getBody,previewChars});
  const send=(name, p={}, session='a', requestId='1') =>
    browser.handle(session,'Network.'+name,{requestId,...p});
  const start=(url,session,requestId) =>
    send('requestWillBeSent',{request:{url,method:'GET'},timestamp:5},session,requestId);
  const headers=(mimeType='application/json',session,requestId) =>
    send('responseReceived',{response:{status:200,mimeType}},session,requestId);
  return {events,browser,send,start,headers};
}

test('browser projections pair each request with a sanitized JSON response',async () => {
  const {events,send}=harness(async (session,id)=>{
    assert.equal(session,'a');
    assert.equal(id,'1');
    return {body:Buffer.from('{"name":"Привет","token":"MUST_HIDE"}').toString('base64'),base64Encoded:true};
  });
  send('requestWillBeSent',{timestamp:9,request:{
    url:'https://demo:MUST_HIDE@demo.test/example?api_key=MUST_HIDE#MUST_HIDE',
    method:'POST',headers:{'Content-Type':'application/json',Cookie:'MUST_HIDE',Authorization:'MUST_HIDE'},
    postData:'{"name":"demo","password":"MUST_HIDE"}'
  }});
  assert.equal(events.length,1);
  assert.equal(events[0].phase,'request');
  assert.equal(events[0].url,'https://demo.test/example');
  assert.equal(events[0].source,'browser');
  assert.equal(JSON.parse(events[0].request.preview).name,'demo');
  send('responseReceived',{response:{status:429,headers:{
    'Content-Type':'application/problem+json; charset=UTF-8','Retry-After':'11','Set-Cookie':'MUST_HIDE'}}});
  send('dataReceived',{dataLength:13,encodedDataLength:8});
  send('dataReceived',{dataLength:42,encodedDataLength:19});
  await send('loadingFinished',{timestamp:9.125,encodedDataLength:130});
  const end=events[1];
  assert.equal(end.phase,'response');
  assert.equal(end.id,events[0].id);
  assert.equal(end.status,429);
  assert.equal(end.response.retryAfterSeconds,11);
  assert.equal(end.response.receivedBytes,55);
  assert.equal(end.response.encodedBytes,130);
  assert.equal(end.durationMs,125);
  assert.equal(JSON.parse(end.response.preview).name,'Привет');
  assert.doesNotMatch(JSON.stringify(events),/MUST_HIDE/);
});

test('redirect emits the previous response before a new request and retains a separate ID',async () => {
  let calls=0;
  const {events,send,start,headers}=harness(async()=>{calls++;return {body:'Hello'};});
  start('https://demo.test/old');
  send('requestWillBeSent',{timestamp:5.1,redirectResponse:{status:302,headers:{Location:'MUST_HIDE'}},
    request:{url:'https://demo.test/new',method:'GET'}});
  headers('text/plain');
  await send('loadingFinished',{timestamp:5.9});
  assert.equal(calls,1);
  assert.deepEqual(events.map(x=>x.phase),['request','response','request','response']);
  assert.deepEqual(events.map(x=>x.status),[0,302,0,200]);
  assert.equal(events[0].id,events[1].id);
  assert.equal(events[2].id,events[3].id);
  assert.notEqual(events[0].id,events[2].id);
  assert.equal(events[3].response.preview,'Hello');
  assert.doesNotMatch(JSON.stringify(events),/MUST_HIDE/);
});

test('HTTP(S) only, same ID in two browser targets and terminal failures',async () => {
  const {events,start,headers,send}=harness(async()=>({body:'<title>Page</title><script>MUST_HIDE</script>'}));
  for(const url of ['data:text/html,demo','ws://example.test/','file:///sample','about:blank']) start(url);
  send('loadingFailed',{errorText:'MUST_HIDE'});
  assert.equal(events.length,0);
  start('http://demo.test/a','a');
  start('http://demo.test/b','b');
  send('loadingFailed',{errorText:'net::ERR_CONNECTION_REFUSED'},'a');
  headers('text/html','b');
  await send('loadingFinished',{},'b');
  send('loadingFailed',{errorText:'MUST_HIDE'},'b');
  assert.equal(events.length,4);
  assert.equal(events[2].phase,'failed');
  assert.equal(events[2].response.error,'net::ERR_CONNECTION_REFUSED');
  assert.equal(events[0].id,events[2].id);
  assert.equal(events[1].id,events[3].id);
  assert.equal(events[3].response.title,'Page');
  assert.doesNotMatch(JSON.stringify(events),/MUST_HIDE/);
});

test('skip unsupported media and oversized payloads, tolerate lost body',async () => {
  let calls=0;
  const {events,start,headers,send}=harness(async()=>{calls++;throw Error('MUST_HIDE');});
  start('https://demo.test/asset');
  headers('image/png');
  await send('loadingFinished');
  assert.equal(events.at(-1).response.bodyUnavailable,'content-type');
  start('https://demo.test/large');
  headers();
  send('dataReceived',{dataLength:524289});
  await send('loadingFinished');
  assert.equal(events.at(-1).response.bodyUnavailable,'size');
  start('https://demo.test/gone');
  headers();
  await send('loadingFinished');
  assert.equal(calls,1);
  assert.equal(events.at(-1).response.bodyUnavailable,'unavailable');
  assert.equal(events.at(-1).response.truncated,true);
  assert.doesNotMatch(JSON.stringify(events),/MUST_HIDE/);
});

test('detach and close discard pending requests and suppress asynchronous late replies',async () => {
  let resolve;
  const {events,start,headers,send,browser}=harness(()=>new Promise(r=>{resolve=r;}));
  start('https://demo.test/a');
  headers();
  const task=send('loadingFinished');
  browser.detach('a');
  resolve({body:'{}'});
  await task;
  start('https://demo.test/b','b');
  browser.close();
  send('loadingFailed',{},'b');
  start('https://demo.test/c');
  assert.equal(events.length,2);
});

test('pending requests have bounded capacity, out-of-order bodies still match the correct request',async () => {
  const {events,start,headers,send}=harness(async(_,id)=>({body:id}));
  for(let i=0;i<1025;i++)start('https://demo.test/'+i,'a',String(i));
  const dropped=events.find(e=>e.phase==='failed');
  assert.equal(dropped.id,events[0].id);
  assert.equal(dropped.response.error,'capacity');
  for(const id of ['1024','1']) {
    headers('text/plain','a',id);
    await send('loadingFinished',{},'a',id);
    assert.equal(events.at(-1).response.preview,id);
  }
});

test('body read capacity is bounded and freed on completion',async()=>{
  const pending=[];
  const {events,start,headers,send}=harness(()=>new Promise(r=>pending.push(r)));
  const jobs=[];
  for(let i=0;i<17;i++) {
    const id=String(i);
    start('http://demo.test/'+id,'a',id);
    headers('text/plain','a',id);
    jobs.push(send('loadingFinished',{},'a',id));
  }
  assert.equal(pending.length,16);
  assert.equal(events.at(-1).response.bodyUnavailable,'capacity');
  for (let i=15;i>=0;i--) pending[i]({body:String(i)});
  await Promise.all(jobs);
  assert.equal(events.at(-1).response.preview,'0');
  start('http://demo.test/last');
  headers('text/plain');
  const task=send('loadingFinished');
  pending.at(-1)({body:'end'});
  await task;
  assert.equal(events.at(-1).response.preview,'end');
});

test('malformed binary text, missing POST data and responses without content',async()=>{
  let reads=0;
  const {events,send,start,headers}=harness(async()=>{reads++;return {body:'/w==',base64Encoded:true};});
  send('requestWillBeSent',{request:{method:'POST',url:'https://demo.test/',hasPostData:true}});
  assert.equal(events[0].request.truncated,true);
  headers('text/plain');
  await send('loadingFinished');
  assert.equal(events.at(-1).response.bodyUnavailable,'unavailable');
  start('https://demo.test/empty');
  send('responseReceived',{response:{status:204,mimeType:'text/plain'}});
  await send('loadingFinished');
  assert.equal(events.at(-1).status,204);
  assert.equal(events.at(-1).response.kind,'empty');
  assert.equal(reads,1);
});
