import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {basename,dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,realpath,rm,writeFile,readdir} from 'node:fs/promises';
import {saveVerified,autoSave,upgradedCopy,buildSnapshot} from '../autosave.mjs';
import {syncRecordSave} from '../record-save.mjs';
import {inspectWorkerXml} from '../worker-xml.mjs';
import {saveChange,startUpgrade} from '../editor-maintenance.mjs';
import {updateActions} from '../action-update.mjs';
import {runInNewContext} from 'node:vm';

const digest=x=>createHash('sha256').update(x).digest('hex');
const original=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
const demo=inspectWorkerXml(original,{includeFunctions:true});
const script=demo.script.replace('VAR_COUNT=42;','VAR_COUNT = 42;');
async function fixture(t) {
  const parent=await realpath(tmpdir());
  const root=await mkdtemp(join(parent,'bas-verified-'));
  t.after(async()=>{
    assert.equal(dirname(await realpath(root)),parent);
    assert.match(basename(root),/^bas-verified-[a-zA-Z0-9]{6}$/);
    await rm(root,{force:true,recursive:true});
  });
  const project=join(root,'Копия.xml');
  await writeFile(project,original,{flag:'wx'});
  const live={project,revision:'r1',workingProject:join(root,'work.xml'),script,actions:1,
    structure:[[100,0,'setvariable']],busy:false,running:false,
    actionUpdate:{source:'31.3.4',target:'31.5.0',phase:'complete'}};
  const calls=[];
  const c={session:{working:live.workingProject,source:project,mode:'record',sourceStamp:digest(original)},
    version:'31.5.0',async request(op) {calls.push(op);return structuredClone(live);}};
  const options={base:join(root,'out'),validate:async()=>{}};
  return {c,live,calls,project,options};
}

test('manual Record writes a verified separate snapshot only, guards diskStamp and editor identity',{skip:process.platform!=='win32'},async t=>{
  const {c,live,project,options,calls}=await fixture(t);
  delete c.session;
  delete live.workingProject;
  const p={project,revision:live.revision,diskStamp:digest(original)};
  const receipt=await saveVerified(c,p,{base:options.base});
  assert.equal(receipt.verified,true);
  assert.equal(receipt.bas.verified,false);
  assert.equal(receipt.bas.state,'snapshot_only');
  assert.equal(receipt.bas.operation,'not_started');
  assert.equal(await readFile(project,'utf8'),original);
  assert.equal(calls.filter(n=>n==='capture').length,2);
  await assert.rejects(saveVerified(c,{...p,diskStamp:'a'.repeat(64)},options),/diskStamp/);
  await assert.rejects(saveVerified(c,p,{...options,validate:async()=>{live.project='D:/switched.xml';}}),/проект/);
  assert.equal(digest(await readFile(receipt.path)),receipt.stamp);
});

async function recordFixture(t) {
  const {c,live}=await fixture(t);
  Object.assign(c.session,{id:'fixture',pid:42});
  const bytes=original.replace(demo.script,live.script);
  await writeFile(c.session.working,original,{flag:'wx'});
  const ui={modified:true,controlId:'fixture-window',saves:0};
  const options={getSession:async()=>({...c.session}),sleep:async()=>{},attempts:4,
    async control(dir,session,id) {
      if (!id) return {state:'ready',modified:ui.modified,controlId:ui.controlId};
      ++ui.saves;
      assert.equal(session.working,live.workingProject);
      assert.equal(id,ui.controlId);
      await writeFile(session.working,bytes);
      ui.modified=false;
      return {state:'invoked'};
    }};
  return {c,live,options,ui,bytes};
}

test('native Record save requires a clean title and the exact working script, skips repeat clicks',async t=>{
  const {c,live,options,ui,bytes}=await recordFixture(t);
  const receipt=await syncRecordSave(c,live,options);
  assert.deepEqual(receipt,{state:'saved',verified:true,modified:false,operation:'invoked',workingStamp:digest(bytes)});
  assert.equal((await syncRecordSave(c,live,options)).state,'already_saved');
  assert.equal(ui.saves,1);
  assert.equal(await readFile(live.project,'utf8'),original);
});

test('a lost native reply may be confirmed by disk and title, never redispatched',async t=>{
  const {c,live,options,ui,bytes}=await recordFixture(t);
  let polls=0;
  options.control=async (_,session,id)=>{
    if (id) {++ui.saves;return {state:'result_unknown'};}
    return {state:'ready',controlId:ui.controlId,modified:++polls<=2};
  };
  options.sleep=async()=>{if (polls===3) await writeFile(live.workingProject,bytes);};
  const result=await syncRecordSave(c,live,options);
  assert.equal(result.verified,true);
  assert.equal(result.operation,'result_unknown');
  assert.equal(ui.saves,1);
});

