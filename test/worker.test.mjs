import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {mkdtemp,readFile,readdir,rmdir,unlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createHash} from 'node:crypto';
import {runtimeHome,runtimeKey} from '../runtime-project.mjs';
import {workerBridge} from '../worker-bridge.mjs';
import {compileWorkerBlock,runWorkerBlock} from '../worker-forms.mjs';
import {runNetworkBlock} from '../worker-network.mjs';
import {prepareWorker,catalogSchema} from '../worker-project.mjs';
import {installed} from '../worker-templates.mjs';
import {examplesForCatalog,changedExample} from './worker-examples.mjs';
import {workerStatus,workerRead,workerAction,workerBatch,exportWorker} from '../worker-store.mjs';
import {parseWorkerXml,exportWorkerXml} from '../worker-xml.mjs';

const windowsTest=process.platform==='win32' ? test : test.skip;
const variable=compileWorkerBlock('setvariable',{SetVariableName:'COUNT',SetVariableValue:42});
const source=[
  '<BrowserAutomationStudioProject><Script><![CDATA[section(2,1,1,0,function(){',
  'section_start("Initialize",0)!','section_end()!',
  'section_start("",100)!','/*Dat:'+Buffer.from(JSON.stringify(variable.dat)).toString('base64')+'*/',
  variable.code,'section_end()!',
  'section_start("",101)!','log("tail")','section_end()!',
  '})!]]></Script><UnusedModules>String;FileSystem</UnusedModules></BrowserAutomationStudioProject>'
].join('\n');

async function fixture(t,xml=source,localMail=false,localClipboard=false) {
  const folder=await mkdtemp(join(tmpdir(),'bas-worker-test-'));
  const original=join(folder,'исходник.xml');
  // Only unlink test files in the newly allocated directories. Never descend into subdirectories.
  const clean=async (dir,allowed)=>{
    for (const name of await readdir(dir)) {
      assert.match(name,allowed);
      await unlink(join(dir,name));
    }
    await rmdir(dir);
  };
  t.after(()=>clean(folder,/\.xml$/));
  await writeFile(original,xml,{flag:'wx'});
  const {project}=await prepareWorker(original,undefined,false,localMail,localClipboard);
  const key=await runtimeKey(project);
  assert.match(key,/^[a-f0-9]{32}$/);
  const root=join(runtimeHome,key);
  t.after(()=>clean(root,/^(?:project|(?:plan|worker)-[\d-]+)\.json$/));
  const start=(thread,serial=1)=>simulate(root,project,thread,serial);
  return {project,root,original,start};
}

// Use the test process for liveness checks. Only the shipped bridge and typed runner
// execute in this fixture. No BAS project source, network, browser or child process.
function simulate(root,project,thread,serial) {
  const worker=[process.pid,thread,Date.now(),serial].join('-');
  const checked=path=>{
    assert.equal(dirname(resolve(path)),resolve(root));
    assert.match(basename(path),/^(?:worker|plan)-[\d-]+\.json$/);
    return path;
  };
  function native(module,command,data) {
    assert.equal(module,'filesystem');
    if (command==='fileinfo') return JSON.stringify({exists:existsSync(checked(data))});
    const args=JSON.parse(data);
    if (command==='readfile') return readFileSync(checked(args.value),'utf8');
    assert.equal(command,'writefile');
    return writeFileSync(checked(args.path),args.value);
  }
  const GLOBAL={},logs=[],requests=[],timers=[],results=[];
  const templates=JSON.parse(readFileSync(join(root,'project.json'),'utf8')).templates;
  GLOBAL.__basMcpEnds=Object.fromEntries(templates.filter(f=>f.endAction).map(f=>[f.key,f.action]));
  const env={GLOBAL,native,log:s=>logs.push(s),
    fail_user:(text,flag)=>results.push(['fail',text,flag]),success:text=>results.push(['success',text]),
    _switch_http_client_main(){},
    http_client_get2:(url,options,done)=>requests.push({url,options,done}),
    __basMcpNetworkDone:()=>GLOBAL.__basMcpNetworkDone(),
    _get_function_body:callback=>callback,
    ScriptWorker:{Sleep:(ms,callback)=>timers.push({ms,callback})}};
  const load=fn=>runInNewContext('('+fn.toString()+')',env);
  load(workerBridge)(root.replaceAll('\\','/')+'/',worker,thread,process.pid,101,load(runWorkerBlock),load(runNetworkBlock));
  const ref={project,worker};
  const read=id=>workerRead({...ref,id});
  const target=revision=>({...ref,revision});
  const edit=(revision,fields)=>workerAction({...target(revision),mode:'update',id:100,fields});
  const boundary=(id,when='Before')=>{
    let callbacks=0;
    GLOBAL['__basMcp'+when](id,()=>{callbacks++;});
    assert.equal(callbacks,1);
    return GLOBAL.__basMcpChanged(id);
  };
  return {ref,read,target,edit,boundary,logs,GLOBAL,requests,timers,results};
}

