// Opt-in Windows regression check. No playback or external navigation.
// The session owner can only close a BAS instance created for this random fixture.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {readFile,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {basename,dirname,join,normalize} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runtime,connect} from './connection.mjs';
import {channel} from './devtools.mjs';
import {preflightEditor,runEditorProgram} from './editor-program.mjs';
import {recordSession,samePath} from './record-session.mjs';
import {autoSave} from './autosave.mjs';
import {withClient} from './client.mjs';
import {startSession,trackFixture,finishSession,workspace} from './session-storage.mjs';

const route=process.argv[2]||'open';
assert.ok(['open','studio'].includes(route));
assert.equal(process.platform,'win32');
const dir=process.env.BAS_RUNTIME=await realpath(process.env.BAS_RECORD_TEST_RUNTIME||await runtime());
const version=basename(dir);
assert.equal(version,'31.5.0');
const digest=value=>createHash('sha256').update(value).digest('hex');
const receipts=new Map();
const ownerOf=p=>join(workspace,'autosaves',digest(normalize(p).toLowerCase()).slice(0,24));
// A constant compatibility probe. It reads no BAS globals and edits nothing.
async function probeSyntax(identity){
  const socket=await channel(identity);
  const parts=[['editor-check.mjs',function probe(op,input){
    const n=input?.n??0;
    if(n===0)throw Error('fixture diagnostic');
    return n+1;
  }]];
  try{
    const [report]=await preflightEditor(socket,identity,version,parts);
    console.log('Optional chaining probe',report.syntax,report.diagnostic||'');
    if(report.syntax==='es5')assert.match(report.diagnostic,/editor-check\.mjs:2:\d+/);
    const run=n=>runEditorProgram(socket,identity,version,parts,'sample',{n});
    assert.equal(await run(72),73);
    await assert.rejects(run(0),/editor-check\.mjs:3:\d+.*fixture diagnostic/);
  }finally{socket.close();}
}
const source=(await readFile(join(workspace,'examples','BAS-MCP-Demo.xml'),'utf8'))
  .replace('<EngineVersion>31.3.4</EngineVersion>','<EngineVersion>'+version+'</EngineVersion>')
  .replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,block=>[
    'section_start("Work",200)!','function Work()','{','section_insert()',block.replace('100','201'),'}','section_end()!',
    block,block.replace('100','101'),block.replace('100','102')
  ].join('\n'));
