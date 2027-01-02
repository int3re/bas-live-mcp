import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserPages,maskResponse,maskMarkup} from '../browser-output.mjs';
import {inspectTab,browserTabs,readBrowser} from '../browser-reader.mjs';
import {captureImage} from '../browser-image.mjs';
import {BrowserEvents} from '../browser-events.mjs';

const page={targetId:'P1',url:'https://demo.test/path?key=private',type:'page'};
const frame={id:'F1',url:page.url,loaderId:'L1'};
const tab={project:'D:/demo.xml',pageId:'P1'};

test('tab identity is mandatory with multiple pages, even with identical URLs',()=>{
  const targets=[page,{...page,targetId:'P2'}];
  assert.throws(()=>browserTabs(targets),/pageId/);
  assert.throws(()=>browserTabs(targets,'unrelated'));
  assert.equal(browserTabs(targets,'P2').page.pageId,'P2');
  const menu=browserTabs(targets,undefined,true);
  assert.equal(menu.tabs.length,2);
  assert.ok(!JSON.stringify(menu).includes('private'));
});

test('continued reads keep the masked instant and cannot cross tabs, workers or tools',()=>{
  const pages=new BrowserPages();
  const input={...tab,limit:2,worker:'test'};
  const parts=[];
  let r=pages.read('body',input,{content:'A🚀B'});
  const args={...input,captureId:r.captureId,offset:r.nextOffset};
  assert.equal(r.content,'A');
  assert.throws(()=>pages.read('html',args));
  assert.throws(()=>pages.read('body',{...args,worker:'other'}));
  assert.throws(()=>pages.read('body',{...args,pageId:'P2'}));
  for (;;) {
    parts.push(r.content);
    if (r.nextOffset===null) break;
    r=pages.read('body',{...args,offset:r.nextOffset});
  }
  assert.deepEqual(parts,['A','🚀','B']);
  const list=pages.read('dom',{...tab,limit:1},{rows:[{index:0},{index:1}]});
  assert.equal(pages.read('dom',{...tab,captureId:list.captureId,offset:1}).rows[0].index,1);
});

test('mask forms, scripts and nested response fields before splitting',()=>{
  const page=maskMarkup('<input value="private"><script>private</script><div data-token="private">ok</div>');
  assert.ok(page.includes('ok') && !page.includes('private'));
  const json=JSON.parse(maskResponse('{"ok":true,"nested":[{"password":"private"}]}','application/json'));
  assert.deepEqual(json,{ok:true,nested:[{password:'[redacted]'}]});
});

test('worker calls never fall through to a Record tab',async()=>{
  await assert.rejects(readBrowser('body',null,{...tab,mode:'runtime',thread:1},{}),/worker/);
  await assert.rejects(readBrowser('body',null,{...tab,mode:'record',worker:'test'},{}),/runtime/);
});

test('isolated reader accepts selector as data, closes on navigation and never runs actions',async()=>{
  for (const navigate of [true,false]) {
    let reads=0,closed=false;
    const selector='[title="foo"]';
    const connect=async()=>({
      close(){closed=true;},
      async call(method,params,sid) {
        switch(method) {
          case 'Target.getTargets':return {targetInfos:[page]};
          case 'Target.attachToTarget':return {sessionId:'S1'};
          case 'Page.getFrameTree':return {frameTree:{frame:navigate && reads++?{...frame,loaderId:'L2'}:frame}};
          case 'Page.createIsolatedWorld':return {executionContextId:31};
          case 'Runtime.callFunctionOn':
            assert.equal(sid,'S1');
            assert.equal(params.executionContextId,31);
            assert.equal(params.arguments[0].value.selector,selector);
            assert.ok(!params.functionDeclaration.includes(selector));
            return {result:{value:{content:'<main>Current</main>'}}};
          default:throw Error('unexpected command');
        }
      }
    });
    const read=inspectTab('body',{...tab,selector},'test',undefined,connect);
    if (navigate) await assert.rejects(read,/изменил/);
    else assert.equal((await read).content,'<main>Current</main>');
    assert.ok(closed);
  }
});

test('only return masked pixels, including fields that moved during capture',async()=>{
  let x=0;
  const layout=async()=>({dpr:1,masks:[{x:x+=30,y:0,width:20,height:10}]});
  const call=async(method,params)=>{
    if (method==='Page.getLayoutMetrics') return {cssVisualViewport:{scale:1},
      cssContentSize:{x:0,y:0,width:120,height:200}};
    assert.equal(method,'Page.captureScreenshot');
    assert.ok(params.captureBeyondViewport);
    return {data:'raw'};
  };
  const result=await captureImage({fullPage:true,format:'png'},call,layout,null,async payload=>{
    assert.equal(payload.rects.length,2);
    return 'masked';
  });
  assert.deepEqual(result.image,{type:'image',mimeType:'image/png',data:'masked'});
  assert.ok(!JSON.stringify(result).includes('raw'));
});

test('browser response is looked up only on its original session and retired on detach',async()=>{
  const events=[];
  const b=new BrowserEvents({emit:event=>events.push(event),getBody:async(session,id)=>{
    assert.equal(session,'S1');assert.equal(id,'direct');
    return {body:'{"token":"private","message":"hello"}'};
  }});
  const send=(method,p)=>b.handle('S1','Network.'+method,{requestId:'direct',...p},
    {targetId:'P1',pageId:'P1',type:'page'});
  send('requestWillBeSent',{request:{url:page.url,method:'GET'}});
  send('responseReceived',{response:{status:200,mimeType:'application/json'}});
  await send('loadingFinished',{});
  const id=events.at(-1).id;
  await assert.rejects(b.response({id,pageId:'P2'}));
  const data=await b.response({id,pageId:'P1'});
  assert.equal(JSON.parse(data.content).message,'hello');
  assert.ok(!data.content.includes('private'));
  b.detach('S1');
  await assert.rejects(b.response({id}));
});