test('a clean title alone or an unchanged dirty title cannot verify a native save',async t=>{
  const {c,live,options,ui}=await recordFixture(t);
  ui.modified=false;
  assert.equal((await syncRecordSave(c,live,options)).reason,'working_file_mismatch');
  assert.equal(ui.saves,0);
  options.control=async (_,session,id)=>{
    if (id) {++ui.saves;return {state:'invoked'};}
    return {state:'ready',controlId:ui.controlId,modified:true};
  };
  assert.equal((await syncRecordSave(c,live,options)).reason,'still_modified');
  assert.equal(ui.saves,1);
});

test('native save rejects original paths, stale or busy sessions and a changed source',async t=>{
  const {c,live,options,ui}=await recordFixture(t);
  const refuse=async (client,state=live,config=options)=>{
    const result=await syncRecordSave(client,state,config);
    assert.equal(result.verified,false);
    assert.equal(result.operation,'not_started');
    assert.equal(ui.saves,0);
  };
  await refuse({...c,session:{...c.session,working:live.project}},{...live,workingProject:live.project});
  await refuse(c,live,{...options,getSession:async()=>({...c.session,pid:43})});
  await refuse(c,live,{...options,control:async()=>({state:'unavailable'})});
  for (const change of [{running:true},{busy:true},{blocked:true},{revision:'other'},{workingProject:live.project}]) {
    let checks=0;
    await refuse({...c,request:async()=>++checks===1?live:{...live,...change}});
  }
  await writeFile(live.project,original+'\n');
  await refuse(c);
});

test('a different Record window during save invalidates the result',async t=>{
  const {c,live,options,ui}=await recordFixture(t);
  options.sleep=async()=>{ui.controlId='replacement';};
  assert.equal((await syncRecordSave(c,live,options)).reason,'record_window_changed');
  assert.equal(ui.saves,1);
});

test('migration and edits use different atomic outputs, stable revision, original defaults and source hash',async t=>{
  const {c,live,calls,project,options}=await fixture(t);
  const a=await saveVerified(c,live,{...options,upgrade:true});
  assert.deepEqual(calls,['capture','capture','status']);
  assert.equal(a.version,'31.5.0');
  assert.equal(a.verified,true);
  const cached=await upgradedCopy(project,digest(original),'31.5.0',options.base);
  assert.equal(inspectWorkerXml(cached.bytes.toString()).script,script);
  assert.equal(await upgradedCopy(project,digest(original+' '),'31.5.0',options.base),null);
  assert.equal(await upgradedCopy(project,digest(original),'31.6.0',options.base),null);
  live.script=script.replace('42;','43;');
  const b=await saveVerified(c,live,options);
  assert.notEqual(a.path,b.path);
  assert.equal(await readFile(project,'utf8'),original);
  assert.equal(inspectWorkerXml(await readFile(b.path,'utf8')).script,live.script);
  assert.equal((await saveVerified(c,live,options)).stamp,b.stamp);
  assert.deepEqual(await readdir(dirname(b.path)),[basename(project)]);
  await writeFile(a.path,'manual changes');
  assert.equal(await upgradedCopy(project,digest(original),'31.5.0',options.base),null);
  await assert.rejects(saveVerified(c,live,{...options,upgrade:true}),/изменён извне/);
  assert.equal(await readFile(a.path,'utf8'),'manual changes');
});

test('wrong revision, changed generation, failed validation and disk conflicts preserve last good result',async t=>{
  const {c,live,project,options}=await fixture(t);
  const saved=await saveVerified(c,live,options);
  const baseline=await readFile(saved.path);
  const input={project,revision:live.revision};
  for (const change of [{revision:'r2'},{busy:true},{running:true},{workingProject:project},
    {script:script.replace('42;','47;')},{structure:[[100,1,'if']]}]) {
    const prior=structuredClone(live);
    await assert.rejects(saveVerified(c,input,{...options,validate:async()=>Object.assign(live,change)}));
    Object.assign(live,prior);
  }
  await assert.rejects(saveVerified(c,input,{...options,validate:async()=>{throw Error('rejected')}}),/rejected/);
  await assert.rejects(saveVerified(c,input,{...options,validate:()=>writeFile(project,original+' ')}));
  assert.deepEqual(await readFile(saved.path),baseline);
  assert.deepEqual(await readdir(dirname(saved.path)),[basename(project)]);
  assert.equal(await readFile(project,'utf8'),original+' ');
});

