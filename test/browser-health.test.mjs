import test from 'node:test';
import assert from 'node:assert/strict';
import {watchBrowser,crashStats,browserFailure} from '../browser-health.mjs';
import {browserStep,matchesRestart,versionRequest} from '../browser-step.mjs';

const page={targetId:'a',type:'page',url:'https://user:pass@example.org/home?key=private#token'};
const h={name:'CrashExitCodes.Renderer',count:5,buckets:[{low:36861,high:36862,count:5}]};
const crashed={crashed:true,rendererAlive:false,domAvailable:false,exitCode:-36861,
  version:'157.0.8103.39',workerVersion:29,browserResponsive:true};
const healthy={browserResponsive:true,rendererAlive:true,crashed:false,domAvailable:true,version:'155.0.8059.40'};
const instance={address:'old',browserPid:5,workerVersion:29};

async function watch({tabs=[page],late=false,timeout=false,errorPage=false}={}) {
  const calls=[];
  let send,closed=false;
  const w=await watchBrowser({},{
    locate:async()=>instance,
    open:async(_,receive)=>{
      send=(method,params={},sessionId)=>receive({method,params,sessionId});
      return {close(){closed=true;},async call(m,p,id){
        calls.push(m);
        switch (m) {
          case 'Browser.getVersion': return {product:'Chrome/157.0.8103.39'};
          case 'Browser.getHistograms': return {histograms:[h]};
          case 'Target.setDiscoverTargets': for (const targetInfo of tabs) send('Target.targetCreated',{targetInfo}); break;
          case 'Target.getTargets': return {targetInfos:tabs};
          case 'Target.attachToTarget': return {sessionId:'session'};
          case 'Inspector.enable': if (late) send('Inspector.targetCrashed',{},id); break;
          case 'DOM.getDocument':
            if (timeout) throw Error('timeout');
            return {root:{nodeId:1,documentURL:errorPage?'chrome-error://chromewebdata/':page.url}};
          case 'DOM.querySelector': return {nodeId:3};
          case 'Target.detachFromTarget': break;
          default: throw Error('unexpected command '+m);
        }
        return {};
      }};
    }
  });
  return {w,send,calls,closed:()=>closed};
}

test('Inspector after a crash and Target during the step agree without double counting',async()=>{
  for (const late of [false,true]) {
    const {w,send,calls,closed}=await watch({late:true});
    if (!late) {
      send('Target.targetCrashed',{targetId:'not-a-page',errorCode:7});
      send('Target.targetCrashed',{targetId:'a',errorCode:-36861});
      assert.equal(await w.event,'a');
    }
    const b=await w.snapshot();
    assert.equal(b.crashed,true);
    assert.equal(b.crashCount,5);
    assert.equal(b.url,'https://example.org/home');
    assert.equal(b.domAvailable,false);
    assert.equal(b.version,crashed.version);
    assert.equal(b.workerVersion,29);
    const r=browserFailure(b,true,'not_started');
    assert.equal(r.error.exitCodeHex,'0xFFFF7003');
    assert.equal(r.error.type,'BROWSER_RENDERER_CRASHED');
    assert.equal(r.error.editorConnected,true);
    assert.ok(calls.includes('Target.detachFromTarget'));
    assert.ok(!calls.some(m=>/^(Network|Runtime|Fetch|DOM)\./.test(m)));
    w.close();
    assert.ok(closed());
  }
});

test('historic exits, browser error documents and timeouts cannot prove a current crash',async()=>{
  for (const [options,state] of [[{},'ready'],[{errorPage:true},'error_page'],[{timeout:true},'unresponsive'],
    [{tabs:[page,{...page,targetId:'b'}]},'multiple_pages'],[{tabs:[]},'no_page']]) {
    const {w,calls}=await watch(options);
    const b=await w.snapshot();
    assert.equal(b.state,state);
    assert.notEqual(b.crashed,true);
    assert.equal(b.domAvailable===true,state==='ready');
    assert.equal(calls.includes('Target.detachFromTarget'),b.pages===1);
    w.close();
  }
  assert.equal(crashStats([{...h,buckets:[...h.buckets,{low:2,high:3,count:1}]}]).code,null);
  assert.equal(crashStats(null).count,null);
});