windowsTest('a legacy worker keeps its own 524 or 256 limit and rejects new draft IDs',async t=>{
  for(const limit of [524,256]){
    const {project,root,start}=await fixture(t);
    const manifest=join(root,'project.json');
    const meta=JSON.parse(await readFile(manifest,'utf8'));
    const old=(await readFile(project,'utf8')).replaceAll('msg.ops.length>572','msg.ops.length>'+limit)
      .replaceAll('msg.changes.length>572','msg.changes.length>'+limit);
    delete meta.draftIds;
    meta.maxChanges=limit;
    meta.output=createHash('sha256').update(old).digest('hex');
    await writeFile(project,old);
    await writeFile(manifest,JSON.stringify(meta));
    const schema=await catalogSchema({project});
    assert.equal(schema.maxChanges,limit);
    assert.equal(schema.drafts.count,524);
    const a=start(1);
    const target=a.target((await a.read()).revision);
    const insert={mode:'before',id:100,draft:{},action:'log'};
    await assert.rejects(workerAction({...target,...insert,action:'CurlPro_Version'}),/каталоге/);
    await assert.rejects(workerBatch({...target,edits:Array(limit+1).fill(insert)}),new RegExp(String(limit)));
    assert.equal((await a.read()).revision,target.revision);
  }
});

windowsTest('layout edits cover the installed reviewed IDs, never execute and keep revisions isolated',async t=>{
  const {start,root,project}=await fixture(t);
  const a=start(1),b=start(2);
  const original=await b.read();
  const schema=await catalogSchema({project});
  const file=new URL('../catalog/native-31.5.0-572.txt',import.meta.url);
  const available=new Set((await installed()).ids.all);
  const ids=(await readFile(file,'utf8')).trim().split(/\r?\n/).filter(id=>available.has(id));
  assert.ok(ids.length>=524);
  assert.equal(schema.drafts.count,ids.length);
  assert.equal(schema.maxChanges,572);
  assert.equal(schema.drafts.executable,false);
  const insertion={mode:'before',id:100,draft:{color:'1'}};
  const rev=(await a.read()).revision;
  for(const bad of [{action:'invented'},{action:'custom',fields:{Code:'42'}},{action:'log',draft:{color:'9'}},
    {action:'log',template:'p100'},{action:'log',body:[]},{action:'log',draft:{favorite:'yes'}}])
    await assert.rejects(workerAction({...a.target(rev),...insertion,...bad}));
  const inserted=await workerBatch({...a.target(rev),edits:ids.map(action=>({...insertion,action}))});
  assert.equal(inserted.draftCount,ids.length);
  assert.equal(new Set(inserted.ids).size,ids.length);
  const edit={mode:'update',id:inserted.ids[0]};
  await assert.rejects(workerAction({...a.target(inserted.revision),...edit,fields:{}}));
  await assert.rejects(workerAction({...a.target(inserted.revision),...edit,action:ids[1]}));
  const changed=await workerBatch({...a.target(inserted.revision),edits:inserted.ids.map((id,i)=>({
    mode:'update',id,draft:{favorite:true},comment:'draft '+i
  }))});
  assert.deepEqual(changed.ids,inserted.ids);
  const plan=JSON.parse(await readFile(join(root,'plan-'+a.ref.worker+'-2.json'),'utf8'));
  assert.deepEqual(plan.ops,[]);
  a.boundary(100);
  const read=await a.read(inserted.ids[0]);
  assert.equal(read.received,2);
  assert.equal(read.draftCount,ids.length);
  assert.deepEqual(read.applied,[]);
  assert.equal(read.action.executable,false);
  assert.deepEqual(read.action.draft,{color:'1',favorite:true});
  assert.equal((await b.read()).revision,original.revision);
  await assert.rejects(b.read(inserted.ids[0]));
  const result=await exportWorker(a.target(changed.revision));
  const rows=parseWorkerXml(await readFile(result.project,'utf8')).slice(0,ids.length);
  assert.deepEqual(rows.map(row=>row.action),ids);
  for(const [i,row] of rows.entries()) {
    assert.equal(row.code,'');
    assert.deepEqual(row.metadata,{e:true,c:'1',fav:true,n:'draft '+i});
    assert.deepEqual(row.dat.d,[]);
  }
  const reopened=await fixture(t,await readFile(result.project,'utf8'));
  const client=reopened.start(1);
  const old=await client.read(edit.id);
  assert.equal(old.action.executable,false);
  assert.equal(old.action.editable,true);
  const updated=await workerAction({...client.target(old.revision),...edit,draft:{color:'',favorite:false},comment:'New'});
  const roundtrip=await exportWorker(client.target(updated.revision));
  const first=parseWorkerXml(await readFile(roundtrip.project,'utf8')).find(row=>row.id===edit.id);
  assert.deepEqual(first.metadata,{e:true,n:'New'});
  assert.equal(first.code,'');
  const reset=await workerAction({...a.target(changed.revision),id:edit.id,mode:'reset'});
  assert.equal(reset.draftCount,ids.length-1);
  await assert.rejects(a.read(edit.id));
});

