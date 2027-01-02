// Manual integration test against a dedicated fixture only. Never opens a user project.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile,mkdir,copyFile,realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join,dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { withClient } from './client.mjs';
import { runtime } from './connection.mjs';

const file=fileURLToPath(new URL('./.lab/traffic.xml',import.meta.url));
await mkdir(dirname(file),{recursive:true});
try {await copyFile(join(await runtime(),'html/scenario/testing/tests/native/fixture.xml'),file,constants.COPYFILE_EXCL);}
catch(e) {if (e.code!=='EEXIST') throw e;}
const content=await readFile(file,'utf8');
assert.ok(/VAR_COUNT\s*=\s*\(?42\)?;/.test(content));
const incoming=[];
const local=createServer(async (req,res)=>{
  const path=req.url.split('?')[0];
  const body=[];
  for await (const chunk of req) body.push(chunk);
  incoming.push({path,method:req.method,body:Buffer.concat(body).toString()});
  if (path==='/page') {
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    return res.end('<!doctype html><link rel="icon" href="data:,"><title>Trace test</title><script>'+
      'fetch("/redirect");fetch("/slow",{method:"POST",headers:{"Content-Type":"application/json"},'+
      'body:JSON.stringify({number:5,secret:"MASK_THIS"})})</script>');
  }
  if (path==='/redirect') {res.writeHead(302,{Location:'/final'});return res.end();}
  if (path==='/slow') await sleep(900);
  res.writeHead(path==='/post'?429:200,{'Content-Type':'application/json; charset=utf-8','Retry-After':'4'});
  res.end(JSON.stringify({message:'Проверка',token:'MASK_THIS'}));
});
await new Promise(r=>local.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+local.address().port;
const code=[
  '/*Browser*/','VAR_NETWORK_TEST = 1;', 'sleep(3500)!',
  'load("'+base+'/page")!',
  '_switch_http_client_main()',
  'http_client_get2("'+base+'/same?private=MASK_THIS",{method:"GET",headers:""})!',
  'http_client_get2("'+base+'/same?private=MASK_THIS",{method:"GET",headers:""})!',
  'http_client_post("'+base+'/post",["data",JSON.stringify({value:42,token:"MASK_THIS"})],'+
    '{"content-type":"custom/application/json",encoding:"UTF-8",method:"POST",headers:""})!',
  'sleep(4300)!','VAR_NETWORK_TEST = 2;'
].join('\n');

async function waitIdle(call) {
  for (let i=0;i<80;i++) {
    if (!(await call('bas_status')).busy) return;
    await sleep(200);
  }
  throw Error('BAS is still running. Test did not interrupt it.');
}

try {
  await withClient(call=>withClient(async second=>{
    const {project,background}=await call('bas_open',{project:file,autoUpdateActions:false,autoSave:false});
    assert.equal(background,true,'Use only a background BAS fixture.');
    assert.equal(await realpath(project),await realpath(file));
    const read=await call('bas_read',{project,id:100});
    assert.equal(read.actions,1);
    assert.match(read.action.code,/VAR_COUNT\s*=\s*\(?42\)?;/);
    const tabs=await call('bas_devtools',{project,operation:'targets'});
    assert.ok(tabs.targets.some(t=>t.type==='page'));
    const first=await call('bas_traffic_start',{project});
    const direct=await call('bas_devtools',{project});
    assert.equal(direct.session,first.session);
    const {revision}=await call('bas_read',{project});
    const add=await call('bas_edit',{project,revision,mode:'first',code});
    try {
      const run=await call('bas_run',{project,revision:add.revision,id:add.added[0].id});
      assert.ok(run.busy && run.started);
      const other=await second('bas_traffic_start',{project});
      assert.notEqual(first.session,other.session);
      const checkpoint=await call('bas_variables',{project,names:['NETWORK_TEST']});
      assert.equal(checkpoint.variables.NETWORK_TEST.value,'1');
      const delivery=await second('bas_traffic_read',{project,phase:'request',urlContains:'/slow',waitMs:6500,detail:true});
      assert.equal(delivery.events.length,1);
      const request=delivery.events[0];
      assert.equal(request.method,'POST');
      assert.ok(request.pageId && request.targetId);
      assert.equal(request.targetType,'page');
      assert.equal(request.resourceType,'Fetch');
      const resources=await call('bas_devtools',{project,operation:'resources',pageId:request.pageId});
      assert.ok(resources.resources.some(x=>x.url===base+'/page' && x.resourceType==='Document'));
      assert.equal(JSON.parse(request.request.preview).number,5);
      const match=await second('bas_traffic_read',{project,id:request.id,phase:'completed',waitMs:4000,detail:true});
      assert.equal(match.events[0].status,200);
      assert.equal((await call('bas_status')).busy,true);
      console.log('Both subscribers active during playback. Slow request paired while BAS is busy.');
      for (const agent of [call,second]) {
        const records=await agent('bas_traffic_read',{project,detail:true,limit:100});
        const data=records.events.filter(row=>row.url.startsWith(base+'/'));
        const page=await agent('bas_traffic_read',{project,pageId:request.pageId,urlContains:base});
        assert.equal(page.events.length,8);
        assert.ok(page.events.every(x=>x.pageId===request.pageId && x.source==='browser'));
        console.log('Events',data.length,'for',incoming.length,'requests');
        assert.equal(data.length,14);
        assert.equal(incoming.length,7);
        assert.equal(records.missed,0);
        assert.doesNotMatch(JSON.stringify(data),/MASK_THIS/);
        const completed=data.filter(e=>e.phase==='response');
        assert.equal(completed.length,7);
        assert.equal(completed.filter(e=>e.source==='browser').length,4);
        assert.equal(completed.filter(e=>e.url.endsWith('/same')).length,2);
        assert.equal(completed.filter(e=>e.status===302).length,1);
        assert.equal(new Set(completed.map(e=>e.id)).size,7);
        const client=completed.find(e=>e.url.endsWith('/post'));
        assert.equal(client.status,429);
        assert.equal(client.response.retryAfterSeconds,4);
        assert.equal(JSON.parse(client.request.preview).value,42);
        assert.equal(JSON.parse(client.response.preview).message,'Проверка');
        const latest=await agent('bas_http',{project});
        assert.equal(latest.status,429);
        const tail=await agent('bas_traffic_read',{project,after:records.nextCursor,waitMs:120,urlContains:base});
        assert.equal(tail.events.length,0);
      }
      assert.equal((await second('bas_traffic_stop',{project})).active,false);
      assert.equal((await call('bas_status')).busy,true);
      assert.equal((await call('bas_traffic_status',{project})).active,true);
      await waitIdle(call);
      const end=await call('bas_variables',{project,names:['NETWORK_TEST']});
      assert.equal(end.variables.NETWORK_TEST.value,'2');
      const network=await second('bas_devtools',{project});
      assert.notEqual(network.session,other.session);
      assert.equal((await second('bas_traffic_status',{project})).sources,'browser');
      const current=await second('bas_devtools',{project,operation:'resources',pageId:request.pageId});
      assert.ok(current.resources.some(x=>x.url===base+'/page'));
      console.log('PASS. DevTools targets, tab isolation, resource tree, redirect, repeated GET, POST 429, masking, two clients.');
    } finally {
      for (const agent of [call,second]) await agent('bas_traffic_stop',{project}).catch(()=>{});
      await waitIdle(call);
      await call('bas_undo',{project,revision:add.revision});
    }
  }));
} finally {local.closeAllConnections();local.close();}
