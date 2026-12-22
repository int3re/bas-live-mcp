import test from 'node:test';
import assert from 'node:assert/strict';
import { targetSummaries, observeWorker } from '../traffic-browser.mjs';
import { BrowserEvents } from '../browser-events.mjs';

const page={targetId:'tab-1',type:'page',title:'PRIVATE',url:'https://demo:PRIVATE@demo.test/page?q=PRIVATE#PRIVATE'};
const frame={targetId:'frame-1',type:'iframe',url:'https://demo.test/frame'};
const worker={targetId:'worker-1',type:'worker',url:'blob:PRIVATE'};

test('target summaries keep only safe URLs and unambiguous owning page ids',()=>{
  const targets=targetSummaries([
    {...worker,parentId:frame.targetId},{...frame,parentFrameId:page.targetId},page,
    {targetId:'unrelated',type:'service_worker',url:page.url},
    {targetId:'popup',type:'page',openerId:page.targetId,url:'about:blank'},
    {targetId:'internal',type:'page',url:'chrome://PRIVATE'},
    {targetId:'debugger',type:'browser',url:'ws://PRIVATE'},
    {targetId:'cycle',type:'worker',parentId:'cycle',url:'data:PRIVATE'},
    {targetId:'local',type:'page',url:'file:///PRIVATE'}
  ]);
  assert.deepEqual(targets.map(t=>t.pageId),['tab-1','tab-1','tab-1',null,'popup',null,'local']);
  assert.deepEqual(targets[2],{targetId:'tab-1',pageId:'tab-1',type:'page',url:'https://demo.test/page'});
  assert.doesNotMatch(JSON.stringify(targets),/PRIVATE|title|ws:\/\//);
});

test('redirect snapshots and failures retain their target, resource and cache attributes',()=>{
  const events=[];
  const browser=new BrowserEvents({emit:event=>events.push(event)});
  const [target]=targetSummaries([{...worker,parentId:page.targetId},page]);
  function send(name,params={}) {
    browser.handle('s','Network.'+name,{requestId:'r',...params},target);
  }
  const request={url:'https://example.test/x',method:'GET'};
  send('requestWillBeSent',{request,type:'Fetch'});
  send('requestServedFromCache');
  send('requestWillBeSent',{request,type:'Fetch',redirectResponse:{status:302,fromDiskCache:false,fromServiceWorker:false}});
  send('loadingFailed',{type:'XHR'});
  send('requestWillBeSent',{request});
  send('responseReceived',{type:'Image',response:{status:200,fromDiskCache:false,fromServiceWorker:true}});
  send('loadingFinished');
  assert.deepEqual(events.map(e=>e.phase),['request','response','request','failed','request','response']);
  assert.deepEqual(events.map(e=>e.resourceType),['Fetch','Fetch','Fetch','XHR','Other','Image']);
  assert.deepEqual(events.map(e=>e.fromCache),[undefined,true,undefined,undefined,undefined,false]);
  assert.deepEqual(events.map(e=>e.fromServiceWorker),[undefined,false,undefined,undefined,undefined,true]);
  for (const event of events) {
    assert.equal(event.pageId,page.targetId);
    assert.equal(event.targetId,worker.targetId);
    assert.equal(event.targetType,worker.type);
    assert.equal(event.url,request.url);
  }
  browser.close();
});

test('late first tab, nested worker linkage, resource projections and detach with in-memory protocol',async t=>{
  const savedFetch=globalThis.fetch, savedSocket=globalThis.WebSocket;
  t.after(()=>{ globalThis.fetch=savedFetch; globalThis.WebSocket=savedSocket; });
  const events=[], calls=[];
  let socket;
  let tree={frame:{url:page.url},resources:[
    {url:'https://demo.test/a.js?PRIVATE',type:'Script',contentSize:0,failed:false},
    {url:'file:///PRIVATE',type:'Image'},{url:'data:PRIVATE',type:'Image'},
  ],childFrames:[{frame,resources:[{url:'https://demo.test/b',type:'PRIVATE',canceled:true}]}]};
  globalThis.fetch=async ()=>({ok:true,json:async ()=>({webSocketDebuggerUrl:'ws://127.0.0.1:33333/devtools/browser/'+'a'.repeat(32)})});
  globalThis.WebSocket=class extends EventTarget {
    static OPEN=1;
    readyState=1;
    constructor() {
      super();
      socket=this;
      queueMicrotask(()=>this.dispatchEvent(new Event('open')));
    }
    receive(message) {
      this.dispatchEvent(Object.assign(new Event('message'),{data:JSON.stringify(message)}));
    }
    send(input) {
      const {id,method,sessionId}=JSON.parse(input);
      calls.push({method,sessionId});
      const result=method==='Page.getResourceTree' ? {frameTree:tree} : {};
      queueMicrotask(()=>this.receive({id,result}));
      if (method==='Target.setAutoAttach' && !sessionId)
        setTimeout(()=>this.receive({method:'Target.attachedToTarget',params:{sessionId:'P',targetInfo:page}}),10);
    }
    close() { this.readyState=3; }
  };
  const observer=await observeWorker(33333,{emit:e=>events.push(e),onClose:()=>{}});
  t.after(()=>observer.close());
  assert.deepEqual(observer.stats(),{targets:1,errors:0,attachedTargets:targetSummaries([page])});
  socket.receive({method:'Target.attachedToTarget',sessionId:'P',params:{sessionId:'W',targetInfo:worker}});
  socket.receive({method:'Network.requestWillBeSent',sessionId:'W',params:{requestId:'1',request:{url:page.url,method:'GET'}}});
  assert.equal(events[0].targetId,worker.targetId);
  assert.equal(events[0].pageId,page.targetId);
  socket.receive({method:'Target.targetInfoChanged',params:{targetInfo:{...page,url:'https://demo.test/next?PRIVATE'}}});
  assert.equal(observer.stats().attachedTargets[0].url,'https://demo.test/next');
  await assert.rejects(observer.resources(worker.targetId),/не подключена/);
  await assert.rejects(observer.resources('P'),/не подключена/);
  assert.deepEqual(await observer.resources(page.targetId),[
    {url:'https://demo.test/page',resourceType:'Document'},
    {url:'https://demo.test/a.js',resourceType:'Script',bytes:0,failed:false},
    {url:'https://demo.test/frame',resourceType:'Document'},
    {url:'https://demo.test/b',resourceType:'Other',failed:true}
  ]);
  assert.deepEqual(calls.filter(c=>c.method==='Page.getResourceTree'),[{method:'Page.getResourceTree',sessionId:'P'}]);
  tree={frame:{url:'about:blank'},resources:Array(2020).fill({url:page.url,type:'Image'})};
  assert.equal((await observer.resources(page.targetId)).length,2000);
  socket.receive({method:'Target.detachedFromTarget',params:{sessionId:'P'}});
  assert.equal(observer.stats().attachedTargets[0].pageId,null);
  await assert.rejects(observer.resources(page.targetId),/не подключена/);
  observer.close();
  assert.equal(observer.stats().targets,0);
});