windowsTest('thread results are last, unique, editable before dispatch and local to the worker',async t=>{
  const {start,project}=await fixture(t);
  const [a,b]=[start(1),start(2)];
  const schema=await catalogSchema({project,action:'fail'});
  assert.equal(schema.placement,'afterLastMain');
  assert.equal(schema.lastMainId,101);
  const send=(w,revision,p)=>workerAction({...w.target(revision),...p});
  const rev=(await a.read()).revision;
  const add={mode:'after',id:101,action:'fail',fields:{FailMessage:'Pending'}};
  for (const edit of [{...add,id:100},{...add,mode:'before'},{...add,fields:{Check:false}},
    {...add,fields:{FailMessage:'[[ITEM]]'}},{...add,fields:{FailMessage:'A'.repeat(513)}}])
    await assert.rejects(send(a,rev,edit));
  assert.equal((await a.read()).revision,rev);
  const first=await send(a,rev,add);
  await assert.rejects(send(a,first.revision,{...add,action:'success',fields:{}}),/Main/);
  await assert.rejects(send(a,first.revision,{id:first.id,action:'log',mode:'after'}),/Main/);
  const changed=await send(a,first.revision,{mode:'update',id:first.id,fields:{FailMessage:'Result A'}});
  await send(b,(await b.read()).revision,{...add,action:'success',fields:{SuccessMessage:'Result B'}});
  a.boundary(101);
  assert.deepEqual(a.results,[]);
  a.GLOBAL.__basMcpAfter(101,()=>assert.fail('after result'));
  assert.deepEqual(a.results,[['fail','Result A',true]]);
  assert.deepEqual(b.results,[]);
  b.GLOBAL.__basMcpAfter(101,()=>assert.fail('after result'));
  assert.deepEqual(b.results,[['success','Result B']]);
  const state=await a.read();
  assert.equal(state.phase,'complete');
  assert.ok(state.applied.some(x=>x.version===changed.version && x.id===first.id));
});

