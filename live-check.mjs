// Manual integration test. Only run against the dedicated BAS test fixture.
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { readFile, realpath, mkdir, copyFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join } from 'node:path';
import { runtime } from './connection.mjs';
import { fileURLToPath } from 'node:url';
import { withClient } from './client.mjs';
const demo = fileURLToPath(new URL('./.lab/demo.xml',import.meta.url));
const fixture = join(await runtime(), 'html/scenario/testing/tests/native/fixture.xml');
await mkdir(dirname(demo),{recursive:true});
try { await copyFile(fixture,demo,constants.COPYFILE_EXCL); }
catch(e) { if(e.code !== 'EEXIST') throw e; }
const readScript = async file => (await readFile(file,'utf8')).replace(/\r\n/g,'\n').match(/<Script>[^]*?<\/Script>/)?.[0];
const script = await readScript(fixture);
assert.ok(script && script.includes('VAR_COUNT=42;'));
assert.equal(await readScript(demo),script,'Expected a dedicated copy of the bundled BAS fixture');
const requests = [];
const local = createServer(async (req,res) => {
  const buffers = [];
  for await (const chunk of req) buffers.push(chunk);
  requests.push({method:req.method, body:Buffer.concat(buffers).toString('utf8')});
  const get = req.method === 'GET';
  res.writeHead(get ? 200 : 429,{'Content-Type':'application/json; charset=utf-8','Retry-After':'4'});
  res.end(JSON.stringify({message:get ? 'Проверка' : 'slow down',token:'SHOULD_BE_MASKED',ok:get}));
});
await new Promise(r=>local.listen(0,'127.0.0.1',r));
try {
  const url = 'http://127.0.0.1:' + local.address().port + '/api?sample=SHOULD_BE_MASKED';
  await withClient(async call => withClient(async observer => {
    const init = await call('bas_open',{project:demo,autoUpdateActions:false,autoSave:false});
    assert.equal(init.background,true,'Use only a background BAS fixture.');
    const { project } = init;
    assert.equal(await realpath(project),await realpath(demo));
    assert.equal(init.actions,1);
    assert.equal((await call('bas_read',{project,id:100})).action.code,'VAR_COUNT=42;');
    let revision=init.revision;
    const current=()=>({project,revision});
    const edit = async (data,tool='bas_edit') => {
      const result = await call(tool,{...current(),...data});
      assert.equal(result.changed,true);
      revision=result.revision;
      return result.added[0]?.id;
    };
    const step = async id => {
      const run=await call('bas_step',{...current(),id,steps:1});
      console.log('step',run.stop, run.elapsedMs,'ms');
      return run;
    };
    const wait = observer('bas_wait',{...current(),waitMs:4500});
    const added = await edit({mode:'first',code:'VAR_MCP_CHECK = 5;',comment:'Test'});
    assert.equal((await wait).changed,true);
    await assert.rejects(observer('bas_edit',{project,revision:init.revision,mode:'comment',id:100,comment:'stale'}),/Версия/);
    await assert.rejects(observer('bas_read',{project:'wrong.xml'}),/Проект/);
    console.log('revision wait, stale edit and wrong project safeguards OK');
    const code = 'VAR_MCP_CHECK = 47;\nlog("MCP check");';
    const changed = await edit({mode:'replace',id:added,code});
    assert.equal((await call('bas_read',{project,id:changed})).action.code,code);
    await edit({mode:'comment',id:changed,comment:'Новая подпись'});
    assert.equal((await call('bas_read',{project,id:changed})).action.comment,'Новая подпись');
    const undo=await call('bas_undo',current());
    assert.equal(undo.restored,1);
    revision=undo.revision;
    const run=await step(changed);
    assert.equal(run.stop,'steps_done');
    assert.equal((await call('bas_variables',{project,names:['MCP_CHECK']})).variables.MCP_CHECK.value,'47');
    assert.match(JSON.stringify(await call('bas_log',{project})),/MCP check/);
    const snapshot=await call('bas_backup',current());
    assert.match(await readFile(snapshot.backup,'utf8'),/VAR_MCP_CHECK = 47/);
    await edit({mode:'remove',id:changed});
    console.log('edit, replace, comment, undo, step, variable, log and XML snapshot OK');
    for (const method of ['GET','POST']) {
      const payload = JSON.stringify({hello:'Привет'});
      const addedId = await edit({mode:'before',id:100,url,method,body:method==='POST'?payload:undefined},'bas_http_action');
      const read=await call('bas_read',{project,id:addedId});
      assert.equal(read.action.type,'httpclient'+method.toLowerCase());
      const previous = await observer('bas_http',{project});
      const waitResponse=observer('bas_http',{project,after:previous.cursor,waitMs:6500});
      const run=await step(addedId);
      const result=await waitResponse;
      console.log(method, result.status, result.kind, result.preview,run.stop);
      assert.equal(result.changed,true);
      assert.equal(result.status,method==='GET'?200:429);
      assert.equal(result.kind,'json');
      assert.doesNotMatch(JSON.stringify(result),/SHOULD_BE_MASKED/);
      if(method==='POST') {
        assert.equal(result.retryAfterSeconds,4);
        assert.equal(requests.at(-1).body,payload);
      }
      assert.equal(requests.at(-1).method,method);
      await edit({mode:'remove',id:addedId});
    }
    assert.equal(requests.length,2);
    assert.equal((await call('bas_status')).actions,1);
    console.log('PASS. Two real BAS requests. Demo returned to its original action list.');
  }));
} finally {
  local.closeAllConnections();
  local.close();
}
