import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rmdir,unlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {checkDemoEngine} from '../worker-demo-cache.mjs';

test('a stale XML or an unrelated PID aborts the compiled demo before edits',async t=>{
  const root=await mkdtemp(join(tmpdir(),'bas-demo-engine-'));
  const app='appslocal/abcd/SID1234/engine';
  const engine=join(root,app),log=join(root,'data','debug.txt'),xml=join(engine,'project.xml');
  const bytes=Buffer.from('prepared');
  await mkdir(engine,{recursive:true});
  await mkdir(join(root,'data'));
  t.after(async()=>{
    for(const f of [log,xml]) await unlink(f).catch(e=>{if(e.code!=='ENOENT') throw e;});
    for(const path of [app,'appslocal/abcd/SID1234','appslocal/abcd','appslocal','data',''])
      await rmdir(join(root,path));
  });
  assert.equal(await checkDemoEngine(root,bytes),undefined);
  await assert.rejects(checkDemoEngine(root,bytes,42),/ENOENT/);
  const line='AppPath "'+app+'/FastExecuteScript.exe"\r\n';
  await writeFile(log,line+'PID= 42\r\n'+line);
  await writeFile(xml,bytes);
  await assert.rejects(checkDemoEngine(root,bytes,42),/PID/);
  await writeFile(log,line+'PID= 42\r\n');
  assert.equal(await checkDemoEngine(root,bytes,42),engine);
  await writeFile(xml,'old');
  await assert.rejects(checkDemoEngine(root,bytes),/cached/);
  await assert.rejects(checkDemoEngine(root,bytes,42),/cached/);
  await writeFile(log,'AppPath "../engine/FastExecuteScript.exe"\r\nPID= 42\r\n');
  await assert.rejects(checkDemoEngine(root,bytes,42),/AppPath/);
});