windowsTest('original result messages keep native restart flags and reject unrelated code',async t=>{
  const message='Original [[COUNT]]';
  const dat={s:'fail',v:1,f:[],uw:'0',d:[
    {id:'FailMessage',type:'constr',class:'string',data:message},
    {id:'Check',type:'check',data:false}
  ]};
  const xml=exportWorkerXml(source,[{id:401,anchor:101,mode:'before',dat,code:'fail_user("Original " + VAR_COUNT,false)'},
    {id:402,anchor:101,mode:'before',dat,code:'fail_user("Original " + VAR_COUNT,false)\nextra()'}]);
  const {start,project,original}=await fixture(t,xml);
  const preview=await prepareWorker(original,undefined,true);
  assert.deepEqual(preview.byAction.find(x=>x.action==='fail'),{action:'fail',total:2,typed:1,anchorsOnly:1,variantsOnly:0});
  const w=start(1);
  const state=await w.read(401);
  assert.equal(state.action.editable,true);
  assert.equal((await w.read(402)).action.editable,false);
  const auto=await catalogSchema({project,action:'fail'});
  const update={...w.target(state.revision),mode:'update',id:401,fields:{FailMessage:'Updated'}};
  await assert.rejects(workerAction({...update,template:auto.template}));
  await assert.rejects(workerAction({...update,fields:{...update.fields,Check:true}}));
  const change=await workerAction(update);
  assert.equal(w.boundary(401),true);
  assert.equal(w.GLOBAL._basWorkerEndMessage,'Updated');
  const result=await exportWorker(w.target(change.revision));
  const rows=parseWorkerXml(await readFile(result.project,'utf8'));
  assert.equal(rows.find(r=>r.id===401).code,'fail_user("Updated",false)');
  assert.match(await readFile(project,'utf8'),/__basMcpChanged\(401\)\?GLOBAL\._basWorkerEndMessage/);
  assert.equal(await readFile(original,'utf8'),xml);
});

windowsTest('two independent plans insert, edit and export every nonterminal form without running the examples',async t=>{
  const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const {xml,examples:all,templates}=await examplesForCatalog(demo);
  const examples=all.filter(x=>!['success','fail'].includes(x.action));
  const {start,project,original}=await fixture(t,xml,true,true);
  const schema=await catalogSchema({project});
  assert.deepEqual(schema.projectRequired,[]);
  assert.deepEqual(new Set(schema.actions),new Set([...all.map(x=>x.action),'return']));
  const result=await catalogSchema({project,action:'return'});
  assert.ok(result.templates.every(t=>t.updateOnly));
  assert.deepEqual(result.templates.map(t=>t.sourceId),[211,212]);
  const workers=[start(1),start(2)];
  const first=await workers[0].read(),second=await workers[1].read();
  const plans=[];
  const variants=[1,2].map(t=>examples.map(item=>changedExample(item,templates,t)));
  for (const [i,w] of workers.entries()) {
    const before=await w.read();
    assert.equal(before.revision,[first,second][i].revision);
    const exit=i?'continue':'break';
    const label='worker '+(i+1);
    const values=variants[i];
    for(const [index,row] of values.entries()) {
      const {action}=examples[index];
      if(!row.changed) {
        assert.equal(row.dat.d.length,0,action);
        assert.equal(row.dat.p,undefined,action);
      }
    }
    const edits=examples.map(item=>({...item,mode:'before',id:100}));
    const added=await workerBatch({...w.target(before.revision),edits});
    assert.equal(added.changes,examples.length);
    const changed=await workerBatch({...w.target(added.revision),edits:[
      ...examples.map(({action},index)=>({
        mode:'update',id:added.ids[index],fields:values[index].fields,
        ...(action==='for'?{body:[{action:exit}]}:{}),comment:label
      })),
      {mode:'update',id:211,fields:{ReturnValue:40+i}}
    ]});
    assert.deepEqual(changed.ids,[...added.ids,211]);
    plans.push(changed);
  }
  for (const [i,w] of workers.entries()) {
    const out=await exportWorker(w.target(plans[i].revision));
    assert.equal(out.pending,true);
    const rows=parseWorkerXml(await readFile(out.project,'utf8'));
    const top=rows.filter(r=>!r.parentId && !r.functionId && r.id!==100);
    assert.deepEqual(rows.filter(r=>r.action==='return').map(r=>r.code),['_function_return('+(40+i)+')','_function_return(22)']);
    assert.deepEqual(top.map(r=>r.id),plans[i].ids.slice(0,-1));
    assert.deepEqual(top.map(r=>r.action),examples.map(x=>x.action));
    assert.ok(top.every(r=>r.comment==='worker '+(i+1)));
    for (const [index,row] of top.entries()) {
      const expected=variants[i][index].dat;
      assert.deepEqual(row.dat.d,expected.d,row.action+' fields');
      assert.deepEqual(row.dat.p,expected.p,row.action+' selector');
    }
    assert.ok(rows.some(r=>r.action===(i?'continue':'break')));
    assert.equal(new Set(rows.map(r=>r.id)).size,rows.length);
  }
  assert.equal(await readFile(original,'utf8'),xml);
});

