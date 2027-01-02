import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {recordDomStep,recordDomPlan} from '../record-dom.mjs';
import {editorRequest} from '../editor.mjs';

const xml=await readFile(new URL('../examples/test_vidu_browser_fixed.xml',import.meta.url),'utf8');
const metadata=[...xml.matchAll(/\/\*Dat:([\w+/=]+)\*\//g)].map(m=>JSON.parse(Buffer.from(m[1],'base64').toString()));
const form=action=>structuredClone(metadata.find(m=>m.s===action));
const p={id:123,project:'C:/demo.xml',revision:'a',steps:1,timeoutMs:1000};
const page={targetId:'t',type:'page',url:'https://example.org/demo#top'};
const target={project:p.project,revision:p.revision,nextActionId:42};

test('read literal native selectors and refuse dynamic or sensitive destinations',()=>{
  assert.equal(recordDomPlan(form('text')).name,'TEST_TITLE');
  assert.equal(recordDomPlan(form('text')).timeoutMs,1000);
  const waiting=form('text');
  waiting.p.we=true;
  assert.equal(recordDomPlan(waiting).timeoutMs,10000);
  assert.equal(recordDomPlan(form('waitelement')).timeoutMs,15000);
  assert.equal(recordDomPlan(form('exist')).check,false);
  for (const edit of [d=>d.s='click',d=>d.p.css='>CSS> [[A]]',d=>d.p.current='xpath',
    d=>d.p.css='>CSS> iframe >FRAME> body',d=>d.p.is_image=true,d=>d.d[0].data='VAR_OTHER',
    d=>d.d[0].data='PASSWORD',d=>d.d[0].data='__INTERNAL',d=>d.d[0].data='X=1',
    d=>d.d[0].type='constr',d=>d.d.push(d.d[0]),d=>d.f=['control'],d=>d.ue='1',
    d=>d.d.push(d.d[1]),d=>d.p.we='false',d=>d.uto='auto']) {
    const d=form('exist');edit(d);assert.throws(()=>recordDomPlan(d));
  }
});

function mock({action='exist',tabs=[page],changed,missing=false,busy=false}={}) {
  const events=[],outputs=[];
  let closed=0,send;
  const dat=form(action);
  const c={request:async(op,payload)=>{
    if (op==='nativeInfo') return {...target,busy,dat};
    assert.equal(op,'domOutput');outputs.push(payload);return target;
  }};
  const io={locate:async()=>({address:'owned',browserPid:6}),open:async(address,receive)=>{
    assert.equal(address,'owned');send=receive;
    return {close(){closed++;},async call(method,args,sid) {
      events.push(method);
      if (method==='Target.getTargets') return {targetInfos:tabs};
      if (method==='Target.attachToTarget') return {sessionId:'s'};
      assert.equal(sid,'s');
      if (method==='Page.getFrameTree') return {frameTree:{frame:{url:page.url,loaderId:
        changed==='loader'&&events.includes('DOM.querySelectorAll')?'next':'one'}}};
      if (method==='DOM.getDocument') return {root:{documentURL:page.url,nodeId:7}};
      if (method==='DOM.querySelectorAll') {
        if (changed==='crash') send({method:'Inspector.targetCrashed',sessionId:'s'});
        if (changed==='tabs') tabs=[{...page,targetId:'other'}];
        if (changed==='route') tabs=[{...page,url:page.url+'x'}];
        return {nodeIds:missing?[]:[9]};
      }
      if (method==='DOM.describeNode') return {node:{nodeName:'TITLE',children:[{nodeType:3,nodeValue:'Hello'}]}};
      assert.ok(['DOM.enable','Inspector.enable'].includes(method),method);return {};
    }};
  }};
  return {events,outputs,closed:()=>closed,run:(input=p)=>recordDomStep(c,input,io)};
}

test('CDP mode reads once, reports its source and keeps missing elements false',async()=>{
  for (const [action,missing,value] of [['exist',true,false],['exist',false,true],['text',false,'Hello'],['waitelement',false,true]]) {
    const m=mock({action,missing});
    const result=await m.run();
    assert.equal(result.stop,'dom_read');
    assert.equal(result.domSource,'cdp');
    assert.equal(result.nativeExecuted,false);
    assert.equal(result.executionPointMoved,false);
    assert.equal(result.variableWritten,action!=='waitelement');
    assert.equal(m.outputs.length,1);
    assert.equal(m.outputs[0].value,value);
    assert.equal(m.closed(),1);
  }
});

test('reject ambiguous pages, navigation, crashes and concurrent steps without writes',async()=>{
  for (const variant of [{tabs:[]},{tabs:[page,page]},{tabs:[{...page,url:'file:///test'}]},
    {changed:'loader'},{changed:'tabs'},{changed:'route'},{changed:'crash'},{busy:true}]) {
    const m=mock(variant);
    await assert.rejects(m.run());
    assert.equal(m.outputs.length,0);
    assert.equal(m.closed(),variant.busy?0:1);
  }
  const m=mock();
  await assert.rejects(m.run({...p,steps:2}));
  assert.deepEqual(m.events,[]);
});

test('timeout and abort do not become successful waits or update the variable',async()=>{
  const wait=mock({action:'waitelement',missing:true});
  await assert.rejects(wait.run({...p,timeoutMs:25}),/timed out/);
  assert.equal(wait.outputs.length,0);
  assert.equal(wait.closed(),1);
  const c={request:async()=>({...target,dat:form('exist')})};
  const signal=AbortSignal.abort();
  let closed=0;
  await assert.rejects(recordDomStep(c,p,{signal,
    locate:async()=>({address:'owned',browserPid:6}),
    open:async()=>({close(){closed++;},call(){assert.fail('cancelled');}})}),{name:'AbortError'});
  assert.equal(closed,1);
});

test('editor uses only the unchanged native block destination and the ordinary variable API',async()=>{
  const dat=form('exist'),writes=[];
  const context={window:{},_ProjectFileName:p.project,_TaskCollection:[{},{}],
    _GobalModel:{get:k=>k==='execute_next_id'?42:false},_MainView:{},_UndoManager:{CurrentChanges:[]},
    FindTaskById:id=>({get:()=>id}),_BASHelper:{ProjectEditVersion:()=>({edit_revision:p.revision}),
      TaskDat:()=>dat,ProjectGetEditorState:()=>({selected_action_ids:[]}),
      ProjectDebugSetVariables:async input=>{writes.push(input);return {success:true,scope:input.scope,set:Object.keys(input.variables)};}}};
  const request=runInNewContext('('+editorRequest.toString()+')',context);
  const input={...p,dat,name:'TEST_DOM_FIRST',value:false,nextActionId:42};
  for (const delta of [{name:'DIFFERENT'},{nextActionId:101},{dat:form('text')},{revision:'old'},{value:'false'}])
    await assert.rejects(request('domOutput',{...input,...delta}));
  assert.equal(writes.length,0);
  await request('domOutput',input);
  assert.deepEqual(JSON.parse(JSON.stringify(writes)),[{scope:'ordinary',variables:{TEST_DOM_FIRST:false}}]);
});
