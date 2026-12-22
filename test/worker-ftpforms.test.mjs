import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {installed,projectFormsForModules,compileTemplate,projectTemplates,templateSource} from '../worker-templates.mjs';
import {exportWorkerXml,parseWorkerXml} from '../worker-xml.mjs';

const inventory=await installed();
const select=enabled=>projectFormsForModules('<ModulesMetaJson>'+JSON.stringify({FTP:enabled})+'</ModulesMetaJson>',inventory)
  .filter(form=>form.module==='FTP');
const forms=select(true);
const find=name=>forms.find(f=>f.action===name);
const compile=(action,fields)=>compileTemplate(find(action),fields);
const rebound=rows=>projectTemplates(rows,'p',inventory.ids,forms);

test('local FTP forms require an enabled module and only offer the verified subset',()=>{
  assert.equal(forms.length,15);
  assert.deepEqual(select(false),[]);
  assert.deepEqual(select(undefined),[]);
  assert.ok(forms.every(f=>f.requiresModule && f.localFtp));
  assert.equal(find('FTP_RunCommand'),undefined);
  assert.equal(find('FTP_CalculateChecksum'),undefined);
  assert.deepEqual(find('FTP_Config').fields.map(f=>f.id),['Protocol','Host','Port','Timeout']);
});

test('native FTP XML retains all controls, rebinds and refuses changed anonymous constants or snippets',async()=>{
  const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');
  const xml=exportWorkerXml(demo,forms.map((form,i)=>({...compileTemplate(form),mode:'before',id:900+i,anchor:100})));
  const rows=parseWorkerXml(xml).slice(0,-1);
  const local=rebound(rows);
  assert.deepEqual(local.map(f=>f.action),forms.map(f=>f.action));
  const setup=rows.find(r=>r.action==='FTP_Config');
  assert.equal(setup.dat.d.length,6);
  assert.deepEqual(rows.find(r=>r.action==='FTP_Create').dat.d.map(d=>d.type),['constr','check','check']);
  assert.equal(compileTemplate(local.find(f=>f.action==='FTP_WriteFile'),{Value:'изменено'}).op.f.Value,'изменено');
  for(const id of ['Host','Port','Username','Password']) {
    const bad=structuredClone(setup);
    bad.dat.d.find(f=>f.id===id).data='other';
    assert.deepEqual(rebound([bad]),[]);
  }
  assert.deepEqual(rebound(rows.map(row=>({...row,code:row.code+'\nextra()'}))),[]);
});

test('FTP endpoint, references, paths, flags and file ownership cannot be overridden through controls',()=>{
  for(const fields of [{Protocol:'SSH'},{Host:'example.com'},{Port:'22'},{Timeout:1},{Username:'someone'},{Password:'other'}])
    assert.throws(()=>compile('FTP_Config',fields));
  for(const FilePath of ['../test.txt','out/../note.txt','out/sub/f.txt','out/NUL.txt','out/con.txt','out/file.exe','out/[[OTHER]].txt','out/a.txt\n'])
    assert.throws(()=>compile('FTP_ReadFile',{FilePath}));
  for(const [name,fields] of [['FTP_WriteFile',{Value:'[[INPUT]]'}],['FTP_WriteFile',{Check3:true}],
    ['FTP_Search',{Mask:'*/*'}],['FTP_Search',{Check3:true}],['FTP_Create',{Check2:true}],
    ['FTP_ListToFile',{Value:'42'}],['FTP_Upload',{FilePath:'data/user.txt'}],
    ['FTP_Download',{DestinationPath:'C:/file.txt'}],['FTP_Copy',{CopyPath:'out/note.txt'}]])
    assert.throws(()=>compile(name,fields));
});
function worker(t) {
  let inputs;
  const calls=[],GLOBAL={};
  const ctx={GLOBAL,_FTP_PROTOCOL:'',_FTP_CONFIG:{host:''},_FTP_CONNECTION_ID:'test-'+t,
    __basMcpNetworkDone(){},__basMcpParam:(k,v)=>v?'VAR_'+inputs[k]:inputs[k],_get_application_process_id:()=>1050,
    thread_number:()=>t,_call_function:(fn,params)=>calls.push({fn,params}),_result_function:()=>['line'],
    FTP_Config(protocol,host,port,user,pass){
      ctx._FTP_PROTOCOL=protocol;
      ctx._FTP_CONFIG={host,port,user,pass,username:user,password:pass};
    }};
  for(const f of forms) if(f.action!=='FTP_Config') ctx[f.action]=f.action;
  runInNewContext(templateSource(forms).replace(/\)!(?=\r?\n)/g,');'),ctx);
  return {calls,ctx,invoke(action,fields,overrides){
    inputs={...compile(action,fields).op.f,...overrides};
    GLOBAL.__basMcpLibrary[find(action).key]();
  }};
}
test('two workers isolate names and allow only their own downloaded copies and read-back lists',()=>{
  const a=worker(1),b=worker(2);
  for(const w of [a,b]) {
    assert.throws(()=>w.invoke('FTP_ReadFile'));
    w.invoke('FTP_Config');
    assert.throws(()=>w.invoke('FTP_Config'));
    assert.throws(()=>w.invoke('FTP_Upload'));
    assert.throws(()=>w.invoke('FTP_Delete'));
    w.invoke('FTP_WriteFile');
    assert.throws(()=>w.invoke('FTP_ReadFile',{}, {FilePath:'../note.txt'}));
  }
  assert.notEqual(a.calls[0].params.FilePath,b.calls[0].params.FilePath);
  a.invoke('FTP_Download');
  a.invoke('FTP_Upload');
  assert.equal(a.calls[1].params.DestinationPath+'/note.txt',a.calls[2].params.FilePath);
  a.invoke('FTP_ReadFile',{FilePath:'uploaded/note.txt'});
  assert.equal(a.calls[3].params.FilePath,a.calls[2].params.DestinationPath+'/note.txt');
  assert.throws(()=>a.invoke('FTP_ReadFile',{FilePath:'uploaded/other.txt'}));
  assert.throws(()=>b.invoke('FTP_Upload'));
  a.invoke('FTP_FileToList');
  a.invoke('FTP_ListToFile',{}, {Value:['line']});
  assert.throws(()=>a.invoke('FTP_ListToFile',{}, {Value:['different']}));
  a.invoke('FTP_Delete');
  assert.throws(()=>a.invoke('FTP_ReadFile'));
  a.invoke('FTP_Close');
  assert.throws(()=>a.invoke('FTP_Search'));
  b.ctx._FTP_CONFIG.host='different';
  assert.throws(()=>b.invoke('FTP_ReadFile'));
});