windowsTest('a plan of 572 changes is atomic at publication, checks revisions and isolates the other worker',async t=>{
  const {start}=await fixture(t);
  const one=start(1),two=start(2);
  const before=await one.read();
  const original=one.target(before.revision);
  const set={mode:'before',id:100,action:'setvariable',fields:{SetVariableName:'SUM',SetVariableValue:0}};
  const plus={mode:'before',id:100,action:'incvariable',fields:{SetVariableName:'SUM',IncVariableValue:1}};
  await assert.rejects(workerBatch({...original,edits:[set,{...plus,id:99999}]}),/№2/);
  assert.equal((await one.read()).revision,before.revision);
  const result=await workerBatch({...original,edits:[set,...Array(571).fill(plus)]});
  assert.equal(result.changes,572);
  assert.equal(new Set(result.ids).size,572);
  assert.equal(result.version,1);
  await assert.rejects(workerBatch({...original,edits:[set]}),/Версия/);
  await assert.rejects(workerAction({...one.target(result.revision),...plus}),/572/);
  assert.equal(one.boundary(100),false);
  assert.equal(two.boundary(100),false);
  assert.equal(one.GLOBAL.VAR_SUM,571);
  assert.equal(two.GLOBAL.VAR_SUM,undefined);
  const state=await one.read();
  assert.equal(state.received,1);
  assert.equal(state.applied.length,32);
  assert.equal(state.fault,null);
});

windowsTest('preparation preserves the source and detects drift of both project files',async t=>{
  const {project,original}=await fixture(t);
  const files=await readdir(dirname(original));
  const preview=await prepareWorker(original,undefined,true);
  assert.equal(preview.preview,true);
  assert.equal(preview.typed,1);
  assert.equal(preview.anchorsOnly,1);
  assert.equal(preview.blocks,preview.typed+preview.variantsOnly+preview.anchorsOnly);
  assert.deepEqual(await readdir(dirname(original)),files);
  assert.equal(await readFile(original,'utf8'),source);
  const copy=await readFile(project,'utf8');
  assert.match(copy,/__basMcpBefore\(100\)!/);
  assert.equal((await workerStatus({project})).total,0);
  const {rows}=await workerRead({project});
  assert.deepEqual(rows.map(r=>[r.id,r.editable]),[[100,true],[101,false]]);
  await assert.rejects(prepareWorker(project));
  await writeFile(original,source+'\n');
  await assert.rejects(workerRead({project}),/Исходный XML/);
  await writeFile(project,copy+'\n');
  await assert.rejects(workerStatus({project}),/Подготовленный XML/);
});

