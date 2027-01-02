// Opt-in external integration. Never run the user's current project.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {withClient} from './client.mjs';
import {connect,runtime} from './connection.mjs';
import {browserInstance} from './traffic-browser.mjs';
import {channel} from './devtools.mjs';

const url='https://www.vidu.com/home/recommend';
const args=process.argv.slice(2);
assert.ok(args.every(a=>['--compat','--native','--dom','--once'].includes(a)));
const dom=args.includes('--dom'),compat=args.includes('--compat')||dom,native=args.includes('--native');
assert.ok(!(compat && native));
const count=args.includes('--once')?1:10;
const fixed=compat || native;
const sample=fixed?'test_vidu_browser_fixed.xml':'test_vidu_browser.xml';
const project=(await realpath(new URL('./examples/'+sample,import.meta.url))).replaceAll('\\','/');
const xml=(await readFile(project,'utf8')).replaceAll('\r\n','\n');
assert.equal(createHash('sha256').update(xml).digest('hex'),
  fixed?'d9c3658ac064c0a4a321b55fe15506ef90da81b6ba9ef61b986bbafe61b70e50':
    'c6be500afc6f7f3a140b9f10da92fc10bbf1b377be281e36c9460496efe9886b','Unexpected fixture');
process.env.BAS_RUNTIME=await runtime();
await withClient(async (call,client)=>{
  assert.equal((await call('bas_status')).state,'disconnected','Close the test editor first.');
  const s=await call('bas_open',{project,mode:'record',waitForEditor:true,autoUpdateActions:false,autoSave:false});
  assert.ok(s.background && s.opened && s.launchRequested,'Expected a new isolated BAS fixture.');
  assert.equal(s.project,project);
  assert.ok(s.editorReady && !s.busy && s.actions===(fixed?12:11));
  const {revision}=s;
  const check=async()=>{
    const r=await call('bas_status');
    assert.ok(r.project===project && r.revision===revision && r.basPid===s.basPid && r.editorReady && r.background);
    const b=r.browser;
    assert.ok(b.running && b.rendererAlive && b.domAvailable && b.crashed===false &&
      b.state==='ready' && b.url===url && b.crashCount===0,'Page health not confirmed: '+b.state);
  };
  const step=async(id,steps=1)=>{
    const start=Date.now();
    const res=await client.callTool({name:'bas_step',arguments:{project,revision,id,steps,timeoutMs:25000}});
    const r=res.structuredContent;
    console.log(JSON.stringify({id,ms:Date.now()-start,stop:r?.stop,version:r?.browser?.version,
      state:r?.browser?.state,code:r?.error?.exitCode,crashes:r?.browser?.crashCount}));
    assert.ok(!res.isError && r?.stop==='steps_done',r?.error?.type||'BAS did not complete the requested steps');
  };
  const values=async names=>(await call('bas_variables',{project,names})).variables;
  if (fixed) await step(279005113);
  if (compat) {
    async function readBlock(id,action,variable) {
      const r=await call('bas_step',{project,revision,id,steps:1,domSource:'cdp',timeoutMs:15000});
      assert.ok(r.stop==='dom_read' && r.action===action && r.domSource==='cdp' &&
        r.variable===variable && r.variableWritten===!!variable && r.nativeExecuted===false &&
        !r.executionPointMoved && r.revision===revision && r.project===project);
      console.log(JSON.stringify({id,action,variable,stop:r.stop}));
    }
    const first=async()=>{
      await readBlock(28579173,'waitelement');
      await readBlock(429510061,'text','TEST_TITLE');
      await readBlock(144147404,'exist','TEST_DOM_FIRST');
      const v=await values(['TEST_TITLE','TEST_DOM_FIRST']);
      assert.ok(v.TEST_TITLE?.value?.trim());
      assert.equal(v.TEST_DOM_FIRST?.value,'true');
      console.log('BAS variables verified. Title length',v.TEST_TITLE.value.length);
    };
    const observer=await monitor(project,revision);
    try {
      console.log('Renderer regression via CDP. Native selectors are tested separately.');
      for (let n=1;n<=count;n++) {
        console.log('Load',n,'/',count);
        await observer.checkNavigation(()=>step(894181759),2000,60000,dom?first:undefined);
        if (dom) {
          await readBlock(505360618,'exist','TEST_DOM_SECOND');
          assert.equal((await values(['TEST_DOM_SECOND'])).TEST_DOM_SECOND?.value,'true');
        }
        await check();
        await step(101875705);
        assert.ok((await values(['TEST_CURRENT_URL'])).TEST_CURRENT_URL?.value?.split(/[?#]/)[0]===url);
      }
      await check();
      await observer.checkNavigation(observer.reload,8000,0,dom?first:undefined);
      await check();
    } finally { observer.close(); }
    return;
  }
  for (let n=1;n<=count;n++) {
    console.log('Load',n,'/',count);
    await step(894181759);
    await check();
    // Keep individual native failures visible in the test log.
    for (const id of [144339092,28579173,101875705,429510061,144147404]) await step(id);
    const v=await values(['TEST_CURRENT_URL','TEST_TITLE','TEST_DOM_FIRST']);
    assert.ok(v.TEST_CURRENT_URL?.value?.split(/[?#]/)[0]===url);
    assert.ok(v.TEST_TITLE?.value?.trim());
    assert.equal(v.TEST_DOM_FIRST?.value,'true');
    // Keep polling while the renderer settles. A single native 60s sleep
    // exceeds the MCP step deadline. The standalone XML uses the sleep block.
    const until=Date.now()+60000;
    do { await delay(Math.min(5000,until-Date.now())); await check(); } while (Date.now()<until);
    await step(505360618);
    assert.equal((await values(['TEST_DOM_SECOND'])).TEST_DOM_SECOND?.value,'true');
    await check();
    console.log('Passed',n,'/',count);
  }
});

// Renderer-only regression. Keep native selectors in a separate, strict test.
// Attach to this test's single tab before the first navigation. No page JS.
async function monitor(project,revision) {
  const editor=await connect({dir:process.env.BAS_RUNTIME});
  let address;
  try {
    const status=await editor.request('status');
    assert.equal(status.project,project);
    assert.equal(status.revision,revision);
    ({address}=await browserInstance(editor));
  } finally { editor.close(); }
  let session,crashes=0,documents=0;
  const socket=await channel(address,({method,params,sessionId})=>{
    if (method==='Target.targetCrashed' || method==='Inspector.targetCrashed') crashes++;
    if (session && sessionId===session && method==='Network.responseReceived' &&
        params.type==='Document' && params.response.status===200 &&
        params.response.url.split(/[?#]/)[0]===url) documents++;
  });
  const cd=(method,args={})=>socket.call(method,args,session,3000);
  try {
    const {targetInfos}=await socket.call('Target.getTargets');
    const pages=targetInfos.filter(t=>t.type==='page');
    assert.equal(pages.length,1);
    await socket.call('Target.setDiscoverTargets',{discover:true});
    session=(await socket.call('Target.attachToTarget',{targetId:pages[0].targetId,flatten:true})).sessionId;
    for (const domain of ['Inspector','Page','Network']) await cd(domain+'.enable');
  } catch(e) { socket.close(); throw e; }

  async function dom() {
    const {root}=await cd('DOM.getDocument',{depth:0});
    assert.ok(root.documentURL.split(/[?#]/)[0]===url);
    const query=async selector=>(await cd('DOM.querySelector',{nodeId:root.nodeId,selector})).nodeId;
    const body=await query('body'),title=await query('head title');
    assert.ok(body && title);
    const html=(await cd('DOM.getOuterHTML',{nodeId:title})).outerHTML;
    assert.ok(html.replace(/<[^>]*>/g,'').trim().length>0,'Missing title');
    const count=(await cd('DOM.querySelectorAll',{nodeId:body,selector:'*'})).nodeIds.length;
    assert.ok(count>100,'Expected a rendered Vidu page');
    assert.equal(crashes,0);
    return count;
  }
  return {
    close:socket.close,
    async checkNavigation(navigate,settle,hold,afterReady) {
      const before=documents;
      await navigate();
      await delay(settle);
      const initial=await dom();
      assert.ok(documents>before,'No new HTTP 200 document');
      if (afterReady) await afterReady();
      const until=Date.now()+hold;
      let final=initial;
      while (Date.now()<until) {
        await delay(Math.max(0,Math.min(8000,until-Date.now())));
        final=await dom();
      }
      console.log(JSON.stringify({domSource:'cdp',initial,final,hold,documents,crashes}));
    },
    reload:()=>cd('Page.reload')
  };
}