const root=await startSession(join(workspace,'.lab','record-'+randomBytes(3).toString('hex')),'fixture');
const project=join(root,'Проект 6.xml').replaceAll('\\','/');
function info(s) {
  return JSON.stringify({state:s.state,background:s.background,mode:s.mode,pid:s.basPid,actions:s.availableActions,
    pathVerified:s.toolbarPathVerified,matched:s.projectMatches,transition:s.operationState||s.recordAction,
    busy:s.busy,ready:s.editorReady,phase:s.actionUpdate?.phase,save:s.autoSave?.state,modified:s.recordModified});
}
async function run(call){
  const before=await call('bas_status');
  assert.equal(before.state,'disconnected','An existing Studio must stay untouched.');
  let s=await call('bas_open',{project,mode:'studio'});
  console.log('Studio',info(s));
  assert.ok(s.background && s.launchRequested && s.projectMatches && s.workingProject);
  assert.equal(s.state,'studio_ready');
  const pid=s.basPid,working=s.workingProject;
  assert.ok(s.availableActions.includes('record'));
  s=route==='open'?await call('bas_open',{project,mode:'record',waitForEditor:true}):
    await call('bas_studio',{controlId:s.controlId,action:'record'});
  console.log('Record via '+route,info(s));
  assert.equal(s.recordAction||s.operationState,'invoked');
  for(let n=0;n<30 && !s.editorReady;n++){
    await delay(350);
    s=await call('bas_status');
    assert.ok(!s.basPid || s.basPid===pid);
  }
  assert.ok(s.background && s.editorReady && !s.running && s.basPid===pid && s.workingProject===working && s.project===project,info(s));
  const read=(id,extra={})=>call('bas_read',{project,...(id?{id}:{}),...extra});
  const preflight=await call('bas_editor_preflight',{project});
  console.log('Preflight',preflight.version,[...preflight.scenario,...preflight.toolbox].map(x=>x.file+'='+x.syntax).join(','));
  assert.equal(preflight.executed,false);
  const initial=await read();
  console.log('Tree',initial.rows.map(r=>[r.id,r.type,r.parentId]));
  assert.equal(initial.diskStamp,digest(source));
  let revision=initial.revision;
  const verify=async receipt=>{
    assert.ok(receipt?.verified,JSON.stringify(receipt));
    receipts.set(receipt.path,{...receipt,owner:ownerOf(project)});
    assert.equal(digest(await readFile(receipt.path)),receipt.stamp);
    assert.ok(receipt.bas?.verified,JSON.stringify(receipt.bas));
    assert.equal(await readFile(project,'utf8'),source);
  };
  const change=async(name,args,plan=true)=>{
    console.log('Checking',name);
    const input={project,revision,...args};
    if(plan){
      const preview=await call(name,{...input,apply:false});
      assert.ok(preview.preview && !preview.changed && preview.revision===revision);
      input.apply=true;
    }
    const result=await call(name,input);
    assert.ok(result.changed && result.revision!==revision,JSON.stringify(result).slice(0,540));
    revision=result.revision;
    await verify(result.autoSave);
    return result;
  };
  await change('bas_disable_actions',{ids:[100,101]});
  assert.equal((await read(100)).action.attributes.donotexecuteduringrecord,true);
  await change('bas_enable_actions',{ids:[100,101]});
  assert.equal((await call('bas_task_meta_get',{project,id:101})).attributes.donotexecuteduringrecord,false);
  const flags={color:'3',is_fold:true,is_favorite:true,donotexecuteduringrecord:true};
  await change('bas_task_meta_set',{id:100,attributes:flags});
  assert.deepEqual((await read(100)).action.attributes,flags);
  await change('bas_duplicate_function',{name:'Work',newName:'CopyWork'});
  assert.equal((await call('bas_function_schema_get',{project,name:'CopyWork'})).name,'CopyWork');
  await change('bas_move_actions',{start:102,anchor:100,where:'before'});
  assert.deepEqual((await read()).rows.filter(r=>[100,101,102].includes(r.id)).map(r=>r.id),[102,100,101]);
  await change('bas_editor_batch',{edits:[{kind:'comment',id:101,comment:'Checked'},
    {kind:'move',start:102,anchor:101,where:'after'}]});
  assert.equal((await read(101)).action.comment,'Checked');
  await change('bas_function_schema_set',{name:'Work',schema:{description_ru:'Тест',
    params:[{name:'count',type:'Number',default:0}],return:{has:true,type:'Object',fields:[{key:'ok',default_variable:'OK'}]},rv:'RESULT'}});
  const header=await call('bas_native_schema',{project,id:200});
  assert.equal(header.attributes.fd.p[0].name,'count');
  assert.equal(header.schema.rv,'RESULT');
  assert.equal(header.schema.return.fields[0].key,'ok');
  await change('bas_task_meta_set',{id:200,attributes:{fd:{description_ru:'Задача'}}});
  const updatedSchema=await call('bas_function_schema_get',{project,name:'Work'});
  assert.equal(updatedSchema.schema.description_ru,'Задача');
  assert.equal(updatedSchema.schema.params[0].name,'count');
  const form=await call('bas_native_schema',{project,action:'asyncfunction_call',functionName:'Work'});
  const arg=form.fields.find(f=>f.id.startsWith('ParamId_'));
  console.log('Async controls',form.fields.map(f=>f.id));
  assert.ok(arg);
  const asyncBlock=await change('bas_native_action',{action:'asyncfunction_call',mode:'after',id:102,
    fields:{FunctionName:'Work',[arg.id]:3,ResultThreadId:'JOB',ThreadList:'THREADS'}},false);
  const asyncId=asyncBlock.added[0].id;
  assert.equal((await call('bas_native_schema',{project,id:asyncId})).fields.find(f=>f.id===arg.id).data,'3');
  const generated=(await read(asyncId)).action.code;
  assert.match(generated,/_thread_start\([\s\S]*"count"\s*:\s*\(\s*3\s*\)[\s\S]*\)!/);
  await change('bas_native_action',{id:asyncId,mode:'update',fields:{[arg.id]:7}},false);
  assert.match((await read(asyncId)).action.code,/"count"\s*:\s*\(\s*7\s*\)/);
  const opened=await change('bas_native_action',{action:'openbrowser',mode:'after',id:100},false);
  const browser=await call('bas_native_schema',{project,id:opened.added[0].id});
  assert.equal(browser.action,'openbrowser');
  assert.equal(browser.attributes.donotexecuteduringrecord,false);
  const inserted=await change('bas_edit',{mode:'after',id:101,code:'log("hello")'},false);
  const id=inserted.added[0].id;
  const warn=await call('bas_edit',{project,revision,mode:'update',apply:false,id,code:'_call_function(Work,{count:3})'});
  assert.equal(warn.warnings[0].type,'BAS_ASYNC_MARKER');
  const code='VAR_EDITOR_CHECK = 73;\nlog("обновлено")';
  await change('bas_edit',{mode:'update',id,code});
  const updated=(await read(id)).action;
  assert.equal(updated.id,id);
  assert.equal(updated.source,code);
  assert.equal(updated.dat.d[0].data,code);
  assert.equal((await call('bas_native_schema',{project,id})).fields[0].data,code);
  // The project's private cwd has the same version basename and its own
  // discovery port. Reading it directly tests an unmanaged client against
  // this very editor, with no change to the launch manifest or installed BAS.
  const session=await recordSession(dir);
  assert.ok(session?.background && session.pid===pid && samePath(working,session.working));
  const direct=await connect({dir:session.cwd});
  try{
    assert.equal(direct.session,undefined);
    const saved=digest(await readFile(working));
    const current=await direct.request('status');
    assert.ok(samePath(current.project,working) && !current.workingProject && current.revision===revision);
    await probeSyntax(direct.identity);
    const manual=await direct.request('v2',{project:current.project,command:'batch',revision,requestId:randomUUID(),
      apply:true,edits:[{kind:'comment',id,comment:'Direct Record'}]});
    assert.equal(manual.changed,true);
    revision=manual.revision;
    const snapshot=await autoSave(direct,manual);
    assert.equal(snapshot.verified,true,JSON.stringify(snapshot));
    receipts.set(snapshot.path,{...snapshot,owner:ownerOf(working)});
    assert.equal(snapshot.bas.state,'snapshot_only');
    assert.equal(digest(await readFile(working)),saved);
    assert.equal((await call('bas_read',{project:snapshot.path,id,source:'xml'})).action.comment,'Direct Record');
    const unsaved=await call('bas_status');
    console.log('Direct snapshot',info(unsaved));
    assert.equal(unsaved.recordModified,true);
  }finally{direct.close();}
  await assert.rejects(call('bas_autosave',{project,revision,diskStamp:'0'.repeat(64)}),/diskStamp/);
  const latest=await call('bas_autosave',{project,revision,diskStamp:initial.diskStamp});
  await verify(latest);
  for(const path of [latest.path,working]){
    const get=async id=>(await call('bas_read',{project:path,source:'xml',id})).action;
    assert.equal((await get(id)).source,code);
    assert.deepEqual((await get(100)).attributes,flags);
    assert.equal((await get(200)).attributes.fd.rv,'RESULT');
  }
  const end=await call('bas_status');
  assert.equal(end.recordModified,false);
  assert.equal(end.autoSave.verified,true);
  assert.equal(end.autoSave.bas.verified,true);
  assert.equal(end.basPid,pid);
  const step=await call('bas_step',{project,revision,id,steps:1});
  assert.equal(step.stop,'steps_done');
  const variables=await call('bas_variables',{project,names:['EDITOR_CHECK']});
  assert.equal(variables.variables.EDITOR_CHECK.value,'73');
  assert.equal(await readFile(project,'utf8'),source);
  console.log('Verified',info(end),end.actions,'actions');
}
try{
  await writeFile(project,source,{flag:'wx'});
  await trackFixture(project);
  await withClient(run);
}finally{
  for(const [file,r] of receipts){
    if(await realpath(file)!==join(r.owner,r.kind,basename(project)) || digest(await readFile(file))!==r.stamp)continue;
    await unlink(file);
    await rmdir(dirname(file)).catch(()=>{});
    await rmdir(r.owner).catch(()=>{});
  }
  await finishSession(root);
}
