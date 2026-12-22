import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,readFile,writeFile,readdir,unlink,rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instrument,prepareRuntime,runtimeHome,runtimeKey } from '../runtime-project.mjs';
import { Traffic } from '../traffic.mjs';
import { TrafficJournal } from '../traffic-journal.mjs';
import { createLocator } from '../runtime-browser.mjs';
const demo=await readFile(new URL('../examples/BAS-MCP-Demo.xml',import.meta.url),'utf8');

test('prepare only instruments one initialization section and preserves resource data',()=>{
  const id='a'.repeat(32);
  for (const label of ['"Initialize"','""','"\\u007b\\u0022n\\u0022:\\u0022Initialize\\u0022\\u007d"']) {
    const source=demo.replace('"Initialize",0',label+', 0').replace(';AI;',';FileSystem;AI;');
    const copy=instrument(source,id);
    assert.ok(copy.indexOf('/*BAS_MCP_RUNTIME_V1:'+id+'*/')>0);
    assert.ok(copy.indexOf('installBridge')<copy.indexOf('section_end()!'));
    assert.equal(copy.slice(copy.indexOf('section_end()!')),demo.slice(demo.indexOf('section_end()!')));
    assert.throws(()=>instrument(copy,id));
  }
  assert.throws(()=>instrument(demo.replace('Initialize','Unknown'),id));
  assert.throws(()=>instrument(demo.replace('section_end()!','section_start("", 0)!\nsection_end()!'),id));
  assert.throws(()=>instrument(demo,'../other'));
});

test('direct browser filters keep tab, frame, resource and cache flags in compact results',async()=>{
  const j=new TrafficJournal();
  j.append({source:'browser',pageId:'a',targetId:'a',resourceType:'Document',fromCache:true});
  j.append({source:'browser',pageId:'a',targetId:'f',resourceType:'Fetch',fromServiceWorker:true});
  j.append({source:'browser',pageId:'b',targetId:'b',resourceType:'Fetch'});
  assert.equal((await j.read({pageId:'a'})).events.length,2);
  assert.equal((await j.read({targetId:'a'})).events[0].fromCache,true);
  const items=(await j.read({pageId:'a',resourceType:'Fetch'})).events;
  assert.equal(items.length,1);assert.equal(items[0].targetId,'f');assert.equal(items[0].fromServiceWorker,true);
});

test('runtime locator rejects arbitrary input before any query',async()=>{
  const locator=createLocator();
  try {
    for (const args of [[0,2],[1,1],[1,'2'],['1;exit',2],[1,-1],[Number.NaN,3]])
      await assert.rejects(locator.locate(...args));
  } finally {locator.close();}
});

test('two observers have separate inboxes and can stop independently without an editor',{skip:process.platform!=='win32'},async()=>{
  const folder=await mkdtemp(join(tmpdir(),'bas-mcp-threads-'));
  const original=join(folder,'original.xml');
  await writeFile(original,demo);
  const {project,mode}=await prepareRuntime(original);
  assert.equal(await readFile(original,'utf8'),demo);
  const key=await runtimeKey(project);
  const root=join(runtimeHome,key);
  const listeners=async()=>JSON.parse(await readFile(join(root,'listeners.json'),'utf8'));
  const agents=[new Traffic(),new Traffic()];
  try {
    for (const a of agents) await a.start(null,{project,mode,sources:'client'});
    const rows=await listeners();
    assert.equal(rows.length,2);
    const time=Date.now();
    const publish=async(row,thread,n)=>{
      const worker='1234-'+thread+'-'+time+'-55';
      const data={id:'client-'+time+'-1',phase:n===1?'request':'response',source:'client',clientIndex:1,
        url:'https://demo.test/thread/'+thread,status:200,method:'GET',time};
      await writeFile(join(root,row.id,worker+'-'+n+'.json'),JSON.stringify({
        pid:1234,thread,worker,n,time,browserPid:0,data})+'\n');
    };
    for (const row of rows) for (const n of [1,2]) for (const thread of [1,2]) await publish(row,thread,n);
    for (const a of agents) {
      const r=await a.read({project,waitMs:1500,phase:'response',thread:2});
      assert.equal(r.events.length,1);
      const event=r.events[0];
      assert.equal(event.pid,1234);
      assert.equal(event.thread,2);
      assert.equal((await a.runtimeLatest({project,thread:2})).event.id,event.id);
      assert.notEqual((await a.runtimeLatest({project,thread:1})).event.id,event.id);
      assert.equal(a.status(project).executions,2);
      assert.equal(a.status(project,{thread:2}).threads[0].totals.client.response,1);
    }
    await agents[0].stop(project);
    assert.equal((await listeners()).length,1);
    assert.ok(agents[1].status(project).active);
    await agents[1].stop(project);
    assert.deepEqual(await listeners(),[]);
    assert.deepEqual(await readdir(root),['listeners.json']);
  } finally {
    await Promise.all(agents.map(a=>a.shutdown()));
    await unlink(join(root,'listeners.json'));await rmdir(root);
    await unlink(original);await unlink(project);await rmdir(folder);
  }
});
