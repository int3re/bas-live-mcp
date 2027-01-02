import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {basename,dirname,join,resolve} from 'node:path';
import {lstat,mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {cleanLocalBuilds,fastWorkspace,markDemo,rememberCopy,setOwner,startSession,sweep,trackFixture} from '../session-storage.mjs';

const idle=async()=>true;
const absent=async path=>assert.rejects(lstat(path),{code:'ENOENT'});
const dead=2147483646;
const text=path=>readFile(path,'utf8');

test('2.0 build cleanup respects an active owner, the project scope and foreign files across repeated sweeps',async t=>{
  const base=await sandbox(t);
  const make=async id=>{
    const root=join(base,'.lab','exe-'+id);
    const dist=join(root,'McpLab'+id);
    await mkdir(dist,{recursive:true});
    const exe=join(dist,'McpLab'+id+'.exe'),xml=join(dist,'project.xml');
    await writeFile(exe,'fixture');
    await writeFile(xml,'keep');
    await markDemo(root,'packing',base);
    return {root,exe,xml};
  };
  const owned=await make('ac000001'),other=await make('ac000002');
  await markDemo(other.root,'closed',base);
  const clean=()=>cleanLocalBuilds(['ac000001'],{base,idle});
  assert.equal((await clean()).active,1);
  assert.equal(await text(owned.exe),'fixture');
  await markDemo(owned.root,'closed',base);
  assert.equal((await clean()).cleaned,1);
  await absent(owned.exe);
  assert.equal((await clean()).cleaned,0);
  assert.equal(await text(other.exe),'fixture');
  assert.equal(await text(owned.xml),'keep');
  await assert.rejects(cleanLocalBuilds(['../other'],{base,idle}));
});
async function sandbox(t) {
  const parent=await realpath(tmpdir());
  const base=await mkdtemp(join(parent,'bas-gc-'));
  t.after(async()=>{
    assert.equal(dirname(await realpath(base)),parent);
    assert.match(basename(base),/^bas-gc-\w{6}$/);
    await rm(base,{recursive:true,force:true});
  });
  return base;
}
async function record(base) {
  const root=await startSession(join(base,'.runtime','record','f'.repeat(20),randomUUID()),'record',base);
  const cwd=join(root,'apps','31.3.4');
  await mkdir(join(cwd,'prof'),{recursive:true});
  await writeFile(join(cwd,'prof','Cache'),'bytes');
  await mkdir(join(root,'xml'));
  return {root,cwd};
}

test('live owner, bound PID, restart, unknown storage, busy workers and failed process probe are protected',async t=>{
  const base=await sandbox(t);
  const {root,cwd}=await record(base);
  const other=join(dirname(root),randomUUID());
  await mkdir(other);
  await writeFile(join(cwd,'MongoWrapper.dll'),'test component');
  assert.equal((await sweep({base,idle})).active,1);
  await setOwner(root,dead,base);
  const session=join(dirname(root),'session.json');
  await writeFile(session,JSON.stringify({id:basename(root),pid:process.pid}));
  assert.equal((await sweep({base,idle})).active,1);
  await writeFile(session,JSON.stringify({id:basename(root),pid:dead}));
  assert.equal((await sweep({base,idle:async()=>false})).deferred,1);
  assert.equal((await sweep({base,idle:async()=>{throw Error('offline');}})).errors.length,1);
  const before=await sweep({base,idle,apply:false});
  assert.equal(before.ready,1);
  assert.equal(before.unmanaged,1);
  assert.equal(await text(join(cwd,'prof','Cache')),'bytes');
  assert.equal(await text(join(cwd,'MongoWrapper.dll')),'test component');
  await writeFile(join(base,'.opening'),'busy');
  assert.equal((await sweep({base,idle})).deferred,1);
  await writeFile(join(base,'.opening'),JSON.stringify({format:1,owner:dead}));
  assert.equal((await sweep({base,idle})).cleaned,1);
  await absent(root);
  assert.deepEqual(await readdir(other),[]);
  assert.equal((await sweep({base,idle})).ready,0);
});

test('orphaned Studio keeps edits, project backups, evidence, and never descends into a junction',async t=>{
  const base=await sandbox(t);
  const {root,cwd}=await record(base);
  const original=join(base,'user.xml'),working=join(root,'xml','user.xml');
  await writeFile(original,'original');
  await writeFile(working,'original');
  await rememberCopy(root,working,original,base);
  await writeFile(working,'edited');
  const protectedPaths=['projectbackups/saved.xml','logs/log.txt','apps/31.3.4/prof/backup.bak',
    'apps/31.3.4/prof/export.xml','apps/31.3.4/prof/result-1.json','data/output/user.txt'];
  for(const name of protectedPaths) {
    await mkdir(dirname(join(root,name)),{recursive:true});
    await writeFile(join(root,name),name);
  }
  const install=join(base,'installed');
  await mkdir(install);
  await writeFile(join(install,'chrome.dll'),'original');
  for(const name of ['Worker.29','prof/some-link']) await symlink(install,join(cwd,name),'junction');
  await setOwner(root,dead,base);
  assert.equal((await sweep({base,idle})).cleaned,1);
  const retained=join(base,'.runtime','retained','record',basename(root));
  assert.equal(await text(join(retained,'xml','user.xml')),'edited');
  for(const name of protectedPaths) assert.equal(await text(join(retained,name)),name);
  assert.equal(await text(original),'original');
  assert.equal(await text(join(install,'chrome.dll')),'original');
  await absent(join(retained,'apps','31.3.4','Worker.29'));
  await absent(join(retained,'apps','31.3.4','prof','Cache'));
});

test('refuse linked storage parent',async t=>{
  const base=await sandbox(t);
  await mkdir(join(base,'outside'));
  await symlink(join(base,'outside'),join(base,'.runtime'),'junction');
  await assert.rejects(sweep({base,idle}),/Unsafe/);
  await assert.rejects(record(base),/Unsafe/);
  assert.deepEqual(await readdir(join(base,'outside')),[]);
});

test('FastExecuteScript shares immutable bits, isolates concurrent project, s and profile, recovers on restart',async t=>{
  const base=await sandbox(t),source=join(base,'engine');
  await mkdir(join(source,'Worker.29'),{recursive:true});
  await writeFile(join(source,'FastExecuteScript.exe'),'fixture');
  await writeFile(join(source,'Worker.29','chrome.dll'),'keep');
  await writeFile(join(source,'project.xml'),'user');
  const a=await fastWorkspace(source,base),b=await fastWorkspace(source,base);
  assert.notEqual(a.dir,b.dir);
  assert.equal((await lstat(join(a.dir,'FastExecuteScript.exe'))).ino,(await lstat(join(source,'FastExecuteScript.exe'))).ino);
  assert.equal(await realpath(join(b.dir,'Worker.29')),join(source,'Worker.29'));
  await writeFile(a.entry,'generated',{flag:'wx'});
  await a.track();
  await writeFile(join(a.dir,'s','1.ini'),'temp');
  await mkdir(join(a.dir,'prof'));
  await writeFile(join(a.dir,'prof','cache'),'bytes');
  await writeFile(join(a.dir,'prof','LOG'),'leveldb');
  await writeFile(join(a.dir,'prof','cache.db'),'cache');
  assert.deepEqual(await readdir(join(b.dir,'s')),[]);
  await setOwner(a.root,dead,base);
  const result=await sweep({base,idle});
  assert.equal(result.cleaned,1);
  assert.equal(result.active,1);
  await absent(a.root);
  await absent(join(base,'.runtime','retained','fast',basename(a.root)));
  assert.equal(await text(join(b.dir,'Worker.29','chrome.dll')),'keep');
  assert.equal(await text(join(source,'project.xml')),'user');
  await writeFile(b.entry,'temp');
  await b.track();
  await writeFile(b.entry,'edits');
  await setOwner(b.root,dead,base);
  assert.equal((await sweep({base,idle})).cleaned,1);
  assert.equal(await text(join(base,'.runtime','retained','fast',basename(b.root),'apps','work','project.xml')),'edits');
});

test('a live FastExecuteScript PID survives its crashed runner even before a system process scan',async t=>{
  const base=await sandbox(t),source=join(base,'engine');
  await mkdir(source);
  await writeFile(join(source,'FastExecuteScript.exe'),'fixture');
  const run=await fastWorkspace(source,base);
  await run.bind(process.pid);
  await setOwner(run.root,dead,base);
  const report=await sweep({base,idle:async()=>assert.fail('expected PID protection')});
  assert.equal(report.active,1);
  assert.equal(await text(join(run.dir,'FastExecuteScript.exe')),'fixture');
});

test('demo rotation retains last good build, purges extracted engine, preserves I/O results and failed builds cannot evict it',async t=>{
  const base=await sandbox(t);
  async function pack(id) {
    const folder=join(base,'.lab','exe-'+id),dist=join(folder,'McpLab'+id);
    const engine=join(dist,'appslocal','e3b0c442','SIDb4a53c69','engine');
    await mkdir(join(engine,'data','output'),{recursive:true});
    const zip=join(dist,'engines','31.3.4','engine.zip');
    await mkdir(dirname(zip),{recursive:true});
    await writeFile(zip,'zip');
    await writeFile(join(engine,'FastExecuteScript.exe'),'exe');
    await writeFile(join(engine,'data','output','result.txt'),'result');
    await markDemo(folder,'packing',base);
    await markDemo(folder,'packed',base);
    return {folder,engine,zip};
  }
  const a=await pack('aabbccdd');
  await markDemo(a.folder,'closed',base);
  await markDemo(a.folder,'verified',base);
  await new Promise(resolve=>setTimeout(resolve,10));
  const b=await pack('aabbccde');
  await sweep({base,idle});
  assert.equal(await text(a.zip),'zip');
  await absent(join(a.engine,'FastExecuteScript.exe'));
  await markDemo(b.folder,'verified',base);
  await markDemo(b.folder,'closed',base);
  await sweep({base,idle});
  await absent(a.zip);
  assert.equal(await text(b.zip),'zip');
  const c=await pack('aabbccdf');
  await markDemo(c.folder,'closed',base);
  await sweep({base,idle});
  await absent(c.zip);
  assert.equal(await text(b.zip),'zip');
  const results=join(a.folder,'results');
  await absent(a.engine);
  assert.equal(await text(join(results,(await readdir(results))[0],'data','output','result.txt')),'result');
});

test('only registered unchanged fixture XML and its own generated metadata are removed',async t=>{
  const base=await sandbox(t);
  const root=await startSession(join(base,'.lab','worker-'+randomUUID()),'fixture',base);
  const src=join(root,'source.xml'),key=randomUUID().replaceAll('-','');
  const prepared=join(root,'source.mcp-workers-'+key.slice(0,10)+'.xml');
  const body='/*BAS_MCP_RUNTIME_V1:'+key+'*/';
  const meta=join(base,'.runtime',key,'project.json');
  await mkdir(dirname(meta),{recursive:true});
  await writeFile(meta,JSON.stringify({source:src,output:createHash('sha256').update(body).digest('hex')}));
  await writeFile(src,'original');
  await writeFile(prepared,body);
  await trackFixture(src,base);
  await trackFixture(prepared,base);
  await writeFile(src,'edited');
  for(const name of ['user.xml','result-1.json','data.bak']) await writeFile(join(root,name),'keep');
  await setOwner(root,dead,base);
  assert.equal((await sweep({base,idle})).cleaned,1);
  await absent(prepared);
  await absent(meta);
  assert.equal(await text(src),'edited');
  for(const name of ['user.xml','result-1.json','data.bak']) assert.equal(await text(join(root,name)),'keep');
});

test('same PID for two MCP clients cannot reap a newly bound record during reconnect',async t=>{
  const base=await sandbox(t);
  const {root,cwd}=await record(base);
  await setOwner(root,dead,base);
  const result=await sweep({base,idle:async()=>{await setOwner(root,process.pid,base);return true;}});
  assert.equal(result.cleaned,0);
  assert.equal(await text(join(cwd,'prof','Cache')),'bytes');
});