windowsTest('simultaneous workers and reused thread numbers have independent plans and acknowledgements',async t=>{
  const {project,start}=await fixture(t);
  const one=start(1),two=start(2);
  const [a,b]=await Promise.all([one.read(),two.read()]);
  assert.notEqual(a.revision,b.revision);
  await assert.rejects(one.edit(b.revision,{SetVariableValue:99}),/Версия/);
  const [x,y]=await Promise.all([one.edit(a.revision,{SetVariableValue:11}),two.edit(b.revision,{SetVariableValue:22})]);
  assert.equal(x.state,'queued');
  assert.equal((await one.read()).pending,true);
  assert.equal(one.boundary(100),true);
  assert.equal(one.GLOBAL.VAR_COUNT,11);
  assert.equal(two.GLOBAL.VAR_COUNT,undefined);
  assert.equal((await two.read()).received,0);
  const ack=await one.read();
  assert.equal(ack.pending,false);
  assert.equal(ack.received,x.version);
  assert.deepEqual(ack.applied.map(c=>[c.id,c.version]),[[100,x.version]]);
  assert.equal(two.boundary(100),true);
  assert.equal(two.GLOBAL.VAR_COUNT,22);
  one.boundary(101,'After');
  assert.equal((await one.read()).active,false);
  await assert.rejects(one.edit(x.revision,{SetVariableValue:33}),/завершено/);
  const replacement=start(1,2);
  assert.equal(replacement.boundary(100),false);
  assert.equal((await replacement.read()).queued,0);
  const {workers}=await workerStatus({project,thread:1,pid:process.pid});
  assert.equal(workers.length,2);
  assert.deepEqual(workers.filter(w=>w.active).map(w=>w.worker),[replacement.ref.worker]);
  for (const [agent,commit,count] of [[one,x,11],[two,y,22]]) {
    const saved=await exportWorker(agent.target(commit.revision));
    const xml=await readFile(saved.project,'utf8');
    assert.doesNotMatch(xml,/BAS_MCP_RUNTIME|__basMcp/);
    const [row,tail]=parseWorkerXml(xml);
    assert.equal(row.dat.s,'setvariable');
    assert.equal(row.code,'VAR_COUNT = '+count);
    assert.equal(tail.code,'log("tail")');
  }
});

