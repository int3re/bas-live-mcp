import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {installed,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';
import {browserActions} from '../worker-browserforms.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const {ids,forms}=await installed();
const form=action=>forms.find(f=>f.action===action);
const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');

test('browser settings pass only the chosen frame limit to this worker',()=>{
  const f=form('browsersettings');
  for(const MaxFPS of [15,30,60]) {
    const {code,dat}=compileTemplate(f,{MaxFPS});
    assert.deepEqual(dat.d.map(d=>[d.id,d.class,d.data]),[['MaxFPS','int',String(MaxFPS)]]);
    let called;
    runInNewContext(code.replaceAll(')!',');'),{_settings:value=>{called=JSON.stringify(value);}});
    assert.deepEqual(JSON.parse(called),{MaxFPS});
  }
  for(const fields of [{MaxFPS:0},{MaxFPS:45},{MaxFPS:'[[FPS]]'},{CommandLine:'other'},{Extensions:'extra'}])
    assert.throws(()=>compileTemplate(f,fields));
  const ctx={GLOBAL:{},__basMcpNetworkDone(){},__basMcpParam:()=>200,_settings(){assert.fail('unexpected settings');}};
  runInNewContext(templateSource([f]).replace(/\)!/g,');'),ctx);
  assert.throws(()=>ctx.GLOBAL.__basMcpLibrary[f.key](),/frame rate/);
});

test('measurement forms preserve native controls through XML, reject modified source and extra fields',()=>{
  const changes=browserActions.map((id,i)=>({mode:'before',id:800+i,anchor:100,
    ...compileTemplate(form(id),form(id).selectorId?{Selector:'h1'}:{})}));
  const rows=parseWorkerXml(exportWorkerXml(demo,changes)).slice(0,changes.length);
  assert.deepEqual(rows.map(r=>r.action),browserActions);
  assert.deepEqual(projectTemplates(rows,'p',ids,forms).map(f=>f.action),browserActions);
  assert.deepEqual(projectTemplates(rows.map(r=>({...r,code:r.code+'\nextra()'})),'p',ids,forms),[]);
  assert.deepEqual(projectTemplates(rows.map(r=>({...r,dat:{...r.dat,d:[...r.dat.d,r.dat.d[0]]}})),'p',ids,forms),[]);
});

test('native script forms compile only fixed choices, the live plan contains indices',()=>{
  for (const action of browserActions.filter(a=>form(a).fields.some(d=>d.metricIndex))) {
    const f=form(action),field=f.fields.find(d=>d.metricIndex);
    const defaults=f.selectorId?{Selector:'h1'}:{};
    for (const [i,text] of field.literalChoices.entries()) {
      const row=compileTemplate(f,{...defaults,[field.id]:text});
      assert.equal(row.op.f[field.id],i);
      assert.equal(row.dat.d.find(d=>d.id===field.id).data,text);
      assert.equal(row.dat.p?.css,f.selectorId?'>CSS>h1':undefined);
    }
    for (const text of ['[[VALUE]]','document.title; extra()','0',field.data+'\n'])
      assert.throws(()=>compileTemplate(f,{...defaults,[field.id]:text}));
  }
});

test('script2 reads an integer from the unprefixed native reply and writes only the selected destination',()=>{
  const f=form('browserjavascript');
  const compiled=compileTemplate(f);
  let raw,dispatched=0;
  const ctx={page:()=>({script2:(text,vars)=>{
    dispatched++;
    assert.equal(text,'[[MCP_PAGE_METRIC]] = document.links.length;');
    assert.deepEqual(JSON.parse(vars),{VAR_MCP_PAGE_METRIC:0});
  }}),_result:()=>raw,VAR_OTHER:8};
  const run=variables=>{
    raw=JSON.stringify({is_success:true,variables:JSON.stringify(variables)});
    runInNewContext(compiled.code.replaceAll(')!',');'),ctx);
  };
  run({MCP_PAGE_METRIC:4,OTHER:0});
  assert.equal(ctx.VAR_MCP_PAGE_METRIC,4);
  assert.equal(ctx.VAR_OTHER,8);
  for (const value of [-1,0.5,'1',null,{},undefined]) assert.throws(()=>run({MCP_PAGE_METRIC:value}));
  let input;
  Object.assign(ctx,{GLOBAL:{},__basMcpNetworkDone(){},__basMcpParam:()=>input});
  runInNewContext(templateSource([f]).replaceAll(')!',');'),ctx);
  const before=dispatched;
  for (input of [-1,4,0.5,'0','arbitrary()',null])
    assert.throws(()=>ctx.GLOBAL.__basMcpLibrary[f.key](),/Unknown browser/);
  assert.equal(dispatched,before);
});

test('cache removal accepts one known mask once in the creating worker and browser',()=>{
  const release=form('disablerules');
  for(const ids of ['ALL','CACHECTRL_123','[[A]],[[B]]','*']) assert.throws(()=>compileTemplate(release,{ids}));
  const calls=[];
  let thread=1,pid=200,mask='CACHECTRL_123';
  const ctx={GLOBAL:{},thread_number:()=>thread,_get_browser_process_id:()=>pid,
    cache_allow(){},_result:()=>mask,_disable_rules:id=>calls.push(id)};
  const apply=(action,fields)=>runInNewContext(compileTemplate(form(action),fields).code.replaceAll(')!',');'),ctx);
  const create=()=>apply('cachemaskallow',{Save:'MASK'});
  const remove=()=>apply('disablerules',{ids:'[[MASK]]'});
  create();
  remove();
  assert.throws(remove);
  create();
  thread++;
  assert.throws(remove);
  create();
  pid++;
  assert.throws(remove);
  for (mask of ['ALL','*','CACHECTRL_3,CACHECTRL_4','OTHER']) {
    create();
    assert.throws(remove);
  }
  assert.deepEqual(calls,['CACHECTRL_123']);
});

test('openfile and dragfile verify the creating thread, stamp, type and exact sample bytes',()=>{
  const path='data/output/mcp-job/mcp-demo.txt';
  const directory='C:/BAS/data/output/mcp-job';
  const meta={exists:true,directory,last_modified:1234,size:14,is_directory:false};
  const state={thread:1,items:{[path]:'14:1234'}};
  const seen=[];
  let content='BAS sample 1\r\n';
  const ctx={GLOBAL:{_basOwnedOutputs:state},thread_number:()=>1,
    native(mod,command,input) {
      assert.equal(mod,'filesystem');
      if(command==='fileinfo') {assert.equal(input,path);return JSON.stringify(meta);}
      assert.equal(command,'readfile');
      assert.equal(JSON.parse(input).value,path);
      return content;
    },open_file_dialog:file=>seen.push(file),drag_file:file=>seen.push(file)};
  for(const name of ['openfile','dragfile']) {
    const f=form(name);
    for (const Value of ['../test.txt','C:/test.txt','[[FILE]]',path+'.csv',path.replace('txt','csv')])
      assert.throws(()=>compileTemplate(f,{Value}));
    const run=()=>runInNewContext(compileTemplate(f).code.replaceAll(')!',');'),ctx);
    run();
    meta.last_modified++;
    assert.throws(run);
    meta.last_modified--;
    content='BAS sample 2\r\n';
    assert.throws(run);
    content='BAS sample 1\r\n';
    ctx.GLOBAL._basOwnedOutputs={...state,thread:2};
    assert.throws(run);
    ctx.GLOBAL._basOwnedOutputs=state;
  }
  assert.deepEqual(seen,[directory+'/mcp-demo.txt',directory+'/mcp-demo.txt']);
});