const p={project:'C:/lab.xml',revision:'old',id:123,steps:1,timeoutMs:1000};
const action={id:123,type:'browsersettings',code:'\n   BrowserVersion: ("155.0.8059.40"),\n'};
const gate={basPid:8};
const fresh={instance:{address:'new',browserPid:6,workerVersion:28},version:healthy.version,
  snapshot:async()=>healthy,close(){}};
const initial={instance,version:crashed.version,event:new Promise(()=>{}),snapshot:async()=>crashed,close(){}};
const sleep=async()=>{};

test('a disconnected version switch is dispatched once, only exact verified state allows success',async()=>{
  for (const variant of ['ok','otherPid','otherCopy','otherProject','modified','batch','noPrevious','changedRevision']) {
    let calls=0,restored=0;
    const c={request:async op=>{
      if (op==='read') return {action};
      assert.equal(op,'step'); calls++;
      throw Object.assign(Error('disconnect'),{code:'BAS_DISCONNECTED'});
    }};
    const current={session:variant==='otherCopy'?{id:2}:undefined,close(){},request:async op=>{
      assert.notEqual(op,'step');
      return {project:variant==='otherProject'?'C:/other.xml':p.project,
        action:variant==='modified'?{...action,code:'changed'}:action,
        revision:op==='status'&&variant==='changedRevision'?'newer':'new'};
    }};
    const result=await browserStep(c,{...p,steps:variant==='batch'?2:1},gate,{
      attach:async()=>({gate:variant==='otherPid'?{basPid:10}:gate,client:current}),
      watch:async x=>x===c?(variant==='noPrevious'?null:initial):fresh,
      restore:async()=>{restored++;return {restored:true};},sleep
    });
    assert.equal(calls,1);
    assert.equal(result.replayed,false);
    assert.equal(result.success,variant==='ok',variant);
    assert.equal(result.operationState,variant==='ok'?'verified_after_restart':'result_unknown');
    assert.equal(restored,variant==='ok'?1:0);
  }
  assert.equal(versionRequest({...action,code:'BrowserVersion: (VAR_VERSION),'}),undefined);
  assert.ok(matchesRestart(initial,fresh,'155'));
  assert.ok(!matchesRestart(initial,fresh,'157'));
  assert.ok(!matchesRestart(initial,initial,'157'));
});

test('crashed DOM actions are not dispatched, navigation may recover, stalled steps return on target exit',async()=>{
  for (const type of ['waitelement','load','exist','text','log']) {
    let dispatched=0;
    const c={request:async op=>{
      if (op==='read') return {action:{type,code:''}};
      if (op==='status') return {project:p.project,busy:true};
      dispatched++;
      return new Promise(()=>{});
    }};
    const r=await browserStep(c,{...p,steps:type==='log'?2:1},gate,
      {watch:async()=>({...initial,event:Promise.resolve('a')}),sleep});
    assert.equal(dispatched,['log','load'].includes(type)?1:0);
    assert.equal(r.error.type,'BROWSER_RENDERER_CRASHED');
    assert.equal(r.operationState,dispatched?'result_unknown':'not_started');
  }
  const c={request:async op=>op==='read'?{action:{type:'load'}}:{stop:'steps_done',project:p.project}};
  for (const browser of [crashed,healthy,{...healthy,domAvailable:false}]) {
    const r=await browserStep(c,p,gate,{watch:async()=>({...initial,snapshot:async()=>browser}),sleep});
    assert.equal(r.stop==='steps_done',browser===healthy);
    if (browser!==healthy) assert.equal(r.success,false);
  }
});