windowsTest('only one writer can publish the same revision, stale edits and exports fail',async t=>{
  const {root,start}=await fixture(t);
  const agent=start(1);
  const {revision}=await agent.read();
  const values=[11,22,33,44];
  const results=await Promise.allSettled(values.map(SetVariableValue=>agent.edit(revision,{SetVariableValue})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  for (const r of results) if (r.status==='rejected') assert.match(r.reason.message,/Версия/);
  await assert.rejects(agent.edit(revision,{SetVariableValue:99}),/Версия/);
  await assert.rejects(exportWorker(agent.target(revision)),/Версия/);
  const names=await readdir(root);
  assert.equal(names.filter(n=>n.startsWith('plan-')).length,1);
  assert.equal(names.some(n=>n.endsWith('.tmp')),false);
  assert.equal(agent.boundary(100),true);
  assert.equal(agent.GLOBAL.VAR_COUNT,values[results.findIndex(r=>r.status==='fulfilled')]);
});

windowsTest('a new run of the same thread retires an interrupted worker without discarding its export',async t=>{
  const {start}=await fixture(t);
  const agent=start(1);
  const {revision}=await agent.read();
  await new Promise(resolve=>setTimeout(resolve,10));
  const next=start(1,2);
  assert.equal((await next.read()).active,true);
  assert.equal((await agent.read()).active,false);
  await assert.rejects(agent.edit(revision,{SetVariableValue:123}),/завершено/);
  assert.equal((await exportWorker(agent.target(revision))).changes,0);
});

windowsTest('partial update preserves class and distinguishes selector metadata from ordinary controls',async t=>{
  const {start}=await fixture(t);
  const agent=start(1);
  const a=await agent.edit((await agent.read()).revision,{SetVariableValue:{class:'string',data:'a'}});
  const b=await agent.edit(a.revision,{SetVariableValue:'b'});
  const c=await workerAction({...agent.target(b.revision),mode:'after',id:100,action:'text',fields:{Selector:'h1',SaveText:'H'}});
  const d=await workerAction({...agent.target(c.revision),mode:'update',id:c.id,fields:{Selector:'div>ul>li'}});
  const e=await workerAction({...agent.target(d.revision),mode:'update',id:c.id,fields:{SaveText:'HEAD'}});
  const out=await exportWorker(agent.target(e.revision));
  const [v,s]=parseWorkerXml(await readFile(out.project,'utf8'));
  assert.equal(v.code,'VAR_COUNT = "b"');
  assert.equal(s.dat.p.css,'>CSS>div>ul>li');
  assert.equal(s.dat.d.find(x=>x.id==='SaveText').data,'HEAD');
  assert.doesNotMatch(s.code,/__basMcp/);
});

windowsTest('relative inserts, partial field edits and resets agree in the plan, runner and exported XML',async t=>{
  const {start,original,project}=await fixture(t);
  const copy=await readFile(project,'utf8');
  const agent=start(1);
  let {revision}=await agent.read();
  async function apply(mode,id,action,fields) {
    const result=await workerAction({...agent.target(revision),mode,id,action,fields});
    revision=result.revision;
    return result.id;
  }
  const last=await apply('after',100,'log',{LogText:'последний'});
  const first=await apply('before',last,'log',{LogText:'первый'});
  await apply('update',last,undefined,{LogText:'второй'});
  await apply('update',100,undefined,{SetVariableValue:{class:'string',data:'007'}});
  await apply('update',100,undefined,{SetVariableName:'LABEL'});
  const ids=[100,first,last,101];
  assert.deepEqual((await agent.read()).rows.map(r=>r.id),ids);
  assert.equal(agent.boundary(100),true);
  assert.equal(agent.GLOBAL.VAR_LABEL,'007');
  agent.boundary(100,'After');
  assert.deepEqual(agent.logs,['первый','второй']);
  const saved=await exportWorker(agent.target(revision));
  const rows=parseWorkerXml(await readFile(saved.project,'utf8'));
  assert.deepEqual(rows.map(r=>r.id),ids);
  assert.equal(rows[0].dat.d.find(f=>f.id==='SetVariableValue').class,'string');
  assert.equal(rows[0].code,'VAR_LABEL = "007"');
  for (const id of [first,last,100]) await apply('reset',id);
  assert.equal(agent.boundary(100),false);
  const reset=await exportWorker(agent.target(revision));
  assert.equal(reset.changes,0);
  assert.equal(await readFile(reset.project,'utf8'),source);
  assert.equal(await readFile(original,'utf8'),source);
  assert.equal(await readFile(project,'utf8'),copy);
});

windowsTest('an invalid runtime value keeps the original block enabled and a later revision recovers',async t=>{
  const {start}=await fixture(t);
  const agent=start(1);
  const {revision}=await agent.read();
  const bad=await agent.edit(revision,{SetVariableValue:{class:'expression',data:'[[MISSING]] + 1'}});
  assert.equal(agent.boundary(100),false);
  const failed=await agent.read();
  assert.deepEqual(failed.fault,{kind:'block',version:bad.version,id:100});
  assert.equal(failed.applied.length,0);
  await agent.edit(bad.revision,{SetVariableValue:25});
  assert.equal(agent.boundary(100),true);
  assert.equal(agent.GLOBAL.VAR_COUNT,25);
  assert.equal((await agent.read()).fault,null);
});

windowsTest('a pending HTTP block releases only its own continuation after the asynchronous callback',async t=>{
  const {start}=await fixture(t);
  const agent=start(1),other=start(2);
  const url='https://example.test/fixture';
  const request=await workerAction({...agent.target((await agent.read()).revision),
    mode:'before',id:100,action:'httpclientget',fields:{Value:url}});
  const update=await agent.edit(request.revision,{SetVariableValue:73});
  let resumed=0;
  agent.GLOBAL.__basMcpBefore(100,()=>{resumed++;});
  assert.equal(agent.requests.length,1);
  assert.equal(agent.requests[0].url,url);
  assert.equal(agent.requests[0].options.method,'GET');
  const waiting=await agent.read();
  assert.equal(waiting.received,update.version);
  assert.equal(waiting.applied.length,0);
  assert.equal(agent.GLOBAL.VAR_COUNT,undefined);
  assert.equal(other.boundary(100),false);
  assert.equal(other.requests.length,0);
  assert.equal(resumed,0);
  agent.requests[0].done();
  assert.equal(agent.GLOBAL.VAR_COUNT,73);
  assert.equal(agent.timers.length,1);
  assert.equal(agent.timers[0].ms,0);
  agent.timers[0].callback();
  assert.equal(resumed,1);
  assert.deepEqual((await agent.read()).applied.map(r=>r.id),[request.id,100]);
  const saved=await exportWorker(agent.target(update.revision));
  const [http]=parseWorkerXml(await readFile(saved.project,'utf8'));
  assert.equal(http.dat.s,'httpclientget');
  assert.equal(http.dat.d.find(f=>f.id==='Value').data,url);
});