test('migrations reject changed block hierarchy, broken generated code and incomplete updates',async t=>{
  const {live}=await fixture(t);
  for(const delta of [{structure:[]},{actions:2},{script:'fail("Code has not been generated.");'},
    {actionUpdate:{...live.actionUpdate,phase:'updating'}},{actionUpdate:{...live.actionUpdate,target:'30.1.0'}}])
    assert.throws(()=>buildSnapshot(original,{...live,...delta},true));
  const pending=buildSnapshot(original,{...live,actionUpdate:{...live.actionUpdate,phase:'pending'}},false);
  assert.equal(pending.engine,'31.3.4');
});

test('does not save a playing script or opt-out and never auto-upgrades foreign sessions',async t=>{
  const {c,live,calls,options}=await fixture(t);
  assert.equal((await autoSave(c,{...live,running:true},options)).state,'deferred');
  c.session.autoSave=false;
  assert.equal((await saveChange(c,live)).autoSave.state,'disabled');
  c.session.autoUpdateActions=true;
  for (const phase of ['current','downgrade','errors','unknown','review']) {
    const state={...live,actionUpdate:{phase}};
    assert.equal(await startUpgrade(c,state,{automatic:true}),state);
  }
  c.session.working='other.xml';
  await assert.rejects(startUpgrade(c,live),/рабочая копия/);
  assert.deepEqual(calls,[]);
});

test('real Windows XML validation accepts the expected script, rejects malformed resource XML', {skip:process.platform!=='win32'},async t=>{
  const {c,live,project,options}=await fixture(t);
  const result=await saveVerified(c,live,{base:options.base,upgrade:true});
  const old=await readFile(result.path);
  const broken=original.replace('<Modules/>','<Modules>');
  await writeFile(project,broken);
  c.session.sourceStamp=digest(broken);
  await assert.rejects(saveVerified(c,live,{base:options.base,upgrade:true}),/System.Xml/);
  assert.deepEqual(await readFile(result.path),old);
});

test('native updater rejects a successful regeneration that reset explicit inputs to defaults',async()=>{
  const task={id:100,get:()=>'',toJSON:()=>({id:100})};
  const list=[{id:100,index:0,dat:{s:'setvariable',d:[{id:'name',data:'COUNT'}]}}];
  const App={utils:{filterTasks:()=>list}};
  const model={runSequence:0,get:key=>key==='successCount'?1:0};
  const context={window:{App,_ActionUpdater:{model}},App,_A:{setvariable:{}},_TaskCollection:{length:1,
    at:()=>task,map:fn=>[fn(task)]},_UndoManager:{TotalSaves:1,OnChange(){},CurrentChanges:[]},
    _MainView:{},_GobalModel:{get:()=>false},
    api:{ProjectBackup:async()=>({success:true,backup_path:'backup'}),
      UpdateTasksCode:async()=>true,
      TaskDat:()=>({s:'setvariable',d:[{id:'name',is_def:true,data:'NEW_VARIABLE'}]}),
      async ProjectEditBatch() {
        try {return await this.ProjectSetComments();}
        catch {return {success:false,rolled_back:true};}
      }},
    updateState:()=>({phase:'pending',source:'31.3.4',target:'31.5.0'})};
  runInNewContext('('+updateActions.toString()+')({runtime:"31.5.0"},{api,project:()=>"a",revision:()=>"v",assertTarget:()=>{},updateState})',context);
  await new Promise(resolve=>setImmediate(resolve));
  const job=context.window.__basMcpActionUpdate;
  assert.equal(job.reason,'inputs_reset');
  assert.equal(job.phase,'errors');
  assert.equal(job.rolledBack,true);
  assert.deepEqual([...job.failedIds],[100]);
});

test('native updater recognizes a fully processed list, rejects partial and broken work without starting a batch',()=>{
  const tasks=[{id:12,index:1,dat:{s:'log'}}];
  function check(finished,phase,seq) {
    const App={utils:{filterTasks:()=>tasks}};
    const model={runSequence:seq,get:()=>finished,isSuccessfulUpdate:()=>true};
    const noop=()=>{throw Error('Unexpected mutation')};
    const context={window:{App,_ActionUpdater:{model}},App,_A:{log:{}},_TaskCollection:{at:()=>({id:12})},
      _UndoManager:{TotalSaves:1,OnChange:noop},
      api:{ProjectEditBatch:noop,ProjectBackup:noop,UpdateTasksCode:noop},
      updateState:()=>({phase,source:'31.3.4',target:'31.5.0'})};
    runInNewContext('('+updateActions.toString()+')({runtime:"31.5.0"},{api,project:()=>"a",revision:()=>"v",updateState})',context);
    return context.window.__basMcpActionUpdate;
  }
  assert.equal(check(tasks,'check_scope',1).method,'native_existing');
  assert.equal(check([{id:13}],'check_scope',1).phase,'review');
  tasks[0].isDatDamaged=true;
  assert.equal(check([],'pending',0).phase,'errors');
});
