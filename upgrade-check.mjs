// Opt-in Windows integration test. Only the generated XML is ever passed to BAS.
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import {readFile,realpath,rmdir,unlink,writeFile} from 'node:fs/promises';
import {basename,dirname,join,normalize} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runtime} from './connection.mjs';
import {withClient} from './client.mjs';
import {startSession,trackFixture,finishSession,workspace} from './session-storage.mjs';
import {inspectWorkerXml} from './worker-xml.mjs';
import {prepareRecord} from './record-session.mjs';

if(process.platform!=='win32') throw Error('Windows only');
const dir=process.env.BAS_RUNTIME=await realpath(process.env.BAS_RECORD_TEST_RUNTIME||await runtime());
const version=basename(dir);
const root=await startSession(join(workspace,'.lab','record-'+randomBytes(3).toString('hex')),'fixture');
const project=join(root,'Проект 6.xml').replaceAll('\\','/');
const digest=value=>createHash('sha256').update(value).digest('hex');
const receipts=new Map();
const fixture=(await readFile(join(workspace,'examples','BAS-MCP-Demo.xml'),'utf8'))
  .replace('<EngineVersion>31.3.4</EngineVersion>','<EngineVersion>'+(version==='31.3.4'?'31.2.0':'31.3.4')+'</EngineVersion>')
  .replace(/section_start\("",100\)![\s\S]*?section_end\(\)!/,block=>Array.from({length:12},(_,i)=>
    block.replace('100',100+i).replace('VAR_COUNT=42;','VAR_COUNT=17;')).join('\n'));
async function check(receipt,kind) {
  assert.equal(receipt?.verified,true,JSON.stringify(receipt));
  assert.equal(receipt.kind,kind);
  const bytes=await readFile(receipt.path);
  assert.equal(digest(bytes),receipt.stamp);
  receipts.set(receipt.path,receipt);
  assert.equal(receipt.bas?.verified,true,JSON.stringify(receipt.bas));
  assert.equal(receipt.bas.modified,false);
  const text=bytes.toString('utf8');
  assert.ok(text.includes('<EngineVersion>'+version+'</EngineVersion>'));
  const {rows}=inspectWorkerXml(text);
  assert.equal(rows.length,12);
  assert.ok(rows.every(r=>/VAR_COUNT\s*=\s*42/.test(r.code)));
  return rows[0].comment;
}
try {
  await writeFile(project,fixture,{flag:'wx'});
  await trackFixture(project);
  const first=await withClient(async call=>{
    assert.equal((await call('bas_status')).state,'disconnected','Close the test version before this check.');
    const s=await call('bas_open',{project,mode:'record',waitForEditor:true});
    assert.ok(s.background && s.editorReady && s.project===project && !s.running);
    return s.basPid;
  });
  await withClient(async call=>{
    let s=await call('bas_status');
    for(let i=0;i<80 && !s.autoSave?.verified && !['disabled','failed'].includes(s.autoSave?.state) &&
        !['errors','review'].includes(s.actionUpdate?.phase);i++){
      await delay(400);s=await call('bas_status');
    }
    assert.equal(s.basPid,first);
    assert.equal(s.actionUpdate?.phase,'complete',JSON.stringify(s.actionUpdate));
    assert.equal(s.actionUpdate.completed,12);
    assert.equal(s.actionUpdate.errors,0);
    const original=await check(s.autoSave,'upgrade');
    const changed=await call('bas_edit',{project,revision:s.revision,mode:'comment',id:100,comment:'mcp verified'});
    assert.equal(await check(changed.autoSave,'latest'),'mcp verified');
    assert.equal((await call('bas_status')).recordModified,false);
    assert.equal(inspectWorkerXml(await readFile(s.workingProject,'utf8')).rows[0].comment,'mcp verified');
    const reverted=await call('bas_undo',{project,revision:changed.revision});
    assert.equal(await check(reverted.autoSave,'latest'),original);
    assert.equal((await call('bas_status')).recordModified,false);
    assert.equal(inspectWorkerXml(await readFile(s.workingProject,'utf8')).rows[0].comment,original);
    const start=Date.now();
    const warm=await prepareRecord(dir,project,null,{autoUpdateActions:true});
    try {
      assert.equal(warm.reused,true);
      assert.equal(digest(await readFile(warm.working)),s.autoSave.stamp);
      console.log('OK',version,'upgrade',s.actionUpdate.elapsedMs,'ms, warm prepareRecord',Date.now()-start,'ms, edit, undo, reconnect.');
    } finally {await finishSession(warm.root);}
    assert.equal(await readFile(project,'utf8'),fixture);
  });
} finally {
  // Remove only this random fixture's exact checked outputs. No directory walk.
  const owner=join(workspace,'autosaves',digest(normalize(project).toLowerCase()).slice(0,24));
  for (const [file,r] of receipts) {
    if (await realpath(file)!==join(owner,r.kind,basename(project)) || digest(await readFile(file))!==r.stamp) continue;
    await unlink(file);
    await rmdir(dirname(file)).catch(()=>{});
  }
  if(receipts.size) await rmdir(owner).catch(()=>{});
  await finishSession(root);
}
