import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {demoFunctions,functionForms,matchesNativeFunction} from '../worker-functionforms.mjs';
import {projectFunctionForms,compileTemplate,templateSource} from '../worker-templates.mjs';
import {runtime} from '../connection.mjs';
import {exportWorkerXml,parseWorkerXml,prepareWorkerXml} from '../worker-xml.mjs';
import {compileWorkerBlock} from '../worker-forms.mjs';

const root=await runtime();
const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const withFunctions=declarations=>demo.replace('section_start("",100)!',()=>declarations+'\nsection_start("",100)!');
const original=withFunctions(demoFunctions());
const first=demoFunctions().split('section_start("BasDemoTwo"')[0].trim();
const templates=await projectFunctionForms(original,parseWorkerXml(original));
const sync=templates.find(f=>f.action==='executefunction');
const returns=templates.filter(f=>f.action==='return');
const inspect=text=>functionForms(root,text,parseWorkerXml(text));
const marker=dat=>'/*Dat:'+Buffer.from(JSON.stringify(dat),'utf8').toString('base64')+'*/';
const section=block=>['section_start("", 220)!',marker(block.dat),block.code,'section_end()!'].join('\n');

test('preparing the demo never offers a launch that could re-enter Main on another thread',()=>{
  assert.equal(templates.some(f=>f.action==='asyncfunction_call'),false);
  const prepared=prepareWorkerXml(original,returns.map(f=>f.sourceId));
  assert.match(prepared,/__basMcpChanged\(211\)/);
  assert.match(templateSource(templates),/_call_function\(/);
  assert.doesNotMatch(prepared+templateSource(templates),/_thread_start\s*\(|_basOwnedTasks/);
});

const dispatch='_call(_on_start, null)!';
const ready=withFunctions(demoFunctions(true)+'\n'+dispatch);
const parallel=await projectFunctionForms(ready,parseWorkerXml(ready));
const task=id=>parallel.find(f=>f.action===id);
const taskNames=rows=>rows.filter(f=>f.taskDispatch).map(f=>f.action).sort();

test('only an exact startup call between safe functions and Main enables child tasks',async()=>{
  const names=['asyncfunction_call','asyncfunction_stop','executefunctioninseveralthreads'];
  assert.deepEqual(taskNames(parallel),names);
  const title=name=>JSON.stringify(JSON.stringify({n:name}));
  const modern=ready.replace('"Initialize"',title('Initialize')).replace('"BasDemoOne"',title('BasDemoOne'))
    .replace('section(1,1,1,0','section(1 /*1*/,1 /*1*/,1 /*1*/,0');
  assert.deepEqual(taskNames(await inspect(modern)),names);
  const disabled=ready.replace('<ModulesMetaJson>{','<ModulesMetaJson>{&quot;FunctionAsyncCall&quot;:false,');
  assert.deepEqual(taskNames(await inspect(disabled)),['executefunctioninseveralthreads']);
  for(const unsafe of [
    ready.replace(dispatch,'// '+dispatch),ready.replace(dispatch,'/*'+dispatch+'*/'),
    ready.replace(dispatch,dispatch+'\n'+dispatch),ready.replace(dispatch,'if(false) '+dispatch),
    ready.replace('"Initialize"',title('Other')),ready.replace('sleep(4500)!','sleep(9000)!'),
    ready.replace(dispatch,'extra()\n'+dispatch),ready.replace('section_start("",100)!','other()\nsection_start("",100)!')
  ]) assert.deepEqual(taskNames(await inspect(unsafe)),[]);
});

test('async and parallel tasks reject unknown targets, reused task IDs and unbounded limits',()=>{
  const start=task('asyncfunction_call'),stop=task('asyncfunction_stop'),many=task('executefunctioninseveralthreads');
  for(const fields of [{FunctionName:'Main'},{FunctionName:'other()'},{MaxThreads:50},{DesiredThreadId:11},
    {CloseThreadAfterFunctionEnds:'false'},{ThreadList:'TASK_ID'}]) assert.throws(()=>compileTemplate(start,fields));
  for(const ThreadId of ['1','[[X]] + 1','[[X]] == 2']) assert.throws(()=>compileTemplate(stop,{ThreadId}));
  for(const fields of [{ThreadNumber:0},{SuccessNumber:5},{FailNumber:-1},{FunctionName:'Other'}])
    assert.throws(()=>compileTemplate(many,fields));
  assert.equal(compileTemplate(many,{ThreadNumber:4}).dat.d.find(d=>d.id==='FunctionName').type,'text');
});

test('an active task may be stopped once only by the worker that launched it',()=>{
  const stopped=[],created=[];
  let input,running=true,thread=1;
  const ctx={GLOBAL:{},thread_number:()=>thread,_get_application_process_id:()=>20,
    __basMcpNetworkDone(){},__basMcpParam:(k,v)=>v?'VAR_'+input[k]:input[k],
    BasDemoOne:function BasDemoOne(){},BasDemoTwo:function BasDemoTwo(){},BasDemoSlow:function BasDemoSlow(){},
    _thread_get_status:id=>({is_running:running && created.some(c=>c.id===id)}),
    _thread_start:(id,create,name)=>created.push({id,create,name}),_thread_stop:id=>stopped.push(id)};
  runInNewContext(templateSource(parallel.filter(f=>f.taskDispatch)).replace(/\)!(?=\r?\n)/g,');'),ctx);
  const launch=()=>{
    const f=task('asyncfunction_call');
    input=compileTemplate(f,{FunctionName:'BasDemoTwo'}).op.f;
    ctx.GLOBAL.__basMcpLibrary[f.key]();
    return ctx.GLOBAL.VAR_TASK_ID;
  };
  const cancel=ThreadId=>{
    input={ThreadId};
    ctx.GLOBAL.__basMcpLibrary[task('asyncfunction_stop').key]();
  };
  const first=launch();
  assert.deepEqual(created,[{id:first,create:true,name:'BasDemoTwo'}]);
  assert.throws(()=>cancel(first+1));
  assert.throws(()=>cancel(String(first)));
  thread=2;
  assert.throws(()=>cancel(first));
  thread=1;
  cancel(first);
  assert.throws(()=>cancel(first));
  const next=launch();
  running=false;
  assert.throws(()=>cancel(next));
  assert.deepEqual(stopped,[first]);
});

test('function calls bind verified project targets and export native text controls and terminal returns',async()=>{
  assert.deepEqual(await inspect(demo),[]);
  assert.equal(templates.length,3);
  assert.deepEqual(returns.map(f=>[f.sourceId,f.key,f.updateOnly]),[[211,'p211',true],[212,'p212',true]]);
  const run=compileTemplate(sync,{FunctionName:'BasDemoTwo',Save:'ANSWER'});
  const updated=compileTemplate(returns[0],{ReturnValue:42});
  assert.equal(updated.code,'_function_return(42)');
  const text=exportWorkerXml(original,[
    {...updated,mode:'update',id:211,anchor:211},
    {...run,mode:'before',id:222,anchor:100}
  ]);
  const rows=parseWorkerXml(text);
  assert.deepEqual(rows.map(r=>r.action),['return','return','executefunction','setvariable']);
  assert.equal(rows[0].code,'_function_return(42)');
  assert.equal(rows[1].code,'_function_return(22)');
  const field=rows[2].dat.d.find(d=>d.id==='FunctionName');
  assert.equal(field.type,'text');
  assert.equal(field.data,'BasDemoTwo');
  assert.ok(!('class' in field));
  assert.equal(rows[2].code,'_call_function(BasDemoTwo, {})!\nVAR_ANSWER = _result_function();');
  assert.doesNotMatch(text,/__basMcp|BAS_MCP_RUNTIME/);
  const old=await inspect(text);
  assert.ok(old.some(r=>r.action==='executefunction'));
  assert.ok(!old.some(r=>r.action==='asyncfunction_call'));
});

test('unknown names, untrusted contents, nested calls and malformed wrappers never become callable targets',async()=>{
  const replaceBody=body=>first.replace('section_insert()','section_insert()\n'+body);
  const log=compileWorkerBlock('log',{LogText:'ok'});
  const assign=compileWorkerBlock('setvariable',{SetVariableName:'TEMP',SetVariableValue:123});
  const valid=replaceBody([section(log),section(assign).replace('220','221')].join('\n'));
  assert.ok((await inspect(withFunctions(valid))).some(r=>r.action==='executefunction'));
  const forged=section({...log,code:'log("something else")'});
  const raw=section({dat:{s:'custom',d:[]},code:'log("opaque")'});
  const lookup=section(compileWorkerBlock('log',{LogText:'[[OTHER]]'}));
  for (const decl of [
    replaceBody('log("inline")'),replaceBody(forged),replaceBody(raw),replaceBody(lookup),
    first.replace('_function_return(11)','_function_return(12)'),
    first.replaceAll('BasDemoOne','constructor'),first.replaceAll('BasDemoOne','readSecret'),
    first+'\nfunction BasDemoOne(){}',first+'\nBasDemoOne = other',
    first.replace('\n}','\nlog("extra")\n}')
  ]) assert.deepEqual(await inspect(withFunctions(decl)),[],decl);
  for (const FunctionName of ['unknown','constructor','__proto__','BasDemoOne()','[[NAME]]'])
    assert.throws(()=>compileTemplate(sync,{FunctionName}));
  assert.throws(()=>compileTemplate(returns[0],{ReturnValue:{class:'expression',data:'[[X]]'}}));
});

test('ordinary Studio calls must agree with the verified declaration and output',()=>{
  const {dat}=compileTemplate(sync);
  const call='_call_function(BasDemoOne, { })!\nVAR_FUNCTION_RESULT = _result_function();';
  assert.ok(matchesNativeFunction(sync,dat,call));
  for (const bad of [call.replace('BasDemoOne','BasDemoTwo'),call.replace('RESULT','OTHER'),
    call.replace('{ }','{x:3}'),call+'log("extra")','unexpected\n'+call])
    assert.equal(matchesNativeFunction(sync,dat,bad),false);
  assert.equal(matchesNativeFunction(returns[0],dat,call),false);
});

test('live templates dispatch only selected local declarations in each worker',()=>{
  function fake() {
    let params={},returned,calls=0;
    const GLOBAL={};
    const scope={
      GLOBAL, BasDemoOne:()=>11,BasDemoTwo:()=>22,
      __basMcpParam:(key,variable)=>variable?'VAR_'+params[key]:params[key],
      __basMcpNetworkDone:()=>{calls++;},
      _call_function:fn=>{returned=fn();},_result_function:()=>returned
    };
    // Translate the native BAS continuation marker for JS.
    const js=templateSource([sync]).replace(/\)!(?=\r?\n)/g,');');
    runInNewContext(js,scope);
    return {GLOBAL,calls:()=>calls,run:(fields,overrides)=>{
      params={...compileTemplate(sync,fields).op.f,...overrides};
      return GLOBAL.__basMcpLibrary[sync.key]();
    }};
  }
  const a=fake(),b=fake();
  a.run({FunctionName:'BasDemoOne',Save:'VALUE'});
  b.run({FunctionName:'BasDemoTwo',Save:'VALUE'});
  assert.equal(a.GLOBAL.VAR_VALUE,11);
  assert.equal(b.GLOBAL.VAR_VALUE,22);
  assert.equal(a.calls(),1);
  assert.equal(b.calls(),1);
  assert.throws(()=>a.run({}, {FunctionName:'other'}));
});
