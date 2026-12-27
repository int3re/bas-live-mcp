import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, readdir, link, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname, resolve } from 'node:path';
import { projectStamp,saveProject } from '../save-project.mjs';

const xml = n => '<?xml version="1.0" encoding="UTF-8"?>\n<BrowserAutomationStudioProject><Script><![CDATA[VAR_NUM='+
  n+';]]></Script><Modules/></BrowserAutomationStudioProject>\r\n';
const sha = data => createHash('sha256').update(data).digest('hex');
const windowsTest = process.platform === 'win32' ? test : test.skip;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'bas-save-test-'));
  const previousRuntime = process.env.BAS_RUNTIME;
  t.after(async()=>{
    if (previousRuntime === undefined) delete process.env.BAS_RUNTIME;
    else process.env.BAS_RUNTIME = previousRuntime;
    assert.equal(dirname(resolve(dir)),resolve(tmpdir()));
    assert.match(basename(dir),/^bas-save-test-[A-Za-z0-9]+$/);
    await rm(dir,{recursive:true,force:true});
  });
  process.env.BAS_RUNTIME = join(dir,'apps','31.3.4');
  const name = "мой проект [1] & 'a'";
  const project = join(dir,name+'.xml').replaceAll('\\','/');
  const backup = join(dir,'projectbackups','2026.12.20',name+'.13.24.22.236.xml').replaceAll('\\','/');
  await mkdir(dirname(backup),{recursive:true});
  await writeFile(project,xml(1));
  await writeFile(backup,xml(2));
  const state={project,revision:'initial',busy:false};
  const input={project,revision:state.revision,diskStamp:sha(xml(1))};
  const c={calls:[],async request(op,args,timeout) {
    this.calls.push(op);
    if(op==='status') return {...state};
    assert.equal(op,'backup');
    assert.equal(timeout,36000);
    assert.deepEqual(args,{project,revision:'initial'});
    const snapshot={...state,backup};
    await this.onBackup?.(snapshot);
    return snapshot;
  }};
  const leftovers = async () => (await readdir(dir)).filter(n=>/\.(?:tmp|bak|lock)$/.test(n));
  return {dir,project,backup,state,input,c,leftovers};
}

windowsTest('bas_save commits a validated snapshot and keeps the previous XML byte-for-byte', async t=>{
  const {project,backup,input,c,leftovers}=await fixture(t);
  assert.equal(await projectStamp(project),input.diskStamp);
  const result=await saveProject(c,input);
  assert.equal(result.project,project);
  assert.equal(result.diskStamp,sha(xml(2)));
  assert.equal(result.revision,input.revision);
  assert.equal(result.backup,backup);
  assert.equal(await readFile(result.previous,'utf8'),xml(1));
  assert.equal(await readFile(project,'utf8'),xml(2));
  assert.equal(await readFile(backup,'utf8'),xml(2));
  assert.deepEqual(await leftovers(),[basename(result.previous)]);
  assert.deepEqual(c.calls,['status','backup','status','status']);
  await assert.rejects(saveProject(c,input),/XML изменён/);
});

windowsTest('record save protects environment defaults and retains missing modules without modifying the snapshot',async t=>{
  const {project,backup,input,c,state}=await fixture(t);
  const model=value=>'<ModelList><Model><Name>FIELD</Name><Value>'+value+'</Value></Model></ModelList>';
  const module='<Module Name="FixtureOnly" Installed="true"><![CDATA[archive]]></Module>';
  const original=xml(1).replace('<Modules/>','<Modules>'+module+'</Modules>'+model('original'));
  const snapshot=xml(2).replace('<Modules/>','<Modules/>'+model('sample-private-input'));
  await writeFile(project,original);
  await writeFile(backup,snapshot);
  c.dir=process.env.BAS_RUNTIME;
  state.workingProject=project+'.working.xml';
  c.session={working:state.workingProject,cwd:c.dir,sourceStamp:sha(original),protectedKeys:['FIELD']};
  input.diskStamp=sha(original);
  const r=await saveProject(c,input);
  const saved=await readFile(project,'utf8');
  assert.equal(sha(saved),r.diskStamp);
  assert.match(saved,/VAR_NUM=2/);
  assert.ok(saved.includes(module));
  assert.ok(saved.includes(model('original')));
  assert.equal(r.retainedModules,1);
  assert.equal(r.restoredDefaults,1);
  assert.ok(!saved.includes('sample-private-input'));
  assert.equal(await readFile(r.previous,'utf8'),original);
  assert.equal(await readFile(backup,'utf8'),snapshot);
});

