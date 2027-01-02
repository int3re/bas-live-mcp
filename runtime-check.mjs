import {fastWorkspace,testEngine,startSession,trackFixture,finishSession} from './session-storage.mjs';
// FastExecuteScript integration test with a private working directory.
import assert from 'node:assert/strict';
import {launchBackground} from './background-desktop.mjs';
import { constants } from 'node:fs';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { withClient } from './client.mjs';

let sandbox,entry;
const tmp=fileURLToPath(new URL('./.lab/runtime-'+randomUUID()+'/',import.meta.url));
await startSession(tmp,'fixture');
const input=join(tmp,'source.xml');
const seen=[];
const local=createServer(async (req,res)=>{
  const path=req.url.split('?')[0];
  seen.push(path);
  const thread=Number(path.split('/').at(-1));
  if (path.startsWith('/page/')) {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    return res.end('<!doctype html><link rel="icon" href="data:,"><title>Thread '+thread+
      '</title><script>fetch("/redirect/'+thread+'?q=MASK_THIS")</script>');
  }
  if (path.startsWith('/redirect/')) {
    res.writeHead(302,{Location:'/final/'+thread});return res.end();
  }
  if (path.startsWith('/final/')) await sleep(200);
  res.writeHead(path.startsWith('/post/')?429:200,{'Content-Type':'application/json; charset=utf-8','Retry-After':'4'});
  res.end(JSON.stringify({thread,message:'Проверка',token:'MASK_THIS'}));
});
await new Promise(r=>local.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+local.address().port;
const code=['/*Browser*/','_switch_http_client_main()',
  'http_client_get2("'+base+'/api/"+thread_number()+"?x=MASK_THIS",{method:"GET",headers:""})!',
  'load("'+base+'/page/"+thread_number())!',
  'sleep(650)!',
  'http_client_post("'+base+'/post/"+thread_number(),["data",JSON.stringify({value:42,token:"MASK_THIS"})],'+
  '{"content-type":"custom/application/json",encoding:"UTF-8",method:"POST",headers:""})!',
  'sleep(5500)!',
  'http_client_get2("'+base+'/finish/"+thread_number(),{method:"GET",headers:""})!'
].join('\n');

let child,finished;
try {
  const xml=(await readFile(new URL('./examples/BAS-MCP-Demo.xml',import.meta.url),'utf8'))
    .replace('section(1,1,1','section(2,1,1')
    .replace('section_start("Initialize",0)!',String.raw`section_start("\u007b\u0022n\u0022:\u0022Initialize\u0022\u007d", 0)!`)
    .replace('VAR_COUNT=42;',()=>code);
  assert.ok(xml.includes(base));
  await writeFile(input,xml,{flag:'wx'});
  await trackFixture(input);
  await withClient(call=>withClient(async second=>{
    const {project,mode}=await call('bas_traffic_prepare',{project:input});
    await trackFixture(project);
    assert.equal(await readFile(input,'utf8'),xml);
    sandbox=await fastWorkspace(testEngine());
    entry=sandbox.entry;
    await copyFile(project,entry,constants.COPYFILE_EXCL);
    await sandbox.track();
    const a=await call('bas_traffic_start',{project,mode});
    const b=await second('bas_traffic_start',{project,mode});
    assert.notEqual(a.session,b.session);
    try {
      child=await launchBackground('runtime',{cwd:sandbox.dir});
      finished=child.done;
      await sandbox.bind(child.pid);
      for (const agent of [call,second]) {
        const ids=new Set();
        for (const thread of [1,2]) {
          const opts={project,thread,pid:child.pid};
          const ready=await agent('bas_traffic_read',{...opts,phase:'response',urlContains:'/post/',waitMs:25000});
          assert.equal(ready.events.length,1,JSON.stringify(await agent('bas_traffic_status',{project})));
          const state=await agent('bas_traffic_status',opts);
          assert.equal(state.executions,1);
          const worker=state.threads[0].worker;
          const page=await agent('bas_traffic_read',{project,worker,detail:true,urlContains:base});
          assert.equal(page.missed,0);
          assert.equal(page.events.length,10,JSON.stringify(page.events.map(e=>[e.url,e.phase])));
          assert.ok(page.events.every(e=>e.pid===child.pid && e.thread===thread && e.url.endsWith('/'+thread)));
          assert.doesNotMatch(JSON.stringify(page),/MASK_THIS/);
          for (const e of page.events.filter(e=>e.phase==='response')) {
            assert.equal(page.events.filter(x=>x.id===e.id && x.phase==='request').length,1);
            ids.add(e.id);
            if (e.url.includes('/post/')) assert.equal(JSON.parse(e.request.preview).value,42);
            if (e.status!==302 && !e.url.includes('/page/')) assert.equal(JSON.parse(e.response.preview).thread,thread);
          }
          assert.equal(page.events.filter(e=>e.status===302).length,1);
          const latest=await agent('bas_http',opts);
          assert.equal(latest.worker,worker);assert.equal(latest.status,429);
          assert.equal(JSON.parse(latest.preview).message,'Проверка');
          assert.equal(state.threads[0].totals.browser.response,3);
          assert.equal(state.threads[0].totals.client.response,2);
          console.log('BAS thread',thread,'worker',worker,'10 events, paired 302, 429, masked JSON.');
        }
        assert.equal(ids.size,10);
      }
      assert.equal(seen.length,10);
      assert.equal(child.exitCode,null);
      await second('bas_traffic_stop',{project});
      const end=await call('bas_traffic_read',{project,phase:'response',urlContains:'/finish/',waitMs:12000});
      assert.ok(end.events.length);
      assert.ok((await call('bas_traffic_status',{project})).active);
      console.log('PASS. Two MCP clients, full startup, both sources, separate threads and normal continuation.');
    } finally {
      for (const agent of [call,second]) await agent('bas_traffic_stop',{project}).catch(()=>{});
    }
  }));
} finally {
  try {
    if (finished) {
      const timer=setTimeout(()=>child.kill(),16000);
      try { await finished; } finally { clearTimeout(timer); }
    }
    local.closeAllConnections();local.close();
  } finally {
    await sandbox?.close();
    await finishSession(tmp);
  }
}