windowsTest('record save detects external changes even after bas_read has refreshed the disk stamp',async t=>{
  const {project,input,c,state}=await fixture(t);
  state.workingProject=project+'.working.xml';
  c.session={working:state.workingProject,sourceStamp:input.diskStamp};
  await writeFile(project,xml(3));
  input.diskStamp=sha(xml(3));
  await assert.rejects(saveProject(c,input),/XML изменён/);
  assert.equal(await readFile(project,'utf8'),xml(3));
  assert.ok(!c.calls.includes('backup'));
});

windowsTest('rejects mismatched project, stale revision, busy editor and changed disk before backup',async t=>{
  const {project,input,state,c,leftovers}=await fixture(t);
  await assert.rejects(saveProject(c,{...input,project:'wrong.xml'}),/Проект/);
  await assert.rejects(saveProject(c,{...input,revision:'stale'}),/Проект/);
  state.busy=true;
  await assert.rejects(saveProject(c,input),/Проект/);
  state.busy=false;
  await writeFile(project,xml(3));
  await assert.rejects(saveProject(c,input),/XML изменён/);
  assert.ok(!c.calls.includes('backup'));
  assert.equal(await readFile(project,'utf8'),xml(3));
  assert.deepEqual(await leftovers(),[]);
});

windowsTest('rejects disk and editor races during backup, and a snapshot outside the BAS directory',async t=>{
  const {dir,project,state,input,c,leftovers}=await fixture(t);
  c.onBackup=async()=>{state.revision='new';};
  await assert.rejects(saveProject(c,input),/Проект/);
  state.revision=input.revision;
  c.onBackup=async snapshot=>{snapshot.backup=join(dir,'other.xml');await writeFile(snapshot.backup,xml(5));};
  await assert.rejects(saveProject(c,input),/путь снимка/);
  c.onBackup=async()=>writeFile(project,xml(4));
  await assert.rejects(saveProject(c,input),/XML изменён/);
  assert.equal(await readFile(project,'utf8'),xml(4));
  assert.deepEqual(await leftovers(),[]);
});

windowsTest('no symlink, hardlink, alternate data stream, UNC or non-project XML stamps', async t=>{
  const {dir,project}=await fixture(t);
  const path = join(dir,'copy.xml');
  for (const invalid of ['C:demo.xml','\\\\server\\share\\demo.xml',project+':x.xml',join(dir,'..','x.xml'),path])
    assert.equal(await projectStamp(invalid),null);
  await writeFile(path,'<Example/>');
  assert.equal(await projectStamp(path),null);
  const sub = join(dir,'inside');
  await mkdir(sub);
  await writeFile(join(sub,'demo.xml'),xml(1));
  const alias=join(dir,'alias');
  await symlink(sub,alias,'junction');
  assert.equal(await projectStamp(join(alias,'demo.xml')),null);
  await link(project, join(dir,'alias.xml'));
  assert.equal(await projectStamp(project),null);
});

windowsTest('malformed snapshots and changed state before commit never replace the project',async t=>{
  const {project,backup,input,c,leftovers}=await fixture(t);
  await writeFile(backup,xml(2).replace('</Script>','</Wrong>'));
  await assert.rejects(saveProject(c,input),/корректным XML/);
  await writeFile(backup,xml(2));
  c.calls=[];
  const original=c.request;
  c.request=async function(...args) {
    const response=await original.call(c,...args);
    if(c.calls.length===4) response.busy=true;
    return response;
  };
  await assert.rejects(saveProject(c,input),/Проект/);
  assert.equal(await readFile(project,'utf8'),xml(1));
  assert.deepEqual(await leftovers(),[]);
});

windowsTest('a staged XML changed after validation is rejected before replacement',async t=>{
  const {dir,project,input,c,leftovers}=await fixture(t);
  const original=c.request;
  c.request=async function(...args) {
    const response=await original.call(c,...args);
    if(c.calls.length===4) {
      const stage=(await leftovers()).find(n=>n.endsWith('.bak.tmp'));
      assert.ok(stage);
      await writeFile(join(dir,stage),xml(99));
    }
    return response;
  };
  await assert.rejects(saveProject(c,input),/XML изменён/);
  assert.equal(await readFile(project,'utf8'),xml(1));
  assert.deepEqual(await leftovers(),[]);
});
